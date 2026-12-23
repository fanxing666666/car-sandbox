"""
backend/verify.py —— 板块 6：LLM 输出的数字白名单校验

规则（HANDOFF 板块 6 硬约定 1）：
    回答里的每个数字都必须能在 EngineResult / MatchResult 或其派生展示值里找到来源；
    允许展示换算（元 → 万元、mm → m、相似度 0.929 → 92.9%）；
    只要有一个数字对不上，整段判废——不做"改一改再展示"，也不标"估算"。

另外两条与文案相关的硬约定也在这里落地：
- 燃油车文案不许出现"电池""续航"（硬约定 5，沿用板块 5 的分流规则）；
- 长度上限 120 字（硬约定 8，按去掉空白后的字符数算）。

单独跑（把板块 5 的 MatchResult 存成 cases.json）：
    python backend/verify.py --case cases.json
"""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
from pathlib import Path

# 模型偶尔会写全角数字/符号，先归一化再抽数字
_FULLWIDTH = str.maketrans("０１２３４５６７８９．－＋％", "0123456789.-+%")
_NUM_RE = re.compile(r"[-+]?\d+(?:\.\d+)?")
# "0-100 km/h" 是速度区间记号，不是数据；先剔除，免得 "100" 被当成无来源数字
_SPEED_RANGE_RE = re.compile(r"0\s*[-~–—至]\s*100\s*(?:km/h|公里/小时|km／h)?")

# 判定两个数"是同一个数"的容差：覆盖展示取整（92.94 → 92.9），但不至于放过 3.1 vs 3.6
TOLERANCE = 0.051

MAX_CHARS = 120
# 燃油车不许出现的词（硬约定 5）
ICE_FORBIDDEN = ("电池", "续航")


def _normalize(text: str) -> str:
    return str(text or "").translate(_FULLWIDTH)


def extract_numbers(text: str) -> list[float]:
    """抽出文本里所有数字（含小数、符号）"""
    cleaned = _SPEED_RANGE_RE.sub(" ", _normalize(text))
    return [float(m.group()) for m in _NUM_RE.finditer(cleaned)]


def _add(out: set[float], value, kind: str = "plain") -> None:
    """
    把一个原始值连同它的合法展示写法放进白名单

    kind:
      plain   —— 原值、绝对值、0/1/2 位取整
      money   —— 另外给"元 → 万元"的写法
      mm      —— 另外给"毫米 → 米"的写法
      percent —— 另外给"0~1 比例 → 百分数"的写法（similarity / weights_used）
    """
    try:
        f = float(value)
    except (TypeError, ValueError):
        return
    if not math.isfinite(f):
        return

    variants: set[float] = set()
    for base in (f, abs(f)):
        variants |= {base, round(base, 0), round(base, 1), round(base, 2)}
        if kind == "money":
            variants |= {base / 1e4, round(base / 1e4, 1), round(base / 1e4, 2)}
        elif kind == "mm":
            variants |= {base / 1e3, round(base / 1e3, 1), round(base / 1e3, 2)}
        elif kind == "percent":
            variants |= {base * 100, round(base * 100, 1), round(base * 100, 2)}
    out |= {round(v, 4) for v in variants}


def reference_total_cost_wan(engine_result: dict) -> float | None:
    """参考总价（万元）= 引擎 BOM 成本 + 选装价差；与前端展示同一口径。"""
    er = engine_result or {}
    bom = er.get("manufacturing_cost_wan")
    if bom is None:
        return None
    try:
        bom_wan = float(bom)
        price_delta_cny = float((er.get("config") or {}).get("price_delta_cny") or 0)
    except (TypeError, ValueError):
        return None
    total = bom_wan + price_delta_cny / 10000
    return round(total, 2) if math.isfinite(total) else None


def collect_allowed(
    engine_result: dict,
    match_result: dict,
    car_brief: dict | None = None,
) -> set[float]:
    """EngineResult / MatchResult 里所有"模型可以说出口"的数字写法"""
    out: set[float] = set()
    er = engine_result or {}
    mr = match_result or {}
    brief = car_brief or {}

    # ---- EngineResult（ARCH 3.3）----
    _add(out, er.get("curb_weight_kg"))
    _add(out, er.get("frontal_area_m2"))
    _add(out, er.get("acceleration_0_100s"))
    _add(out, er.get("consumption_kwh_per_100km"))
    _add(out, er.get("range_cltc_km"))
    _add(out, er.get("manufacturing_cost_cny"), "money")
    _add(out, er.get("manufacturing_cost_wan"))
    # 展示用的派生值：只允许这一个，仍不允许模型自行四则运算
    _add(out, reference_total_cost_wan(er))
    _add(out, er.get("seats"))
    cfg = er.get("config") or {}
    _add(out, cfg.get("price_delta_cny"), "money")
    _add(out, cfg.get("weight_delta_kg"))
    _add(out, cfg.get("power_delta_kw"))
    _add(out, cfg.get("config_score"))

    # ---- MatchResult（ARCH 3.5）----
    matches = mr.get("matches") or []
    # "第 1 名""3 辆车""8 个维度"这类结构数字也是合法说法
    for rank in range(1, len(matches) + 1):
        out.add(float(rank))
    out.add(float(len(matches)))
    out.add(float(len(mr.get("dimension_order") or [])))
    for weight in (mr.get("weights_used") or {}).values():
        _add(out, weight, "percent")

    for item in matches:
        _add(out, item.get("similarity"), "percent")
        _add(out, item.get("rank"))
        for diff in item.get("diffs") or []:
            unit = diff.get("unit")
            kind = "money" if unit == "元" else "mm" if unit == "mm" else "plain"
            for key in ("user", "car", "delta", "band_low", "band_high"):
                _add(out, diff.get(key), kind)
            # 百分比本身就是百分数，不能再按元 / 毫米换算
            _add(out, diff.get("delta_pct"))
            _add(out, diff.get("weight"))
        # 车型名里的数字（2027款 / 380TSI / 103kWh）是标识，不是数据，但必须放行
        for field in ("car_name", "brand"):
            for token in _NUM_RE.findall(_normalize(item.get(field) or "")):
                out.add(float(token))

    # ---- 用户车简述（车身参数一类，允许被复述）----
    for value in brief.values():
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            _add(out, value)

    return out


def forbidden_terms(car_brief: dict | None) -> tuple[str, ...]:
    """按用户车动力类型给禁用词：燃油车不许提电池 / 续航（硬约定 5）"""
    is_ev = bool((car_brief or {}).get("is_ev", True))
    return () if is_ev else ICE_FORBIDDEN


def verify_text(
    text: str,
    engine_result: dict,
    match_result: dict,
    car_brief: dict | None = None,
) -> dict:
    """
    校验一段解读文案

    返回 {ok, numbers, hits, misses, forbidden_hit, too_long, char_count, reason}
    hits 里的 source 是该数字在数据里的来源写法（验收②要逐个指出来源）
    """
    raw = str(text or "").strip()
    allowed = collect_allowed(engine_result, match_result, car_brief)
    numbers = extract_numbers(raw)

    hits: list[dict] = []
    misses: list[float] = []
    for n in numbers:
        source = next(
            (a for a in allowed if math.isclose(n, a, rel_tol=0.0, abs_tol=TOLERANCE)),
            None,
        )
        if source is None:
            if n not in misses:
                misses.append(n)
        else:
            hits.append({"value": n, "source": source})

    forbidden_hit = [w for w in forbidden_terms(car_brief) if w in raw]
    char_count = len("".join(raw.split()))
    too_long = char_count > MAX_CHARS

    reasons = []
    if not raw:
        reasons.append("文案为空")
    if misses:
        reasons.append(f"有 {len(misses)} 个数字找不到来源：{misses}")
    if forbidden_hit:
        reasons.append(f"出现了该动力形式不该有的词：{'、'.join(forbidden_hit)}")
    if too_long:
        reasons.append(f"超过 {MAX_CHARS} 字（当前 {char_count} 字）")

    return {
        "ok": not reasons,
        "numbers": numbers,
        "hits": hits,
        "misses": misses,
        "forbidden_hit": forbidden_hit,
        "too_long": too_long,
        "char_count": char_count,
        "reason": "全部命中" if not reasons else "；".join(reasons),
    }


def _load_cases(path: Path) -> list[dict]:
    """支持三种写法：单条 case、case 数组、{"cases": [...]}"""
    raw = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(raw, dict) and isinstance(raw.get("cases"), list):
        raw = raw["cases"]
    if isinstance(raw, dict):
        raw = [raw]
    if not isinstance(raw, list):
        raise SystemExit("❌ cases.json 必须是对象或数组")
    return raw


def main() -> None:
    parser = argparse.ArgumentParser(description="car-sandbox 解读文案数字校验")
    parser.add_argument("--case", required=True, help="cases.json：{engine_result, match_result, text, car_brief?}")
    args = parser.parse_args()

    cases = _load_cases(Path(args.case))
    failed = 0
    for i, case in enumerate(cases, 1):
        report = verify_text(
            case.get("text", ""),
            case.get("engine_result") or {},
            case.get("match_result") or {},
            case.get("car_brief"),
        )
        print(f"--- 用例 {i}：{case.get('label', '(未命名)')} ---")
        print(f"  文案（{report['char_count']} 字）：{case.get('text', '')}")
        for hit in report["hits"]:
            print(f"    ✓ {hit['value']:<10g} ← 数据里的 {hit['source']:g}")
        if report["misses"]:
            print(f"    ✗ 找不到来源：{report['misses']}")
        print(f"  结论：{'✅ 全部命中' if report['ok'] else '❌ ' + report['reason']}")
        if not report["ok"]:
            failed += 1

    print(f"\n{len(cases) - failed}/{len(cases)} 条通过")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
