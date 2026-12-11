/**
 * 仿真引擎（JS 移植版）
 *
 * 参考实现：scripts/simulate.py（Python，用 6 款真实车标定过）。
 * 本文件只做"翻译"：公式、常数、取整口径逐项对齐，不新增维度、不调参数。
 * 产出的字段与 ARCH 3.3 EngineResult 完全一致。
 *
 * 输入：CarInput（ARCH 3.2）+ 配置选择（ARCH 3.4）
 * 输出：EngineResult（ARCH 3.3）
 *
 * 注意：本文件里的数字全部来自公式，不许出现任何写死的业务数字。
 */
import { CONSTANTS as C } from './constants.js';
import { configEffects } from './config.js';

/** 四舍五入到 d 位小数（与 Python round(x, d) 同口径，仅正数场景使用） */
export function roundTo(x, d) {
  const p = 10 ** d;
  return Math.round(x * p) / p;
}

/**
 * 整备质量估算（SPEC §10.2）
 * m = a·(L·W·H) + b·电池容量 + c·功率 + d + e·排量
 *
 * 物理含义：
 * - a·(L·W·H)：车身骨架+覆盖件+玻璃，近似按体积密度算（× 1e-6 把 mm³ 换成 kg 量级）
 * - b·电池容量：电池包按 kWh 线性缩放（LFP ≈ 6kg/kWh 含外壳）
 * - c·功率：电机+控制器，按 kW 线性缩放
 * - d：与尺寸无关的固定质量（座椅、仪表、线束等）
 * - e·排量：发动机整机质量，燃油/HEV 才有；排量 0 表示未声明，不加质量
 */
export function baseMass(lengthMm, widthMm, heightMm, batteryKwh, motorPowerKw, displacementL = 0) {
  const bodyMass = C.mass_a * (lengthMm * widthMm * heightMm) * 1e-6;
  const engineMass = C.engine_mass_per_l * Math.max(displacementL, 0);
  return bodyMass + C.mass_b * batteryKwh + C.mass_c * motorPowerKw + C.mass_d + engineMass;
}

/**
 * 迎风面积估算（SPEC §10.3）
 * A = 车宽 × 车高 × 0.85（车头有弧度和倾角，用系数近似修正）
 */
export function frontalArea(widthMm, heightMm) {
  return (widthMm / 1000) * (heightMm / 1000) * C.frontal_area_coef;
}

/**
 * 0–100 km/h 破百时间（SPEC §10.3）
 *
 * 欧拉法积分，dt = 0.01s。每秒受力：
 * - F_drive = min(P / (η·v), F_max)  驱动力（功率受限，低速受"等效起步加速度"封顶）
 * - F_drag  = 0.5·ρ·Cd·A·v²          空气阻力（平方增长）
 * - F_roll  = μ·m·g                   滚动阻力（近似恒定）
 * - a = (F_drive − F_drag − F_roll) / m
 *
 * @returns {number} 秒；99.9 是"30 秒内达不到"的哨兵值（与 Python 一致）
 */
export function acceleration0100(motorPowerKw, curbMassKg, cd, areaM2, launchG = null, eta = null) {
  const powerW = motorPowerKw * 1000.0;
  const targetSpeed = 100.0 / 3.6;              // 100 km/h → m/s
  const g = launchG === null ? C.equivalent_launch_g : launchG;
  const eff = eta === null ? C.eta_motor * C.eta_transmission : eta;

  // 最大驱动力 = 等效起步加速度 × 车重 × g（基速以下恒扭矩区的近似）
  const fMax = g * curbMassKg * C.gravity;

  let v = 0.0;  // 当前速度 m/s
  let t = 0.0;  // 当前时间 s

  while (v < targetSpeed) {
    // 起步瞬间直接用最大驱动力；v > 0.1 后按功率除以速度
    const fDrive = v > 0.1 ? Math.min(powerW / (eff * v), fMax) : fMax;
    const fDrag = 0.5 * C.rho_air * cd * areaM2 * v * v;
    const fRoll = C.rolling_coefficient * curbMassKg * C.gravity;
    const a = (fDrive - fDrag - fRoll) / curbMassKg;

    // 极小功率可能算出负加速度：退回 0 以下的区域直接停止积分
    if (a <= 0) break;

    v += a * C.dt;
    t += C.dt;

    // 安全上限：超过 30 秒说明功率/质量太离谱
    if (t > 30.0) return 99.9;
  }
  return roundTo(t, 2);
}

/**
 * CLTC 循环 100km 能耗（kWh/100km，SPEC §10.4）
 *
 * 用 CLTC 平均速度下的风阻 + 滚动阻力算稳态功率，
 * 除以系统效率后再乘工况系数（近似加减速损耗）。
 */
export function consumptionPer100km(cd, areaM2, curbMassKg) {
  const avgSpeedMs = C.cltc_avg_speed / 3.6;

  const fDrag = 0.5 * C.rho_air * cd * areaM2 * avgSpeedMs ** 2;
  const fRoll = C.rolling_coefficient * curbMassKg * C.gravity;
  const powerCruise = (fDrag + fRoll) * avgSpeedMs; // W

  const nForce = powerCruise / avgSpeedMs;          // J/m
  const energyPer100km = (nForce * 100000) / 3.6e6; // kWh/100km

  const efficiency = C.eta_battery * C.eta_motor * C.eta_transmission;
  return roundTo(energyPer100km / efficiency * C.cltc_drive_cycle_factor, 2);
}

/**
 * CLTC 续航：可用电量 / 每百公里能耗 × 100
 * 可用电量 = 标称容量 × 可用率（留 5% 避免过度放电）
 */
export function rangeCltc(batteryKwh, consPer100km) {
  if (consPer100km <= 0) return 0;
  return roundTo((batteryKwh * C.usable_battery_ratio) / consPer100km * 100, 0);
}

/**
 * 制造成本（BOM 估算，SPEC §10.5）
 *
 * 车身 + 电池 + 电机 + 发动机 + 固定摊销。**这是成本，不是售价**：
 * 售价由品牌溢价与定价策略决定，与成本无稳定关系，引擎不推导。
 *
 * batteryPriceDelta：电池单价增量（元/kWh），来自配置项，是"相对默认配置"的差值。
 * displacementL：排量（L），燃油/HEV 才有；排量 0 表示未声明，不计发动机成本。
 */
export function manufacturingCost(curbMassKg, batteryKwh, motorPowerKw, batteryPriceDelta = 0, displacementL = 0) {
  const bodyCost = curbMassKg * C.base_body_cost_per_kg;
  const batteryCost = batteryKwh * (C.battery_cost_per_kwh + batteryPriceDelta);
  const motorCost = motorPowerKw * C.motor_cost_per_kw;
  const engineCost = C.engine_cost_per_l * Math.max(displacementL, 0);
  return bodyCost + batteryCost + motorCost + engineCost + C.fixed_cost;
}

/**
 * 仿真主函数：CarInput + 配置选择 → EngineResult（ARCH 3.3）
 *
 * engine_displacement_l 只对燃油 / HEV 生效（is_ev=false）：
 * 排量 → 发动机整机质量（影响破百）与发动机 BOM（影响成本）。
 * 功率不再由排量推——motor_power_kw 已经是动力总成功率输入，
 * 再按升功率折算会重复计算。
 *
 * @param {object} input CarInput（ARCH 3.2）
 * @param {array}  options options.json 里的配置目录（导出脚本产出）
 * @returns {object} EngineResult
 * @throws {Error} 配置非法时抛错（与 Python 的 ValueError 同语义：不静默修正）
 */
export function simulate(input, options) {
  const {
    length_mm = 4700,
    width_mm = 1850,
    height_mm = 1440,
    battery_kwh = 75,
    motor_power_kw = 200,
    cd = 0.22,
    is_ev = true,
    engine_displacement_l = 0,
    config = null,
  } = input;

  // ===== 第一步：配置 effects 折算成"相对默认配置"的增量 =====
  const cfg = config === null ? null : configEffects(config, options);
  if (cfg && cfg.errors.length) {
    throw new Error('配置非法：' + cfg.errors.join('；'));
  }

  const weightDelta = cfg ? cfg.weight_delta : 0;
  const powerDelta = cfg ? cfg.power_delta : 0;
  const cdDelta = cfg ? cfg.cd_delta : 0;
  const rangeMultiplier = cfg ? cfg.range_multiplier : 1;
  const batteryPriceDelta = cfg ? cfg.battery_price_delta : 0;

  // 配置改的是动力总成功率，叠加在输入功率上
  const powerKw = motor_power_kw + powerDelta;
  // 风阻限幅到物理合理区间：0.15（概念车）~ 0.60（方盒子越野）
  const cdEff = Math.min(Math.max(cd + cdDelta, 0.15), 0.60);

  // ===== 第二步：派生物理量 =====
  // 排量只对燃油 / HEV 生效：纯电没有发动机（增程 / 插混按 is_ev 口径归到纯电侧）
  const dispL = is_ev ? 0 : Math.max(Number(engine_displacement_l) || 0, 0);
  const curbMass = baseMass(length_mm, width_mm, height_mm, battery_kwh, powerKw, dispL) + weightDelta;
  const area = frontalArea(width_mm, height_mm);

  let acc;
  let cons;
  let rng;
  if (is_ev) {
    acc = acceleration0100(powerKw, curbMass, cdEff, area);
    cons = consumptionPer100km(cdEff, area, curbMass);
    // 电池化学体系带来的续航乘数（LFP 略短），相对默认配置
    rng = roundTo(rangeCltc(battery_kwh, cons) * rangeMultiplier, 0);
  } else {
    // 燃油车：功率经变速箱到车轮，效率只算传动；起步系数用燃油标定值
    acc = acceleration0100(powerKw, curbMass, cdEff, area,
      C.equivalent_launch_g_ice, C.eta_transmission);
    cons = 0;
    rng = 0;
  }

  const cost = manufacturingCost(curbMass, battery_kwh, powerKw, batteryPriceDelta, dispL);

  const result = {
    curb_weight_kg: roundTo(curbMass, 0),
    frontal_area_m2: roundTo(area, 2),
    acceleration_0_100s: acc,
    consumption_kwh_per_100km: cons,
    range_cltc_km: rng,
    manufacturing_cost_cny: roundTo(cost, 0),
    manufacturing_cost_wan: roundTo(cost / 10000, 1),
  };

  // 有配置时把增量一并返回，前端用它解释"差在哪"
  if (cfg) {
    result.config = {
      weight_delta_kg: cfg.weight_delta,
      power_delta_kw: cfg.power_delta,
      cd_delta: cfg.cd_delta,
      range_multiplier: cfg.range_multiplier,
      battery_price_delta_per_kwh: cfg.battery_price_delta,
      // 配置价差：选装价格合计（相对默认），只展示，不计入 BOM 成本
      price_delta_cny: cfg.price_delta,
      config_score: cfg.config_score,
    };
  }
  return result;
}
