"""
car-sandbox Python 物理引擎原型 simulate.py
产品定义 SPEC v2.1 §10 计算模型

职责：把 11 个滑块参数 → 派生出整备质量、破百加速、CLTC 续航、建议售价
注意：本脚本是 P0 原型，先用拍脑袋的常数跑通公式，
      后续用 15 款真实车标定替换。

运行：python scripts/simulate.py
"""

from __future__ import annotations

# ===== 物理常数与车型系数 =====
# 初值：拍脑袋，用特斯拉 Model 3 / 比亚迪海豹的数据量级做参考
# 后续用 15 款标定集反推修正
CONSTANTS = {
    # 物理常数
    "rho_air": 1.225,          # kg/m³  空气密度（标准大气压15°C）
    "gravity": 9.81,            # m/s²   重力加速度
    "dt": 0.01,                 # s      欧拉积分步长（越小越准，越慢）

    # 效率
    "eta_motor": 0.92,          # —      电机效率（含逆变器）
    "eta_battery": 0.95,        # —      电池放电效率
    "eta_transmission": 0.97,   # —      传动效率（单速变速箱）

    # 滚动摩擦
    "rolling_coefficient": 0.015,   # —    滚动阻力系数（沥青路面）

    # 等效起步加速度系数（电机扭矩 → 轮边驱动力 → 等效 g）
    # 注意：不是物理轮胎抓地力，而是"电机最大扭矩能在轮胎上打出的最大加速度"
    # 实际 RWD Model 3 后驱版 起步 ≈ 0.54g，四驱版 ≈ 0.75g，高性能版 ≈ 1.1g
    # 后续标定用 15 款车反推
    "equivalent_launch_g": 0.588,    # —    纯电 等效起步加速度 (g)，3款纯电拟合误差 6.8%
    # 燃油车起步受变速箱一档齿比、涡轮迟滞影响，等效起步加速度明显更低
    "equivalent_launch_g_ice": 0.419,  # —  燃油 等效起步加速度 (g)，3款燃油拟合误差 12.8%

    # 迎风面积经验系数
    "frontal_area_coef": 0.85,      # —    迎风面积 ≈ 车宽 × 车高 × 此系数

    # 质量模型系数（SPEC §10.2：m = a·(L·W·H) + b·电池 + c·功率 + d）
    # 第一版标定：6 款真实车（3纯电+3燃油）最小二乘，误差 8.3%
    # 方法：锁死 b、c 的行业经验值，只拟合 a、d（避免6点拟合4参数的过拟合）
    "mass_a": 0.023433,         # 车身体积系数（拟合值）
    "mass_b": 6.0,              # kg/kWh  电池包密度（锁定，LFP/NCM 行业区间 5.5~6.5）
    "mass_c": 0.8,              # kg/kW   电机+控制器（锁定，行业 0.6~1.0）
    "mass_d": 1090.8,           # kg      固定质量（拟合值：座椅/内饰/玻璃/线束等）

    # 能耗模型（CLTC 循环平均）
    # 第一版标定：3 款纯电车拟合，误差 3.8%
    # 结论：CLTC 台架值接近等速巡航能耗，系数≈1.0；真实使用需 ×1.4~1.6
    "cltc_drive_cycle_factor": 0.971,  # — CLTC 循环 vs 稳态巡航的能耗倍率
    "cltc_avg_speed": 33.6,          # km/h CLTC 循环平均速度
    "cltc_distance": 11.3,      # km     一个 CLTC 循环里程

    # 电池可用率
    "usable_battery_ratio": 0.95,   # —    可用电量 / 标称容量（留5%缓冲）

    # 成本模型
    # 第一版标定：3 款纯电车，误差 11.3%
    "gross_margin": 1.071,      # —      建议售价 = 制造成本 × 此系数（拟合值）
    "base_body_cost_per_kg": 35, # 元/kg  车身材料成本
    "battery_cost_per_kwh": 500, # 元/kWh 电池成本（LFP平均）
    "motor_cost_per_kw": 120,   # 元/kW  电机成本
    "fixed_cost": 80000,        # 元     研发/工厂/物流摊销（估）
}


def base_mass(length_mm: int, width_mm: int, height_mm: int,
              battery_kwh: float, motor_power_kw: float) -> float:
    """
    整备质量估算（SPEC §10.2）

    公式：m = a·(L·W·H) + b·电池容量 + c·功率 + d

    物理含义：
    - a·(L·W·H)：车身骨架+覆盖件+玻璃，近似按体积密度算
      （a 单位是 kg/mm³ × 1e6，所以 × L*W*H mm³ × 1e-6 得到 kg）
    - b·电池容量：电池包按 kWh 线性缩放（LFP ≈ 6kg/kWh 含外壳）
    - c·功率：电机+控制器，按 kW 线性缩放
    - d：固定质量，和尺寸无关的部件（座椅、仪表、线束等）
    """
    c = CONSTANTS
    # 车身质量：尺寸³ × 密度系数
    body_mass = c["mass_a"] * (length_mm * width_mm * height_mm) * 1e-6
    battery_mass = c["mass_b"] * battery_kwh
    motor_mass = c["mass_c"] * motor_power_kw
    fixed_mass = c["mass_d"]
    return body_mass + battery_mass + motor_mass + fixed_mass


def frontal_area(width_mm: int, height_mm: int) -> float:
    """
    迎风面积估算（SPEC §10.3）

    公式：A = 车宽 × 车高 × 经验系数(0.85)

    物理含义：车宽×车高是矩形，实际车头有弧度和倾角，
    用 0.85 系数近似修正。轿车约 0.80，SUV 约 0.90。
    """
    c = CONSTANTS
    return (width_mm / 1000) * (height_mm / 1000) * c["frontal_area_coef"]


def acceleration_0_100(motor_power_kw: float, curb_mass_kg: float,
                       cd: float, area_m2: float,
                       launch_g: float | None = None,
                       eta: float | None = None) -> float:
    """
    0-100km/h 破百加速时间（SPEC §10.3）

    用欧拉法积分，dt=0.01s 步长，从 0 加速到 100km/h 所需时间。

    每秒受力分析：
    - F_drive  = min(P / (η·v), F_max)   驱动力（电机功率受限，扭矩在低速大）
    - F_drag   = 0.5·ρ·Cd·A·v²           空气阻力（平方增长）
    - F_roll   = μ·m·g                    滚动阻力（近似恒定）
    - a = (F_drive − F_drag − F_roll) / m  加速度

    物理直觉：质量加倍→破百慢约√2倍；功率加倍→破百快约√2倍；
    风阻系数对高速影响大，对起步影响小。
    """
    c = CONSTANTS

    # 单位换算：kW→W，km/h→m/s
    power_w = motor_power_kw * 1000.0
    target_speed = 100.0 / 3.6  # 100 km/h → m/s
    launch_g = c["equivalent_launch_g"] if launch_g is None else launch_g
    eta = c["eta_motor"] * c["eta_transmission"] if eta is None else eta

    # 最大驱动力 = 动力总成扭矩等效上限（基速以下恒扭矩区）
    # 这里用"等效起步加速度 g"来近似：F_max = g_equiv × m × g
    # （更精确的做法是用 motor_torque_max * gear_ratio / wheel_radius，
    #   但原型阶段我们不知道这些参数，先用等效值）
    f_max = launch_g * curb_mass_kg * c["gravity"]

    v = 0.0      # 当前速度 m/s
    t = 0.0      # 当前时间 s

    while v < target_speed:
        # 驱动力：功率÷速度，不能超过抓地力上限
        if v > 0.1:
            f_drive = min(power_w / (eta * v), f_max)
        else:
            f_drive = f_max  # 起步瞬间直接用最大抓地力

        # 阻力：风阻 + 滚动
        f_drag = 0.5 * c["rho_air"] * cd * area_m2 * v * v
        f_roll = c["rolling_coefficient"] * curb_mass_kg * c["gravity"]

        # 加速度
        a = (f_drive - f_drag - f_roll) / curb_mass_kg

        # 速度小于0时的保护（极小功率可能算出来负加速度）
        if a <= 0:
            break

        # 欧拉积分：v += a * dt，t += dt
        v += a * c["dt"]
        t += c["dt"]

        # 安全上限：超过30秒说明功率/质量太离谱
        if t > 30.0:
            return 99.9

    return round(t, 2)


def consumption_per_100km(cd: float, area_m2: float, curb_mass_kg: float) -> float:
    """
    CLTC 循环 100km 能耗估算（kWh/100km）

    把 CLTC 平均速度下的风阻+滚动阻力算出来，
    乘以 CLTC 工况系数（≈1.9，因为有城市加减速），
    再除以电机效率。

    这是简化模型，真实 CLTC 有 22 段速度曲线和工况分解，
    但原型阶段用平均速度 + 工况系数近似够用。
    """
    c = CONSTANTS
    avg_speed_ms = c["cltc_avg_speed"] / 3.6  # km/h → m/s

    # 稳态行驶所需功率（克服风阻+滚动）
    f_drag = 0.5 * c["rho_air"] * cd * area_m2 * avg_speed_ms ** 2
    f_roll = c["rolling_coefficient"] * curb_mass_kg * c["gravity"]
    power_cruise = (f_drag + f_roll) * avg_speed_ms  # W

    # 转成 kWh/100km：功率 / 速度 → 能量/距离
    n_force = power_cruise / avg_speed_ms  # J/m
    energy_per_100km = (n_force * 100000) / (3.6e6)  # kWh/100km

    # 除以系统效率（电池→电机→车轮），再乘工况系数（加减速损耗）
    efficiency = c["eta_battery"] * c["eta_motor"] * c["eta_transmission"]
    return round(energy_per_100km / efficiency * c["cltc_drive_cycle_factor"], 2)


def range_cltc(battery_kwh: float, consumption_per_100km_val: float) -> float:
    """
    CLTC 续航估算

    公式：续航 = 可用电量 / 每百公里能耗 × 100
    可用电量 = 标称容量 × 可用率（留5%避免过度放电）
    """
    c = CONSTANTS
    usable = battery_kwh * c["usable_battery_ratio"]
    if consumption_per_100km_val <= 0:
        return 0.0
    return round(usable / consumption_per_100km_val * 100, 0)


def manufacturing_cost(curb_mass_kg: float, battery_kwh: float,
                        motor_power_kw: float) -> float:
    """
    制造成本估算（SPEC §10.5）

    简化模型：车身 + 电池 + 电机 + 固定成本
    真实整车成本还包括智驾、座舱、底盘等，原型先聚焦三大件
    """
    c = CONSTANTS
    body_cost = curb_mass_kg * c["base_body_cost_per_kg"]
    battery_cost = battery_kwh * c["battery_cost_per_kwh"]
    motor_cost = motor_power_kw * c["motor_cost_per_kw"]
    return body_cost + battery_cost + motor_cost + c["fixed_cost"]


def suggested_price(manu_cost: float) -> float:
    """建议售价 = 制造成本 × 毛利率（SPEC §10.5）"""
    c = CONSTANTS
    return round(manu_cost * c["gross_margin"] / 10000, 1)  # 万元


def simulate(
    length_mm: int = 4700,
    width_mm: int = 1850,
    height_mm: int = 1440,
    battery_kwh: float = 75.0,
    motor_power_kw: float = 200.0,
    cd: float = 0.22,
    is_ev: bool = True,
) -> dict:
    """
    仿真主函数：输入 11 个滑块参数的一个子集，输出全部派生量

    当前只接了最核心的 7 个（先跑通公式），后续补：
    - 轴距、离地间隙、溜背角、轮径（影响车身尺寸和车重）
    - 发动机排量（燃油/混动）
    - 配置 effects（从 options.yaml 读）

    is_ev=False 时按燃油车处理：无电池能耗，破百用燃油起步系数
    """
    c = CONSTANTS
    # 派生动量
    curb_mass = base_mass(length_mm, width_mm, height_mm, battery_kwh, motor_power_kw)
    area = frontal_area(width_mm, height_mm)

    if is_ev:
        acc = acceleration_0_100(motor_power_kw, curb_mass, cd, area)
        cons = consumption_per_100km(cd, area, curb_mass)
        rng = range_cltc(battery_kwh, cons)
    else:
        # 燃油车：发动机功率经变速箱到车轮，效率按传动效率算
        acc = acceleration_0_100(motor_power_kw, curb_mass, cd, area,
                                 launch_g=c["equivalent_launch_g_ice"],
                                 eta=c["eta_transmission"])
        cons = 0.0
        rng = 0.0

    cost = manufacturing_cost(curb_mass, battery_kwh, motor_power_kw)
    price = suggested_price(cost)

    return {
        "curb_weight_kg": round(curb_mass, 0),
        "frontal_area_m2": round(area, 2),
        "acceleration_0_100s": acc,
        "consumption_kwh_per_100km": cons,
        "range_cltc_km": rng,
        "manufacturing_cost_cny": round(cost, 0),
        "suggested_price_wan": price,
    }


# ============ 调试入口 ============
if __name__ == "__main__":
    print("=" * 60)
    print("car-sandbox Python 物理引擎原型")
    print("=" * 60)

    # 用一组特斯拉 Model 3 风格的参数跑
    # 官方参考：车长4720 宽1848 高1442 电池78 功率208 风阻0.215
    # 官方破百5.8s CLTC续航675km 售价24.59万
    test_input = {
        "length_mm": 4720,
        "width_mm": 1848,
        "height_mm": 1442,
        "battery_kwh": 78.0,
        "motor_power_kw": 208.0,
        "cd": 0.215,
    }

    print(f"\n输入参数（近似特斯拉 Model 3 后驱版）：")
    for k, v in test_input.items():
        print(f"  {k:20s} = {v}")

    result = simulate(**test_input)

    print(f"\n仿真结果：")
    print(f"  整备质量              = {result['curb_weight_kg']} kg  (官方: ~1760)")
    print(f"  迎风面积              = {result['frontal_area_m2']} m²")
    print(f"  破百加速              = {result['acceleration_0_100s']} s  (官方: 5.8)")
    print(f"  CLTC 能耗             = {result['consumption_kwh_per_100km']} kWh/100km")
    print(f"  CLTC 续航             = {result['range_cltc_km']} km  (官方: ~675)")
    print(f"  制造成本              = {result['manufacturing_cost_cny']} 元")
    print(f"  建议售价              = {result['suggested_price_wan']} 万元  (官方: 24.59)")

    # 误差分析（给调试用）
    print(f"\n误差分析 vs 官方值（仅供参考，常数需标定）：")
    errors = {
        "破百": (result["acceleration_0_100s"] - 5.8) / 5.8 * 100,
        "续航": (result["range_cltc_km"] - 675) / 675 * 100,
        "售价": (result["suggested_price_wan"] - 24.59) / 24.59 * 100,
    }
    for name, err_pct in errors.items():
        flag = "⚠️  偏大" if err_pct > 5 else ("✅ 合理" if abs(err_pct) < 15 else "⚠️  偏小")
        print(f"  {name}: {err_pct:+.1f}%  {flag}")
