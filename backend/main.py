"""
backend/main.py —— 板块 6：LLM 解读服务（FastAPI，同源托管前端）

职责：
    POST /api/explain  ← {engine_result, match_result, car_brief, car_input}
        → 用 car_input 和服务端引擎重算可信基准 → prompt.py 压上下文
        → 调 DeepSeek（OpenAI 兼容）→ verify.py 数字白名单 → {text} 或 {error}

    car_input 必填：只信服务端重算的值；客户端提交的 cost/acceleration/range 等结果不进入提示词或白名单。
    限流按服务进程内存计数，多 worker / 重启不共享；公网多实例部署需换成共享存储。

为什么同源：免 CORS、免两个端口，key 只在服务端读（交接卡开放决策 1）。

启动：
    pip install fastapi uvicorn httpx
    copy .env.example .env  然后填 DEEPSEEK_API_KEY，并显式设置 EXPLAIN_ENABLED=1
    默认 EXPLAIN_ENABLED 关闭：/api/explain 不会读取 key，也不会调用模型
    uvicorn backend.main:app --reload
    浏览器打开 http://127.0.0.1:8000

安全：没有把仓库根整目录托管——那样 /.env 会被直接下载。
只挂 index.html + src/ + data/，这三样正好是造车台需要的全部静态文件。
AI 默认关闭；开启时按实际 HTTP Origin 做白名单，未配置白名单就拒绝跨源请求，并限制请求体/速率/并发/每日调用数。
"""
from __future__ import annotations

import asyncio
import logging
import os
import time
from pathlib import Path

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from backend.prompt import MAX_CHARS, RETRY_NOTE, build_context, build_messages
from backend.verify import verify_text
from backend.guard import ExplainBodyLimitMiddleware, ExplainGuard, source_allowed
from backend.trust import compute_trusted

ROOT = Path(__file__).resolve().parent.parent
logger = logging.getLogger("explain")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")


def _load_dotenv(path: Path) -> None:
    """极简 .env 读取（不为一个文件引 python-dotenv）：KEY=VALUE，已存在的环境变量不覆盖"""
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key, value = key.strip(), value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


_load_dotenv(ROOT / ".env")


def explain_enabled() -> bool:
    """AI 解读的总开关：默认关闭，只有显式设置 EXPLAIN_ENABLED=1 才启用。"""
    return os.getenv("EXPLAIN_ENABLED", "").strip().lower() in {"1", "true", "yes", "on"}


def _env_int(name: str, default: int, low: int, high: int) -> int:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw)
    except ValueError:
        logger.warning("%s 不是整数，使用默认值 %d", name, default)
        return default
    return min(high, max(low, value))


class Settings:
    """每次请求现读环境变量：改 .env 后重启即生效，测试里也好替换"""

    def __init__(self) -> None:
        self.api_key = os.getenv("DEEPSEEK_API_KEY", "").strip()
        self.base_url = (os.getenv("DEEPSEEK_BASE_URL") or "https://api.deepseek.com").rstrip("/")
        self.model = (os.getenv("DEEPSEEK_MODEL") or "deepseek-chat").strip()
        self.timeout_s = float(os.getenv("EXPLAIN_TIMEOUT_S") or 8)
        self.rate_limit_per_minute = _env_int("EXPLAIN_RATE_PER_MINUTE", 6, 1, 10000)
        self.daily_limit = _env_int("EXPLAIN_DAILY_LIMIT", 100, 1, 1000000)
        self.max_concurrent = _env_int("EXPLAIN_MAX_CONCURRENT", 2, 1, 100)
        self.allowed_origins = tuple(
            item.strip().rstrip("/")
            for item in (os.getenv("EXPLAIN_ALLOWED_ORIGINS") or "").split(",")
            if item.strip()
        )


class ExplainRequest(BaseModel):
    engine_result: dict
    match_result: dict
    car_brief: dict | None = None
    # 真实 HTTP 请求必须携带造车参数，由服务端重算；旧字段仅为本地调用/回归兼容保留。
    car_input: dict | None = None


app = FastAPI(title="car-sandbox explain", version="6.0")
API_MAX_BODY_BYTES = 64 * 1024
app.add_middleware(ExplainBodyLimitMiddleware, path="/api/explain", max_bytes=API_MAX_BODY_BYTES)
explain_guard = ExplainGuard()

# 取消一个在途 HTTP 请求本身还要 ~0.7s（Windows + anyio 的实测值）。
# 从每次调用的预算里先扣掉，保证"从收到请求到放弃"不超过 EXPLAIN_TIMEOUT_S（默认 8s）。
CANCEL_MARGIN_S = 0.8


def _clean(text: str) -> str:
    """去掉模型爱加的外壳（反引号 / 整段引号 / 换行），保留正文"""
    out = str(text or "").strip().strip("`").strip()
    if len(out) >= 2 and out[0] in "\"“" and out[-1] in "\"”":
        out = out[1:-1].strip()
    return " ".join(out.split())


def _char_count(text: str) -> int:
    return len("".join(text.split()))


async def _call_model(
    cfg: Settings,
    context: dict,
    note: str | None,
    timeout_s: float,
) -> str:
    """单轮、无状态：不给历史、不给工具，模型没有反过来调引擎的能力"""
    body = {
        "model": cfg.model,
        "messages": build_messages(context, retry=bool(note), note=note),
        "temperature": 0.3,
        "max_tokens": 320,
        "stream": False,
    }
    headers = {"Authorization": f"Bearer {cfg.api_key}", "Content-Type": "application/json"}
    async with httpx.AsyncClient(timeout=httpx.Timeout(timeout_s)) as client:
        # 外面再套一层 wait_for：Windows 的 socket 超时粒度会让 8s 拖到 8.7s，
        # 事件循环计时器能准时到点，保证"8s 内静默降级"是真的。
        resp = await asyncio.wait_for(
            client.post(f"{cfg.base_url}/chat/completions", json=body, headers=headers),
            timeout=timeout_s,
        )
    resp.raise_for_status()
    data = resp.json()
    return str(data["choices"][0]["message"]["content"] or "").strip()


async def _generate(cfg: Settings, req: ExplainRequest) -> tuple[str | None, str | None]:
    """
    生成一段通过校验的解读

    返回 (text, error)：error ∈ {None, upstream_error, verify_failed}
    - 网络 / 超时 / 非 2xx：直接放弃（不重试，保证 8s 内静默降级）
    - 数字对不上 / 超长 / 提了不该提的词：整段重写一次，仍不合格就放弃
    """
    context = build_context(req.engine_result, req.match_result, req.car_brief)
    deadline = time.monotonic() + cfg.timeout_s
    last_reason = ""
    note: str | None = None

    for attempt in range(2):  # 首次 + 最多 1 次重试（硬约定 8）
        remaining = deadline - time.monotonic() - CANCEL_MARGIN_S
        if remaining <= 0.5:
            logger.warning("解读放弃：重试前已到 %ss 上限", cfg.timeout_s)
            break
        if not explain_guard.consume_call(getattr(cfg, "daily_limit", 100)):
            logger.warning("解读放弃：今日模型调用额度已用尽")
            return None, "daily_limit"
        try:
            raw = await _call_model(cfg, context, note=note, timeout_s=remaining)
        except (httpx.HTTPError, asyncio.TimeoutError, TimeoutError, KeyError, IndexError, ValueError) as err:
            # 只记类型，不记请求头，避免 key 进日志
            logger.warning("模型调用失败：%s", type(err).__name__)
            return None, "upstream_error"

        text = _clean(raw)
        report = verify_text(text, req.engine_result, req.match_result, req.car_brief)
        if report["ok"]:
            logger.info(
                "解读生成成功（第 %d 次请求，%d 字，%d 个数字全部命中）",
                attempt + 1, report["char_count"], len(report["numbers"]),
            )
            return text, None

        last_reason = report["reason"]
        note = f"{RETRY_NOTE}\n上一轮不合格原因：{last_reason}。"
        logger.warning("解读校验未通过（第 %d 次请求）：%s", attempt + 1, last_reason)

    logger.warning("解读放弃：%s", last_reason or "重试次数用尽")
    return None, "verify_failed"


@app.post("/api/explain")
async def explain(req: ExplainRequest, request: Request = None):
    # 首发关闭：在构造 Settings（读取 key）和任何模型调用之前直接返回。
    if not explain_enabled():
        return JSONResponse(
            {"error": "explain_disabled", "message": "AI 解读默认关闭，前端静默隐藏这一块"},
            status_code=503,
        )
    cfg = Settings()
    if request is not None and not source_allowed(
        request.headers.get("origin"),
        request.headers.get("host"),
        request.headers.get("sec-fetch-site"),
        getattr(cfg, "allowed_origins", ()),
    ):
        return JSONResponse(
            {"error": "origin_not_allowed", "message": "只接受本站页面的解读请求"},
            status_code=403,
        )
    if not cfg.api_key:
        # 没 key 是预期状态，不算错误：前端静默隐藏这一块（硬约定 6）
        return JSONResponse(
            {"error": "no_api_key", "message": "未配置 DEEPSEEK_API_KEY，解读不生成"},
            status_code=503,
        )
    admitted = False
    if request is not None:
        client = request.client.host if request.client else "unknown"
        denied = explain_guard.admit(
            client,
            getattr(cfg, "rate_limit_per_minute", 6),
            getattr(cfg, "max_concurrent", 2),
        )
        if denied:
            message = "解读请求过于频繁，请稍后再试" if denied == "rate_limited" else "同时在途的解读过多，请稍后再试"
            return JSONResponse(
                {"error": denied, "message": message},
                status_code=429,
                headers={"Retry-After": "60" if denied == "rate_limited" else "2"},
            )
        admitted = True
    try:
        if request is not None and req.car_input is None:
            return JSONResponse(
                {"error": "car_input_required", "message": "解读请求必须携带造车参数，由服务端重算"},
                status_code=400,
            )
        if req.car_input is not None:
            try:
                engine_result, match_result, car_brief = compute_trusted(req.car_input)
            except (ValueError, KeyError, TypeError) as err:
                return JSONResponse(
                    {"error": "invalid_car_input", "message": f"造车参数不合法：{err}"},
                    status_code=400,
                )
            req.engine_result = engine_result
            req.match_result = match_result
            req.car_brief = car_brief
        if not (req.match_result or {}).get("matches"):
            return JSONResponse(
                {"error": "no_match", "message": "没有匹配结果，不生成解读"},
                status_code=400,
            )

        text, error = await _generate(cfg, req)
        if error == "daily_limit":
            return JSONResponse(
                {"error": "daily_limit", "message": "今日 AI 解读额度已用尽"},
                status_code=429,
                headers={"Retry-After": "60"},
            )
        if error == "upstream_error":
            return JSONResponse(
                {"error": error, "message": "模型服务不可用，已静默降级"},
                status_code=502,
            )
        if error:
            return JSONResponse(
                {"error": "verify_failed", "message": "解读里的数字对不上引擎输出，整段已丢弃"},
                status_code=422,
            )
        return {"text": text, "chars": _char_count(text), "limit": MAX_CHARS}
    finally:
        if admitted:
            explain_guard.release()


@app.get("/")
async def index():
    return FileResponse(ROOT / "index.html")


# 只托管前端真正用到的两个目录（不整目录挂仓库根，避免 .env 被下载）
app.mount("/src", StaticFiles(directory=ROOT / "src"), name="src")
app.mount("/data", StaticFiles(directory=ROOT / "data"), name="data")
