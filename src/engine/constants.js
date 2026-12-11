/**
 * 物理常数与车型系数（JS 侧）
 *
 * 唯一来源：scripts/simulate.py 的 CONSTANTS 字典（用 6 款真实车标定过）。
 * 这里是**翻译**，不是重新设计：改任何值都必须先在 Python 侧改，并重跑
 * calibrate.py + evaluate.py，再同步到本文件。否则前后端会算出两台不同的车。
 *
 * 单位：kg / m / s / kW / kWh / 元
 */
export const CONSTANTS = {
  // ===== 物理常数 =====
  rho_air: 1.225,          // kg/m³  空气密度（标准大气压 15°C）
  gravity: 9.81,           // m/s²   重力加速度
  dt: 0.01,                // s      欧拉积分步长

  // ===== 效率 =====
  eta_motor: 0.92,         // —      电机效率（含逆变器）
  eta_battery: 0.95,       // —      电池放电效率
  eta_transmission: 0.97,  // —      传动效率（单速变速箱）

  // ===== 滚动摩擦 =====
  rolling_coefficient: 0.015, // —   滚动阻力系数（沥青路面）

  // ===== 等效起步加速度（电机扭矩 → 轮边驱动力 → 等效 g）=====
  equivalent_launch_g: 0.588,     // 纯电，3 款纯电拟合误差 6.8%
  equivalent_launch_g_ice: 0.419, // 燃油，3 款燃油拟合误差 12.8%

  // ===== 迎风面积经验系数 =====
  frontal_area_coef: 0.85, // 迎风面积 ≈ 车宽 × 车高 × 此系数

  // ===== 质量模型（SPEC §10.2：m = a·L·W·H + b·电池 + c·功率 + d）=====
  mass_a: 0.023433,        // 车身体积系数（拟合值，误差 8.3%）
  mass_b: 6.0,             // kg/kWh  电池包密度（锁定，行业 5.5~6.5）
  mass_c: 0.8,             // kg/kW   电机+控制器（锁定，行业 0.6~1.0）
  mass_d: 1090.8,          // kg      固定质量（拟合值：座椅/内饰/玻璃/线束等）

  // ===== 发动机（只在 is_ev=false 时计，纯电没有发动机）=====
  // 2.0 L 四缸整机含缸体、缸盖、曲轴、进排气歧管约 130 kg，取 65 kg/L 线性近似
  engine_mass_per_l: 65.0, // kg/L    发动机整机质量
  engine_cost_per_l: 6500, // 元/L    发动机 BOM（2.0 L ≈ 1.3 万元）

  // ===== 能耗模型（CLTC 循环）=====
  cltc_drive_cycle_factor: 0.971, // CLTC 台架 vs 稳态巡航能耗倍率（拟合值，误差 3.8%）
  cltc_avg_speed: 33.6,    // km/h  CLTC 循环平均速度
  cltc_distance: 11.3,     // km    一个 CLTC 循环里程

  // ===== 电池可用率 =====
  usable_battery_ratio: 0.95, // 可用电量 / 标称容量（留 5% 缓冲）

  // ===== 成本模型（BOM 估算，不是售价）=====
  base_body_cost_per_kg: 35, // 元/kg   车身材料成本
  battery_cost_per_kwh: 500, // 元/kWh  电池成本（LFP 平均）
  motor_cost_per_kw: 120,    // 元/kW   电机成本
  fixed_cost: 80000,         // 元      研发/工厂/物流摊销（估）
};
