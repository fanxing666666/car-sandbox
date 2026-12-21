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
 * m = a·(L·W·H) + b·电池容量 + c·功率·[纯电] + d[能源] + e·排量
 *
 * 物理含义：
 * - a·(L·W·H)：车身骨架+覆盖件+玻璃，近似按体积密度算（× 1e-6 把 mm³ 换成 kg 量级）
 * - b·电池容量：电池包按 kWh 线性缩放（LFP ≈ 6kg/kWh 含外壳）
 * - c·功率：电机+控制器，只对纯电计（isEv=true）
 * - d：与尺寸无关的固定质量（座椅、仪表、线束等）；
 *   燃油/HEV 用 mass_d_ice，因为它还要养变速箱、传动轴、排气、冷却与发动机附件
 * - e·排量：发动机整机质量，燃油/HEV 才有；排量 0 表示未声明，不加质量
 *
 * 用 isEv 而不是「排量 > 0」判能源：燃油车可能没声明排量，靠排量推断会漏掉整块燃油固定质量。
 */
export function baseMass(lengthMm, widthMm, heightMm, batteryKwh, motorPowerKw, displacementL = 0, isEv = true) {
  const bodyMass = C.mass_a * (lengthMm * widthMm * heightMm) * 1e-6;
  const engineMass = engineMassKg(displacementL);
  const motorMass = isEv ? C.mass_c * motorPowerKw : 0;
  const fixedMass = isEv ? C.mass_d : C.mass_d_ice;
  return bodyMass + C.mass_b * batteryKwh + motorMass + fixedMass + engineMass;
}

/**
 * 发动机整机质量（kg，SPEC §10.3）
 *
 * 分两段：3.0 L 以内每升 35 kg（正常排量区，变化平缓）；
 * 3.0 L 以上进入多缸大排量，边际质量按 35 + 20×(L−3) 递增——越往后每升加得越多，
 * 到 6.5 L 约 350 kg（V12 量级），而旧的 65 kg/L 线性会算到 422 kg。
 */
export function engineMassKg(displacementL) {
  const d = Math.max(Number(displacementL) || 0, 0);
  const base = C.engine_mass_per_l; // 35 kg/L
  if (d <= 3) return base * d;
  const over = d - 3;
  return base * d + C.engine_mass_over_coef * over * over;
}

/**
 * 迎风面积估算（SPEC §10.3）
 * A = 车宽 × 车高 × 0.85（车头有弧度和倾角，用系数近似修正）
 */
export function frontalArea(widthMm, heightMm) {
  return (widthMm / 1000) * (heightMm / 1000) * C.frontal_area_coef;
}

/**
 * 等效起步加速度（SPEC §10.3）
 *
 * 纯电：常数（电机扭矩瞬时可用的近似）。
 * 燃油：随比功率线性上升并封顶——轮胎附着利用率随驱动力提高，
 *       但超过附着极限后加功率毫无作用，所以慢车由功率决定、快车由轮胎决定。
 *       这取代了原来那个 0.419 g 的常值：常值让 200 kW 以上全部锁死在 7.1 s。
 */
export function launchG(powerKw, massKg, isEv) {
  if (isEv) return C.equivalent_launch_g;
  const p2w = powerKw / massKg; // kW/kg
  return Math.min(C.launch_g_ice_base + C.launch_g_ice_slope * p2w, C.launch_g_cap);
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
/**
 * 发动机 BOM 成本（SPEC §10.5）
 *
 * 3.0 L 以内线性 6500 元/L；3.0 L 以上叠加 quadratic 项——缸数、缸体工艺、
 * 配气与冷却系统的增量不是线性的，6.5 L（V12 量级）从 4.22 万涨到 18.93 万。
 */
export function engineCostCny(displacementL) {
  const d = Math.max(Number(displacementL) || 0, 0);
  const base = C.engine_cost_per_l * d;
  if (d <= 3) return base;
  const over = d - 3;
  return base + C.engine_cost_over_coef * over * over;
}

/**
 * 动力总成 BOM 成本（SPEC §10.5）
 *
 * 纯电：电驱总成按「固定 + 每 kW 少量」，不凸增——100 kW 2.5 万 / 200 kW 3.0 万 /
 *       1200 kW 8.0 万。电机加功率主要是绕组与逆变器加料，边际远小于内燃机。
 * 燃油 / HEV：200 kW 以内按 120 元/kW；超出部分按 (1 + α·((P−200)/200)²) 凸增，
 *       高功率内燃机的缸体加强、增压、散热与变速箱匹配都更贵。
 *
 * 用 isEv 而不是「排量 > 0」判能源：燃油车可能没声明排量（标定集就没有这一列），
 * 靠排量推断会把它们算成纯电。
 */
export function powertrainCostCny(powerKw, isEv = false) {
  const p = Math.max(Number(powerKw) || 0, 0);
  if (isEv) return C.motor_cost_ev_fixed + C.motor_cost_ev_per_kw * p;
  const linear = p * C.motor_cost_per_kw;
  if (p <= C.motor_cost_knee_kw) return linear;
  const excess = (p - C.motor_cost_knee_kw) / C.motor_cost_knee_kw;
  return linear * (1 + C.motor_cost_curve_ice * excess * excess);
}

export function manufacturingCost(curbMassKg, batteryKwh, motorPowerKw, batteryPriceDelta = 0, displacementL = 0, isEv = false) {
  const bodyCost = curbMassKg * C.base_body_cost_per_kg;
  const batteryCost = batteryKwh * (C.battery_cost_per_kwh + batteryPriceDelta);
  const motorCost = powertrainCostCny(motorPowerKw, isEv);
  const engineCost = engineCostCny(displacementL);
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
  const curbMass = baseMass(length_mm, width_mm, height_mm, battery_kwh, powerKw, dispL, is_ev) + weightDelta;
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
    // 燃油车：功率经变速箱到车轮，效率只算传动；起步上限按比功率现算
    acc = acceleration0100(powerKw, curbMass, cdEff, area,
      launchG(powerKw, curbMass, false), C.eta_transmission);
    cons = 0;
    rng = 0;
  }

  const cost = manufacturingCost(curbMass, battery_kwh, powerKw, batteryPriceDelta, dispL, is_ev);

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
