/**
 * 车型匹配引擎（JS 移植版，板块 5）
 *
 * 参考实现：scripts/match.py + data/match_weights.yaml（板块 3，已验收）。
 * 本文件只做"翻译"：算法、口径、取整、排序逐项对齐，不新增维度、不调权重。
 * 产出的字段与 docs/ARCH.md 3.5 的 MatchResult 完全一致。
 *
 * 算法（ARCH 3.5）：
 *   8 维加权欧氏距离
 *   zᵢ = |用户值 − 真实车值| / (norm_hi − norm_lo)，截断到 [0,1]
 *   d² = Σ wᵢ·zᵢ² / Σ wᵢ（分母只算"本次实际参与的维度"）
 *   similarity = 1 − √d² ∈ [0,1]，越大越像
 *
 * 匹配范围（ARCH 3.5.1，2026-12-16 新增）：
 *   主推荐只在"同能源类型"的候选里排（严格同类型 → 同大类 → 全库 逐级降级），
 *   再单独看"跨能源类型里最像的那台"：按可比维度子集算差异，超过同类型第 1 名
 *   cross_min_similarity_gap 才输出 cross_energy_match（否则为 null）。
 *
 * 四条不能改的口径（与 Python 侧注释同源）：
 * 1. 权重、归一化区间、售价降权系数、价带倍率、达标阈值全部来自 data/match_data.json
 *    （由 scripts/export_match.py 从 match_weights.yaml 导出），JS 里不写死任何口径数字；
 * 2. 归一化用**固定基准区间**，不用库内 min/max，否则库扩容后同一台车的相似度整体漂移；
 * 3. 售价维度权重 × price_dim_weight_factor（其他维度的一半）；用户车没有单点售价，
 *    只有价带 [成本, 成本 × 1.55]，真实车落带内则价格差 0；
 * 4. 非纯电（is_ev=false 或 battery_kwh≤0）的电池 / 续航两维**不参与**，等同 missing，
 *    不按 0 算——否则燃油车必然匹配到最便宜的小排量油车。
 *
 * 纯函数：同样输入必得同样输出（排序带 car_id 兜底，无随机数、无时间戳）。
 */
import { configEffects } from '../engine/config.js';
import { roundTo } from '../engine/simulate.js';

/** CarInput 缺省值（ARCH 3.2 的默认滑杆位置）：key 缺失时按契约默认值参与匹配 */
const CAR_INPUT_DEFAULTS = {
  length_mm: 4700,
  width_mm: 1850,
  height_mm: 1440,
  wheelbase_mm: 2875,
  battery_kwh: 75,
  motor_power_kw: 200,
  cd: 0.22,
  is_ev: true,
};

/** config.seat_layout → 座位数（ARCH 3.3 seats 字段的映射来源） */
const SEAT_LAYOUT_MAP = { s4: 4, s5: 5, s6: 6, s7: 7 };
/** 按电驱起步近似为纯电的能源类型（ARCH 3.2） */
const EV_ENERGY_TYPES = new Set(['bev', 'erev', 'phev']);
/** 按燃油处理的能源类型 */
const ICE_ENERGY_TYPES = new Set(['ice', 'hev']);

/** 能源类型的全部取值（ARCH 3.2 CarInput.config.energy_type 的枚举） */
const ENERGY_TYPES = ['bev', 'phev', 'erev', 'hev', 'ice'];
/** 匹配范围的降级链（ARCH 3.5.1）：严格同类型 → 同大类 → 全库 */
const DEGRADE_ORDER = ['same_type', 'same_group', 'all'];

/** 取数字；缺失/非数 → fallback（对应 Python 的 dict.get(key, default)） */
function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

// ============================================================
// 一、权重折算
// ============================================================

/**
 * 把"档位权重 × 档内相对权重"折算成每个维度的实际权重（不含缺失维度的再归一化）
 *
 * 与 match.py 的 compute_dim_weights 逐行对应：
 * 1. 档内按 weight 比例分该档的权重；
 * 2. 售价维度再乘 price_dim_weight_factor（降权）；
 * 3. 最后统一除以总和，保证权重和为 1。
 *
 * @param {object} cfg data/match_data.json
 * @returns {Object<string, number>} metric → 权重
 */
export function computeDimWeights(cfg) {
  const specs = cfg.dimensions;
  const profile = cfg.profile;
  const priceFactor = Number(cfg.match.price_dim_weight_factor);

  const groupWeightSum = {};
  for (const s of specs) {
    groupWeightSum[s.group] = (groupWeightSum[s.group] || 0) + Number(s.weight);
  }

  const raw = {};
  for (const s of specs) {
    let w = (Number(profile[s.group]) * Number(s.weight)) / groupWeightSum[s.group];
    if (s.price_dim) w *= priceFactor;
    raw[s.metric] = w;
  }

  const total = Object.values(raw).reduce((sum, w) => sum + w, 0);
  const out = {};
  for (const [m, w] of Object.entries(raw)) out[m] = w / total;
  return out;
}

// ============================================================
// 二、用户车 → 匹配向量
// ============================================================

/**
 * 判断用户车是否按纯电处理（ARCH 3.2）
 * 优先级：显式 is_ev > config.energy_type 映射 > CarInput 默认 true
 */
function resolveIsEv(carInput) {
  if (carInput.is_ev !== undefined && carInput.is_ev !== null) return Boolean(carInput.is_ev);
  const config = carInput.config || {};
  const etype = String(config.energy_type || '').trim();
  if (EV_ENERGY_TYPES.has(etype)) return true;
  if (ICE_ENERGY_TYPES.has(etype)) return false;
  return Boolean(CAR_INPUT_DEFAULTS.is_ev);
}

/**
 * 能源类型 → 大类映射（来自 match_data.json 的 energy.groups）
 * @returns {Object<string, string>} 能源类型 → 大类名
 */
function typeToGroup(energyCfg) {
  const out = {};
  for (const [g, types] of Object.entries(energyCfg?.groups || {})) {
    for (const t of types) out[t] = g;
  }
  return out;
}

/**
 * 用户车的能源类型（ARCH 3.5.1）
 *
 * 优先级：CarInput.energy_type > config.energy_type > is_ev 映射（true → bev / false → ice）。
 * 未知取值静默回落，不抛错——匹配是展示层功能，不该因为一个拼错的枚举整块挂掉。
 */
function resolveEnergyType(carInput) {
  const explicit = String(carInput.energy_type || '').trim();
  if (ENERGY_TYPES.includes(explicit)) return explicit;
  const cfgType = String((carInput.config || {}).energy_type || '').trim();
  if (ENERGY_TYPES.includes(cfgType)) return cfgType;
  return resolveIsEv(carInput) ? 'bev' : 'ice';
}

/**
 * 三级候选集（key 与 DEGRADE_ORDER 一致）
 *
 * same_type  ：能源类型完全相同（库里没有该类型 → 空集，自动降级）
 * same_group ：同能源大类（bev/phev/erev 或 ice/hev）
 * all        ：全库
 */
function candidateLevels(energyType, library, energyCfg) {
  const group = typeToGroup(energyCfg)[energyType] || '';
  const groupTypes = new Set((energyCfg?.groups || {})[group] || []);
  return {
    same_type: library.filter((c) => c.energy_type === energyType),
    same_group: library.filter((c) => groupTypes.has(c.energy_type)),
    all: [...library],
  };
}

/** 按降级链取第一级"候选数 ≥ minCandidates"的范围；全都不满足时退回全库 */
function pickScope(levels, minCandidates) {
  for (const level of DEGRADE_ORDER) {
    if (levels[level].length >= minCandidates) return { level, cars: levels[level] };
  }
  return { level: 'all', cars: levels.all };
}

/**
 * 用户车座位数（ARCH 3.3 的 seats 字段 = config.seat_layout 映射，默认 5）
 * 优先级：engineResult.seats > config.seat_layout > 5
 */
function resolveSeats(carInput, engineResult) {
  const seats = engineResult?.seats;
  if (seats !== undefined && seats !== null) return Number(seats);
  const layout = String((carInput.config || {}).seat_layout || '').trim();
  if (layout in SEAT_LAYOUT_MAP) return SEAT_LAYOUT_MAP[layout];
  return 5;
}

/**
 * 用户车实际功率 = 滑杆功率 + 配置功率增量
 *
 * 增量相对默认配置算（config_engine 口径），全默认时增量为 0，
 * 所以不传 config 与传 {} 得到同一结果。
 */
function resolvePowerKw(carInput, options) {
  let power = num(carInput.motor_power_kw, CAR_INPUT_DEFAULTS.motor_power_kw);
  if (carInput.config !== undefined && carInput.config !== null) {
    const cfg = configEffects(carInput.config, options);
    power += Number(cfg.power_delta);
  }
  return power;
}

/**
 * 用户车 → 8 维向量
 *
 * values[m] 为 null 表示该维度对这台用户车不适用（例如燃油车的电池 / 续航）。
 * 售价维度恒为 null：用户车没有单点售价，改用价带（见 priceBand）。
 */
export function buildUserVector(carInput, engineResult, options) {
  const isEv = resolveIsEv(carInput);
  const battery = num(carInput.battery_kwh, CAR_INPUT_DEFAULTS.battery_kwh);

  const values = {
    length_mm: num(carInput.length_mm, CAR_INPUT_DEFAULTS.length_mm),
    wheelbase_mm: num(carInput.wheelbase_mm, CAR_INPUT_DEFAULTS.wheelbase_mm),
    height_mm: num(carInput.height_mm, CAR_INPUT_DEFAULTS.height_mm),
    power_kw: resolvePowerKw(carInput, options),
    battery_kwh: battery,
    range_cltc_km: Number(engineResult.range_cltc_km),
    price_cny: null, // 用户车没有单点售价，用价带表达
    seats: resolveSeats(carInput, engineResult),
  };

  // 非纯电：电池 / 续航两维直接不参与（等同 missing），不按 0 算
  if (!isEv || battery <= 0) {
    values.battery_kwh = null;
    values.range_cltc_km = null;
  }
  return values;
}

/**
 * 用户车价格带：band = [制造成本, 成本 × price_band_high_factor]
 *
 * 引擎不推导售价（品牌溢价不可建模），所以用一个区间表达不确定性：
 * 真实车售价落进区间就算"价格对得上"，落在区间外才计距离。
 */
export function priceBand(engineResult, cfg) {
  const cost = Number(engineResult.manufacturing_cost_cny);
  const factor = Number(cfg.match.price_band_high_factor);
  return { low: cost, high: cost * factor };
}

// ============================================================
// 三、距离与结构
// ============================================================

/** 固定归一化区间宽度（配置里的 hi − lo），是所有 z 值的分母 */
function normSpan(spec) {
  return Number(spec.norm[1]) - Number(spec.norm[0]);
}

/**
 * 售价差（带外距离，元；带内为 0）
 *
 * 符号沿用 delta = user − car 的口径：
 *   真实车比用户带更贵 → 负值；真实车比用户带更便宜 → 正值
 */
function bandExcess(band, carPrice) {
  if (carPrice < band.low) return band.low - carPrice;
  if (carPrice > band.high) return band.high - carPrice;
  return 0;
}

/** 单维度归一化差值 z ∈ [0,1]（截断：超出基准区间一律按 1 计） */
function zValue(userVal, carVal, spec, band) {
  const span = normSpan(spec);
  const diff = spec.price_dim ? Math.abs(bandExcess(band, carVal)) : Math.abs(userVal - carVal);
  return Math.min(diff / span, 1);
}

/** 输出用的数字：整数就输出整数（718 而不是 718.0），其余保留 2 位 */
function outNumber(x) {
  if (x === null || x === undefined) return null;
  const f = Number(x);
  if (Number.isInteger(f)) return f;
  return roundTo(f, 2);
}

/**
 * 生成结构化差异数组（ARCH 3.5）
 *
 * 每条 diff：维度、双方值、差值、差值百分比、单位、实际权重、是否缺失、是否达标
 * - delta = user − car
 * - 缺失 / 不适用 → delta、delta_pct、within_tolerance 全部为 null
 * - 售价维度：user 为 null，另带 band_low / band_high（元）；带内 delta = 0
 * - weight 是"本候选车这次实际用的权重"（不参与的维度为 0）
 * - 按 |delta_pct| 从大到小排，缺失项排最后
 */
function buildDiffs(userVals, car, participating, dimWeights, participatingWeight,
                    specs, band, tolerancePct) {
  const orderIndex = new Map(specs.map((s, i) => [s.metric, i]));
  const diffs = [];

  for (const spec of specs) {
    const m = spec.metric;
    const weight = participating.includes(m)
      ? roundTo(dimWeights[m] / participatingWeight, 4)
      : 0;

    // ---- 售价维度：用户侧是价带，不是单点 ----
    if (spec.price_dim) {
      const carPrice = car[m];
      const missing = carPrice === null || carPrice === undefined || !participating.includes(m);
      let delta = null;
      let deltaPct = null;
      let within = null;
      if (!missing) {
        const excess = bandExcess(band, Number(carPrice));
        // 价格差统一取整到"元"，不输出 5801.15 这种小数
        delta = Math.round(excess);
        deltaPct = roundTo((excess / Number(carPrice)) * 100, 1);
        within = excess === 0;
      }
      diffs.push({
        metric: m,
        user: null,
        car: outNumber(carPrice),
        delta,
        delta_pct: deltaPct,
        unit: spec.unit,
        weight,
        missing,
        within_tolerance: within,
        band_low: outNumber(roundTo(band.low, 0)),
        band_high: outNumber(roundTo(band.high, 0)),
      });
      continue;
    }

    // ---- 其余 7 维：单值对单值 ----
    const userVal = userVals[m];
    const carVal = car[m];
    const missing = userVal === null || userVal === undefined
      || carVal === null || carVal === undefined;
    let delta = null;
    let deltaPct = null;
    let within = null;
    if (!missing) {
      delta = outNumber(Number(userVal) - Number(carVal));
      if (Number(carVal) !== 0) {
        const pct = ((Number(userVal) - Number(carVal)) / Number(carVal)) * 100;
        deltaPct = roundTo(pct, 1);
        within = Math.abs(pct) <= tolerancePct;
      }
    }
    diffs.push({
      metric: m,
      user: outNumber(userVal),
      car: outNumber(carVal),
      delta,
      delta_pct: deltaPct,
      unit: spec.unit,
      weight,
      missing,
      within_tolerance: within,
    });
  }

  // 排序：有差值的按 |delta_pct| 降序，缺失 / 不适用项排最后，同值按契约维度顺序
  diffs.sort((a, b) => {
    const ga = a.delta_pct === null ? 1 : 0;
    const gb = b.delta_pct === null ? 1 : 0;
    if (ga !== gb) return ga - gb;
    if (ga === 0) {
      const da = -Math.abs(a.delta_pct);
      const db = -Math.abs(b.delta_pct);
      if (da !== db) return da - db;
    }
    return orderIndex.get(a.metric) - orderIndex.get(b.metric);
  });
  return diffs;
}

// ============================================================
// 四、主函数
// ============================================================

/**
 * 逐个候选车算加权距离（ARCH 3.5）
 *
 * z 值一并留在结果里：跨能源卡要在"可比维度子集"上重算 similarity，
 * 必须复用同一批 z，不能另算一遍（否则两边口径会悄悄分叉）。
 */
function scoreCandidates(cars, userVals, specs, dimWeights, band) {
  const scored = [];
  for (const car of cars) {
    const participating = [];
    const zValues = {};
    for (const spec of specs) {
      const m = spec.metric;
      const c = car[m];
      // 售价维度：用户侧不是单点值而是价带，只要真实车有价格就参与
      if (spec.price_dim) {
        if (c === null || c === undefined) continue;
        participating.push(m);
        zValues[m] = zValue(0, Number(c), spec, band);
        continue;
      }
      const u = userVals[m];
      // 任一为空 = 该维度对这台候选车不适用（缺失 / 用户车非纯电），不参与
      if (u === null || u === undefined || c === null || c === undefined) continue;
      participating.push(m);
      zValues[m] = zValue(Number(u), Number(c), spec, band);
    }

    const participatingWeight = participating.reduce((sum, m) => sum + dimWeights[m], 0);
    if (participatingWeight <= 0) continue;
    // 按实际参与维度重新归一化权重（ARCH 3.5）
    const d2 = participating.reduce(
      (sum, m) => sum + dimWeights[m] * zValues[m] ** 2, 0,
    ) / participatingWeight;
    scored.push({
      car,
      distance: Math.sqrt(d2),
      participating,
      participatingWeight,
      zValues,
    });
  }
  return scored;
}

/** 在指定维度子集上算 similarity（同一子集才可比，ARCH 3.5.1） */
function similarityOn(item, metrics, dimWeights) {
  const total = metrics.reduce((sum, m) => sum + dimWeights[m], 0);
  if (total <= 0) return null;
  const d2 = metrics.reduce((sum, m) => sum + dimWeights[m] * item.zValues[m] ** 2, 0) / total;
  return Math.min(Math.max(1 - Math.sqrt(d2), 0), 1);
}

/**
 * 跨能源类型里最值得单独推荐的一台（ARCH 3.5.1）
 *
 * 口径：在"能源类型 ≠ 用户车"的候选里逐台取"用户与它都有值"的可比维度子集，
 * 在**同一子集**上分别算它和同类型第 1 名的 similarity（子集不同就不可比），
 * 差值 ≥ minGap 才算值得推荐；取差值最大的一台，同差值按 car_id 兜底。
 */
function crossEnergyMatch(scoredAll, topItem, userEnergyType, dimWeights, minGap,
                          userVals, specs, band, tolerancePct) {
  const candidates = [];
  for (const item of scoredAll) {
    const car = item.car;
    if (car.energy_type === userEnergyType) continue;
    // 可比子集 = 这台车参与了的维度 ∩ 同类型第 1 名参与了的维度
    const common = item.participating.filter((m) => m in topItem.zValues);
    if (!common.length) continue;
    const simCar = similarityOn(item, common, dimWeights);
    const simTop = similarityOn(topItem, common, dimWeights);
    if (simCar === null || simTop === null) continue;
    const gap = simCar - simTop;
    if (gap < minGap) continue;
    candidates.push({
      car_id: car.id,
      car_name: car.name,
      brand: car.brand,
      energy_type: car.energy_type || '',
      // 注意：similarity / baseline_similarity 是"可比维度子集"口径，
      // 与 matches[].similarity（全参与维度口径）不同源，不能直接对比
      similarity: roundTo(simCar, 4),
      baseline_similarity: roundTo(simTop, 4),
      similarity_gap: roundTo(gap, 4),
      comparable_metrics: common,
      diffs: buildDiffs(
        userVals, car, item.participating, dimWeights,
        item.participatingWeight, specs, band, tolerancePct,
      ),
    });
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => {
    const ga = roundTo(a.similarity_gap, 10);
    const gb = roundTo(b.similarity_gap, 10);
    if (ga !== gb) return gb - ga;
    return a.car_id < b.car_id ? -1 : a.car_id > b.car_id ? 1 : 0;
  });
  return candidates[0];
}

/**
 * 用户车 → Top N 真实车 + 结构化差异（ARCH 3.5 / 3.5.1）
 *
 * @param {object} carInput     CarInput（ARCH 3.2）+ config
 * @param {object} engineResult EngineResult（ARCH 3.3），必须与 carInput 同源
 * @param {array}  library      data/match_data.json 的 library
 * @param {object} cfg          data/match_data.json
 * @param {array}  options      data/options.json 的 items（算配置功率增量用）
 * @param {number} [topN]       覆盖配置里的 top_n
 * @returns {{matches:Array, weights_used:Object, dimension_order:string[],
 *            match_scope:Object, cross_energy_match:Object|null}}
 */
export function match(carInput, engineResult, library, cfg, options, topN) {
  const specs = cfg.dimensions;
  const dimWeights = computeDimWeights(cfg);
  const tolerancePct = Number(cfg.match.within_tolerance_pct);
  const n = topN === undefined || topN === null ? Number(cfg.match.top_n) : Number(topN);
  const energyCfg = cfg.energy || {};

  const userVals = buildUserVector(carInput, engineResult, options);
  const band = priceBand(engineResult, cfg);

  // ---- 1. 全库算距离（跨能源卡要全库，主推荐只取范围内的）----
  const scoredAll = scoreCandidates(library, userVals, specs, dimWeights, band);

  // ---- 2. 匹配范围：同类型 → 同大类 → 全库（ARCH 3.5.1）----
  const energyType = resolveEnergyType(carInput);
  const levels = candidateLevels(energyType, library, energyCfg);
  const scope = pickScope(levels, Number(energyCfg.min_candidates ?? 1));
  const scopeIds = new Set(scope.cars.map((c) => c.id));

  // 距离升序；同距离按 car_id 兜底，保证结果可复现
  const scored = scoredAll.filter((it) => scopeIds.has(it.car.id));
  scored.sort((a, b) => {
    const da = roundTo(a.distance, 10);
    const db = roundTo(b.distance, 10);
    if (da !== db) return da - db;
    return a.car.id < b.car.id ? -1 : a.car.id > b.car.id ? 1 : 0;
  });
  const top = scored.slice(0, n);

  // ---- 3. 组 MatchResult ----
  const matches = top.map((item, i) => {
    const similarity = Math.min(Math.max(1 - item.distance, 0), 1);
    return {
      rank: i + 1,
      car_id: item.car.id,
      car_name: item.car.name,
      brand: item.car.brand,
      similarity: roundTo(similarity, 4),
      diffs: buildDiffs(
        userVals, item.car, item.participating, dimWeights,
        item.participatingWeight, specs, band, tolerancePct,
      ),
    };
  });

  // ---- 4. 跨能源类型的参考车（阈值不到就是 null，不占 matches 名额）----
  const cross = top.length
    ? crossEnergyMatch(
      scoredAll, top[0], energyType, dimWeights,
      Number(energyCfg.cross_min_similarity_gap ?? 0.03),
      userVals, specs, band, tolerancePct,
    )
    : null;

  // weights_used：三档权重在"售价降权 + 归一化"之后的实际占比（三者之和为 1）
  const groupUsed = {};
  for (const g of Object.keys(cfg.profile)) groupUsed[g] = 0;
  for (const spec of specs) groupUsed[spec.group] += dimWeights[spec.metric];
  const weightsUsed = {};
  for (const [g, v] of Object.entries(groupUsed)) weightsUsed[g] = roundTo(v, 4);
  // 四舍五入的残差补到最大的一档，保证输出里三档之和严格为 1
  let biggest = Object.keys(weightsUsed)[0];
  for (const g of Object.keys(weightsUsed)) {
    if (weightsUsed[g] > weightsUsed[biggest]) biggest = g;
  }
  const residual = 1 - Object.values(weightsUsed).reduce((sum, v) => sum + v, 0);
  weightsUsed[biggest] = roundTo(weightsUsed[biggest] + residual, 4);

  return {
    matches,
    weights_used: weightsUsed,
    dimension_order: [...cfg.dimension_order],
    // 本次主推荐实际用的范围（ARCH 3.5.1）：前端用它说明"这 3 辆是从哪个池子里挑的"
    match_scope: {
      energy_type: energyType,
      group: typeToGroup(energyCfg)[energyType] || '',
      level: scope.level,
      candidates: scope.cars.length,
      degraded: scope.level !== DEGRADE_ORDER[0],
    },
    // 跨能源类型的参考车：阈值不到就是 null（不占 matches 名额）
    cross_energy_match: cross,
  };
}
