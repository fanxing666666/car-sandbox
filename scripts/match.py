"""
car-sandbox 车型匹配引擎 match.py

职责（ARCH 3.5 MatchResult）：
    用户的 EngineResult + CarInput  →  在 data/cars_library.csv 里找 Top3 真实车
    →  输出结构化 MatchResult JSON（similarity + diffs），**不产出任何文案**。
    文案由板块 6 的模板 / LLM 基于本 JSON 拼装，保证"LLM 管语言，代码管数字"。

算法：8 维加权欧氏距离
    d² = Σ wᵢ · zᵢ²          zᵢ = |用户值 − 真实车值| / (norm_hi − norm_lo)，截断到 [0,1]
    similarity = 1 − √d²    ∈ [0,1]，越大越像

匹配范围（v2，ARCH 3.5.1）：
    主推荐只在"同能源类型"的候选里排（严格同类型 → 同大类 → 全库 逐级降级），
    再单独看"跨能源类型里最像的那台"：按可比维度子集算差异，超过同类型第 1 名
    cross_min_similarity_gap 才输出 cross_energy_match（否则为 null）。

口径来源与硬约定（见 HANDOFF 板块 3 交接卡 + docs/ARCH.md 3.5）：
1. 权重、归一化区间、售价降权系数、价带倍率全部来自 data/match_weights.yaml，不写死在代码里。
2. 归一化用**固定基准区间**，不用库内 min/max：库从 15 扩到 100 款时同一台车的相似度不会整体漂移。
3. 售价维度权重 × 0.5（其他维度的一半），因为真实车售价含品牌溢价、用户车只有成本带。
   用户车没有单点售价，只有价带 [成本, 成本 × 1.55]：
   真实车售价落在带内 → 价格差 0；落在带外 → 取到最近边界的距离。
4. 非纯电车型（is_ev=false 或 battery_kwh=0）的 battery_kwh / range_cltc_km 不参与计算，
   等同 missing（不按 0 算，否则燃油车必然匹配到最便宜的油车）。
5. 真实车字段为 null（数据缺失）→ 该维度对该候选车不参与计算，权重按剩余维度重新归一化。

只读数据，不改 simulate.py / cars.csv / cars_library.csv。

运行：
    python scripts/match.py                    # 自检：5 组固定输入 Top3 + 可复现性断言
    python scripts/match.py --input in.json     # 只输出 MatchResult JSON
        in.json 结构：{"car_input": {...}, "engine_result": {...可选}, "top_n": 3可选}
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import sys
from pathlib import Path

try:
    import yaml
except ImportError:  # pragma: no cover
    raise SystemExit("❌ 缺少依赖 pyyaml，请先 `pip install pyyaml`")

# 脚本在 scripts/ 下，把自己的目录加进路径才能 import simulate（与 evaluate.py 一致）
SCRIPTS_DIR = Path(__file__).parent
sys.path.insert(0, str(SCRIPTS_DIR))
from simulate import simulate  # noqa: E402

DATA_DIR = SCRIPTS_DIR.parent / "data"
WEIGHTS_PATH = DATA_DIR / "match_weights.yaml"
LIBRARY_PATH = DATA_DIR / "cars_library.csv"

# 8 个匹配维度（ARCH 3.5）：顺序必须与 match_weights.yaml 的 dimensions 一致
REQUIRED_METRICS = (
    "length_mm", "wheelbase_mm", "height_mm", "power_kw",
    "battery_kwh", "range_cltc_km", "price_cny", "seats",
)

# 库里需要转成数字的列（其余是身份 / 溯源字符串）
NUMERIC_COLUMNS = (
    "length_mm", "width_mm", "height_mm", "wheelbase_mm", "power_kw",
    "battery_kwh", "range_cltc_km", "seats", "price_cny",
)

# CarInput 缺省值（ARCH 3.2 定义的默认滑杆位置）：key 缺失时按契约默认值参与匹配
CAR_INPUT_DEFAULTS = {
    "length_mm": 4700.0,
    "width_mm": 1850.0,
    "height_mm": 1440.0,
    "wheelbase_mm": 2875.0,
    "battery_kwh": 75.0,
    "motor_power_kw": 200.0,
    "cd": 0.22,
    "is_ev": True,
}

# 配置项 → 匹配维度的映射（ARCH 3.2 / 3.3 约定）
SEAT_LAYOUT_MAP = {"s4": 4, "s5": 5, "s6": 6, "s7": 7}   # config.seat_layout → 座位数
EV_ENERGY_TYPES = {"bev", "erev", "phev"}               # 按电驱起步近似为纯电
ICE_ENERGY_TYPES = {"ice", "hev"}                        # 按燃油处理

# 能源类型的全部取值（ARCH 3.2 CarInput.config.energy_type 的枚举）
ENERGY_TYPES = ("bev", "phev", "erev", "hev", "ice")
# 匹配范围的降级链（ARCH 3.5.1）：严格同类型 → 同大类 → 全库
DEGRADE_ORDER = ("same_type", "same_group", "all")


# ============================================================
# 一、配置与数据读取
# ============================================================

def load_weights(path: Path | str | None = None) -> dict:
    """
    读取 match_weights.yaml 并做结构校验

    校验是为了防止"改配置时漏一个维度"导致它静默不参与距离计算——
    这种错误不会报错，只会让匹配结果悄悄变差。
    """
    p = Path(path) if path else WEIGHTS_PATH
    with open(p, encoding="utf-8") as f:
        cfg = yaml.safe_load(f)
    if not isinstance(cfg, dict):
        raise ValueError("match_weights.yaml 顶层必须是 mapping")

    match_cfg = cfg.get("match") or {}
    for key in ("top_n", "price_dim_weight_factor", "price_band_high_factor",
                "within_tolerance_pct"):
        if key not in match_cfg:
            raise ValueError(f"match_weights.yaml 缺少 match.{key}")

    profile = cfg.get("profile") or {}
    total = sum(float(v) for v in profile.values())
    if abs(total - 1.0) > 1e-6:
        raise ValueError(f"profile 三档权重之和必须为 1，当前 {total}")

    specs = cfg.get("dimensions") or []
    metrics = [s.get("metric") for s in specs]
    missing = [m for m in REQUIRED_METRICS if m not in metrics]
    if missing:
        raise ValueError(f"dimensions 缺少维度：{missing}")
    if len(metrics) != len(REQUIRED_METRICS):
        raise ValueError(f"dimensions 必须是 8 个维度，当前 {len(metrics)} 个：{metrics}")
    if tuple(metrics) != REQUIRED_METRICS:
        raise ValueError(f"dimensions 顺序必须与 ARCH 3.5 的 dimension_order 一致：{REQUIRED_METRICS}")

    for s in specs:
        if s.get("group") not in profile:
            raise ValueError(f"维度 {s.get('metric')} 的 group={s.get('group')} 不在 profile 里")
        lo, hi = s.get("norm", [None, None])
        if lo is None or hi is None or hi <= lo:
            raise ValueError(f"维度 {s.get('metric')} 的 norm 区间非法：{s.get('norm')}")
        if float(s.get("weight", 0)) <= 0:
            raise ValueError(f"维度 {s.get('metric')} 的 weight 必须为正")

    # ---- 匹配范围（energy 段）：分层要覆盖全部能源类型，且不许重叠 ----
    energy_cfg = cfg.get("energy") or {}
    groups = energy_cfg.get("groups") or {}
    if len(groups) < 2:
        raise ValueError("match_weights.yaml 的 energy.groups 至少要两个大类")
    listed: list[str] = []
    for g, types in groups.items():
        if not isinstance(types, list) or not types:
            raise ValueError(f"energy.groups.{g} 必须是非空列表")
        listed.extend(types)
    if sorted(listed) != sorted(ENERGY_TYPES):
        raise ValueError(f"energy.groups 必须不重不漏地覆盖 {list(ENERGY_TYPES)}，当前 {listed}")
    if float(energy_cfg.get("min_candidates", 0)) < 1:
        raise ValueError("energy.min_candidates 必须 ≥ 1")
    if float(energy_cfg.get("cross_min_similarity_gap", -1)) < 0:
        raise ValueError("energy.cross_min_similarity_gap 必须 ≥ 0")
    if tuple(energy_cfg.get("degrade_order") or ()) != DEGRADE_ORDER:
        raise ValueError(f"energy.degrade_order 必须是 {list(DEGRADE_ORDER)}")
    return cfg


def compute_dim_weights(cfg: dict) -> dict[str, float]:
    """
    把"档位权重 × 档内相对权重"折算成每个维度的实际权重（不含缺失维度的再归一化）

    算法：
    1. 档内按 weight 比例分该档的权重；
    2. 售价维度再乘 price_dim_weight_factor（降权）；
    3. 最后统一除以总和，保证权重和为 1（ARCH 3.5：归一化后所有权重和仍为 1）。
    """
    specs = cfg["dimensions"]
    profile = cfg["profile"]
    price_factor = float(cfg["match"]["price_dim_weight_factor"])

    group_weight_sum: dict[str, float] = {}
    for s in specs:
        g = s["group"]
        group_weight_sum[g] = group_weight_sum.get(g, 0.0) + float(s["weight"])

    raw: dict[str, float] = {}
    for s in specs:
        m = s["metric"]
        w = float(profile[s["group"]]) * float(s["weight"]) / group_weight_sum[s["group"]]
        if s.get("price_dim"):
            w *= price_factor      # 售价降权：降权后总和 < 1，下面统一归一化
        raw[m] = w

    total = sum(raw.values())
    return {m: w / total for m, w in raw.items()}


def _to_number(text: str | None) -> float | None:
    """CSV 单元格 → 数字；空单元格 = null（ARCH 3.7.2：不写 0 / N/A / -）"""
    if text is None:
        return None
    s = str(text).strip()
    if not s:
        return None
    return float(s)


def load_library(path: Path | str | None = None) -> list[dict]:
    """
    读取匹配库 data/cars_library.csv，数字列转 float，空单元格转 None

    注意：只有匹配库参与匹配。data/cars.csv 是标定集（6 款、冻结），不在这里读。
    """
    p = Path(path) if path else LIBRARY_PATH
    cars: list[dict] = []
    with open(p, encoding="utf-8") as f:
        for row in csv.DictReader(f):
            car: dict = {
                "id": row["id"].strip(),
                "name": row["name"].strip(),
                "brand": row["brand"].strip(),
                "year": row["year"].strip(),
                "energy_type": (row.get("energy_type") or "").strip(),
                "source_url": (row.get("source_url") or "").strip(),
            }
            for col in NUMERIC_COLUMNS:
                car[col] = _to_number(row.get(col))
            cars.append(car)
    if len(cars) < 3:
        raise ValueError(f"匹配库不足 3 款车（当前 {len(cars)}），无法输出 Top3")
    return cars


# ============================================================
# 二、用户车 → 匹配向量
# ============================================================

def _resolve_is_ev(car_input: dict) -> bool:
    """
    判断用户车是否按纯电处理（ARCH 3.2 约定）

    优先级：显式 is_ev > config.energy_type 映射 > CarInput 默认 true
    """
    if "is_ev" in car_input and car_input["is_ev"] is not None:
        return bool(car_input["is_ev"])
    config = car_input.get("config") or {}
    etype = str(config.get("energy_type", "")).strip()
    if etype in EV_ENERGY_TYPES:
        return True
    if etype in ICE_ENERGY_TYPES:
        return False
    return bool(CAR_INPUT_DEFAULTS["is_ev"])


def _type_to_group(energy_cfg: dict) -> dict[str, str]:
    """能源类型 → 大类映射（来自 match_weights.yaml 的 energy.groups）"""
    return {t: g for g, types in (energy_cfg.get("groups") or {}).items() for t in types}


def resolve_energy_type(car_input: dict) -> str:
    """
    用户车的能源类型（ARCH 3.5.1）

    优先级：CarInput.energy_type > config.energy_type > is_ev 映射（true → bev / false → ice）。
    未知取值一律静默回落，不抛错——匹配是展示层功能，不该因为一个拼错的枚举整块挂掉。
    """
    explicit = str(car_input.get("energy_type") or "").strip()
    if explicit in ENERGY_TYPES:
        return explicit
    cfg_type = str((car_input.get("config") or {}).get("energy_type") or "").strip()
    if cfg_type in ENERGY_TYPES:
        return cfg_type
    return "bev" if _resolve_is_ev(car_input) else "ice"


def _candidate_levels(energy_type: str, cars: list[dict], energy_cfg: dict) -> dict:
    """
    三级候选集（key 与 DEGRADE_ORDER 一致）

    same_type  ：能源类型完全相同（库里没有该类型 → 空集，自动降级）
    same_group ：同能源大类（bev/phev/erev 或 ice/hev）
    all        ：全库
    """
    group = _type_to_group(energy_cfg).get(energy_type, "")
    group_types = set((energy_cfg.get("groups") or {}).get(group) or [])
    return {
        "same_type": [c for c in cars if c.get("energy_type") == energy_type],
        "same_group": [c for c in cars if c.get("energy_type") in group_types],
        "all": list(cars),
    }


def _pick_scope(levels: dict, min_candidates: int) -> tuple[str, list[dict]]:
    """按降级链取第一级"候选数 ≥ min_candidates"的范围；全都不满足时退回全库"""
    for level in DEGRADE_ORDER:
        if len(levels[level]) >= min_candidates:
            return level, levels[level]
    return "all", levels["all"]


def _resolve_seats(car_input: dict, engine_result: dict) -> float:
    """
    用户车座位数（ARCH 3.3 seats 字段 = 由 config.seat_layout 映射，默认 5）

    优先级：EngineResult.seats > config.seat_layout > 5
    """
    seats = engine_result.get("seats")
    if seats is not None:
        return float(seats)
    layout = str((car_input.get("config") or {}).get("seat_layout", "")).strip()
    if layout in SEAT_LAYOUT_MAP:
        return float(SEAT_LAYOUT_MAP[layout])
    return 5.0


def _resolve_power_kw(car_input: dict) -> float:
    """
    用户车实际功率 = 滑杆功率 + 配置功率增量

    配置增量相对默认配置算（config_engine 口径），全默认时增量为 0，
    所以不传 config 与传 {} 得到同一结果。这里只读 config_engine，不改它。
    """
    power = float(car_input.get("motor_power_kw", CAR_INPUT_DEFAULTS["motor_power_kw"]))
    if car_input.get("config") is not None:
        from config_engine import config_effects
        cfg = config_effects(car_input["config"])
        if cfg["errors"]:
            raise ValueError("配置非法：" + "；".join(cfg["errors"]))
        power += float(cfg["power_delta"])
    return power


def _run_engine(car_input: dict) -> dict:
    """没给 EngineResult 时自己跑一遍引擎（只调用，不修改 simulate.py）"""
    return simulate(
        length_mm=int(car_input.get("length_mm", CAR_INPUT_DEFAULTS["length_mm"])),
        width_mm=int(car_input.get("width_mm", CAR_INPUT_DEFAULTS["width_mm"])),
        height_mm=int(car_input.get("height_mm", CAR_INPUT_DEFAULTS["height_mm"])),
        battery_kwh=float(car_input.get("battery_kwh", CAR_INPUT_DEFAULTS["battery_kwh"])),
        motor_power_kw=float(car_input.get("motor_power_kw",
                                            CAR_INPUT_DEFAULTS["motor_power_kw"])),
        cd=float(car_input.get("cd", CAR_INPUT_DEFAULTS["cd"])),
        is_ev=_resolve_is_ev(car_input),
        # 排量只对燃油 / HEV 生效（ARCH 3.2）：漏传会让 CLI 算出的整备质量与成本
        # 和前端同输入的结果不一致（HANDOFF 已知问题 18）
        engine_displacement_l=float(car_input.get("engine_displacement_l", 0.0)),
        config=car_input.get("config"),
    )


def build_user_vector(car_input: dict, engine_result: dict) -> dict:
    """
    用户车 → 8 维向量

    values[m] 为 None 表示该维度对这台用户车不适用（例如燃油车的电池 / 续航）。
    售价维度恒为 None：用户车没有单点售价，改用价带（见 _price_band）。
    """
    is_ev = _resolve_is_ev(car_input)
    battery = float(car_input.get("battery_kwh", CAR_INPUT_DEFAULTS["battery_kwh"]))

    values: dict[str, float | None] = {
        "length_mm": float(car_input.get("length_mm", CAR_INPUT_DEFAULTS["length_mm"])),
        "wheelbase_mm": float(car_input.get("wheelbase_mm",
                                            CAR_INPUT_DEFAULTS["wheelbase_mm"])),
        "height_mm": float(car_input.get("height_mm", CAR_INPUT_DEFAULTS["height_mm"])),
        "power_kw": _resolve_power_kw(car_input),
        "battery_kwh": battery,
        "range_cltc_km": float(engine_result["range_cltc_km"]),
        "price_cny": None,      # 用户车没有单点售价，用价带表达（见下）
        "seats": _resolve_seats(car_input, engine_result),
    }

    # 非纯电：电池 / 续航两维直接不参与（等同 missing），不按 0 算
    if not is_ev or battery <= 0:
        values["battery_kwh"] = None
        values["range_cltc_km"] = None

    return values


def _price_band(engine_result: dict, cfg: dict) -> dict:
    """
    用户车价格带：band = [制造成本, 成本 × price_band_high_factor]

    引擎不推导售价（品牌溢价不可建模），所以用一个区间表达不确定性：
    真实车售价落进区间就算"价格对得上"，落在区间外才计距离。
    """
    cost = float(engine_result["manufacturing_cost_cny"])
    factor = float(cfg["match"]["price_band_high_factor"])
    return {"low": cost, "high": cost * factor}


# ============================================================
# 三、距离与结构
# ============================================================

def _norm_span(spec: dict) -> float:
    """固定归一化区间宽度（配置里的 hi − lo），是所有 z 值的分母"""
    lo, hi = spec["norm"]
    return float(hi) - float(lo)


def _band_excess(band: dict, car_price: float) -> float:
    """
    售价差（带外距离，元；带内为 0）

    符号沿用 delta = user − car 的口径：
      真实车比用户带更贵 → 负值（用户车更便宜）
      真实车比用户带更便宜 → 正值
    """
    if car_price < band["low"]:
        return band["low"] - car_price
    if car_price > band["high"]:
        return band["high"] - car_price
    return 0.0


def _z_value(metric: str, user_val: float, car_val: float,
             spec: dict, band: dict) -> float:
    """单维度归一化差值 z ∈ [0,1]（截断：超出基准区间一律按 1 计）"""
    span = _norm_span(spec)
    if spec.get("price_dim"):
        diff = abs(_band_excess(band, car_val))
    else:
        diff = abs(user_val - car_val)
    return min(diff / span, 1.0)


def _out_number(x: float | None) -> float | int | None:
    """输出用的数字：整数就输出整数（718 而不是 718.0），其余保留 2 位"""
    if x is None:
        return None
    f = float(x)
    if f.is_integer():
        return int(f)
    return round(f, 2)


def _build_diffs(user_vals: dict, car: dict, participating: list[str],
                 dim_weights: dict[str, float], participating_weight: float,
                 specs: list[dict], band: dict, tolerance_pct: float) -> list[dict]:
    """
    生成结构化差异数组（ARCH 3.5）

    每条 diff：维度、双方值、差值、差值百分比、单位、实际权重、是否缺失、是否达标
    - delta = user − car
    - 缺失 / 不适用 → delta、delta_pct、within_tolerance 全部为 null
    - 售价维度：user 为 null，另带 band_low / band_high；带内 delta = 0
    - weight 是"本候选车这次实际用的权重"（不参与的维度为 0）
    - 按 |delta_pct| 从大到小排，缺失项排最后
    """
    order_index = {m: i for i, m in enumerate(REQUIRED_METRICS)}
    diffs: list[dict] = []

    for spec in specs:
        m = spec["metric"]
        unit = spec["unit"]
        weight = round(dim_weights[m] / participating_weight, 4) if m in participating else 0.0

        # ---- 售价维度：用户侧是价带，不是单点 ----
        if spec.get("price_dim"):
            car_price = car.get(m)
            missing = car_price is None or m not in participating
            delta = delta_pct = within = None
            if not missing:
                excess = _band_excess(band, float(car_price))
                # 价格差统一取整到"元"，不输出 5801.15 这种小数
                delta = int(round(excess))
                delta_pct = round(excess / float(car_price) * 100, 1)
                within = excess == 0.0
            diffs.append({
                "metric": m,
                "user": None,
                "car": _out_number(car_price),
                "delta": delta,
                "delta_pct": delta_pct,
                "unit": unit,
                "weight": weight,
                "missing": missing,
                "within_tolerance": within,
                "band_low": _out_number(round(band["low"], 0)),
                "band_high": _out_number(round(band["high"], 0)),
            })
            continue

        # ---- 其余 7 维：单值对单值 ----
        user_val = user_vals.get(m)
        car_val = car.get(m)
        missing = user_val is None or car_val is None
        delta = delta_pct = within = None
        if not missing:
            delta = _out_number(float(user_val) - float(car_val))
            if float(car_val) != 0:
                pct = (float(user_val) - float(car_val)) / float(car_val) * 100
                delta_pct = round(pct, 1)
                within = abs(pct) <= tolerance_pct
        diffs.append({
            "metric": m,
            "user": _out_number(user_val),
            "car": _out_number(car_val),
            "delta": delta,
            "delta_pct": delta_pct,
            "unit": unit,
            "weight": weight,
            "missing": missing,
            "within_tolerance": within,
        })

    # 排序：有差值的按 |delta_pct| 降序，缺失/不适用项排最后，同值按契约维度顺序
    diffs.sort(key=lambda d: (
        0 if d["delta_pct"] is not None else 1,
        -abs(d["delta_pct"]) if d["delta_pct"] is not None else 0.0,
        order_index[d["metric"]],
    ))
    return diffs


def _score_candidates(cars: list[dict], user_vals: dict, specs: list[dict],
                      dim_weights: dict[str, float], band: dict) -> list[dict]:
    """
    逐个候选车算加权距离（ARCH 3.5）

    z 值一并留在结果里：跨能源卡要在"可比维度子集"上重算 similarity，
    必须复用同一批 z，不能另算一遍（否则两边口径会悄悄分叉）。
    """
    scored: list[dict] = []
    for car in cars:
        participating: list[str] = []
        z_values: dict[str, float] = {}
        for spec in specs:
            m = spec["metric"]
            c = car.get(m)
            # 售价维度：用户侧不是单点值而是价带，只要真实车有价格就参与
            if spec.get("price_dim"):
                if c is None:
                    continue
                participating.append(m)
                z_values[m] = _z_value(m, 0.0, float(c), spec, band)
                continue
            u = user_vals.get(m)
            # 任一为空 = 该维度对这台候选车不适用（缺失 / 用户车非纯电），不参与
            if u is None or c is None:
                continue
            participating.append(m)
            z_values[m] = _z_value(m, float(u), float(c), spec, band)

        participating_weight = sum(dim_weights[m] for m in participating)
        if participating_weight <= 0:
            continue
        # 按实际参与维度重新归一化权重（ARCH 3.5）
        d2 = sum(dim_weights[m] * z_values[m] ** 2 for m in participating) / participating_weight
        scored.append({
            "car": car,
            "distance": math.sqrt(d2),
            "participating": participating,
            "participating_weight": participating_weight,
            "z_values": z_values,
        })
    return scored


def _similarity_on(item: dict, metrics: list[str], dim_weights: dict[str, float]) -> float | None:
    """在指定维度子集上算 similarity（同一子集才可比，ARCH 3.5.1）"""
    total = sum(dim_weights[m] for m in metrics)
    if total <= 0:
        return None
    d2 = sum(dim_weights[m] * item["z_values"][m] ** 2 for m in metrics) / total
    return min(max(1.0 - math.sqrt(d2), 0.0), 1.0)


def _cross_energy_match(scored: list[dict], top_item: dict, user_energy_type: str,
                        dim_weights: dict[str, float], min_gap: float,
                        user_vals: dict, specs: list[dict], band: dict,
                        tolerance_pct: float) -> dict | None:
    """
    跨能源类型里最值得单独推荐的一台（ARCH 3.5.1）

    口径：在"能源类型 ≠ 用户车"的候选里逐台取"用户与它都有值"的可比维度子集，
    在**同一子集**上分别算它和同类型第 1 名的 similarity（子集不同就不可比），
    差值 ≥ min_gap 才算值得推荐；取差值最大的一台，同差值按 car_id 兜底。
    """
    candidates: list[dict] = []
    for item in scored:
        car = item["car"]
        if car.get("energy_type") == user_energy_type:
            continue
        # 可比子集 = 这台车参与了的维度 ∩ 同类型第 1 名参与了的维度
        common = [m for m in item["participating"] if m in top_item["z_values"]]
        if not common:
            continue
        sim_car = _similarity_on(item, common, dim_weights)
        sim_top = _similarity_on(top_item, common, dim_weights)
        if sim_car is None or sim_top is None:
            continue
        gap = sim_car - sim_top
        if gap < min_gap:
            continue
        candidates.append({
            "car_id": car["id"],
            "car_name": car["name"],
            "brand": car["brand"],
            "energy_type": car.get("energy_type") or "",
            # 注意：similarity / baseline_similarity 是"可比维度子集"口径，
            # 与 matches[].similarity（全参与维度口径）不同源，不能直接对比
            "similarity": round(sim_car, 4),
            "baseline_similarity": round(sim_top, 4),
            "similarity_gap": round(gap, 4),
            "comparable_metrics": common,
            "diffs": _build_diffs(
                user_vals, car, item["participating"], dim_weights,
                item["participating_weight"], specs, band, tolerance_pct,
            ),
        })

    if not candidates:
        return None
    candidates.sort(key=lambda x: (-round(x["similarity_gap"], 10), x["car_id"]))
    return candidates[0]


def match(car_input: dict, engine_result: dict | None = None,
          library: list[dict] | None = None, weights: dict | None = None,
          top_n: int | None = None) -> dict:
    """
    主函数：用户车 → Top N 真实车 + 结构化差异（ARCH 3.5 / 3.5.1）

    纯函数：同样输入必得同样输出（排序带 car_id 兜底，无随机数、无时间戳）。
    """
    cfg = weights if weights is not None else load_weights()
    cars = library if library is not None else load_library()
    result = engine_result if engine_result is not None else _run_engine(car_input)

    specs = cfg["dimensions"]
    dim_weights = compute_dim_weights(cfg)
    tolerance_pct = float(cfg["match"]["within_tolerance_pct"])
    n = int(top_n if top_n is not None else cfg["match"]["top_n"])
    energy_cfg = cfg.get("energy") or {}

    user_vals = build_user_vector(car_input, result)
    band = _price_band(result, cfg)

    # ---- 1. 全库算距离（跨能源卡要全库，主推荐只取范围内的）----
    scored_all = _score_candidates(cars, user_vals, specs, dim_weights, band)

    # ---- 2. 匹配范围：同类型 → 同大类 → 全库（ARCH 3.5.1）----
    energy_type = resolve_energy_type(car_input)
    levels = _candidate_levels(energy_type, cars, energy_cfg)
    level, scope_cars = _pick_scope(levels, int(energy_cfg.get("min_candidates", 1)))
    scope_ids = {c["id"] for c in scope_cars}

    # 距离升序；同距离按 car_id 兜底，保证结果可复现
    sort_key = lambda x: (round(x["distance"], 10), x["car"]["id"])  # noqa: E731
    scored = sorted([it for it in scored_all if it["car"]["id"] in scope_ids], key=sort_key)
    top = scored[:n]

    # ---- 3. 组 MatchResult ----
    matches: list[dict] = []
    for rank, item in enumerate(top, start=1):
        car = item["car"]
        similarity = min(max(1.0 - item["distance"], 0.0), 1.0)
        matches.append({
            "rank": rank,
            "car_id": car["id"],
            "car_name": car["name"],
            "brand": car["brand"],
            "similarity": round(similarity, 4),
            "diffs": _build_diffs(
                user_vals, car, item["participating"], dim_weights,
                item["participating_weight"], specs, band, tolerance_pct,
            ),
        })

    # ---- 4. 跨能源类型的参考车（阈值不到就是 null，不占 matches 名额）----
    cross = None
    if top:
        cross = _cross_energy_match(
            scored_all, top[0], energy_type, dim_weights,
            float(energy_cfg.get("cross_min_similarity_gap", 0.03)),
            user_vals, specs, band, tolerance_pct,
        )

    # weights_used：三档权重在"售价降权 + 归一化"之后的实际占比（三者之和为 1）
    group_used = {g: 0.0 for g in cfg["profile"]}
    for spec in specs:
        group_used[spec["group"]] += dim_weights[spec["metric"]]
    weights_used = {g: round(v, 4) for g, v in group_used.items()}
    # 四舍五入的残差补到最大的一档，保证输出里三档之和严格为 1
    biggest = max(weights_used, key=lambda g: weights_used[g])
    weights_used[biggest] = round(weights_used[biggest] + 1.0 - sum(weights_used.values()), 4)

    return {
        "matches": matches,
        "weights_used": weights_used,
        "dimension_order": list(REQUIRED_METRICS),
        # 本次主推荐实际用的范围（ARCH 3.5.1）：前端用它说明"这 3 辆是从哪个池子里挑的"
        "match_scope": {
            "energy_type": energy_type,
            "group": _type_to_group(energy_cfg).get(energy_type, ""),
            "level": level,
            "candidates": len(scope_cars),
            "degraded": level != DEGRADE_ORDER[0],
        },
        # 跨能源类型的参考车：阈值不到就是 null（不占 matches 名额）
        "cross_energy_match": cross,
    }


# ============================================================
# 四、自检 / 命令行
# ============================================================

# 6 组固定输入：覆盖纯电/燃油/混动降级、紧凑/中型/中大型、经济/性能，用来做可复现性回归
DEMO_INPUTS: list[tuple[str, dict]] = [
    ("紧凑纯电 A 级", {
        "length_mm": 4600, "width_mm": 1800, "height_mm": 1450,
        "wheelbase_mm": 2750, "battery_kwh": 60, "motor_power_kw": 150,
        "cd": 0.24, "is_ev": True,
    }),
    ("中型纯电轿车（对标 Model 3）", {
        "length_mm": 4720, "width_mm": 1848, "height_mm": 1442,
        "wheelbase_mm": 2875, "battery_kwh": 78.4, "motor_power_kw": 225,
        "cd": 0.22, "is_ev": True,
    }),
    ("中型燃油轿车", {
        "length_mm": 4866, "width_mm": 1832, "height_mm": 1479,
        "wheelbase_mm": 2871, "battery_kwh": 0, "motor_power_kw": 162,
        "cd": 0.27, "is_ev": False,
    }),
    ("中大型燃油轿车", {
        "length_mm": 5000, "width_mm": 1850, "height_mm": 1470,
        "wheelbase_mm": 2900, "battery_kwh": 0, "motor_power_kw": 180,
        "cd": 0.28, "is_ev": False,
    }),
    ("高性能纯电", {
        "length_mm": 4900, "width_mm": 1900, "height_mm": 1450,
        "wheelbase_mm": 2950, "battery_kwh": 100, "motor_power_kw": 400,
        "cd": 0.21, "is_ev": True,
    }),
    # HEV 用例：2026-12-23 起库内已有 11 台 hev，走 same_type、不再降级；
    # 保留此用例做降级链回归（ARCH 3.5.1：same_type 空集时退到同大类）
    ("油电混动 HEV（走降级链）", {
        "length_mm": 4700, "width_mm": 1820, "height_mm": 1470,
        "wheelbase_mm": 2780, "battery_kwh": 0, "motor_power_kw": 150,
        "cd": 0.26, "is_ev": False, "energy_type": "hev",
    }),
]


def _dump(obj: dict) -> str:
    """稳定序列化：用于"两次结果完全一致"的比对与输出"""
    return json.dumps(obj, ensure_ascii=False, indent=2)


def main() -> None:
    parser = argparse.ArgumentParser(description="car-sandbox 车型匹配引擎")
    parser.add_argument("--input", help="输入 JSON 文件：{car_input, engine_result?, top_n?}")
    args = parser.parse_args()

    cfg = load_weights()
    cars = load_library()

    # ---- 单次调用模式：只吐 MatchResult JSON，方便后端 / 前端直接接 ----
    if args.input:
        raw = json.loads(Path(args.input).read_text(encoding="utf-8"))
        if "car_input" not in raw:
            raise SystemExit("❌ 输入文件必须包含 car_input")
        out = match(raw["car_input"], raw.get("engine_result"), cars, cfg, raw.get("top_n"))
        print(_dump(out))
        return

    # ---- 自检模式 ----
    print("=" * 78)
    print(f"车型匹配自检：库内 {len(cars)} 款车，Top {cfg['match']['top_n']}")
    print("=" * 78)

    dim_weights = compute_dim_weights(cfg)
    print("\n各维度实际权重（已含售价降权，合计 1.0000）：")
    for spec in cfg["dimensions"]:
        m = spec["metric"]
        tag = "（售价，×%.1f）" % cfg["match"]["price_dim_weight_factor"] if spec.get("price_dim") else ""
        print(f"  {m:<18}{spec['group']:<12}{dim_weights[m]:.4f}  {tag}")

    for label, car_input in DEMO_INPUTS:
        engine = _run_engine(car_input)
        out1 = match(car_input, engine, cars, cfg)
        out2 = match(car_input, engine, cars, cfg)
        # 验收：同一输入两次运行结果必须完全一致
        assert _dump(out1) == _dump(out2), f"[{label}] 两次结果不一致，匹配不可复现"

        band = _price_band(engine, cfg)
        scope = out1["match_scope"]
        print("\n" + "-" * 78)
        print(f"输入：{label}")
        print(f"  引擎成本 {engine['manufacturing_cost_cny']:.0f} 元 → "
              f"售价带 {band['low']:.0f} ~ {band['high']:.0f} 元；"
              f"CLTC 续航 {engine['range_cltc_km']:.0f} km")
        print(f"  匹配范围 {scope['level']}（能源 {scope['energy_type']} / 大类 {scope['group']}，"
              f"候选 {scope['candidates']} 款{'，已降级' if scope['degraded'] else ''}）")
        print(f"  {'名次':<4}{'车型':<44}{'相似度':>8}  {'最大差异':<28}")
        for mt in out1["matches"]:
            top_diff = next((d for d in mt["diffs"] if d["delta_pct"] is not None), None)
            desc = "—"
            if top_diff:
                desc = (f"{top_diff['metric']} {top_diff['delta']:+g} "
                        f"({top_diff['delta_pct']:+.1f}%)")
            print(f"  {mt['rank']:<4}{mt['car_name'][:42]:<44}{mt['similarity']:>8.4f}  {desc}")

        cross = out1["cross_energy_match"]
        if cross:
            print(f"  跨能源参考（{cross['energy_type']}，可比 {len(cross['comparable_metrics'])} 维）："
                  f"{cross['car_name'][:38]}  差 {cross['similarity_gap']:+.4f}")
        else:
            print("  跨能源参考：无（差值未达阈值或全是同类型车）")

    # ---- 展示一条完整 MatchResult，确认差异是结构化字段而不是文案 ----
    first_input = DEMO_INPUTS[1][1]
    sample = match(first_input, _run_engine(first_input), cars, cfg)
    print("\n" + "=" * 78)
    print("MatchResult 样例（中型纯电轿车 → 第 1 名，完整 JSON）")
    print("=" * 78)
    print(_dump({"matches": sample["matches"][:1],
                 "weights_used": sample["weights_used"],
                 "dimension_order": sample["dimension_order"],
                 "match_scope": sample["match_scope"],
                 "cross_energy_match": sample["cross_energy_match"]}))

    print("\n" + "=" * 78)
    print(f"✅ 自检通过：{len(DEMO_INPUTS)} 组固定输入两次运行结果完全一致（可复现）")
    print("=" * 78)


if __name__ == "__main__":
    main()
