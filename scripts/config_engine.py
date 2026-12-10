"""
car-sandbox 配置效果聚合器 config_engine.py

职责：把用户在 data/options.yaml 里的选择（如 {"motor_layout": "dual_awd"}）
      聚合成一组效果增量，交给 simulate.py 参与物理计算。

设计原则（重要，改之前先读）：
1. 本模块只做"数据搬运 + 累加"，不做任何物理计算，物理公式全部留在 simulate.py。
2. 所有增量都相对"全默认配置"计算。理由：
   - simulate.py 的物理常数是用 6 款真实车标定出来的，对应的是"出厂状态"的车；
   - 若把 effects 当绝对值直接叠加，默认配置会给每辆车凭空加 300+ kg，
     已标定的精度（14/18 项 ≤15%）会被污染；
   - 相对默认后，全默认配置 = 零增量 = 与标定基线完全一致，
     evaluate.py / calibrate.py 的结果不受影响。
3. 选择可以不完整：没给到的配置项自动用默认值补齐。
4. 校验失败（requires / conflicts）直接报错，不静默修正。

9 个 effect key 的处理口径：
- weight_delta    kg      相对默认累加 → 叠加到整备质量
- power_delta     kW      相对默认累加 → 叠加到功率
- cd_delta        —       相对默认累加 → 叠加到风阻系数（simulate 里限幅）
- range_multiplier—       相对默认取比值（连乘）
- price_per_kwh   元/kWh  相对默认取差值 → 叠加到引擎电池基价
- price_delta     元      相对默认累加 → 单独输出"配置价差"，不计入 BOM 成本
                          （它是选装价格，不是制造成本增量）
- config_score    分      绝对累加 → 配置丰富度，仅展示
- pack_density    Wh/kg   取选中项 → 仅展示（不参与质量，避免与已标定的 mass_b 重复计算）
- cold_penalty    —       连乘成低温折损系数 → 仅展示（当前引擎没有温度输入）

运行：python scripts/config_engine.py   # 自检：默认配置零增量 + 校验示例
"""

from __future__ import annotations

from pathlib import Path

try:
    import yaml
except ImportError:  # pragma: no cover
    raise SystemExit("❌ 缺少依赖 pyyaml，请先 `pip install pyyaml`")

# data/options.yaml：脚本在 scripts/ 下，所以往上一级找
OPTIONS_PATH = Path(__file__).parent.parent / "data" / "options.yaml"

# 需要"相对默认做减法"的绝对值型 effect
_DELTA_KEYS = ("weight_delta", "power_delta", "cd_delta", "price_delta", "price_per_kwh")


def load_options(path: Path | str | None = None) -> list[dict]:
    """读取 options.yaml，返回配置项列表"""
    p = Path(path) if path else OPTIONS_PATH
    with open(p, "r", encoding="utf-8") as f:
        items = yaml.safe_load(f)
    if not isinstance(items, list):
        raise ValueError("options.yaml 顶层结构必须是 list")
    return items


def index_items(items: list[dict]) -> tuple[dict, dict]:
    """建索引：item_id -> 配置项；item_id -> {choice_id: 选项}"""
    by_item = {it["id"]: it for it in items}
    by_choice = {it["id"]: {c["id"]: c for c in it.get("choices", [])} for it in items}
    return by_item, by_choice


def default_selection(items: list[dict]) -> dict[str, str]:
    """全默认选择：{配置项 id: 默认选项 id}"""
    return {it["id"]: it["default"] for it in items}


def _sum_effects(selection: dict[str, str], by_choice: dict) -> dict:
    """
    对一个完整选择做原始累加（还没有和默认值做对比）

    返回的 range_multiplier / cold_factor 是连乘结果，其余是求和结果。
    """
    raw = {k: 0.0 for k in _DELTA_KEYS}
    raw["config_score"] = 0.0
    raw["range_multiplier"] = 1.0
    raw["cold_factor"] = 1.0          # 低温续航折损系数（1.0 = 不折损）
    raw["pack_density"] = None        # Wh/kg，取选中项

    for item_id, choice_id in selection.items():
        choice = by_choice.get(item_id, {}).get(choice_id)
        if choice is None:
            # 未知配置项/选项交给 check_selection 报错，这里跳过，避免 KeyError
            continue
        eff = choice.get("effects") or {}

        # 求和型
        for key in _DELTA_KEYS + ("config_score",):
            if key in eff:
                raw[key] += float(eff[key])

        # 连乘型
        if "range_multiplier" in eff:
            raw["range_multiplier"] *= float(eff["range_multiplier"])
        if "cold_penalty" in eff:
            # options.yaml 里写成 -0.18 表示"折损 18%"，转成 0.82 的系数
            raw["cold_factor"] *= 1.0 + float(eff["cold_penalty"])

        # 取选中项型
        if "pack_density" in eff:
            raw["pack_density"] = float(eff["pack_density"])

    return raw


def _token_active(token: str, selection: dict[str, str],
                  by_item: dict, by_choice: dict) -> bool:
    """
    判断 requires / conflicts 里的引用在当前选择中是否"被触发"。

    支持两种写法（options.yaml 里两种都出现了）：
    - "item_id"            该配置项偏离了默认值 → 触发
      （例：energy_type=bev 的 conflicts 写 "engine_form"，
        意思是一旦发动机形式不是默认的 none 就冲突）
    - "item_id_choice_id"  该配置项选中了指定选项 → 触发
      （例："motor_layout_dual_awd"，选项 id 本身可能含下划线，
        所以按"配置项 id + 下划线"做前缀匹配，不用简单 split）
    """
    # 写法 1：整项引用
    if token in by_item:
        return selection.get(token) != by_item[token].get("default")

    # 写法 2：配置项 + 选项
    for item_id, choices in by_choice.items():
        prefix = item_id + "_"
        if token.startswith(prefix):
            choice_id = token[len(prefix):]
            if choice_id in choices:
                return selection.get(item_id) == choice_id

    return False


def check_selection(selection: dict[str, str], items: list[dict],
                    only: set[str] | None = None) -> list[str]:
    """
    校验选择：未知项 / 未知选项 / requires 不满足 / conflicts 命中

    only：只对这些配置项做 requires / conflicts 检查（None = 全部）。
    为什么要这个参数：options.yaml 的"默认组合"本身并非逻辑自洽
    （例如 transmission 默认 at8，而 energy_type 默认是 bev，
      P2 的变速箱本来就不该出现在纯电车上）。
    默认值只是界面初始状态，不该被判为非法，所以只检查用户显式改动过的项。
    """
    by_item, by_choice = index_items(items)
    errors: list[str] = []

    # 1. 未知配置项 / 未知选项
    for item_id, choice_id in selection.items():
        if item_id not in by_item:
            errors.append(f"未知配置项: {item_id}")
        elif choice_id not in by_choice[item_id]:
            errors.append(f"配置项 {item_id} 没有选项 {choice_id}")

    # 2. requires / conflicts
    for item_id, choice_id in selection.items():
        if only is not None and item_id not in only:
            continue
        choice = by_choice.get(item_id, {}).get(choice_id)
        if choice is None:
            continue
        for req in choice.get("requires") or []:
            if not _token_active(req, selection, by_item, by_choice):
                errors.append(f"{item_id}={choice_id} 需要先选中 {req}")
        for con in choice.get("conflicts") or []:
            if _token_active(con, selection, by_item, by_choice):
                errors.append(f"{item_id}={choice_id} 与 {con} 冲突")

    return errors


def config_effects(selection: dict[str, str] | None = None,
                   items: list[dict] | None = None) -> dict:
    """
    把用户选择聚合为"相对默认配置"的效果增量。

    selection 只需写出想改的项，其余自动补默认值。
    返回 dict 的所有键都保证存在，可直接被 simulate.py 使用。
    """
    items = items if items is not None else load_options()
    by_item, by_choice = index_items(items)
    defaults = default_selection(items)

    # 补齐默认值；未知配置项不并入，避免污染求和
    raw_sel = selection or {}
    explicit = set(raw_sel.keys()) & set(by_item)
    full = dict(defaults)
    for item_id, choice_id in raw_sel.items():
        if item_id in by_item:
            full[item_id] = choice_id

    sel_raw = _sum_effects(full, by_choice)
    dft_raw = _sum_effects(defaults, by_choice)

    # 校验分两步：
    # a) 对原始选择做"未知配置项 / 未知选项"检查（only=空集，跳过规则检查）
    # b) 对补齐后的完整选择做 requires / conflicts 检查，但只查用户显式改动的项
    errors = check_selection(raw_sel, items, only=set())
    errors += check_selection(full, items, only=explicit)

    # 相对默认：相加型做减法，连乘型做除法
    effects = {
        "weight_delta": round(sel_raw["weight_delta"] - dft_raw["weight_delta"], 2),
        "power_delta": round(sel_raw["power_delta"] - dft_raw["power_delta"], 2),
        "cd_delta": round(sel_raw["cd_delta"] - dft_raw["cd_delta"], 3),
        "price_delta": round(sel_raw["price_delta"] - dft_raw["price_delta"], 0),
        "battery_price_delta": round(sel_raw["price_per_kwh"] - dft_raw["price_per_kwh"], 0),
        "range_multiplier": round(sel_raw["range_multiplier"] / dft_raw["range_multiplier"], 4),
        # 以下为绝对量，仅展示/后续使用
        "config_score": round(sel_raw["config_score"], 1),
        "pack_density_wh_per_kg": sel_raw["pack_density"],
        "cold_range_factor": round(sel_raw["cold_factor"], 3),
        # 校验结果（详见上方两条说明）
        "errors": errors,
    }
    return effects


# ============ 自检入口 ============
if __name__ == "__main__":
    items = load_options()
    print(f"✅ 读取 {OPTIONS_PATH}")
    print(f"   配置项 {len(items)} 个，选项 {sum(len(i['choices']) for i in items)} 个")

    # 1. 默认配置必须是零增量（否则会污染已标定的物理常数）
    d = config_effects({}, items)
    print("\n[自检] 全默认配置的增量应为 0：")
    print(f"   重量 {d['weight_delta']:+.1f} kg | 功率 {d['power_delta']:+.0f} kW | "
          f"风阻 {d['cd_delta']:+.3f} | 续航乘数 {d['range_multiplier']:.4f} | "
          f"电池单价差 {d['battery_price_delta']:+.0f} 元/kWh")
    print(f"   配置丰富度 {d['config_score']} 分 | 误差 {d['errors']}")
    assert d["weight_delta"] == 0 and d["power_delta"] == 0 and d["cd_delta"] == 0
    assert d["range_multiplier"] == 1.0 and not d["errors"]

    # 2. 只写一项，验证补齐默认值 + 增量方向
    one = config_effects({"motor_layout": "dual_awd"}, items)
    print("\n[自检] 只选双电机四驱（单电机后驱 → 双电机四驱）：")
    print(f"   功率 {one['power_delta']:+.0f} kW | 重量 {one['weight_delta']:+.0f} kg | "
          f"风阻 {one['cd_delta']:+.3f} | 丰富度 {one['config_score']}")
    assert one["power_delta"] == 80 and one["weight_delta"] == 180 and one["cd_delta"] == 0.01

    # 3. 冲突必须被抓到（四驱 + 扭力梁）
    bad = config_effects({"drivetrain": "awd", "rear_suspension": "torsion"}, items)
    print("\n[自检] 四驱 + 扭力梁（应报冲突）：")
    for e in bad["errors"]:
        print(f"   ⚠️  {e}")
    assert bad["errors"], "四驱 + 扭力梁没被抓到"

    print("\n✅ 自检通过")
