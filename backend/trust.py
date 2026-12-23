"""服务端可信计算：AI 上下文只能来自服务端自己重算的引擎/匹配结果。

浏览器提交的是造车参数 car_input；不能提交 engine_result / match_result 充当事实。
这里只读并调用已冻结的 scripts/simulate.py、scripts/match.py 和 data/，不改公式。
"""
from __future__ import annotations

from functools import lru_cache
import math

# 与前端的滑块/结构范围一致，略留边界余量；非法或异常数值直接拒绝，不进入模型。
_NUMBER_BOUNDS = {
    "length_mm": (3500.0, 6000.0),
    "width_mm": (1500.0, 2200.0),
    "height_mm": (1200.0, 2000.0),
    "wheelbase_mm": (2000.0, 3500.0),
    "battery_kwh": (0.0, 150.0),
    "motor_power_kw": (0.0, 1200.0),
    "cd": (0.15, 0.60),
    "engine_displacement_l": (0.0, 8.0),
}
_BOOL_FIELDS = {"is_ev"}
_ALLOWED = set(_NUMBER_BOUNDS) | _BOOL_FIELDS | {"config"}


def validate_car_input(value) -> dict:
    """严格校验请求体中的 car_input，返回只含预期键的新字典。"""
    if not isinstance(value, dict):
        raise ValueError("car_input 必须是对象")
    extra = set(value) - _ALLOWED
    if extra:
        raise ValueError("car_input 含未知字段：" + "、".join(sorted(extra)))
    missing = _ALLOWED - set(value)
    if missing:
        raise ValueError("car_input 缺少字段：" + "、".join(sorted(missing)))
    clean: dict = {}
    for key, (low, high) in _NUMBER_BOUNDS.items():
        raw = value[key]
        if isinstance(raw, bool) or not isinstance(raw, (int, float)):
            raise ValueError(f"{key} 必须是数字")
        number = float(raw)
        if not math.isfinite(number) or not (low <= number <= high):
            raise ValueError(f"{key} 超出范围 {low}–{high}")
        clean[key] = number
    if type(value["is_ev"]) is not bool:
        raise ValueError("is_ev 必须是布尔值")
    clean["is_ev"] = value["is_ev"]
    config = value["config"]
    if not isinstance(config, dict) or len(config) > 64:
        raise ValueError("config 必须是不超过 64 项的映射")
    clean_config: dict[str, str] = {}
    for key, option in config.items():
        if not isinstance(key, str) or len(key) > 64 or not isinstance(option, str) or len(option) > 128:
            raise ValueError("config 的键和值必须是短字符串")
        clean_config[key] = option
    clean["config"] = clean_config
    return clean


@lru_cache(maxsize=1)
def _reference_data():
    from scripts.match import load_library, load_weights
    return load_library(), load_weights()


def compute_trusted(car_input) -> tuple[dict, dict, dict]:
    """只用清洗后的 car_input 重算，返回 (EngineResult, MatchResult, car_brief)。"""
    from scripts.config_engine import config_effects
    from scripts.match import match, resolve_energy_type
    from scripts.simulate import simulate

    clean = validate_car_input(car_input)
    config = clean["config"]
    effects = config_effects(config)
    if effects["errors"]:
        raise ValueError("配置非法：" + "；".join(effects["errors"]))
    engine = simulate(
        length_mm=int(clean["length_mm"]),
        width_mm=int(clean["width_mm"]),
        height_mm=int(clean["height_mm"]),
        battery_kwh=clean["battery_kwh"],
        motor_power_kw=clean["motor_power_kw"],
        cd=clean["cd"],
        is_ev=clean["is_ev"],
        engine_displacement_l=clean["engine_displacement_l"],
        config=config,
    )
    library, weights = _reference_data()
    matched = match(clean, engine, library, weights)
    brief = {"is_ev": clean["is_ev"], "energy_type": resolve_energy_type(clean)}
    return engine, matched, brief
