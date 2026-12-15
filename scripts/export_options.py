"""
car-sandbox 配置目录导出器 export_options.py

职责：把 data/options.yaml 导出成前端可直接 fetch 的 data/options.json。

为什么需要这一步：
- options.yaml 是配置目录的唯一事实来源（SPEC §9.2「加选项不改代码」）；
- 浏览器没有内置 YAML 解析器，而本项目不引构建工具、不引第三方库；
- 所以用一个脚本在"数据侧"做一次格式转换，前端只读 JSON，YAML 仍然是源。

纪律：
- 本文件只做"读取 + 补一个 tier 字段 + 落盘"，不改写任何配置内容；
- 改了 options.yaml 后必须重跑本脚本，否则前端会读到旧目录；
- 生成物 data/options.json 顶部带 "_generated" 标记，提醒不要手改。

tier（展示分级）来自 SPEC §9.4 的三张表：
- p0 性能型 17 项 → 造车台"配置"Tab 渲染
- p1 体验型 16 项 → 同上（P1 内容，但数据结构已定，一起渲染）
- p2 进阶 6 项   → 入库但 v1 界面不渲染

运行：python scripts/export_options.py
"""

from __future__ import annotations

import json
from pathlib import Path

from config_engine import load_options, OPTIONS_PATH

# 输出位置：data/options.json（与源文件同目录）
OUTPUT_PATH = Path(__file__).parent.parent / "data" / "options.json"

# ===== SPEC §9.4 的三档清单（按 id 硬编码，不按文件顺序猜）=====
# 为什么用 id 清单而不是"前 17 个是 P0"：options.yaml 里项的顺序可能被调整，
# 一旦顺序变了，按位置切分会静默把体验型当性能型渲染。用 id 说话，改错了会直接报错。
TIER_P0 = [
    "energy_type", "motor_layout", "engine_form", "intake_form", "drivetrain",
    "battery_chemistry", "battery_brand", "voltage_platform",
    "front_suspension", "rear_suspension", "elastic_element", "damper",
    "tuning", "brake",
    "adas_solution", "lidar_count", "adas_level",
]
TIER_P1 = [
    "center_screen", "rear_screen", "fridge", "hud", "panoramic_roof",
    "ambient_light", "soft_close_door",
    "seat_material", "seat_function", "zero_gravity", "seat_layout",
    "audio_brand", "speaker_count",
    "paint", "wheel_style", "spoiler_kit",
]
TIER_P2 = [
    "transmission", "rear_wheel_steer", "tire_spec",
    "body_material", "extras_cockpit", "exterior_tweaks",
]

TIER_OF = {**{i: "p0" for i in TIER_P0},
           **{i: "p1" for i in TIER_P1},
           **{i: "p2" for i in TIER_P2}}


def build_payload(items: list[dict]) -> dict:
    """把 yaml 的配置项列表转成前端要用的 JSON 结构"""
    ids = [it["id"] for it in items]

    # 校验：每个配置项都必须有档位，且不能重复归类
    unknown = [i for i in ids if i not in TIER_OF]
    if unknown:
        raise SystemExit(f"❌ 这些配置项没在 TIER_* 清单里，先按 SPEC §9.4 归类：{unknown}")
    dup = {i for i in TIER_P0 + TIER_P1 + TIER_P2 if (TIER_P0 + TIER_P1 + TIER_P2).count(i) > 1}
    if dup:
        raise SystemExit(f"❌ 档位清单里重复的 id：{sorted(dup)}")

    out_items = []
    for it in items:
        choices = []
        for ch in it.get("choices", []):
            choices.append({
                "id": ch["id"],
                "name": ch["name"],
                # effects 原样透传：累加口径由前端 config.js 负责，前端不解释业务含义
                "effects": ch.get("effects") or {},
                "tags": ch.get("tags") or [],
                "requires": ch.get("requires") or [],
                "conflicts": ch.get("conflicts") or [],
                # 数值型约束（可选）：目前只用于 engine_form 的排量下限，
                # 不参与 effects 累加，只给前端 constraints.js 做置灰判定
                **(  # noqa: E225
                    {"min_displacement_l": ch["min_displacement_l"]}
                    if "min_displacement_l" in ch
                    else {}
                ),
            })
        out_items.append({
            "id": it["id"],
            "name": it["name"],
            "category": it["category"],
            "type": it.get("type", "radio"),
            "default": it["default"],
            "tier": TIER_OF[it["id"]],
            "choices": choices,
        })

    return {
        "_generated": "由 scripts/export_options.py 从 data/options.yaml 生成，不要手改",
        "source": "data/options.yaml",
        "count": len(out_items),
        "items": out_items,
    }


def main() -> None:
    items = load_options()
    payload = build_payload(items)
    with open(OUTPUT_PATH, "w", encoding="utf-8", newline="\n") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")

    n_choices = sum(len(i["choices"]) for i in payload["items"])
    print(f"✅ 读取 {OPTIONS_PATH}")
    print(f"✅ 写出 {OUTPUT_PATH}")
    print(f"   配置项 {payload['count']} 个（P0 {len(TIER_P0)} / P1 {len(TIER_P1)} / P2 {len(TIER_P2)}），"
          f"选项 {n_choices} 个")


if __name__ == "__main__":
    main()
