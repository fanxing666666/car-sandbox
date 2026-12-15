"""
car-sandbox 匹配数据导出器 export_match.py

职责：把"匹配口径"（data/match_weights.yaml）与"候选车型库"（data/cars_library.csv）
     导出成前端可直接 fetch 的 data/match_data.json。

为什么需要这一步（与 export_options.py 同一套理由，见 HANDOFF 已知问题 16）：
- match_weights.yaml 是匹配口径的唯一事实来源，cars_library.csv 是候选库的唯一事实来源；
- 浏览器没有内置 YAML 解析器、也读不了 CSV，而本项目不引构建工具、不引第三方库；
- 所以用本脚本在"数据侧"做一次格式转换，前端只读 JSON，YAML / CSV 仍然是源。

纪律：
- 只读不写：不改 match_weights.yaml、不改 cars_library.csv、不改 match.py；
- 校验复用 match.py 的 load_weights / load_library，口径与本板块已有的实现完全同源；
- 生成物顶部带 "_generated" 标记，提醒不要手改；
- 改了 yaml 或 csv 必须重跑本脚本，否则前端仍读旧数据且**不报错**（静默不一致）。

关于维度中文名：
ARCH 3.5 要求"维度中文名与单位来自 data/match_data.json，不在 JS 里写死映射表"，
而 match_weights.yaml 属于板块 3 的产物、本板块禁改，所以展示文案放在本脚本里
（与 export_options.py 里 TIER_P0/P1/P2 清单同一先例：脚本负责"数据 → JSON"的搬运与校验）。

运行：python scripts/export_match.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

SCRIPTS_DIR = Path(__file__).parent
sys.path.insert(0, str(SCRIPTS_DIR))
# 复用板块 3 的读取与校验逻辑：口径只能有一份，导出器不另写一套解析
from match import (  # noqa: E402
    LIBRARY_PATH,
    REQUIRED_METRICS,
    WEIGHTS_PATH,
    load_library,
    load_weights,
)

# 输出位置：data/match_data.json（与源文件同目录）
OUTPUT_PATH = SCRIPTS_DIR.parent / "data" / "match_data.json"

# 8 个匹配维度的中文名（只用于展示，不参与计算）
# 售价维度对用户说的是"官方指导价"，不是"售价带"——用户车的成本带在 diffs 里单独给
DIM_LABELS = {
    "length_mm": "车长",
    "wheelbase_mm": "轴距",
    "height_mm": "车高",
    "power_kw": "功率",
    "battery_kwh": "电池",
    "range_cltc_km": "续航",
    "price_cny": "指导价",
    "seats": "座位",
}

# 三档权重的中文名（MatchResult.weights_used 里的 key 是英文）
GROUP_LABELS = {
    "performance": "性能",
    "space": "空间",
    "economy": "经济",
}

# 能源类型的中文名（ARCH 3.5.1：跨能源卡要写"它是一台燃油车"，文案不能写死在 JS 里）
ENERGY_LABELS = {
    "bev": "纯电",
    "phev": "插电混动",
    "erev": "增程",
    "hev": "油电混动",
    "ice": "燃油",
}


def build_payload(cfg: dict, cars: list[dict]) -> dict:
    """把 yaml 配置 + CSV 车型库转成前端要用的 JSON 结构"""
    # ---- 1. 维度：保留计算所需的全部字段，另补 label 供前端展示 ----
    dimensions = []
    for spec in cfg["dimensions"]:
        metric = spec["metric"]
        if metric not in DIM_LABELS:
            raise SystemExit(f"❌ 维度 {metric} 没有中文名，先在本脚本的 DIM_LABELS 里补上")
        dimensions.append({
            "metric": metric,
            "label": DIM_LABELS[metric],
            "group": spec["group"],
            "unit": spec["unit"],
            "weight": float(spec["weight"]),
            "norm": [float(spec["norm"][0]), float(spec["norm"][1])],
            # price_dim 决定"走价带 + 降权"，前端靠它分支，不靠维度名猜
            "price_dim": bool(spec.get("price_dim", False)),
        })

    # 维度顺序必须与 match.py / ARCH 3.5 的 dimension_order 一致，否则前端会按另一套顺序渲染
    metrics = [d["metric"] for d in dimensions]
    if tuple(metrics) != REQUIRED_METRICS:
        raise SystemExit(f"❌ 维度顺序与 ARCH 3.5 不一致：{metrics}")

    # ---- 2. 车型库：只留匹配与展示要用的列（不导出 source_url 等溯源列）----
    library = []
    for car in cars:
        if not car.get("id") or not car.get("name") or not car.get("brand"):
            raise SystemExit(f"❌ 匹配库有一行缺 id / name / brand：{car}")
        # energy_type 是匹配范围分组的依据（ARCH 3.5.1）：缺了这台车只能在 all 级出现
        etype = car.get("energy_type") or ""
        if etype and etype not in ENERGY_LABELS:
            raise SystemExit(f"❌ {car['id']} 的 energy_type={etype} 不在 ENERGY_LABELS 里")
        row = {"id": car["id"], "name": car["name"], "brand": car["brand"],
               "energy_type": etype}
        for metric in REQUIRED_METRICS:
            # 空单元格 = None（JSON 里是 null），前端必须当"无此数据"，不能当 0
            row[metric] = car.get(metric)
        library.append(row)

    profile = {g: float(w) for g, w in cfg["profile"].items()}
    groups = {}
    for g in profile:
        if g not in GROUP_LABELS:
            raise SystemExit(f"❌ 档位 {g} 没有中文名，先在本脚本的 GROUP_LABELS 里补上")
        groups[g] = GROUP_LABELS[g]

    return {
        "_generated": "由 scripts/export_match.py 从 data/match_weights.yaml + data/cars_library.csv 生成，不要手改",
        "source": {
            "weights": "data/match_weights.yaml",
            "library": "data/cars_library.csv",
        },
        "match": {
            "top_n": int(cfg["match"]["top_n"]),
            "price_dim_weight_factor": float(cfg["match"]["price_dim_weight_factor"]),
            "price_band_high_factor": float(cfg["match"]["price_band_high_factor"]),
            "within_tolerance_pct": float(cfg["match"]["within_tolerance_pct"]),
        },
        # 匹配范围（ARCH 3.5.1）：分组、降级链、跨能源卡阈值
        "energy": {
            "min_candidates": int(cfg["energy"]["min_candidates"]),
            "groups": {g: list(types) for g, types in cfg["energy"]["groups"].items()},
            "degrade_order": list(cfg["energy"]["degrade_order"]),
            "cross_min_similarity_gap": float(cfg["energy"]["cross_min_similarity_gap"]),
        },
        "energy_labels": dict(ENERGY_LABELS),
        "profile": profile,
        "groups": groups,
        "dimension_order": list(REQUIRED_METRICS),
        "dimensions": dimensions,
        "library": library,
    }


def main() -> None:
    cfg = load_weights(WEIGHTS_PATH)
    cars = load_library(LIBRARY_PATH)
    payload = build_payload(cfg, cars)

    with open(OUTPUT_PATH, "w", encoding="utf-8", newline="\n") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")

    print(f"✅ 读取 {WEIGHTS_PATH}")
    print(f"✅ 读取 {LIBRARY_PATH}")
    print(f"✅ 写出 {OUTPUT_PATH}")
    print(f"   维度 {len(payload['dimensions'])} 个，候选车 {len(payload['library'])} 款，"
          f"Top {payload['match']['top_n']}，达标阈值 {payload['match']['within_tolerance_pct']:g}%")


if __name__ == "__main__":
    main()
