/**
 * 造车台主程序（板块 4.5：步进式）
 *
 * 数据流（ARCH 第 1 节）：
 *   滑块 / 选项 → CarInput + config → simulate() → EngineResult → 三个数字卡片
 *                                                   ↘ match() → MatchResult → 结果仪表 + 匹配卡片
 *                                  ↘ encodeState() → URL（刷新可还原）
 *   同一份 CarInput → buildCarSvg() → 参数化侧视车图
 *
 * 与板块 4 的差别只在呈现层：
 * - 44 个决定不再一屏平铺，改成 6 步 + 第 0 步预设，下方每次只出 1~3 个；
 * - 「确定」只翻页，不锁定任何参数；步骤条可点回已走过的步骤改；
 * - 步骤状态**不进 URL**（ARCH 3.6 没有 step 键）：刷新回第 1 步，参数与配置全部保留；
 * - 姿态 4 项只改车图，不给数字反馈。
 *
 * 不改：src/engine/*、src/state/*、scripts/*、data/* —— 物理与契约一个字不动。
 */
import { simulate } from './engine/simulate.js';
import { configEffects } from './engine/config.js';
import { DEFAULTS, SLIDERS, clampValue, isEvFromEnergyType } from './state/car_input.js';
import { encodeState, decodeState } from './state/url.js';
import { stepPlan, advancedGroups, SHAPE_KEYS } from './ui/steps.js';
import { PRESETS } from './data/presets.js';
import { buildCarSvg } from './render/car_svg.js';
import { match } from './match/match.js';
import { renderResult } from './ui/result.js';
import { scheduleExplain, hideExplain } from './ui/explain.js';

const $ = (sel) => document.querySelector(sel);

/** 用户造的车：CarInput 字段 + config（只存"偏离默认"的配置项） */
const state = { ...DEFAULTS, config: {} };

let options = [];                          // data/options.json 的 items
let itemsById = new Map();
let configOrder = [];                      // options.yaml 顺序，决定 cfg 的编码顺序
let steps = [];                            // 当前车型的步骤表（能源类型决定第 4 步）
let stepIndex = 0;                         // 当前步骤
let maxStep = 0;                           // 已经走到过的最远步骤（步骤条据此放开）
let done = false;                          // 是否已点「完成」
let batteryStash = DEFAULTS.battery_kwh;   // 切燃油时暂存电量，切回纯电还原
let timer = null;                          // 100ms 防抖（算数字）
let rafId = 0;                             // 车图按帧刷新，跟手
let last = { accel: null, range: null, cost: null };
let matchCfg = null;                       // data/match_data.json：匹配口径 + 候选库
let library = [];                          // 候选车型（来自 matchCfg.library）
let matchUnlocked = false;                  // 只有走完 7 步整备后才出现结果区（验收①）

const els = {
  fatal: $('#fatal'),
  warn: $('#warn'),
  extras: $('#extras'),
  stage: $('#stage'),
  progress: $('#progress'),
  title: $('#step-title'),
  sub: $('#step-sub'),
  body: $('#step-body'),
  back: $('#step-back'),
  next: $('#step-next'),
  advanced: $('#advanced'),
  advancedBody: $('#advanced-body'),
  match: $('#match'),
  explain: $('#explain'),
  cards: { accel: $('#card-accel'), range: $('#card-range'), cost: $('#card-cost') },
  values: { accel: $('#val-accel'), range: $('#val-range'), cost: $('#val-cost') },
};

// ============ 启动 ============

async function init() {
  let payload;
  try {
    // 不引构建工具，所以配置目录由导出脚本从 options.yaml 生成 JSON（见 scripts/export_options.py）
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

  // 匹配口径与候选库：由 scripts/export_match.py 从 match_weights.yaml + cars_library.csv 导出
  // （浏览器没有 YAML / CSV 解析器，本项目不引第三方库，与 options.json 同一套做法）
  try {
    const res = await fetch('data/match_data.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    matchCfg = await res.json();
    library = matchCfg.library || [];
  } catch (err) {
    // 不静默：匹配区照实说明缺什么，其余造车功能照常可用
    console.warn('[match] 匹配数据读取失败:', err);
    els.match.hidden = false;
    els.match.innerHTML = `<p class="match-error">匹配数据读取失败（data/match_data.json）：
      ${err.message}。请先运行 <code>python scripts/export_match.py</code>，
      并用 <code>python -m http.server</code> 访问，不要直接双击 index.html。</p>`;
  }

  // 从 URL 还原（刷新 / 分享链接）
  // 结果区的解锁标记：放在 URL 里的 UI 状态（不是 CarInput 字段），
  // 这样分享链接一打开就能看到结果（ARCH 3.6 的 built=1）。
  // decodeState 不认识 built，会当成"未知参数"报警，所以先把这一项摘掉再解。
  const urlParams = new URLSearchParams(location.search);
  if (urlParams.get('built') === '1') matchUnlocked = true;
  urlParams.delete('built');
  const restoredSearch = urlParams.toString() ? `?${urlParams.toString()}` : '';

  const restored = decodeState(restoredSearch, (itemId, choiceId) =>
    Boolean(itemsById.get(itemId)?.choices.some((c) => c.id === choiceId)),
  );
  Object.assign(state, restored);
  state.config = restored.config || {};

  // is_ev 的唯一来源是 energy_type（ARCH 3.2）
  const energy = state.config.energy_type || itemsById.get('energy_type')?.default || 'bev';
  state.is_ev = isEvFromEnergyType(energy);

  // 燃油车不带动力电池，否则电池质量会被算两次（已知问题 7）
  if (!state.is_ev) {
    batteryStash = state.battery_kwh > 0 ? state.battery_kwh : DEFAULTS.battery_kwh;
    state.battery_kwh = 0;
  }
  // 链接里可能同时写了 ice 与电池类配置：先清掉互斥项，避免一进页面就报非法
  pruneDriveConfig();

  // 链接里带了参数 = 是一台已经造了一半 / 别人分享的车：直接进第 1 步，全部步骤放开
  const custom = location.search.length > 1;
  buildPlan();
  stepIndex = custom ? Math.min(1, steps.length - 1) : 0;
  maxStep = custom ? steps.length - 1 : 0;

  // built=1 = 别人分享的是一台已整备完的车：直接进完成态，不逼对方再走一遍 7 步
  if (matchUnlocked) {
    done = true;
    stepIndex = steps.length - 1;
  }

  bindChrome();
  paintAdvanced();
  paintCar();
  paintStep();
  render();
}

// ============ 步骤表 ============

function buildPlan() {
  steps = stepPlan({ isEv: state.is_ev });
  if (stepIndex > steps.length - 1) stepIndex = steps.length - 1;
  if (maxStep > steps.length - 1) maxStep = steps.length - 1;
}

// ============ 事件绑定（委托，步骤重绘后依然有效）============

function bindChrome() {
  els.body.addEventListener('input', onSliderInput);
  els.body.addEventListener('click', onBodyClick);
  els.advancedBody.addEventListener('input', onSliderInput);
  els.advancedBody.addEventListener('click', onChipClick);

  els.progress.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-step]');
    if (!btn || btn.disabled) return;
    done = false;
    stepIndex = Number(btn.dataset.step);
    paintStep();
  });

  els.back.addEventListener('click', () => {
    if (done) {
      done = false;
      paintStep();
      return;
    }
    if (stepIndex > 0) {
      stepIndex -= 1;
      paintStep();
    }
  });

  els.next.addEventListener('click', () => {
    if (done) {
      // 「重新开始」只回到第 0 步，参数原样保留（不偷偷清空）
      // 结果区跟着收起：重新开始 = 回到未整备态，URL 里的 built=1 一并去掉
      // （「回去改」不走这里，卡片会留着，不然验收④改滑块看不到变化）
      stepIndex = 0;
      done = false;
      matchUnlocked = false;
      paintStep();
      render();
      return;
    }
    if (stepIndex < steps.length - 1) {
      stepIndex += 1;
      maxStep = Math.max(maxStep, stepIndex);
      paintStep();
      // 翻页后让新的一组选项进视野（车图留在上面）
      els.body.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }
    done = true;
    matchUnlocked = true;   // 走完 7 步才解锁结果区，之后回退改参数也留着并实时重算
    paintStep();
    render();               // 解锁后立刻算一次，别等下一次滑块输入
    // 整备完成后把结果区带进视野（匹配卡片就在步骤卡片下方）
    if (!els.match.hidden) els.match.scrollIntoView({ block: 'start', behavior: 'smooth' });
  });
}

function onSliderInput(e) {
  const input = e.target;
  if (input.type !== 'range') return;
  const row = input.closest('[data-key]');
  if (!row) return;
  const key = row.dataset.key;
  state[key] = clampValue(key, Number(input.value));

  const val = row.querySelector('.ctl-value b');
  if (val) val.textContent = fmtSlider(key, state[key]);

  scheduleCar();     // 车图立刻跟手
  scheduleRender();  // 数字 100ms 防抖
}

function onBodyClick(e) {
  const preset = e.target.closest('[data-preset]');
  if (preset) {
    applyPreset(preset.dataset.preset);
    return;
  }
  onChipClick(e);
}

function onChipClick(e) {
  const btn = e.target.closest('.chip');
  if (!btn) return;
  const card = btn.closest('[data-item]');
  if (!card) return;
  choose(card.dataset.item, btn.dataset.choice);
}

// ============ 选择与状态 ============

/**
 * 选中一个选项
 * 与默认值相同的选择不写进 state.config，这样 URL 永远只带有意义的信息
 */
function choose(itemId, choiceId) {
  const item = itemsById.get(itemId);
  if (!item) return;
  if (choiceId === item.default) delete state.config[itemId];
  else state.config[itemId] = choiceId;

  const evChanged = syncIsEv();
  const beforeLen = steps.length;
  buildPlan();

  syncChips(els.body);
  syncChips(els.advancedBody);

  // 能源类型变了 → 第 4 步在「电池」「发动机」之间换，进阶设置里的电池项也跟着变
  if (evChanged || steps.length !== beforeLen) {
    paintAdvanced();
    paintStep();
  } else {
    paintStepHead();
  }

  scheduleCar();
  scheduleRender();
}

/** 燃油专属 / 电池专属的配置项：切动力类型时必须清掉对方那一组，否则必然触发 conflicts */
const ENGINE_ITEMS = ['engine_form', 'intake_form'];
const BATTERY_ITEMS = ['battery_chemistry', 'voltage_platform', 'battery_brand'];
let batteryConfigStash = null;  // 切燃油时暂存电池类选择，切回纯电还原

/** 能源类型是 is_ev 的唯一来源（ARCH 3.2），同时管住电池容量与电池类配置 */
function syncIsEv() {
  const et = state.config.energy_type || itemsById.get('energy_type')?.default || 'bev';
  const ev = isEvFromEnergyType(et);
  if (ev === state.is_ev) return false;

  if (ev) {
    state.battery_kwh = batteryStash > 0 ? batteryStash : DEFAULTS.battery_kwh;
  } else {
    batteryStash = state.battery_kwh > 0 ? state.battery_kwh : DEFAULTS.battery_kwh;
    state.battery_kwh = 0;
  }
  state.is_ev = ev;
  pruneDriveConfig();
  return true;
}

/**
 * 清掉与当前动力类型互斥的配置项
 *
 * 例：设了「三元锂 + 800V」再切燃油，energy_type=ice 的 conflicts 含
 * battery_chemistry / voltage_platform，会立刻报非法并把三个数字变成 —。
 * 燃油车本来就没有动力电池，清掉才是对的；切回纯电时再还原用户原来的选择。
 */
function pruneDriveConfig() {
  if (state.is_ev) {
    for (const id of ENGINE_ITEMS) delete state.config[id];
    if (batteryConfigStash) {
      for (const [itemId, choiceId] of Object.entries(batteryConfigStash)) {
        const item = itemsById.get(itemId);
        if (item && choiceId !== item.default) state.config[itemId] = choiceId;
      }
      batteryConfigStash = null;
    }
    return;
  }
  batteryConfigStash = {};
  for (const id of BATTERY_ITEMS) {
    if (state.config[id]) {
      batteryConfigStash[id] = state.config[id];
      delete state.config[id];
    }
  }
}

/** 套用预设：整车参数 + 配置一起换，之后每步照常可改（不锁定） */
function applyPreset(presetId) {
  const preset = PRESETS.find((p) => p.id === presetId);
  if (!preset) return;

  Object.assign(state, preset.car);

  // 配置只保留"偏离默认"的项，URL 才短
  state.config = {};
  for (const [itemId, choiceId] of Object.entries(preset.config || {})) {
    const item = itemsById.get(itemId);
    if (!item) continue;
    if (!item.choices.some((c) => c.id === choiceId)) continue;
    if (choiceId !== item.default) state.config[itemId] = choiceId;
  }

  const ev = isEvFromEnergyType(
    state.config.energy_type || itemsById.get('energy_type')?.default || 'bev',
  );
  state.is_ev = ev;
  if (ev) {
    batteryStash = state.battery_kwh;
  } else {
    batteryStash = state.battery_kwh > 0 ? state.battery_kwh : DEFAULTS.battery_kwh;
    state.battery_kwh = 0;
  }
  pruneDriveConfig();

  buildPlan();
  // 选完预设自动进第 1 步（只翻页，不锁定）
  stepIndex = Math.min(1, steps.length - 1);
  maxStep = Math.max(maxStep, stepIndex);

  paintAdvanced();
  paintCar();
  paintStep();
  scheduleRender();
}

// ============ 渲染：车图 ============

function scheduleCar() {
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    paintCar();
  });
}

function paintCar() {
  const energyType =
    state.config.energy_type || itemsById.get('energy_type')?.default || 'bev';
  els.stage.innerHTML = buildCarSvg({
    length_mm: state.length_mm,
    width_mm: state.width_mm,
    height_mm: state.height_mm,
    wheelbase_mm: state.wheelbase_mm,
    ground_clearance_mm: state.ground_clearance_mm,
    coupe_angle_deg: state.coupe_angle_deg,
    wheel_diameter_in: state.wheel_diameter_in,
    cd: state.cd,
    energy_type: energyType,
    motor_power_kw: state.motor_power_kw,
    battery_kwh: state.battery_kwh,
    engine_displacement_l: state.engine_displacement_l,
  });
}

// ============ 渲染：步骤 ============

function fmtSlider(key, v) {
  const spec = SLIDERS.find((s) => s.key === key);
  if (!spec) return String(v);
  return spec.step < 1 ? Number(v).toFixed(2).replace(/0$/, '') : String(v);
}

function paintStep() {
  paintProgress();
  if (done) {
    paintDone();
    return;
  }
  paintStepHead();
  const step = steps[stepIndex];
  els.body.innerHTML = step.id === 'preset' ? presetMarkup() : step.controls.map(controlMarkup).join('');
  els.back.disabled = stepIndex === 0;
  els.back.textContent = '上一步';
  els.next.textContent = stepIndex === steps.length - 1 ? '完成' : '确定';
}

function paintStepHead() {
  const step = steps[stepIndex];
  if (!step) return;
  els.title.textContent = `${stepIndex + 1}/${steps.length} · ${step.title}`;
  els.sub.textContent = step.sub || '';
}

function paintProgress() {
  els.progress.innerHTML = steps
    .map((s, i) => {
      const cls = i === stepIndex && !done ? 'dot on' : i <= maxStep ? 'dot done' : 'dot';
      return `<button type="button" class="${cls}" data-step="${i}" ${i > maxStep ? 'disabled' : ''}
        title="${s.title}">${i === 0 ? '起' : i}</button>`;
    })
    .join('');
}

function presetMarkup() {
  return `<div class="preset">${PRESETS.map((p) => `
    <button type="button" data-preset="${p.id}">
      <span class="p-name">${p.name}</span>
      <span class="p-tag">${p.tagline}</span>
      <span class="p-spec">${(p.car.length_mm / 1000).toFixed(2)} m ·
        ${Math.round(p.car.motor_power_kw)} kW · ${p.car.battery_kwh} kWh</span>
    </button>`).join('')}
  </div>`;
}

/** 单个决定：滑块 or 选项组 */
function controlMarkup(ctl) {
  return ctl.kind === 'slider' ? sliderMarkup(ctl.spec) : choiceMarkup(itemsById.get(ctl.item));
}

function sliderMarkup(s) {
  const disabled = s.key === 'battery_kwh' && !state.is_ev;
  const shapeOnly = SHAPE_KEYS.has(s.key);
  const badge = shapeOnly
    ? '<i class="badge">只改车图</i>'
    : s.wired
      ? ''
      : '<i class="badge">不影响结果</i>';
  return `
    <div class="ctl" data-key="${s.key}">
      <div class="ctl-head">
        <span class="ctl-label">${s.label}${badge}</span>
        <span class="ctl-value"><b>${disabled ? '0' : fmtSlider(s.key, state[s.key])}</b><em>${s.unit}</em></span>
      </div>
      <input type="range" min="${s.min}" max="${s.max}" step="${s.step}"
             value="${state[s.key]}" ${disabled ? 'disabled' : ''} />
      <div class="ctl-hint">${disabled
        ? '当前为燃油 / HEV，动力电池按 0 计（切回纯电自动还原）'
        : s.hint}</div>
    </div>`;
}

function choiceMarkup(item) {
  if (!item) return '';
  const picked = state.config[item.id] || item.default;
  const tags = item.choices.find((c) => c.id === picked)?.tags || [];
  return `
    <div class="ctl" data-item="${item.id}">
      <div class="ctl-head">
        <span class="ctl-label">${item.name}</span>
        <span class="ctl-tags">${tags.join(' · ')}</span>
      </div>
      <div class="choices">
        ${item.choices.map((c) => `<button type="button" class="chip ${c.id === picked ? 'on' : ''}"
          data-choice="${c.id}">${c.name}</button>`).join('')}
      </div>
    </div>`;
}

/** 只刷新高亮与标签，不重建 DOM（避免拖动时闪） */
function syncChips(root) {
  if (!root) return;
  for (const card of root.querySelectorAll('[data-item]')) {
    const item = itemsById.get(card.dataset.item);
    if (!item) continue;
    const picked = state.config[item.id] || item.default;
    for (const btn of card.querySelectorAll('.chip')) {
      btn.classList.toggle('on', btn.dataset.choice === picked);
    }
    const tagsEl = card.querySelector('.ctl-tags');
    if (tagsEl) {
      tagsEl.textContent = (item.choices.find((c) => c.id === picked)?.tags || []).join(' · ');
    }
  }
}

/** 完成后的小结：只复述用户自己的输入，不新增任何数字 */
function paintDone() {
  els.title.textContent = '整备完成';
  els.sub.textContent = '这台车已经写进地址栏，刷新或发给别人都不会丢';
  const energyName =
    itemsById.get('energy_type')?.choices.find(
      (c) => c.id === (state.config.energy_type || itemsById.get('energy_type')?.default),
    )?.name || '纯电';
  els.body.innerHTML = `
    <ul class="done-list">
      <li>${energyName} · ${Math.round(state.motor_power_kw)} kW</li>
      <li>${Math.round(state.length_mm)} × ${Math.round(state.width_mm)} × ${Math.round(state.height_mm)} mm</li>
      <li>${state.is_ev ? `电池 ${state.battery_kwh} kWh` : `排量 ${state.engine_displacement_l} L`}
        · 风阻 ${state.cd}</li>
    </ul>
    <p class="muted">下面就是市面上最像它的 3 辆车，改任何参数都会跟着重算。</p>`;
  els.back.disabled = false;
  els.back.textContent = '回去改';
  els.next.textContent = '重新开始';
}

// ============ 渲染：进阶设置 ============

function paintAdvanced() {
  const groups = advancedGroups(options, { isEv: state.is_ev });
  const count = groups.reduce((n, g) => n + g.items.length, 0);
  const open = els.advanced.open;
  els.advancedBody.innerHTML = groups
    .map(
      (g) => `<section class="adv-group"><h3>${g.category}</h3>
        ${g.items.map(choiceMarkup).join('')}</section>`,
    )
    .join('');
  els.advanced.querySelector('summary').textContent = `进阶设置（${count} 项，可不改）`;
  els.advanced.open = open;
}

// ============ 计算与渲染：数字 ============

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

    const result = simulate(
      {
        length_mm: state.length_mm,
        width_mm: state.width_mm,
        height_mm: state.height_mm,
        battery_kwh: state.is_ev ? state.battery_kwh : 0,
        motor_power_kw: state.motor_power_kw,
        cd: state.cd,
        is_ev: state.is_ev,
        // 排量只在燃油 / HEV 时有物理意义，引擎内部也会按 is_ev 再兜一次
        engine_displacement_l: state.engine_displacement_l,
        config: state.config,
      },
      options,
    );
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
  paintMatch(result, legal);

  // 状态进 URL：只写与默认不同的项，刷新与分享都能还原（ARCH 3.6，无 step 键）
  // built=1 是 UI 状态而非车辆参数：整备完成后才写，分享/刷新时据此直接展开结果区
  const qs = encodeState(state, configOrder);
  const parts = qs ? [qs.slice(1)] : [];
  if (matchUnlocked) parts.push('built=1');
  const search = parts.length ? `?${parts.join('&')}` : '';
  try {
    history.replaceState(null, '', search || location.pathname);
  } catch (err) {
    console.warn('[url] 当前环境不允许改地址栏:', err);
  }
}

function paintNumbers(result, legal) {
  // 功率为 0 时车辆不可行驶，破百没有意义（引擎会算出一个极小的假值，前端直接不给数）
  const powerKw = state.motor_power_kw + (result?.config?.power_delta_kw || 0);
  const canDrive = legal && result && powerKw > 0;

  const accel = !canDrive
    ? '—'
    : result.acceleration_0_100s === 99.9
      ? '>30'
      : result.acceleration_0_100s.toFixed(2);
  // 燃油车续航 = 0 表示"这个量不存在"（ARCH 3.3），界面显示"不适用"而不是 0
  const range =
    !legal || !result ? '—' : state.is_ev ? String(Math.round(result.range_cltc_km)) : '不适用';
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
  parts.push(
    priceDelta === 0
      ? '配置价差 0 元'
      : `配置价差 ${priceDelta > 0 ? '+' : '−'}${Math.abs(priceDelta / 10000).toFixed(1)} 万元`,
  );
  parts.push(`配置丰富度 ${effects.config_score} 分`);
  els.extras.textContent = parts.join('　·　');
}

/**
 * 结果仪表 + 匹配卡片（板块 5）
 *
 * 数字全部来自 match.js（match.py 的翻译）：本函数只负责把 CarInput + EngineResult
 * 递进去、把 MatchResult 交给 result.js 渲染，不在前端重算距离、重排、截断。
 * 出现时机：走完 7 步整备才解锁（验收①），解锁后回退改参数时留着并跟着实时重算。
 * 配置非法时（ARCH 3.8）没有可信的 EngineResult，匹配区整块隐藏，不给旧结果充数。
 */
function paintMatch(result, legal) {
  if (!matchCfg) return;                   // 数据没加载成功时保留 init 里的说明，不覆盖
  if (!matchUnlocked || !legal || !result) {
    els.match.hidden = true;
    els.match.innerHTML = '';
    // 解读跟着结果区一起收起：它是锦上添花，不是首屏关键路径（板块 6 硬约定 6）
    hideExplain(els.explain);
    return;
  }

  const carInput = {
    length_mm: state.length_mm,
    width_mm: state.width_mm,
    height_mm: state.height_mm,
    wheelbase_mm: state.wheelbase_mm,
    // 燃油车的电池容量按 0 计（与 compute() 同口径，电池质量不重复计算）
    battery_kwh: state.is_ev ? state.battery_kwh : 0,
    motor_power_kw: state.motor_power_kw,
    cd: state.cd,
    is_ev: state.is_ev,
    engine_displacement_l: state.engine_displacement_l,
    config: state.config,
  };

  const matchResult = match(carInput, result, library, matchCfg, options);
  els.match.innerHTML = renderResult(matchResult, matchCfg, { isEv: state.is_ev });
  els.match.hidden = false;

  // 板块 6：卡片下方补一段中文解读（600ms 防抖 + 同参数缓存；失败静默收起）
  scheduleExplain({
    container: els.explain,
    engineResult: result,
    matchResult,
    carBrief: {
      is_ev: state.is_ev,
      energy_type: state.config.energy_type || itemsById.get('energy_type')?.default || 'bev',
    },
  });
}

function showFatal(message) {
  els.fatal.hidden = false;
  els.fatal.textContent = message;
}

init();
