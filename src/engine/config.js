/**
 * 配置效果聚合器（JS 移植版）
 *
 * 参考实现：scripts/config_engine.py。职责与口径完全一致：
 * 把用户在 options.json 里的选择（如 {motor_layout: 'dual_awd'}）聚合成一组
 * 增量，交给 simulate.js 参与物理计算。
 *
 * 三条不能改的口径（与 Python 侧注释同源）：
 * 1. 只做"数据搬运 + 累加"，不做任何物理计算；
 * 2. 所有增量都**相对"全默认配置"**：全默认 = 零增量 = 标定基线。
 *    若把 effects 当绝对值叠加，默认配置会给每台车凭空加 300+ kg，已标定的精度就废了；
 * 3. 选择可以不完整，缺的项用默认值补齐；校验失败（requires / conflicts）直接报错，
 *    不静默修正。
 *
 * 9 个 effect key 的处理口径：
 * - weight_delta     kg      相对默认累加 → 叠加到整备质量
 * - power_delta      kW      相对默认累加 → 叠加到功率
 * - cd_delta         —       相对默认累加 → 叠加到风阻（引擎里限幅 0.15~0.60）
 * - range_multiplier —       相对默认取比值（连乘）
 * - price_per_kwh    元/kWh  相对默认取差值 → 叠加到电池基价
 * - price_delta      元      相对默认累加 → "配置价差"，只展示，不计入 BOM 成本
 * - config_score     分      绝对累加 → 配置丰富度，仅展示
 * - pack_density     Wh/kg   取选中项 → 仅展示（不参与质量，避免与 mass_b 重复计算）
 * - cold_penalty     —       连乘成低温折损系数 → 仅展示（引擎没有温度输入）
 */

/** 需要"相对默认做减法"的绝对值型 effect */
const DELTA_KEYS = ['weight_delta', 'power_delta', 'cd_delta', 'price_delta', 'price_per_kwh'];

/** 四舍五入到 d 位小数 */
function roundTo(x, d) {
  const p = 10 ** d;
  return Math.round(x * p) / p;
}

/** 建索引：item_id → 配置项；item_id → {choice_id → 选项} */
export function indexItems(items) {
  const byItem = new Map();
  const byChoice = new Map();
  for (const it of items) {
    byItem.set(it.id, it);
    const m = new Map();
    for (const c of it.choices || []) m.set(c.id, c);
    byChoice.set(it.id, m);
  }
  return { byItem, byChoice };
}

/** 全默认选择：{配置项 id: 默认选项 id} */
export function defaultSelection(items) {
  const sel = {};
  for (const it of items) sel[it.id] = it.default;
  return sel;
}

/**
 * 对一个完整选择做原始累加（还没和默认值比较）
 * range_multiplier / cold_factor 是连乘结果，其余是求和结果。
 */
function sumEffects(selection, byChoice) {
  const raw = {};
  for (const k of DELTA_KEYS) raw[k] = 0;
  raw.config_score = 0;
  raw.range_multiplier = 1;
  raw.cold_factor = 1;      // 低温续航折损系数（1 = 不折损）
  raw.pack_density = null;  // Wh/kg，取选中项

  for (const [itemId, choiceId] of Object.entries(selection)) {
    const choice = byChoice.get(itemId)?.get(choiceId);
    // 未知配置项/选项由 checkSelection 报错，这里跳过，避免抛异常打断渲染
    if (!choice) continue;
    const eff = choice.effects || {};

    // 求和型
    for (const key of [...DELTA_KEYS, 'config_score']) {
      if (eff[key] !== undefined) raw[key] += Number(eff[key]);
    }
    // 连乘型
    if (eff.range_multiplier !== undefined) raw.range_multiplier *= Number(eff.range_multiplier);
    if (eff.cold_penalty !== undefined) {
      // yaml 里写成 -0.18 表示"折损 18%"，转成 0.82 的系数
      raw.cold_factor *= 1 + Number(eff.cold_penalty);
    }
    // 取选中项型
    if (eff.pack_density !== undefined) raw.pack_density = Number(eff.pack_density);
  }
  return raw;
}

/**
 * 判断 requires / conflicts 里的引用在当前选择中是否"被触发"。
 *
 * 支持两种写法（options.yaml 里两种都用了）：
 * - "item_id"            该配置项偏离了默认值 → 触发
 * - "item_id_choice_id"  该配置项选中了指定选项 → 触发
 *   （选项 id 本身可能含下划线，所以按"配置项 id + 下划线"做前缀匹配）
 */
function tokenActive(token, selection, byItem, byChoice) {
  // 写法 1：整项引用
  if (byItem.has(token)) {
    return selection[token] !== byItem.get(token).default;
  }
  // 写法 2：配置项 + 选项
  for (const [itemId, choices] of byChoice) {
    const prefix = itemId + '_';
    if (token.startsWith(prefix)) {
      const choiceId = token.slice(prefix.length);
      if (choices.has(choiceId)) return selection[itemId] === choiceId;
    }
  }
  return false;
}

/**
 * 校验选择：未知项 / 未知选项 / requires 不满足 / conflicts 命中
 *
 * @param {object} selection
 * @param {array} items
 * @param {Set<string>|null} only 只对这些配置项做 requires / conflicts 检查（null = 全部）
 *
 * 为什么要有 only：options.yaml 的"默认组合"本身并不逻辑自洽
 * （transmission 默认 at8，而 energy_type 默认 bev；P2 的变速箱本来就不该出现在纯电车上）。
 * 默认值只是界面初始状态，不该被判非法，所以只检查用户显式改动过的项。
 */
export function checkSelection(selection, items, only = null) {
  const { byItem, byChoice } = indexItems(items);
  const errors = [];

  // 1. 未知配置项 / 未知选项
  for (const [itemId, choiceId] of Object.entries(selection)) {
    if (!byItem.has(itemId)) {
      errors.push(`未知配置项: ${itemId}`);
    } else if (!byChoice.get(itemId).has(choiceId)) {
      errors.push(`配置项 ${itemId} 没有选项 ${choiceId}`);
    }
  }

  // 2. requires / conflicts
  for (const [itemId, choiceId] of Object.entries(selection)) {
    if (only !== null && !only.has(itemId)) continue;
    const choice = byChoice.get(itemId)?.get(choiceId);
    if (!choice) continue;
    for (const req of choice.requires || []) {
      if (!tokenActive(req, selection, byItem, byChoice)) {
        errors.push(`${itemId}=${choiceId} 需要先选中 ${req}`);
      }
    }
    for (const con of choice.conflicts || []) {
      if (tokenActive(con, selection, byItem, byChoice)) {
        errors.push(`${itemId}=${choiceId} 与 ${con} 冲突`);
      }
    }
  }
  return errors;
}

/**
 * 把用户选择聚合为"相对默认配置"的效果增量。
 *
 * @param {object} selection 只需写出想改的项，其余自动补默认值
 * @param {array}  items     options.json 的 items
 * @returns {object} 所有键都保证存在，可直接被 simulate.js 使用
 */
export function configEffects(selection = {}, items) {
  const { byItem, byChoice } = indexItems(items);
  const defaults = defaultSelection(items);

  // 补齐默认值；未知配置项不并入，避免污染求和
  const rawSel = selection || {};
  const explicit = new Set(Object.keys(rawSel).filter((k) => byItem.has(k)));
  const full = { ...defaults };
  for (const [itemId, choiceId] of Object.entries(rawSel)) {
    if (byItem.has(itemId)) full[itemId] = choiceId;
  }

  const selRaw = sumEffects(full, byChoice);
  const dftRaw = sumEffects(defaults, byChoice);

  // 校验分两步：
  // a) 对原始选择做"未知配置项 / 未知选项"检查（only = 空集，跳过规则检查）
  // b) 对补齐后的完整选择做 requires / conflicts 检查，但只查用户显式改动的项
  const errors = [
    ...checkSelection(rawSel, items, new Set()),
    ...checkSelection(full, items, explicit),
  ];

  // 相对默认：相加型做减法，连乘型做除法
  return {
    weight_delta: roundTo(selRaw.weight_delta - dftRaw.weight_delta, 2),
    power_delta: roundTo(selRaw.power_delta - dftRaw.power_delta, 2),
    cd_delta: roundTo(selRaw.cd_delta - dftRaw.cd_delta, 3),
    price_delta: roundTo(selRaw.price_delta - dftRaw.price_delta, 0),
    battery_price_delta: roundTo(selRaw.price_per_kwh - dftRaw.price_per_kwh, 0),
    range_multiplier: roundTo(selRaw.range_multiplier / dftRaw.range_multiplier, 4),
    // 以下为绝对量，仅展示/后续使用
    config_score: roundTo(selRaw.config_score, 1),
    pack_density_wh_per_kg: selRaw.pack_density,
    cold_range_factor: roundTo(selRaw.cold_factor, 3),
    // 校验结果
    errors,
  };
}
