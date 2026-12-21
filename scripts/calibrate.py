"""
标定脚本 calibrate.py —— 用真实车型数据反推物理常数

思路：
1. 整备质量：m = a·(L·W·H·1e-6) + b·电池 + c·功率·[纯电] + d[能源] + e·排量
   a 两种能源共用；d 按能源分开标定（d_ev / d_ice），见 fit_mass_d_by_energy
2. 能耗：CLTC 隐含能耗 = 电池容量 / 续航 × 100
   稳态能耗模型 × k = 隐含能耗，最小二乘解 k（工况系数）
3. 破百：等效起步加速度 launch_g，纯电/燃油分开拟合

注：不拟合售价。售价由品牌溢价与定价策略决定，与成本无稳定关系。

用法：python scripts/calibrate.py
输出：拟合出的常数，手工写回 simulate.py 的 CONSTANTS
"""

import csv
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from simulate import CONSTANTS, engine_mass_kg  # noqa: E402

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


def fit_mass_d_by_energy(rows: list[dict], a: float, b: float = 6.0,
                         c_coef: float = 0.8) -> dict:
    """
    按能源类型分别标定固定质量 d（2026-12-21 改）

    为什么拆：车身体积系数 a 是"车身骨架+玻璃"的体积密度，与动力形式无关，两种能源共用；
    但电池 b 与电机 c 只对纯电成立。燃油车的 3 个样本呈现"功率越低越重"
    （200kW/1608kg、140kW/1640kg、125kW/1740kg），c 的自由解是 −1.27 kg/kW（负值，
    物理不成立），约束 c ≥ 0 的最优解落在边界 c = 0，所以燃油不叠功率质量，
    改由 d_ice 承担变速箱、传动轴、排气、冷却与发动机附件。

    目标函数用相对误差（与 evaluate.py 的评分口径一致）。
    燃油侧先把排量对应的发动机质量从目标里扣掉，避免与 e·排量重复计算。
    """
    ev_res, ice_res = [], []
    for r in rows:
        V = float(r["length_mm"]) * float(r["width_mm"]) * float(r["height_mm"]) * 1e-6
        m = float(r["curb_weight_kg"])
        if r["battery_kwh"].strip():
            known = a * V + b * float(r["battery_kwh"]) + c_coef * float(r["power_kw"])
            ev_res.append((m - known, m))
        else:
            disp = float(r["displacement_l"]) if r.get("displacement_l", "").strip() else 0.0
            ice_res.append((m - (a * V + engine_mass_kg(disp)), m))

    def solve(res: list[tuple[float, float]]) -> float:
        # 相对误差最小二乘：sum(((d − resid)/m)²) 对 d 求导 → 按 1/m² 加权平均残差
        w = np.array([1.0 / m for _, m in res])
        v = np.array([x for x, _ in res])
        return float(np.sum(w ** 2 * v) / np.sum(w ** 2))

    def mape(res: list[tuple[float, float]], d: float) -> float:
        return float(np.mean([abs(((d - x) / m) * 100) for x, m in res]))

    d_ev, d_ice = solve(ev_res), solve(ice_res)
    return {
        "d_ev": d_ev, "d_ice": d_ice,
        "mape_ev": mape(ev_res, d_ev), "mape_ice": mape(ice_res, d_ice),
    }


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


def fit_launch_curve_ice(rows: list[dict]) -> tuple[dict, float]:
    """
    拟合燃油起步曲线 g = min(base + slope·(kW/kg), cap)

    为什么不是一个常数：旧的 single-g 拟合把 3 台车的比功率差异全压进一个
    平均值里，结果 200 kW 的车偏慢 11%、125 kW 的车偏快 16%。物理上起步受
    轮胎附着利用率约束，而附着利用率随驱动力（即比功率）上升，所以用一条
    带截距的直线 + 物理上限来描述。cap 不参与拟合（它是轮胎极限，取常数）。
    """
    from simulate import acceleration_0_100, frontal_area

    c = CONSTANTS
    cap = c["launch_g_cap"]
    eta = c["eta_transmission"]

    pre = []
    for r in rows:
        pre.append((
            float(r["power_kw"]),
            float(r["curb_weight_kg"]),
            float(r["cd"]) if r["cd"].strip() else 0.25,
            frontal_area(int(r["width_mm"]), int(r["height_mm"])),
            float(r["accel_0_100_s"]),
        ))

    def loss(base: float, slope: float) -> float:
        total = 0.0
        for power, mass, cd_val, area, official in pre:
            g = min(base + slope * (power / mass), cap)
            sim_t = acceleration_0_100(power, mass, cd_val, area, launch_g=g, eta=eta)
            total += ((sim_t - official) / official) ** 2
        return total

    # 二维粗网格（不依赖 scipy）
    best = (float("inf"), 0.0, 0.0)
    for base in np.arange(0.00, 0.31, 0.005):
        for slope in np.arange(0.00, 6.01, 0.05):
            v = loss(float(base), float(slope))
            if v < best[0]:
                best = (v, float(base), float(slope))

    _, base, slope = best

    errors = []
    for power, mass, cd_val, area, official in pre:
        g = min(base + slope * (power / mass), cap)
        sim_t = acceleration_0_100(power, mass, cd_val, area, launch_g=g, eta=eta)
        errors.append(abs(sim_t - official) / official * 100)

    return {"base": base, "slope": slope, "cap": cap}, float(np.mean(errors))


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

    print("\n[按能源分拆固定质量：锁 a / b / c，只解 d_ev 与 d_ice]")
    a, b, cc = CONSTANTS["mass_a"], CONSTANTS["mass_b"], CONSTANTS["mass_c"]
    fit = fit_mass_d_by_energy(rows, a, b, cc)
    print(f"  mass_a = {a:.6f}    (车身体积系数，两种能源共用，锁定)")
    print(f"  mass_b = {b:.1f}      (电池 kg/kWh，锁定)")
    print(f"  mass_c = {cc:.2f}      (功率 kg/kW，只对纯电，锁定)")
    print(f"  mass_d(纯电重构解) = {fit['d_ev']:.1f}  → 纯电误差 {fit['mape_ev']:.1f}%")
    print(f"  mass_d_ice = {fit['d_ice']:.1f}  → 燃油误差 {fit['mape_ice']:.1f}%")
    print(f"  注：纯电侧 mass_d 仍冻结在 {CONSTANTS['mass_d']:.1f}（它来自第一版 6 车联合拟合，"
          "改它会牵动纯电三车的破百与续航，需单独拍板）")

    print("\n" + "=" * 60)
    print("二、CLTC 工况系数拟合（用 3 款纯电车）")
    print("=" * 60)
    k, k_mape = fit_cycle_factor(evs)
    print(f"  cltc_drive_cycle_factor = {k:.3f}")
    print(f"  → 平均绝对误差 {k_mape:.1f}%")

    print("\n" + "=" * 60)
    print("三、破百加速 —— 等效起步加速度拟合")
    print("=" * 60)
    ice = [r for r in rows if not r["battery_kwh"].strip()]
    g_ev, e_ev = fit_launch_g(evs, is_ev=True)
    print(f"  纯电 equivalent_launch_g = {g_ev:.3f}  → 误差 {e_ev:.1f}%")
    curve, e_ice = fit_launch_curve_ice(ice)
    print(f"  燃油 launch_g_ice_base   = {curve['base']:.3f}")
    print(f"       launch_g_ice_slope  = {curve['slope']:.2f}  g/(kW/kg)")
    print(f"       launch_g_cap        = {curve['cap']:.2f}（固定值，不参与拟合）")
    print(f"       → 误差 {e_ice:.1f}%（旧常数 0.419 为 13.1%）")

    print("\n" + "=" * 60)
    print("拟合结果（复制到 simulate.py 的 CONSTANTS）")
    print("=" * 60)
    print(f'  "mass_a": {a:.6f},')
    print(f'  "mass_b": {b:.3f},')
    print(f'  "mass_c": {cc:.3f},')
    print(f'  "mass_d": {CONSTANTS["mass_d"]:.1f},')
    print(f'  "mass_d_ice": {fit["d_ice"]:.1f},')
    print(f'  "cltc_drive_cycle_factor": {k:.3f},')
    print(f'  "equivalent_launch_g": {g_ev:.3f},')
    print(f'  "launch_g_ice_base": {curve["base"]:.3f},')
    print(f'  "launch_g_ice_slope": {curve["slope"]:.2f},')
    print(f'  "launch_g_cap": {curve["cap"]:.2f},')


if __name__ == "__main__":
    main()
