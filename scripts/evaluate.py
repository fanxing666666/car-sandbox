"""
标定集校验与误差评估 evaluate.py

职责：
1. 检查 data/cars.csv 的字段完整性和量级合理性（防止单位填错）
2. 对纯电车型跑 simulate.py，输出仿真值 vs 官方值的误差
3. 燃油车暂时只校验数据，不参与续航/能耗对比

用法：python scripts/evaluate.py
"""

import csv
import sys
from pathlib import Path

# 把 scripts 目录加入路径，方便 import simulate
sys.path.insert(0, str(Path(__file__).parent))
from simulate import simulate  # noqa: E402

CSV_PATH = Path(__file__).parent.parent / "data" / "cars.csv"

# 量级合理区间（用于抓单位填错，比如车长填成 480）
RANGES = {
    "length_mm": (3500, 6000),
    "width_mm": (1500, 2200),
    "height_mm": (1200, 2000),
    "wheelbase_mm": (2000, 3500),
    "curb_weight_kg": (800, 3200),
    "power_kw": (50, 800),
    "battery_kwh": (0, 150),
    "range_cltc_km": (0, 1200),
    "price_cny": (30000, 2000000),
    "displacement_l": (0.5, 8.0),
}


def load_rows() -> list[dict]:
    with open(CSV_PATH, encoding="utf-8") as f:
        return list(csv.DictReader(f))


def check_row(r: dict) -> list[str]:
    """单行数据校验，返回问题列表"""
    issues = []
    rid = r["id"]

    # 1. 必填字段
    for key in ("name", "brand", "year", "length_mm", "width_mm", "height_mm",
                "curb_weight_kg", "power_kw", "price_cny"):
        if not r.get(key, "").strip():
            issues.append(f"[{rid}] 必填字段为空: {key}")

    # 2. 量级检查
    for key, (lo, hi) in RANGES.items():
        val = r.get(key, "").strip()
        if not val:
            continue
        try:
            x = float(val)
        except ValueError:
            issues.append(f"[{rid}] {key} 不是数字: {val}")
            continue
        if not (lo <= x <= hi):
            issues.append(f"[{rid}] {key}={x} 超出合理区间 [{lo}, {hi}]，疑似单位错误")

    # 3. 纯电车必须有电池和续航
    battery = r.get("battery_kwh", "").strip()
    rng = r.get("range_cltc_km", "").strip()
    if battery and not rng:
        issues.append(f"[{rid}] 有电池容量但缺 CLTC 续航")
    if rng and not battery:
        issues.append(f"[{rid}] 有 CLTC 续航但缺电池容量")

    # 4. 溯源
    if not r.get("source_url", "").strip():
        issues.append(f"[{rid}] 缺 source_url（数据不可溯源）")

    # 5. 风阻系数
    if not r.get("cd", "").strip():
        issues.append(f"[{rid}] 缺风阻系数 cd")

    return issues


def eval_row(r: dict, is_ev: bool = True) -> dict:
    """对单款车跑仿真"""
    return simulate(
        length_mm=int(r["length_mm"]),
        width_mm=int(r["width_mm"]),
        height_mm=int(r["height_mm"]),
        battery_kwh=float(r["battery_kwh"]) if r["battery_kwh"].strip() else 0.0,
        motor_power_kw=float(r["power_kw"]),
        cd=float(r["cd"]) if r.get("cd", "").strip() else 0.25,
        is_ev=is_ev,
        # 排量必须传：燃油车的发动机质量 (35 kg/L) 与发动机 BOM 都靠它，
        # 不传等于按"未声明排量"评分，与页面口径不一致
        engine_displacement_l=float(r["displacement_l"]) if r.get("displacement_l", "").strip() else 0.0,
    )


def main():
    rows = load_rows()
    print(f"标定集共 {len(rows)} 款车\n")

    # ===== 第一部分：数据校验 =====
    print("=" * 72)
    print("一、数据校验")
    print("=" * 72)
    all_issues = []
    for r in rows:
        all_issues.extend(check_row(r))

    if all_issues:
        print(f"发现 {len(all_issues)} 个问题：")
        for i in all_issues:
            print("  " + i)
    else:
        print("全部通过")

    # ===== 第二部分：隐含能耗 =====
    print("\n" + "=" * 72)
    print("二、隐含能耗与功重比（用于判断数据合理性）")
    print("=" * 72)
    print(f"{'车型':<12}{'质量':>8}{'功率':>8}{'功重比':>10}{'隐含能耗':>12}")
    for r in rows:
        m = float(r["curb_weight_kg"])
        p = float(r["power_kw"])
        pw = p / m * 1000
        line = f"{r['id']:<12}{m:>7.0f}kg{p:>7.0f}kW{pw:>8.0f}W/kg"
        if r["battery_kwh"].strip() and r["range_cltc_km"].strip():
            cons = float(r["battery_kwh"]) / float(r["range_cltc_km"]) * 100
            line += f"{cons:>10.2f}kWh/100km"
        else:
            line += f"{'—':>13}"
        print(line)

    # ===== 第三部分：仿真误差（物理量） =====
    print("\n" + "=" * 72)
    print("三、仿真误差（物理量，售价不参与）")
    print("=" * 72)
    print(f"{'车型':<12}{'指标':<10}{'仿真':>10}{'官方':>10}{'误差':>10}")
    print("-" * 72)
    for r in rows:
        is_ev = bool(r["battery_kwh"].strip())
        res = eval_row(r, is_ev=is_ev)
        official = {
            "整备质量": (res["curb_weight_kg"], float(r["curb_weight_kg"])),
            "破百(s)": (res["acceleration_0_100s"], float(r["accel_0_100_s"])),
        }
        if is_ev:
            official["CLTC续航"] = (res["range_cltc_km"], float(r["range_cltc_km"]))
        for name, (sim_v, off_v) in official.items():
            err = (sim_v - off_v) / off_v * 100
            print(f"{r['id']:<12}{name:<10}{sim_v:>10.1f}{off_v:>10.0f}{err:>9.1f}%")
        print("-" * 72)

    # ===== 第四部分：成本估算与品牌溢价（仅展示，不计算误差） =====
    print("\n" + "=" * 72)
    print("四、制造成本估算 vs 真实指导价（信息展示，成本无官方真值）")
    print("=" * 72)
    print(f"{'车型':<12}{'成本(万)':>10}{'指导价(万)':>12}{'溢价(万)':>10}{'溢价率':>10}")
    for r in rows:
        is_ev = bool(r["battery_kwh"].strip())
        res = eval_row(r, is_ev=is_ev)
        cost_wan = res["manufacturing_cost_wan"]
        price_wan = float(r["price_cny"]) / 10000
        premium = price_wan - cost_wan
        ratio = premium / price_wan * 100
        print(f"{r['id']:<12}{cost_wan:>10.1f}{price_wan:>12.1f}{premium:>10.1f}{ratio:>9.0f}%")


if __name__ == "__main__":
    main()
