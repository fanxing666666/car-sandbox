/**
 * 造车台主程序（板块 4）
 *
 * 职责：把滑块 / 配置卡片 ↔ CarInput ↔ 引擎 ↔ 界面 串起来。
 * 不做的事：不做 SVG 车图、不做匹配卡片（板块 5），不调 LLM，不引框架。
 *
 * 数据流（ARCH 第 1 节）：
 *   滑块 / 配置卡片 → CarInput + config → simulate() → EngineResult → 三个数字卡片
 *                                      ↘ encodeState() → URL（刷新可还原）
 */
import { simulate } from './engine/simulate.js';
import { configEffects } from './engine/config.js';
import { DEFAULTS, SLIDERS, clampValue, isEvFromEnergyType } from './state/car_input.js';
import { encodeState, decodeState } from './state/url.js';

const $ = (sel) => document.querySelector(sel);

/** 用户造的车：CarInput 字段 + config（只存"偏离默认"的配置项） */
const state = { ...DEFAULTS, config: {} };

let options = [];              // data/options.json 的 items
let itemsById = new Map();
let configOrder = [];          // options.yaml 顺序，决定 cfg 的编码顺序
let batteryStash = DEFAULTS.battery_kwh; // 切燃油时暂存电量，切回纯电还原
let timer = null;              // 100ms 防抖
let last = { accel: null, range: null, cost: null };

const els = {
  warn: $('#warn'),
  params: $('#panel-params'),
  config: $('#panel-config'),
  extras: $('#extras'),
  fatal: $('#fatal'),
  cards: {
    accel: $('#card-accel'),
    range: $('#card-range'),
    cost: $('#card-cost'),
  },
  values: {
    accel: $('#val-accel'),
    range: $('#val-range'),
    cost: $('#val-cost'),
  },
};

// ============ 启动 ============

async function init() {
  let payload;
  try {
    // 不引构建工具，所以配置目录由一个导出脚本从 options.yaml 生成 JSON（见 scripts/export_options.py）
    const res = await fetch('data/options.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    payload = await res.json();
  } catch (err) {
    showFatal(`配置目录读取失败：${err.message}。请用「python -m http.server」起本地服务后访问，不要直接双击 index.html。`);
    return;
  }

  options = payload.items || [];
  itemsById = new Map(options.map((it) => [it.id, it]));
  configOrder = options.map((it) => it.id);

  // 从 URL 还原（刷新 / 分享链接）
  const restored = decodeState(location.search, (itemId, choiceId) =>
    Boolean(itemsById.get(itemId)?.choices.some((c) => c.id === choiceId)));
  Object.assign(state, restored);
  state.config = restored.config || {};

  // is_ev 的唯一来源是 energy_type（ARCH 3.2）：链接里只写了 cfg、没写 ev 时也要派生正确
  const restoredEnergy = state.config.energy_type
    || itemsById.get('energy_type')?.default || 'bev';
  state.is_ev = isEvFromEnergyType(restoredEnergy);

  // 电池与能源类型对齐：燃油车不带动力电池，否则电池质量会被算两次（已知问题 7）
  if (!state.is_ev) {
    batteryStash = state.battery_kwh > 0 ? state.battery_kwh : DEFAULTS.battery_kwh;
    state.battery_kwh = 0;
  }

  buildParams();
  buildConfig();
  bindTabs();
  render();
}

// ============ 参数（11 个滑块）============

function buildParams() {
  els.params.innerHTML = '';
  for (const s of SLIDERS) {
    const row = document.createElement('div');
    row.className = 'slider-row';
    row.dataset.key = s.key;
    row.innerHTML = `
      <div class="slider-head">
        <span class="slider-label">${s.label}${s.wired ? '' : '<i class="badge" title="引擎尚未接入该参数">不影响结果</i>'}</span>
        <span class="slider-value"><b></b><em>${s.unit}</em></span>
      </div>
      <input type="range" min="${s.min}" max="${s.max}" step="${s.step}" />
      <div class="slider-hint">${s.hint}</div>
    `;

    const input = row.querySelector('input');
    input.addEventListener('input', () => {
      state[s.key] = clampValue(s.key, Number(input.value));
      syncParamViews();
      scheduleRender();
    });

    els.params.appendChild(row);
  }
}

/** 把 state 写回滑块与数值标签（URL 还原、类型切换后都要刷一遍） */
function syncParamViews() {
  for (const s of SLIDERS) {
    const row = els.params.querySelector(`[data-key="${s.key}"]`);
    if (!row) continue;
    const input = row.querySelector('input');
    const label = row.querySelector('.slider-value b');
    const disabled = s.key === 'battery_kwh' && !state.is_ev;

    input.disabled = disabled;
    // 燃油车电池恒为 0；滑块禁用但数值照实显示，避免"看起来还能调"
    input.value = String(state[s.key]);
    label.textContent = s.step < 1 ? Number(state[s.key]).toFixed(2).replace(/0$/, '') : String(state[s.key]);
    if (s.key === 'battery_kwh' && disabled) {
      label.textContent = '0';
      row.querySelector('.slider-hint').textContent = '当前为燃油/HEV，动力电池按 0 计（切回纯电自动还原）';
    } else if (s.key === 'battery_kwh') {
      row.querySelector('.slider-hint').textContent = s.hint;
    }
    row.classList.toggle('dim', disabled);
  }
}

// ============ 配置（33 项卡片）============

function buildConfig() {
  els.config.innerHTML = '';
  // 按 category 分组，组内顺序沿用 options.yaml；P2 六项入库但不渲染（SPEC §9.4）
  const groups = new Map();
  for (const it of options) {
    if (it.tier === 'p2') continue;
    if (!groups.has(it.category)) groups.set(it.category, []);
    groups.get(it.category).push(it);
  }

  for (const [category, items] of groups) {
    const sec = document.createElement('section');
    sec.className = 'cfg-group';
    sec.innerHTML = `<h3>${category}</h3>`;
    for (const it of items) {
      const card = document.createElement('div');
      card.className = 'cfg-item';
      card.dataset.item = it.id;
      card.innerHTML = `
        <div class="cfg-name">${it.name}</div>
        <div class="cfg-choices">${
          it.choices.map((c) => `<button type="button" class="chip" data-choice="${c.id}">${c.name}</button>`).join('')
        }</div>
        <div class="cfg-tags"></div>
      `;
      card.addEventListener('click', (e) => {
        const btn = e.target.closest('.chip');
        if (!btn) return;
        choose(it.id, btn.dataset.choice);
      });
      sec.appendChild(card);
    }
    els.config.appendChild(sec);
  }
  syncConfigViews();
}

/**
 * 选中一个选项
 * 与默认值相同的选择不写进 state.config，这样 URL 永远只带有意义的信息
 */
function choose(itemId, choiceId) {
  const item = itemsById.get(itemId);
  if (!item) return;
  if (choiceId === item.default) delete state.config[itemId];
  else state.config[itemId] = choiceId;

  syncIsEv();
  syncConfigViews();
  syncParamViews();
  scheduleRender();
}

/** 能源类型是 is_ev 的唯一来源（ARCH 3.2），同时管住电池滑块 */
function syncIsEv() {
  const et = state.config.energy_type || itemsById.get('energy_type')?.default || 'bev';
  const ev = isEvFromEnergyType(et);
  if (ev === state.is_ev) return;

  if (ev) {
    state.battery_kwh = batteryStash > 0 ? batteryStash : DEFAULTS.battery_kwh;
  } else {
    batteryStash = state.battery_kwh > 0 ? state.battery_kwh : DEFAULTS.battery_kwh;
    state.battery_kwh = 0;
  }
  state.is_ev = ev;
}

/** 刷新配置卡片的高亮与标签 */
function syncConfigViews() {
  for (const it of options) {
    const card = els.config.querySelector(`[data-item="${it.id}"]`);
    if (!card) continue;
    const picked = state.config[it.id] || it.default;
    for (const btn of card.querySelectorAll('.chip')) {
      btn.classList.toggle('on', btn.dataset.choice === picked);
    }
    const choice = it.choices.find((c) => c.id === picked);
    card.querySelector('.cfg-tags').textContent = (choice?.tags || []).join(' · ');
  }
}

// ============ Tab 切换 ============

function bindTabs() {
  const tabs = document.querySelectorAll('.tab');
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      tabs.forEach((t) => t.classList.toggle('on', t === tab));
      const target = tab.dataset.tab;
      els.params.hidden = target !== 'params';
      els.config.hidden = target !== 'config';
    });
  });
}

// ============ 计算与渲染 ============

function scheduleRender() {
  // ARCH 第 5 节：计算频率 100ms 防抖，避免拖动时每帧重算
  clearTimeout(timer);
  timer = setTimeout(render, 100);
}

/** 跑一次引擎；配置非法时按 ARCH 3.8 只返回 violations，不给性能数字 */
function compute() {
  let effects = null;
  let errors = [];
  try {
    effects = configEffects(state.config, options);
    errors = effects.errors;
    if (errors.length) return { result: null, effects, errors };

    const result = simulate({
      length_mm: state.length_mm,
      width_mm: state.width_mm,
      height_mm: state.height_mm,
      battery_kwh: state.is_ev ? state.battery_kwh : 0,
      motor_power_kw: state.motor_power_kw,
      cd: state.cd,
      is_ev: state.is_ev,
      config: state.config,
    }, options);
    return { result, effects, errors };
  } catch (err) {
    return { result: null, effects, errors: [err.message] };
  }
}

function render() {
  const { result, effects, errors } = compute();
  const legal = errors.length === 0;

  // 警示条：不合法的原因照实说，不静默修正
  els.warn.hidden = legal;
  els.warn.textContent = legal ? '' : '配置不合法：' + errors.join('；');

  paintNumbers(result, legal);
  paintExtras(result, effects, legal);

  // 状态进 URL：只写与默认不同的项，刷新与分享都能还原（ARCH 3.6）
  const qs = encodeState(state, configOrder);
  try {
    history.replaceState(null, '', qs || location.pathname);
  } catch (err) {
    console.warn('[url] 当前环境不允许改地址栏:', err);
  }
}

function paintNumbers(result, legal) {
  // 功率为 0 时车辆不可行驶，破百没有意义（引擎会算出一个极小的假值，前端直接不给数）
  const powerKw = state.motor_power_kw + (result?.config?.power_delta_kw || 0);
  const canDrive = legal && result && powerKw > 0;

  const accel = !canDrive ? '—'
    : result.acceleration_0_100s === 99.9 ? '>30'
      : result.acceleration_0_100s.toFixed(2);
  // 燃油车续航 = 0 表示"这个量不存在"（ARCH 3.3），界面显示"不适用"而不是 0
  const range = !legal || !result ? '—'
    : (state.is_ev ? String(Math.round(result.range_cltc_km)) : '不适用');
  const cost = !legal || !result ? '—' : result.manufacturing_cost_wan.toFixed(1);

  els.values.accel.textContent = accel;
  els.values.range.textContent = range;
  els.values.cost.textContent = cost;

  // 涨跌高亮：利好=绿 / 利空=红（SPEC §19 #12）
  flash(els.cards.accel, last.accel, canDrive ? result.acceleration_0_100s : null, true);
  flash(els.cards.range, last.range, legal && result && state.is_ev ? result.range_cltc_km : null, false);
  flash(els.cards.cost, last.cost, legal && result ? result.manufacturing_cost_wan : null, true);

  last.accel = canDrive ? result.acceleration_0_100s : null;
  last.range = legal && result && state.is_ev ? result.range_cltc_km : null;
  last.cost = legal && result ? result.manufacturing_cost_wan : null;
}

/**
 * 数字变化时闪一下颜色
 * @param {HTMLElement} card
 * @param {number|null} prev 变化前
 * @param {number|null} next 变化后
 * @param {boolean} lowerIsBetter 数值越小越好（破百、成本）
 */
function flash(card, prev, next, lowerIsBetter) {
  card.classList.remove('good', 'bad');
  if (prev === null || next === null || Math.abs(next - prev) < 1e-9) return;
  const better = lowerIsBetter ? next < prev : next > prev;
  card.classList.add(better ? 'good' : 'bad');
  // 动效结束后摘掉类，下一次变化还能触发
  setTimeout(() => card.classList.remove('good', 'bad'), 700);
}

/** 次级信息：整备质量 / 能耗 / 配置价差 / 配置丰富度 */
function paintExtras(result, effects, legal) {
  if (!legal || !result) {
    els.extras.textContent = '';
    return;
  }
  const parts = [
    `整备质量 ${Math.round(result.curb_weight_kg)} kg`,
    `迎风面积 ${result.frontal_area_m2} m²`,
  ];
  if (state.is_ev) parts.push(`能耗 ${result.consumption_kwh_per_100km} kWh/100km`);
  const priceDelta = result.config?.price_delta_cny || 0;
  parts.push(priceDelta === 0 ? '配置价差 0 元' : `配置价差 ${priceDelta > 0 ? '+' : '−'}${Math.abs(priceDelta / 10000).toFixed(1)} 万元`);
  parts.push(`配置丰富度 ${effects.config_score} 分`);
  els.extras.textContent = parts.join('　·　');
}

function showFatal(message) {
  els.fatal.hidden = false;
  els.fatal.textContent = message;
}

init();
