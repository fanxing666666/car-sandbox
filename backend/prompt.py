"""
backend/prompt.py —— 板块 6：把 EngineResult / MatchResult 压成模型输入

原则（HANDOFF「项目一句话」）：
    LLM 管语言，代码管数字。
所以这里不拼自然语言句子，只把"引擎已经算好的数字"压成一份紧凑 JSON，
再配一段只讲"该怎么说"的约束。模型没有计算职责，只负责选词。

本模块只读 ARCH 3.3 / 3.5 的字段，不改任何契约。
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from backend.verify import reference_total_cost_wan

# 维度中文名取自 data/match_data.json（与前端同源），不在后端写死映射表
DATA_PATH = Path(__file__).resolve().parent.parent / "data" / "match_data.json"

# 只在纯电口径下出现的两个维度：燃油车的文案里不许出现（板块 6 硬约定 5）
EV_ONLY_METRICS = ("battery_kwh", "range_cltc_km")

# 解读正文的长度上限（硬约定 8）；verify / main 都按这个口径计
MAX_CHARS = 120

SYSTEM_PROMPT = """你是「车沙盒」的汽车参数解读助手。用户刚造完一台车，系统已在真实车型库里找出最像的一台。
请把下面这份结构化差异写成一段中文解读：最像的是哪台车、差距最大的一两项是什么。

硬规则（违反任何一条，这段文字会被程序整段丢弃）：
1. 只许使用输入 JSON 里出现过的数字，原样照抄。不许做任何计算或换算：不要求和、求差、算比例、
   四舍五入成别的值；需要"万元"时用 JSON 里已经给好的 *_wan 字段。
2. 车型名只能原样使用 best_match.brand 与 best_match.car_name，不许自己拼别的车型名或年款。
3. 只讲 best_match 这一台车，只讲 gaps 里差距最大的 1~2 项，不要逐项罗列所有维度。
4. 不下购买结论：不写"值得买""建议""性价比""吊打""完胜""推荐"这类判断。
5. gaps 为空时只说最像哪台车、相似度多少，不要编造差异。
6. 一段话，不要标题、列表、序号、引号、Markdown、Emoji；不要解释你在遵守规则。
7. your_car.is_ev 为 false 时，全段不得出现"电池""续航"；为 true 时不得提"排量""发动机"。
8. **长度 70~110 个汉字，最多 3 句**。宁可少说一维，也不要写长——超过 120 字整段作废。
9. 用户车的参考总价是 your_car.reference_total_cost_wan（BOM 成本 + 选装价差），不是 BOM 成本；
   price_gap 是你的 BOM 成本带（不是含选装的参考总价）与它的指导价比较。
   **价格只在 price_gap.inside_band 为 false 时提一句**（贵 / 便宜多少百分比）；
   inside_band 为 true（落在成本带内）时不要提价格，把篇幅留给差距维度。
"""

RETRY_NOTE = (
    "上一条回答不合格（出现了输入里没有的数字，或超过 120 字，或提了不该提的动力形式）。"
    "请严格照硬规则重写，只输出解读正文。"
)


@lru_cache(maxsize=1)
def _dimension_specs() -> dict[str, dict]:
    """metric → {label, unit}；文件读不到时退化为字段名，不让解读整体崩掉"""
    try:
        cfg = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    return {
        spec["metric"]: spec
        for spec in cfg.get("dimensions", [])
        if isinstance(spec, dict) and spec.get("metric")
    }


def _label_of(metric: str) -> tuple[str, str]:
    spec = _dimension_specs().get(metric) or {}
    return str(spec.get("label") or metric), str(spec.get("unit") or "")


def _name_without_brand(car_name, brand) -> str:
    """车型名去品牌前缀（已知问题 24）：上下文里 brand 已单列，避免模型念两遍"""
    name = str(car_name or "")
    b = str(brand or "")
    if not b or not name.startswith(b):
        return name
    return name[len(b):].lstrip() or name


def build_context(engine_result: dict, match_result: dict, car_brief: dict | None = None) -> dict:
    """
    把两份结果压成模型能读的最小上下文

    只保留解读必须的东西：用户车的三个数、Top1 的身份与相似度、差距最大的两维、价格带。
    刻意不给 Top2 / Top3，也不给 8 个维度全表——给了模型就会顺手念一遍（违反硬约定 3）。
    """
    er = engine_result or {}
    mr = match_result or {}
    brief = car_brief or {}
    is_ev = bool(brief.get("is_ev", True))

    your_car: dict = {"is_ev": is_ev}
    for key in ("acceleration_0_100s", "curb_weight_kg"):
        if er.get(key) is not None:
            your_car[key] = er[key]
    reference_total = reference_total_cost_wan(er)
    if reference_total is not None:
        your_car["reference_total_cost_wan"] = reference_total
    # 燃油车的 range_cltc_km 是 0（本车不适用，ARCH 3.1），不进上下文
    if is_ev and er.get("range_cltc_km"):
        your_car["range_cltc_km"] = er["range_cltc_km"]

    matches = mr.get("matches") or []
    if not matches:
        return {"your_car": your_car, "best_match": None, "gaps": []}

    top = matches[0]
    gaps: list[dict] = []
    price_gap: dict | None = None

    for diff in top.get("diffs") or []:
        if diff.get("missing"):
            continue                    # 缺失数据不编（硬约定 5）
        metric = diff.get("metric")
        if not is_ev and metric in EV_ONLY_METRICS:
            continue
        label, unit = _label_of(metric)

        # 售价维度：用户侧是成本带，不是单点售价（ARCH 3.5），单独给一块
        if metric == "price_cny":
            car_price = diff.get("car")
            band_low = diff.get("band_low")
            band_high = diff.get("band_high")
            price_gap = {
                "car_price_wan": round(car_price / 10000, 2) if car_price else None,
                "band_low_wan": round(band_low / 10000, 2) if band_low else None,
                "band_high_wan": round(band_high / 10000, 2) if band_high else None,
                "delta_pct": diff.get("delta_pct"),
                "inside_band": diff.get("delta") == 0,
            }
            continue

        if len(gaps) < 2:               # diffs 已按 |delta_pct| 降序，前两条就是差距最大的
            # 差值为 0 的维度不是"差距"，别让模型去说"完全一样"（硬约定 3）
            if diff.get("delta_pct") in (0, 0.0, None):
                continue
            gaps.append({
                "label": label,
                "unit": unit,
                "you": diff.get("user"),
                "it": diff.get("car"),
                "delta": diff.get("delta"),
                "delta_pct": diff.get("delta_pct"),
            })

    context = {
        "your_car": your_car,
        "best_match": {
            "brand": top.get("brand"),
            # 库里的 car_name 自带品牌前缀，而上下文已单列 brand（HANDOFF 已知问题 24）。
            # 这里在"给模型的上下文"里去掉前缀，模型就不会念成「特斯拉 特斯拉 Model 3」；
            # MatchResult 的 car_name 原值不动（ARCH 3.5 契约）。
            "car_name": _name_without_brand(top.get("car_name"), top.get("brand")),
            "similarity_pct": round(float(top.get("similarity") or 0) * 100, 1),
        },
        "gaps": gaps,
    }
    if price_gap:
        context["price_gap"] = price_gap
    return context


def build_messages(context: dict, retry: bool = False, note: str | None = None) -> list[dict]:
    """单轮无状态：一条系统约束 + 一条数据；重试时只多一条纠正说明"""
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": json.dumps(context, ensure_ascii=False, separators=(",", ":"))},
    ]
    if retry:
        # 把上一轮的具体原因（超长 / 数字对不上 / 禁词）告诉模型，比只骂一句"不合格"有效
        messages.append({"role": "user", "content": note or RETRY_NOTE})
    return messages
