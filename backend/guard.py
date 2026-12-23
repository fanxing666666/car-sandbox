"""AI 解读入口的轻量防护：不依赖第三方限流服务。

这里的限制都是「单进程内」的，适合本项目默认的单 worker uvicorn。多 worker 部署时
每个进程各自计数，应在网关层做全局限流并关闭多余 worker（见 README 的安全边界）。
"""
from __future__ import annotations

from collections import defaultdict, deque
import json
import time
from urllib.parse import urlsplit


class ExplainGuard:
    """每个客户端每分钟次数、在途并发、每日模型调用次数的进程内计数器。"""

    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._active = 0
        self._day = ""
        self._calls_today = 0

    def reset(self) -> None:
        self._hits.clear()
        self._active = 0
        self._day = ""
        self._calls_today = 0

    def admit(self, client: str, per_minute: int, max_concurrent: int, now: float | None = None) -> str | None:
        """尝试进入一次解读；成功时占用一个并发名额，调用方必须 release()。"""
        now = time.monotonic() if now is None else now
        hits = self._hits[client]
        while hits and now - hits[0] >= 60.0:
            hits.popleft()
        if self._active >= max(1, int(max_concurrent)):
            return "too_many_concurrent"
        if len(hits) >= max(1, int(per_minute)):
            return "rate_limited"
        hits.append(now)
        self._active += 1
        return None

    def release(self) -> None:
        self._active = max(0, self._active - 1)

    def consume_call(self, daily_limit: int, now: float | None = None) -> bool:
        """为一次真正发给模型的请求扣额度；跨天自动清零。"""
        now = time.time() if now is None else now
        day = time.strftime("%Y-%m-%d", time.localtime(now))
        if day != self._day:
            self._day = day
            self._calls_today = 0
            # 只清理旧日期的滑动窗口，避免长期运行时客户端表无限增长
            self._hits.clear()
        if self._calls_today >= max(1, int(daily_limit)):
            return False
        self._calls_today += 1
        return True


def source_allowed(origin: str | None, host: str | None, sec_fetch_site: str | None,
                   allowed_origins: tuple[str, ...] = ()) -> bool:
    """拒绝跨站浏览器调用；没有 Origin 的非浏览器客户端不在这里拦截。

    Origin 必须与 Host 完全一致（含端口），或显式列在 EXPLAIN_ALLOWED_ORIGINS。
    不信任可被伪造的 X-Forwarded-For / X-Forwarded-Host；反向代理要原样保留 Host。
    """
    site = (sec_fetch_site or "").strip().lower()
    if site == "cross-site":
        return False
    if not origin:
        return True
    if origin in allowed_origins:
        return True
    try:
        parsed = urlsplit(origin)
    except ValueError:
        return False
    if parsed.scheme not in ("http", "https") or not parsed.netloc or parsed.path not in ("", "/"):
        return False
    return bool(host) and parsed.netloc.lower() == host.strip().lower()


def json_response_body(error: str, message: str) -> bytes:
    return json.dumps({"error": error, "message": message}, ensure_ascii=False).encode("utf-8")


class ExplainBodyLimitMiddleware:
    """只给 /api/explain 设置请求体上限，超限在进入 FastAPI 解析前就返回 413。"""

    def __init__(self, app, *, path: str = "/api/explain", max_bytes: int = 64 * 1024) -> None:
        self.app = app
        self.path = path
        self.max_bytes = max_bytes

    @staticmethod
    async def _reject(send, status: int, error: str, message: str) -> None:
        body = json_response_body(error, message)
        headers = [(b"content-type", b"application/json; charset=utf-8"),
                   (b"content-length", str(len(body)).encode()),
                   (b"cache-control", b"no-store")]
        await send({"type": "http.response.start", "status": status, "headers": headers})
        await send({"type": "http.response.body", "body": body})

    async def __call__(self, scope, receive, send) -> None:
        if scope.get("type") != "http" or scope.get("path") != self.path:
            await self.app(scope, receive, send)
            return
        declared = next((v for k, v in scope.get("headers", []) if k.lower() == b"content-length"), None)
        if declared is not None:
            try:
                length = int(declared)
            except ValueError:
                await self._reject(send, 400, "bad_content_length", "Content-Length 不合法")
                return
            if length > self.max_bytes:
                await self._reject(send, 413, "payload_too_large", "解读请求体过大")
                return

        body = bytearray()
        while True:
            message = await receive()
            if message.get("type") != "http.request":
                # 客户端提前断开时无需再调用下游
                if message.get("type") == "http.disconnect":
                    return
                continue
            body.extend(message.get("body", b""))
            if len(body) > self.max_bytes:
                await self._reject(send, 413, "payload_too_large", "解读请求体过大")
                return
            if not message.get("more_body", False):
                break

        delivered = False

        async def replay():
            nonlocal delivered
            if not delivered:
                delivered = True
                return {"type": "http.request", "body": bytes(body), "more_body": False}
            return {"type": "http.disconnect"}

        await self.app(scope, replay, send)
