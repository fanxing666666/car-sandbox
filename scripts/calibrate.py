"""
标定脚本 calibrate.py —— 用真实车型数据反推物理常数

思路：
1. 整备质量：m = a·(L·W·H·1e-6) + b·电池 + c·功率 + d
   6 款车 6 个方程，最小二乘解 4 个未知数
2. 能耗：CLTC 隐含能耗 = 电池容量 / 续航 × 100
   稳态能耗模型 × k = 隐含能耗，最小二乘解 k（工况系数）
3. 售价：price = margin × (车身成本 + 电池成本 + 电机成本 + fixed)
   仅用纯电车解 margin 和 fixed（燃油车缺发动机成本模型）

用法：python scripts/calibrate.py
输出：拟合出的常数，手工写回 simulate.py 的 CONSTANTS
"""

import csv
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from simulate import CONSTANTS  # noqa: E402

CSV_PATH = Path(__file__).parent.parent / "data" / "cars.csv"


def load_evs_and_all():
    with open(CSV_PATH, encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    evs = [r for r in rows if r["battery_kwh"].strip() and r["range_cltc_km"].strip()]
    return rows, evs


def fit_mass(rows: list[dict]) -> tuple[np.ndarray, float]:
    """最小二乘拟合质量模型 4 个系数，返回 (系数, 平均绝对百分比误差)"""
    X, y = [], []
    for r in rows:
        L, W, H = float(r["length_mm"]), float(r["width_mm"]), float(r["height_mm"])
        battery = float(r["battery_kwh"]) if r["battery_kwh"].strip() else 0.0
        power = float(r["power_kw"])
        X.append([L * W * H * 1e-6, battery, power, 1.0])
        y.append(float(r["curb_weight_kg"]))

    coef, *_ = np.linalg.lstsq(np.array(X), np.array(y), rcond=None)

    # 回代算误差
    pred = np.array(X) @ coef
    mape = np.mean(np.abs(pred - np.array(y)) / np.array(y)) * 100
    return coef, mape


def fit_mass_constrained(rows: list[dict],
                         b: float = 6.0, c_coef: float = 0.8) -> tuple[np.ndarray, float]:
    """
    受约束拟合：电池 6kg/kWh、功率 0.8kg/kW 是按行业经验锁死的，
    只拟合 a（车身体积系数）和 d（固定质量）。

    为什么锁死：6 个样本点、特征高度共线（车大→电池大→功率大），
    全放开会让系数跑到物理上不可能的值。
    """
    X, y = [], []
    for r in rows:
        L, W, H = float(r["length_mm"]), float(r["width_mm"]), float(r["height_mm"])
        battery = float(r["battery_kwh"]) if r["battery_kwh"].strip() else 0.0
        power = float(r["power_kw"])
        known = b * battery + c_coef * power
        X.append([L * W * H * 1e-6, 1.0])
        y.append(float(r["curb_weight_kg"]) - known)

    coef, *_ = np.linalg.lstsq(np.array(X), np.array(y), rcond=None)
    a, d = coef

    pred, actual = [], []
    for r in rows:
        L, W, H = float(r["length_mm"]), float(r["width_mm"]), float(r["height_mm"])
        battery = float(r["battery_kwh"]) if r["battery_kwh"].strip() else 0.0
        power = float(r["power_kw"])
        p = a * (L * W * H * 1e-6) + b * battery + c_coef * power + d
        pred.append(p)
        actual.append(float(r["curb_weight_kg"]))

    pred, actual = np.array(pred), np.array(actual)
    mape = float(np.mean(np.abs(pred - actual) / actual) * 100)
    return np.array([a, b, c_coef, d]), mape


def fit_price_constrained(evs: list[dict],
                          fixed_cost: float = 80000.0) -> tuple[float, float]:
    """
    受约束拟合：固定成本按行业经验锁死，只拟合毛利率。
    price = margin × (可变成本 + fixed)
    """
    c = CONSTANTS
    ratios = []
    for r in evs:
        mass = float(r["curb_weight_kg"])
        battery = float(r["battery_kwh"])
        power = float(r["power_kw"])
        variable_cost = (mass * c["base_body_cost_per_kg"]
                         + battery * c["battery_cost_per_kwh"]
                         + power * c["motor_cost_per_kw"])
        ratios.append(float(r["price_cny"]) / (variable_cost + fixed_cost))

    margin = float(np.mean(ratios))

    errors = []
    for r, ratio in zip(evs, ratios):
        errors.append(abs(ratio - margin) / margin * 100)
    return margin, float(np.mean(errors))


def fit_launch_g(rows: list[dict], is_ev: bool) -> tuple[float, float]:
    """
    拟合等效起步加速度 launch_g

    模型对 launch_g 单调（g 越大破百越快），用一维搜索
    最小化 6 款车（或 3 款）破百的相对误差平方和。
    """
    from simulate import acceleration_0_100, frontal_area

    c = CONSTANTS
    eta_default = c["eta_motor"] * c["eta_transmission"] if is_ev else c["eta_transmission"]

    def loss(g: float) -> float:
        total = 0.0
        for r in rows:
            battery = float(r["battery_kwh"]) if r["battery_kwh"].strip() else 0.0
            mass = float(r["curb_weight_kg"])
            power = float(r["power_kw"])
            cd_val = float(r["cd"]) if r["cd"].strip() else 0.25  # 缺 cd 用占位值
            area = frontal_area(int(r["width_mm"]), int(r["height_mm"]))
            sim_t = acceleration_0_100(power, mass, cd_val, area,
                                       launch_g=g, eta=eta_default)
            official = float(r["accel_0_100_s"])
            total += ((sim_t - official) / official) ** 2
        return total

    # 粗网格搜索（不依赖 scipy）：先 0.01 步长全局扫，再在最优附近细化
    grid = np.arange(0.10, 1.50, 0.01)
    losses = np.array([loss(float(g)) for g in grid])
    g = float(grid[int(np.argmin(losses))])

    fine = np.arange(max(0.05, g - 0.02), g + 0.02, 0.001)
    fine_losses = np.array([loss(float(x)) for x in fine])
    g = float(fine[int(np.argmin(fine_losses))])

    errors = []
    for r in rows:
        battery = float(r["battery_kwh"]) if r["battery_kwh"].strip() else 0.0
        mass = float(r["curb_weight_kg"])
        power = float(r["power_kw"])
        cd_val = float(r["cd"]) if r["cd"].strip() else 0.25
        area = frontal_area(int(r["width_mm"]), int(r["height_mm"]))
        sim_t = acceleration_0_100(power, mass, cd_val, area, launch_g=g, eta=eta_default)
        official = float(r["accel_0_100_s"])
        errors.append(abs(sim_t - official) / official * 100)

    return g, float(np.mean(errors))


def fit_cycle_factor(evs: list[dict]) -> tuple[float, float]:
    """最小二乘拟合 CLTC 工况系数 k"""
    c = CONSTANTS
    bases, implied = [], []
    for r in evs:
        width, height = float(r["width_mm"]), float(r["height_mm"])
        cd = float(r["cd"]) if r["cd"].strip() else 0.25  # 缺 cd 时用 0.25 占位
        mass = float(r["curb_weight_kg"])  # 用真实质量，隔离质量模型误差
        battery = float(r["battery_kwh"])
        rng = float(r["range_cltc_km"])

        area = (width / 1000) * (height / 1000) * c["frontal_area_coef"]
        v = c["cltc_avg_speed"] / 3.6
        f_drag = 0.5 * c["rho_air"] * cd * area * v ** 2
        f_roll = c["rolling_coefficient"] * mass * c["gravity"]
        energy_steady = (f_drag + f_roll) * v / v * 100000 / 3.6e6
        efficiency = c["eta_battery"] * c["eta_motor"] * c["eta_transmission"]
        base = energy_steady / efficiency

        bases.append(base)
        implied.append(battery / rng * 100)

    bases = np.array(bases)
    implied = np.array(implied)
    k = float(np.sum(bases * implied) / np.sum(bases ** 2))

    pred = k * bases
    mape = float(np.mean(np.abs(pred - implied) / implied) * 100)
    return k, mape


def fit_price(evs: list[dict]) -> tuple[float, float, float]:
    """仅用纯电车拟合 毛利率 margin 和 固定成本 fixed"""
    c = CONSTANTS
    A, y = [], []
    for r in evs:
        mass = float(r["curb_weight_kg"])
        battery = float(r["battery_kwh"])
        power = float(r["power_kw"])
        variable_cost = (mass * c["base_body_cost_per_kg"]
                         + battery * c["battery_cost_per_kwh"]
                         + power * c["motor_cost_per_kw"])
        A.append([variable_cost, 1.0])
        y.append(float(r["price_cny"]))

    # price = margin·variable + margin·fixed  =>  未知量 (margin, margin·fixed)
    coef, *_ = np.linalg.lstsq(np.array(A), np.array(y), rcond=None)
    margin = float(coef[0])
    fixed = float(coef[1] / margin) if margin else 0.0

    pred = np.array(A) @ coef
    mape = float(np.mean(np.abs(pred - np.array(y)) / np.array(y)) * 100)
    return margin, fixed, mape


def main():
    rows, evs = load_evs_and_all()
    print(f"标定集：{len(rows)} 款车（其中纯电 {len(evs)} 款）\n")

    print("=" * 60)
    print("一、整备质量模型拟合（用全部 6 款车）")
    print("=" * 60)
    print("[全放开 4 参数] —— 仅作对照，系数物理上不可用")
    coef_free, mape_free = fit_mass(rows)
    a, b, cc, d = coef_free
    print(f"  a={a:.4f}  b={b:.2f}  c={cc:.2f}  d={d:.0f}  → 误差 {mape_free:.1f}%")

    print("\n[受约束 2 参数：锁 b=6.0 kg/kWh, c=0.8 kg/kW]")
    coef, mape = fit_mass_constrained(rows)
    a, b, cc, d = coef
    print(f"  mass_a = {a:.4f}    (车身体积系数)")
    print(f"  mass_b = {b:.1f}      (电池 kg/kWh，锁定)")
    print(f"  mass_c = {cc:.2f}      (功率 kg/kW，锁定)")
    print(f"  mass_d = {d:.1f}      (固定质量 kg)")
    print(f"  → 平均绝对误差 {mape:.1f}%")

    print("\n" + "=" * 60)
    print("二、CLTC 工况系数拟合（用 3 款纯电车）")
    print("=" * 60)
    k, k_mape = fit_cycle_factor(evs)
    print(f"  cltc_drive_cycle_factor = {k:.3f}")
    print(f"  → 平均绝对误差 {k_mape:.1f}%")

    print("\n" + "=" * 60)
    print("三、售价模型拟合（用 3 款纯电车）")
    print("=" * 60)
    margin, fixed, p_mape = fit_price(evs)
    print("[全放开] —— 对照用，负毛利不可用")
    print(f"  margin={margin:.3f}  fixed={fixed:.0f}  → 误差 {p_mape:.1f}%")

    print("\n[受约束：锁 fixed_cost=80000 元，只拟合毛利率]")
    margin, p_mape = fit_price_constrained(evs)
    fixed = 80000.0
    print(f"  gross_margin = {margin:.3f}")
    print(f"  fixed_cost   = 80000 元（锁定）")
    print(f"  → 平均绝对误差 {p_mape:.1f}%")

    print("\n" + "=" * 60)
    print("四、破百加速 —— 等效起步加速度拟合")
    print("=" * 60)
    ice = [r for r in rows if not r["battery_kwh"].strip()]
    g_ev, e_ev = fit_launch_g(evs, is_ev=True)
    print(f"  纯电 equivalent_launch_g     = {g_ev:.3f}  → 误差 {e_ev:.1f}%")
    g_ice, e_ice = fit_launch_g(ice, is_ev=False)
    print(f"  燃油 equivalent_launch_g_ice = {g_ice:.3f}  → 误差 {e_ice:.1f}%")

    print("\n" + "=" * 60)
    print("拟合结果（复制到 simulate.py 的 CONSTANTS）")
    print("=" * 60)
    print(f'  "mass_a": {a:.6f},')
    print(f'  "mass_b": {b:.3f},')
    print(f'  "mass_c": {cc:.3f},')
    print(f'  "mass_d": {d:.1f},')
    print(f'  "cltc_drive_cycle_factor": {k:.3f},')
    print(f'  "gross_margin": {margin:.3f},')
    print(f'  "fixed_cost": {fixed:.0f},')
    print(f'  "equivalent_launch_g": {g_ev:.3f},')
    print(f'  "equivalent_launch_g_ice": {g_ice:.3f},')


if __name__ == "__main__":
    main()
