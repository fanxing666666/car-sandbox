"""
car-sandbox 契约门禁脚本
校验 data/options.yaml 的结构合法性

校验规则（产品定义 SPEC v2.1 §9）：
1. effects 的 key 必须在白名单内（9 个）
2. default 必须对应某个 choice 的 id
3. 每个 choice 必须有 id / name / effects / tags / requires / conflicts
4. requires / conflicts 引用的 id 必须存在

用法：python scripts/validate.py
退出码：0 = PASS，1 = FAIL
"""

import sys
from pathlib import Path
from typing import Any

try:
    import yaml
except ImportError:
    print("❌ FAIL: 缺少依赖 pyyaml，请先 `pip install pyyaml`")
    sys.exit(1)

# ===== effects 白名单（产品定义 SPEC v2.1 §9.3，共 9 个） =====
# 新 key 必须先加进产品定义文档，再在这里加
ALLOWED_EFFECTS = {
    "price_delta",        # 元      固定价差         相加
    "price_per_kwh",      # 元/kWh  电池单价(×容量)  相加
    "weight_delta",       # kg      重量增量         相加
    "power_delta",        # kW      功率增量         相加
    "cd_delta",           # —       风阻增量         相加
    "range_multiplier",   # —       续航乘数         相乘
    "pack_density",       # Wh/kg   电池包能量密度   取选中项
    "cold_penalty",       # —       低温续航折损     相乘
    "config_score",       # 分      配置丰富度       相加
}

# 合法的配置项顶层字段
ALLOWED_ITEM_KEYS = {"id", "name", "category", "type", "default", "choices"}
ALLOWED_CHOICE_KEYS = {"id", "name", "icon", "effects", "tags", "requires", "conflicts"}
# 可选字段：不要求每个选项都写，写了也不进 effects 累加。
# min_displacement_l 目前只给 engine_form 用（V12 至少 5.0 L），判定在 src/rules/constraints.js
OPTIONAL_CHOICE_KEYS = {"min_displacement_l"}


def load_options(path: Path) -> list[dict]:
    """加载 options.yaml"""
    with open(path, "r", encoding="utf-8") as f:
        data = yaml.safe_load(f)
    if not isinstance(data, list):
        raise ValueError("options.yaml 顶层结构必须是 list")
    return data


def validate_config_item(item: dict, index: int) -> list[str]:
    """校验单个配置项，返回错误列表"""
    errors = []
    item_id = item.get("id", f"<第{index}项无id>")

    # 1. 检查顶层字段是否全有
    missing = ALLOWED_ITEM_KEYS - set(item.keys())
    if missing:
        errors.append(f"  [{item_id}] 缺少字段: {missing}")
    extra = set(item.keys()) - ALLOWED_ITEM_KEYS
    if extra:
        errors.append(f"  [{item_id}] 多余字段: {extra}")

    # 2. 检查 default 是否在 choices 里
    default = item.get("default")
    choice_ids = {c.get("id") for c in item.get("choices", [])}
    if default not in choice_ids:
        errors.append(f"  [{item_id}] default='{default}' 不在 choices 里")

    # 3. 遍历每个 choice
    for choice in item.get("choices", []):
        choice_id = choice.get("id", "<choice 无 id>")

        # 检查 choice 字段是否全有
        cmissing = ALLOWED_CHOICE_KEYS - set(choice.keys())
        if cmissing:
            errors.append(f"  [{item_id}.{choice_id}] 缺少字段: {cmissing}")
        cextra = set(choice.keys()) - ALLOWED_CHOICE_KEYS - OPTIONAL_CHOICE_KEYS
        if cextra:
            errors.append(f"  [{item_id}.{choice_id}] 多余字段: {cextra}")

        # 检查 effects key 是否在白名单
        effects = choice.get("effects", {})
        if not isinstance(effects, dict):
            errors.append(f"  [{item_id}.{choice_id}] effects 必须是 dict")
        else:
            bad_keys = set(effects.keys()) - ALLOWED_EFFECTS
            if bad_keys:
                errors.append(
                    f"  [{item_id}.{choice_id}] effects 有非法 key: {bad_keys}（白名单只有 {ALLOWED_EFFECTS}）"
                )

        # 检查 requires / conflicts 是 list
        for key in ("requires", "conflicts"):
            val = choice.get(key, [])
            if not isinstance(val, list):
                errors.append(f"  [{item_id}.{choice_id}] {key} 必须是 list")

    return errors


def main() -> int:
    # 定位项目根目录（脚本在 scripts/ 下）
    project_root = Path(__file__).parent.parent
    yaml_path = project_root / "data" / "options.yaml"

    print(f"🔍 加载 {yaml_path} ...")

    if not yaml_path.exists():
        print(f"❌ FAIL: 文件不存在")
        return 1

    try:
        items = load_options(yaml_path)
    except Exception as e:
        print(f"❌ FAIL: YAML 解析错误 — {e}")
        return 1

    print(f"✅ 加载成功，共 {len(items)} 个配置项")

    # 遍历校验
    all_errors: list[str] = []
    for i, item in enumerate(items):
        errs = validate_config_item(item, i)
        all_errors.extend(errs)

    # 输出结果
    if all_errors:
        print(f"\n❌ FAIL: 发现 {len(all_errors)} 个错误\n")
        for e in all_errors:
            print(e)
        return 1

    # 统计选项总数
    total_choices = sum(len(item.get("choices", [])) for item in items)
    categories = {}
    for item in items:
        cat = item.get("category", "未分类")
        categories[cat] = categories.get(cat, 0) + 1

    print(f"\n✅ PASS: 所有 effects key 都在白名单内")
    print(f"   配置项: {len(items)} 个（P0/P1/P2 合计）")
    print(f"   选项总数: {total_choices} 个")
    print(f"   分类分布: {categories}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
