"""
car-sandbox Python 物理引擎原型 simulate.py
产品定义 SPEC v2.1 §10 计算模型

职责：把 11 个滑块参数 → 派生出整备质量、破百加速、CLTC 续航、制造成本
注意：售价由品牌溢价/渠道/定价策略决定，不由成本推导，因此本引擎只输出成本。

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
    # 燃油车起步上限随比功率上升（轮胎附着利用率），不再是一个常数：
    #   g = min(base + slope × (kW/kg), cap)
    # 3 台燃油车拟合 MAPE 0.5%；留出验证（2 台拟合、第 3 台验证）误差 1.0%，
    # 旧常数 0.419 在同一台留出车上误差 12.0%
    "launch_g_ice_base": 0.145,     # —    零功率截距 (g)
    "launch_g_ice_slope": 2.6,      # —    g / (kW/kg)
    "launch_g_cap": 0.75,           # —    轮胎附着上限 (g)，保守值

    # 迎风面积经验系数
    "frontal_area_coef": 0.85,      # —    迎风面积 ≈ 车宽 × 车高 × 此系数

    # 质量模型系数（SPEC §10.2：m = a·(L·W·H) + b·电池 + c·功率 + d + e·排量）
    # 第一版标定：6 款真实车（3纯电+3燃油）最小二乘，误差 8.3%
    # 方法：锁死 b、c 的行业经验值，只拟合 a、d（避免6点拟合4参数的过拟合）
    # 2026-12-21 按能源拆固定质量：
    #   3 台燃油车出现「功率越低越重」（200kW/1608kg、140kW/1640kg、125kW/1740kg），
    #   c 的自由最小二乘解是 −1.27 kg/kW（负值，物理不成立），说明功率项对燃油是负贡献；
    #   约束 c ≥ 0 的最优解落在边界 c = 0，故「电机+控制器」只对纯电计。
    #   燃油/HEV 改用 mass_d_ice：锁死 a、b 后对 3 台燃油车做相对误差最小二乘，
    #   且先把 2.0 L 的发动机质量（70 kg）从目标里扣掉，避免与 e·排量重复计算。
    "mass_a": 0.023433,         # 车身体积系数（拟合值）
    "mass_b": 6.0,              # kg/kWh  电池包密度（锁定，LFP/NCM 行业区间 5.5~6.5）
    "mass_c": 0.8,              # kg/kW   电机+控制器（只对纯电计，锁定，行业 0.6~1.0）
    "mass_d": 1090.8,           # kg      固定质量·纯电（拟合值：座椅/内饰/玻璃/线束等）
    "mass_d_ice": 1289.0,       # kg      固定质量·燃油/HEV（含变速箱/传动/发动机附件，2026-12-21 标定）

    # 发动机（只在 is_ev=False 时计；纯电没有发动机，增程/插混按 is_ev 口径归到纯电侧）
    # 发动机整机质量：不是一条直线，边际质量随排量上升
    #   1.0–3.0 L（绝大多数量产机）每升 35 kg
    #   超过 3.0 L 进入多缸大排量，边际按 35 + 20×(L−3) kg/L 增长
    # 旧的 65 kg/L 线性近似让 6.5 L 比 2.0 L 重 292 kg，明显偏重
    "engine_mass_per_l": 35.0,  # kg/L    3.0 L 以内的边际质量
    "engine_mass_over_coef": 10.0,  # kg/L²  3.0 L 以上二次项系数
    "engine_cost_per_l": 6500,  # 元/L    发动机 BOM 线性部分（2.0 L ≈ 1.3 万元）
    # 3.0 L 以上的大排量溢价（2026-12-16）：5.0 L 3.25 → 8.05 万；6.5 L 4.22 → 18.93 万
    "engine_cost_over_coef": 12000,  # 元/L²  3.0 L 以上二次项系数

    # 能耗模型（CLTC 循环平均）
    # 第一版标定：3 款纯电车拟合，误差 3.8%
    # 结论：CLTC 台架值接近等速巡航能耗，系数≈1.0；真实使用需 ×1.4~1.6
    "cltc_drive_cycle_factor": 0.971,  # — CLTC 循环 vs 稳态巡航的能耗倍率
    "cltc_avg_speed": 33.6,          # km/h CLTC 循环平均速度
    "cltc_distance": 11.3,      # km     一个 CLTC 循环里程

    # 电池可用率
    "usable_battery_ratio": 0.95,   # —    可用电量 / 标称容量（留5%缓冲）

    # 成本模型（BOM 估算，不是售价）
    # 假设：钢/铝混合车身 35 元/kg、电池包 500 元/kWh、电机 120 元/kW
    # 注意：这些是行业口径假设，无官方真值可校验，页面必须标注"估算"
    "base_body_cost_per_kg": 35, # 元/kg  车身材料成本
    "battery_cost_per_kwh": 500, # 元/kWh 电池成本（LFP平均）
    "motor_cost_per_kw": 120,   # 元/kW  燃油 / HEV 动力总成成本（200 kW 以内的线性部分）
    # 功率成本凸增（2026-12-16）：燃油 / HEV 在 200 kW 以内线性，超出部分乘 (1 + α·((P−200)/200)²)
    #   燃油 α = 0.8：500 kW 约 16.8 万（线性只有 6 万）
    "motor_cost_knee_kw": 200,  # kW   凸增起点
    "motor_cost_curve_ice": 0.8,  # —  燃油 / HEV 二次项系数
    # 纯电动力总成（2026-12-16 改口径）：电驱总成近似「固定成本 + 每 kW 少量」，不凸增
    #   100 kW = 2.5 万、200 kW = 3.0 万、500 kW = 4.5 万、1200 kW = 8.0 万
    "motor_cost_ev_fixed": 20000,  # 元   电驱总成固定成本（电机+电控+减速器）
    "motor_cost_ev_per_kw": 50,    # 元/kW 电驱边际成本
    "fixed_cost": 80000,        # 元     研发/工厂/物流摊销（估）
}


def engine_mass_kg(displacement_l: float) -> float:
    """
    发动机整机质量（kg，SPEC §10.3）

    分两段：3.0 L 以内每升 35 kg（正常排量区，变化平缓）；
    3.0 L 以上进入多缸大排量，边际质量按 35 + 20×(L−3) 递增——越往后每升加得越多，
    到 6.5 L 约 350 kg（V12 量级），而旧的 65 kg/L 线性会算到 422 kg。
    """
    c = CONSTANTS
    d = max(float(displacement_l or 0), 0.0)
    base = c["engine_mass_per_l"]
    if d <= 3:
        return base * d
    over = d - 3
    return base * d + c["engine_mass_over_coef"] * over * over


def engine_cost_cny(displacement_l: float) -> float:
    """
    发动机 BOM 成本（元，SPEC §10.5）

    3.0 L 以内每升 6500 元（2.0 L ≈ 1.3 万元）；
    3.0 L 以上进入多缸大排量，缸数、缸体工艺、配气机构按二次增长：
    5.0 L 3.25 → 8.05 万，6.5 L 4.22 → 18.93 万。
    """
    c = CONSTANTS
    d = max(float(displacement_l or 0), 0.0)
    base = c["engine_cost_per_l"] * d
    if d <= 3:
        return base
    over = d - 3
    return base + c["engine_cost_over_coef"] * over * over


def powertrain_cost_cny(power_kw: float, is_ev: bool = False) -> float:
    """
    动力总成 BOM 成本（元，SPEC §10.5）

    纯电：电驱总成按「固定 + 每 kW 少量」，不凸增——100 kW 2.5 万 / 200 kW 3.0 万 /
          1200 kW 8.0 万。电机加功率主要是绕组与逆变器加料，边际远小于内燃机。
    燃油 / HEV：200 kW 以内按 120 元/kW；超出部分按 (1 + α·((P−200)/200)²) 凸增，
          高功率内燃机的缸体加强、增压、散热与变速箱匹配都更贵。

    用 is_ev 而不是「排量 > 0」判能源：燃油车可能没声明排量（标定集就没有这一列），
    靠排量推断会把它们算成纯电。
    """
    c = CONSTANTS
    p = max(float(power_kw or 0), 0.0)
    if is_ev:
        return c["motor_cost_ev_fixed"] + c["motor_cost_ev_per_kw"] * p
    linear = p * c["motor_cost_per_kw"]
    knee = c["motor_cost_knee_kw"]
    if p <= knee:
        return linear
    excess = (p - knee) / knee
    return linear * (1 + c["motor_cost_curve_ice"] * excess * excess)


def base_mass(length_mm: int, width_mm: int, height_mm: int,
              battery_kwh: float, motor_power_kw: float,
              displacement_l: float = 0.0, is_ev: bool = True) -> float:
    """
    整备质量估算（SPEC §10.2）

    公式：m = a·(L·W·H) + b·电池容量 + c·功率·[纯电] + d[能源] + e·排量

    物理含义：
    - a·(L·W·H)：车身骨架+覆盖件+玻璃，近似按体积密度算
      （a 单位是 kg/mm³ × 1e6，所以 × L*W*H mm³ × 1e-6 得到 kg）
    - b·电池容量：电池包按 kWh 线性缩放（LFP ≈ 6kg/kWh 含外壳）
    - c·功率：电机+控制器，只对纯电计（is_ev=True）
    - d：固定质量，和尺寸无关的部件（座椅、仪表、线束等）；
      燃油/HEV 用 mass_d_ice，因为它还要养变速箱、传动轴、排气、冷却与发动机附件
    - e·排量：发动机整机质量，燃油/HEV 才有；排量 0 表示未声明，不加质量

    用 is_ev 而不是「排量 > 0」判能源：燃油车可能没声明排量，靠排量推断会漏掉整块燃油固定质量。
    """
    c = CONSTANTS
    # 车身质量：尺寸³ × 密度系数
    body_mass = c["mass_a"] * (length_mm * width_mm * height_mm) * 1e-6
    battery_mass = c["mass_b"] * battery_kwh
    motor_mass = c["mass_c"] * motor_power_kw if is_ev else 0.0
    fixed_mass = c["mass_d"] if is_ev else c["mass_d_ice"]
    engine_mass = engine_mass_kg(displacement_l)
    return body_mass + battery_mass + motor_mass + fixed_mass + engine_mass


def frontal_area(width_mm: int, height_mm: int) -> float:
    """
    迎风面积估算（SPEC §10.3）

    公式：A = 车宽 × 车高 × 经验系数(0.85)

    物理含义：车宽×车高是矩形，实际车头有弧度和倾角，
    用 0.85 系数近似修正。轿车约 0.80，SUV 约 0.90。
    """
    c = CONSTANTS
    return (width_mm / 1000) * (height_mm / 1000) * c["frontal_area_coef"]


def launch_g(power_kw: float, mass_kg: float, is_ev: bool) -> float:
    """
    等效起步加速度（SPEC §10.3）

    纯电：常数（电机扭矩瞬时可用的近似）。
    燃油：随比功率线性上升并封顶——轮胎附着利用率随驱动力提高，
          超过附着极限后加功率毫无作用。取代原来那个 0.419 g 常值
          （常值让 200 kW 以上全部锁死在 7.1 s）。
    """
    c = CONSTANTS
    if is_ev:
        return c["equivalent_launch_g"]
    p2w = power_kw / mass_kg  # kW/kg
    return min(c["launch_g_ice_base"] + c["launch_g_ice_slope"] * p2w,
               c["launch_g_cap"])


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
                        motor_power_kw: float,
                        battery_price_delta: float = 0.0,
                        displacement_l: float = 0.0,
                        is_ev: bool = False) -> float:
    """
    制造成本估算（SPEC §10.5）

    简化模型：车身 + 电池 + 电机 + 发动机 + 固定成本
    真实整车成本还包括智驾、座舱、底盘等，原型先聚焦三大件

    注意：这是 BOM 估算，不是售价。售价由品牌溢价与定价策略决定，
    与成本无稳定关系，因此不在此推导。

    battery_price_delta：电池单价增量（元/kWh），来自配置项
    （如三元锂 NCM 比默认磷酸铁锂 LFP 更贵）。是"相对默认配置"的差值，
    所以默认配置下为 0，不会改变既有的成本结果。

    displacement_l：排量（L），燃油/HEV 才有；排量 0 表示未声明，不计发动机成本
    is_ev：能源类型，决定动力总成走电驱还是内燃机成本曲线（不能靠排量推断，
           标定集的燃油车没有排量列）
    """
    c = CONSTANTS
    body_cost = curb_mass_kg * c["base_body_cost_per_kg"]
    battery_unit_price = c["battery_cost_per_kwh"] + battery_price_delta
    battery_cost = battery_kwh * battery_unit_price
    motor_cost = powertrain_cost_cny(motor_power_kw, is_ev)
    engine_cost = engine_cost_cny(displacement_l)
    return body_cost + battery_cost + motor_cost + engine_cost + c["fixed_cost"]


def simulate(
    length_mm: int = 4700,
    width_mm: int = 1850,
    height_mm: int = 1440,
    battery_kwh: float = 75.0,
    motor_power_kw: float = 200.0,
    cd: float = 0.22,
    is_ev: bool = True,
    engine_displacement_l: float = 0.0,
    config: dict | None = None,
) -> dict:
    """
    仿真主函数：输入 11 个滑块参数 + 配置选择，输出全部派生量

    当前只接了最核心的 7 个尺寸/动力参数（先跑通公式），后续补：
    - 轴距、离地间隙、溜背角、轮径（影响车身尺寸和车重）

    engine_displacement_l 只对燃油 / HEV 生效（is_ev=False）：
    排量 → 发动机整机质量（影响破百）与发动机 BOM（影响成本）。
    功率不再由排量推——motor_power_kw 已经是动力总成功率输入，
    再按升功率折算会重复计算，所以这里只走质量与成本两条通道。
    排量 0 表示未声明，此时结果与接入前完全一致，标定基线不受影响。

    is_ev=False 时按燃油车处理：无电池能耗，破百用燃油起步系数

    config：配置选择，格式 {配置项 id: 选项 id}，如 {"motor_layout": "dual_awd"}。
    - 不传或传 None → 完全按标定基线计算，effects 不参与（evaluate/calibrate 走这条路）
    - 传入 dict（哪怕是空 dict）→ 用 options.yaml 的默认值补齐后，
      把"相对默认配置"的增量叠加到质量/功率/风阻/续航/电池单价上。
      空 dict 等价于"全默认配置"，增量全为 0，结果与不传 config 的物理量一致。
    """
    c = CONSTANTS

    # ===== 第一步：把配置 effects 折算成增量（没有配置时全为 0）=====
    cfg = None
    if config is not None:
        # 延迟导入：evaluate.py / calibrate.py 不传 config 时不依赖 pyyaml
        from config_engine import config_effects
        cfg = config_effects(config)
        if cfg["errors"]:
            raise ValueError("配置非法：" + "；".join(cfg["errors"]))

    weight_delta = cfg["weight_delta"] if cfg else 0.0
    power_delta = cfg["power_delta"] if cfg else 0.0
    cd_delta = cfg["cd_delta"] if cfg else 0.0
    range_multiplier = cfg["range_multiplier"] if cfg else 1.0
    battery_price_delta = cfg["battery_price_delta"] if cfg else 0.0

    # 配置改的是"电机/发动机功率"，所以叠加在输入功率上
    power_kw = motor_power_kw + power_delta
    # 风阻系数限幅到物理合理区间：0.15（极低风阻概念车）~ 0.60（方盒子越野车）
    cd_eff = min(max(cd + cd_delta, 0.15), 0.60)

    # 排量只对燃油 / HEV 生效：纯电没有发动机。
    # （增程 / 插混按 is_ev 口径归到纯电侧，这是本引擎既有的简化，见 ARCH 3.2）
    disp_l = 0.0 if is_ev else max(float(engine_displacement_l or 0.0), 0.0)

    # ===== 第二步：派生物理量 =====
    # 整备质量 = 标定模型的基线质量 + 配置带来的重量增减
    curb_mass = base_mass(length_mm, width_mm, height_mm,
                          battery_kwh, power_kw, disp_l, is_ev=is_ev) + weight_delta
    area = frontal_area(width_mm, height_mm)

    if is_ev:
        acc = acceleration_0_100(power_kw, curb_mass, cd_eff, area)
        cons = consumption_per_100km(cd_eff, area, curb_mass)
        # 续航乘数：电池化学体系差异（如 LFP 比 NCM 略短），相对默认配置
        rng = round(range_cltc(battery_kwh, cons) * range_multiplier, 0)
    else:
        # 燃油车：发动机功率经变速箱到车轮，效率按传动效率算；
        # 起步上限按比功率现算（不再是常数）
        acc = acceleration_0_100(power_kw, curb_mass, cd_eff, area,
                                 launch_g=launch_g(power_kw, curb_mass, False),
                                 eta=c["eta_transmission"])
        cons = 0.0
        rng = 0.0

    cost = manufacturing_cost(curb_mass, battery_kwh, power_kw,
                              battery_price_delta, disp_l, is_ev)

    result = {
        "curb_weight_kg": round(curb_mass, 0),
        "frontal_area_m2": round(area, 2),
        "acceleration_0_100s": acc,
        "consumption_kwh_per_100km": cons,
        "range_cltc_km": rng,
        "manufacturing_cost_cny": round(cost, 0),
        "manufacturing_cost_wan": round(cost / 10000, 1),
    }

    # 有配置时，把增量与校验信息一并返回，方便前端解释"差在哪"
    if cfg is not None:
        result["config"] = {
            "weight_delta_kg": cfg["weight_delta"],
            "power_delta_kw": cfg["power_delta"],
            "cd_delta": cfg["cd_delta"],
            "range_multiplier": cfg["range_multiplier"],
            "battery_price_delta_per_kwh": cfg["battery_price_delta"],
            # 配置价差：选装价格合计（相对默认配置），只展示，不计入 BOM 成本
            "price_delta_cny": cfg["price_delta"],
            "config_score": cfg["config_score"],
        }
    return result


# ============ 调试入口 ============
if __name__ == "__main__":
    print("=" * 60)
    print("car-sandbox Python 物理引擎原型")
    print("=" * 60)

    # 用标定集里的 Model 3 参数跑（官方值来自 data/cars.csv）
    test_input = {
        "length_mm": 4720,
        "width_mm": 1848,
        "height_mm": 1442,
        "battery_kwh": 78.4,
        "motor_power_kw": 225.0,
        "cd": 0.22,
    }
    official = {"破百": 5.2, "续航": 830.0, "售价": 25.95}

    print(f"\n输入参数（特斯拉 Model 3 2027款 长续航后驱）：")
    for k, v in test_input.items():
        print(f"  {k:20s} = {v}")

    result = simulate(**test_input)

    print(f"\n仿真结果：")
    print(f"  整备质量              = {result['curb_weight_kg']:.0f} kg  (官方: 1760)")
    print(f"  迎风面积              = {result['frontal_area_m2']} m²")
    print(f"  破百加速              = {result['acceleration_0_100s']} s  (官方: 5.2)")
    print(f"  CLTC 能耗             = {result['consumption_kwh_per_100km']} kWh/100km")
    print(f"  CLTC 续航             = {result['range_cltc_km']:.0f} km  (官方: 830)")
    print(f"  制造成本(BOM估算)     = {result['manufacturing_cost_wan']} 万元")
    print(f"  官方指导价(真实数据)  = {official['售价']} 万元")
    premium = official["售价"] - result["manufacturing_cost_wan"]
    print(f"  品牌溢价空间          = {premium:.1f} 万元（售价 − 成本，非模型输出）")

    # 误差分析：只对比有官方真值的物理量
    print(f"\n误差分析 vs 官方值：")
    errors = {
        "破百": (result["acceleration_0_100s"] - official["破百"]) / official["破百"] * 100,
        "续航": (result["range_cltc_km"] - official["续航"]) / official["续航"] * 100,
    }
    for name, err_pct in errors.items():
        flag = "✅ 合理" if abs(err_pct) < 15 else "⚠️  超 15%"
        print(f"  {name}: {err_pct:+.1f}%  {flag}")

    # ===== 配置 effects 演示 =====
    # 同一个车身尺寸，只改配置，看数字往哪个方向动
    print("\n" + "=" * 60)
    print("配置 effects 演示（同一台车，换配置）")
    print("=" * 60)

    # 经济取向：前驱 + 扭力梁 + 织物座椅 + 经济电池品牌
    eco_config = {
        "drivetrain": "fwd",
        "rear_suspension": "torsion",
        "wheel_style": "w1",
        "seat_material": "fabric",
        "battery_brand": "byd",
    }
    # 性能取向：双电机四驱 + 空气悬架 + 大轮毂 + 高性能电池 + 全套智驾/音响
    perf_config = {
        "motor_layout": "dual_awd",
        "drivetrain": "awd",
        "elastic_element": "air",
        "damper": "cdc",
        "wheel_style": "w4",
        "spoiler_kit": "has_kit",
        "battery_chemistry": "ncm",
        "lidar_count": "one",
        "adas_level": "city_noa",
        "adas_solution": "huawei_qiankun",
        "seat_material": "nappa",
        "seat_function": "massage",
        "audio_brand": "burmester",
        "speaker_count": "sp20",
        "paint": "matte",
    }

    # 自检：空配置（全默认）的物理量必须与不传配置完全一致
    base_r = simulate(**test_input)
    default_r = simulate(**test_input, config={})
    assert base_r["curb_weight_kg"] == default_r["curb_weight_kg"], "空配置污染了质量"
    assert base_r["acceleration_0_100s"] == default_r["acceleration_0_100s"], "空配置污染了破百"
    assert base_r["range_cltc_km"] == default_r["range_cltc_km"], "空配置污染了续航"
    print("✅ 自检：空配置（全默认）与标定基线完全一致")

    # 自检：排量只对燃油 / HEV 生效，纯电必须完全无视它
    ev_disp = simulate(**test_input, engine_displacement_l=2.0)
    assert ev_disp == base_r, "纯电被排量影响了"
    ice0 = simulate(**test_input, is_ev=False)
    ice2 = simulate(**test_input, is_ev=False, engine_displacement_l=2.0)
    # 期望值从 engine_mass_kg 现算，避免再写死常数（35 kg/L 改动后这里曾残留旧值 130）
    assert ice2["curb_weight_kg"] - ice0["curb_weight_kg"] == round(engine_mass_kg(2.0)), "排量没进整备质量"
    assert ice2["manufacturing_cost_cny"] > ice0["manufacturing_cost_cny"], "排量没进成本"
    print("✅ 自检：排量只对燃油生效（纯电填 2.0 L 与不填逐位一致）")
    print(f"   燃油 0.0 L → {ice0['curb_weight_kg']:.0f} kg / "
          f"{ice0['acceleration_0_100s']:.2f}s / {ice0['manufacturing_cost_wan']} 万")
    print(f"   燃油 2.0 L → {ice2['curb_weight_kg']:.0f} kg / "
          f"{ice2['acceleration_0_100s']:.2f}s / {ice2['manufacturing_cost_wan']} 万")

    # 第一行用"空配置=全默认"，这样配置价差/丰富度也有值可对比；
    # 上面已断言它与不传 config 的物理量完全一致
    runs = [("出厂（全默认）", default_r), ("经济取向", simulate(**test_input, config=eco_config)),
            ("性能取向", simulate(**test_input, config=perf_config))]

    header = f"{'配置':<12}{'整备质量':>10}{'破百':>8}{'续航':>8}{'成本':>8}{'配置价差':>10}{'丰富度':>8}"
    print("\n" + header)
    print("-" * len(header) * 2)
    for label, r in runs:
        cfg = r.get("config", {})
        price_delta = cfg.get("price_delta_cny", 0) / 10000
        score = cfg.get("config_score", 0)
        print(f"{label:<12}{r['curb_weight_kg']:>9.0f}kg"
              f"{r['acceleration_0_100s']:>7.2f}s"
              f"{r['range_cltc_km']:>7.0f}km"
              f"{r['manufacturing_cost_wan']:>7.1f}万"
              f"{price_delta:>+9.1f}万"
              f"{score:>8.0f}")

    print("\n说明：")
    print("  · 整备质量/破百/续航/成本 均为引擎计算值，口径见 docs/SPEC.md §10")
    print("  · 配置价差是选装价格合计（相对默认配置），只展示，不计入 BOM 成本")
    print("  · 丰富度是 effects.config_score 累加，仅用于展示配置档次")
    print(f"\n性能取向的增量明细：{runs[2][1]['config']}")
