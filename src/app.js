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
 * - 44 个决定不再一屏平铺，改成 7 步 + 第 0 步预设，下方每次只出 1~3 个；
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
import { stepPlan, ENERGY_CARDS, SHAPE_KEYS } from './ui/steps.js';
import { PRESETS } from './data/presets.js';
import { buildCarSvg } from './render/car_svg.js';
import { buildFrontSvg, buildTopSvg } from './render/car_views.js';
import { match } from './match/match.js';
import { renderResult } from './ui/result.js';
import { scheduleExplain, hideExplain } from './ui/explain.js';
import { blockedChoices } from './rules/constraints.js';
import { parseSentence } from './ui/oneliner.js';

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
let accelTarget = null;                     // 当前破百目标值（秒，来自引擎；不是估算）
let timingRaf = 0;                          // 0–100 计时动画的 rAF 句柄
let matchCfg = null;                       // data/match_data.json：匹配口径 + 候选库
let library = [];                          // 候选车型（来自 matchCfg.library）
let matchUnlocked = false;                  // 只有走完全部步骤后才出现结果区（验收①）
let view = 'side';                          // 当前车图视图：side / front / top（UI 状态，不进 URL）
const DEFAULT_BUDGET = 25;                  // 预算默认值（万元）；只是提示线，不进 CarInput
let budgetWan = DEFAULT_BUDGET;             // 用户拖的预算（UI 状态，ARCH 3.6 以 budget 键存 URL）

const els = {
  fatal: $('#fatal'),
  warn: $('#warn'),
  why: $('#why'),
  extras: $('#extras'),
  stage: $('#stage'),
  viewTabs: $('#view-tabs'),
  progress: $('#progress'),
  title: $('#step-title'),
  sub: $('#step-sub'),
  body: $('#step-body'),
  back: $('#step-back'),
  next: $('#step-next'),
  match: $('#match'),
  explain: $('#explain'),
  bbTotal: $('#bb-total'),
  bbFill: $('#bb-fill'),
  bbOver: $('#bb-over'),
  bbBudget: $('#bb-budget'),
  bbBudgetVal: $('#bb-budget-val'),
  cards: { accel: $('#card-accel'), range: $('#card-range'), cost: $('#card-cost') },
  values: { accel: $('#val-accel'), range: $('#val-range'), cost: $('#val-cost') },
  timing: $('#btn-timing'),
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
  // 预算也是 UI 状态（不是 CarInput）：单独放一个 budget 键，刷新后还在
  const budgetRaw = Number(urlParams.get('budget'));
  if (Number.isFinite(budgetRaw) && budgetRaw > 0) {
    budgetWan = Math.min(Math.max(budgetRaw, 5), 40);
  }
  urlParams.delete('budget');
  if (els.bbBudget) els.bbBudget.value = String(budgetWan);
  if (els.bbBudgetVal) els.bbBudgetVal.textContent = String(budgetWan);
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
  // 排量按动力类型归一（老链接里可能写着 0 或 <1.0 的排量）
  normalizeDisplacement();
  normalizePower();
  // 链接里可能同时写了 ice 与电池类配置：先清掉互斥项，避免一进页面就报非法
  pruneDriveConfig();

  // 链接里带了参数 = 是一台已经造了一半 / 别人分享的车：直接进第 1 步，全部步骤放开
  const custom = restoredSearch.length > 1;
  buildPlan();
  stepIndex = custom ? Math.min(1, steps.length - 1) : 0;
  maxStep = custom ? steps.length - 1 : 0;

  // built=1 = 别人分享的是一台已整备完的车：直接进完成态，不逼对方再走一遍 8 步
  if (matchUnlocked) {
    done = true;
    stepIndex = steps.length - 1;
  }

  bindChrome();
  paintCar();
  paintStep();
  render();
}

// ============ 步骤表 ============

function buildPlan() {
  steps = stepPlan({ isEv: state.is_ev, items: options });
  if (stepIndex > steps.length - 1) stepIndex = steps.length - 1;
  if (maxStep > steps.length - 1) maxStep = steps.length - 1;
}

// ============ 事件绑定（委托，步骤重绘后依然有效）============

function bindChrome() {
  els.body.addEventListener('input', onSliderInput);
  els.body.addEventListener('click', onBodyClick);
  // 懒人入口：回车即应用（输入框随步骤重绘，所以用委托）
  els.body.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.id !== 'ol-input') return;
    e.preventDefault();
    applyOneline(e.target.value);
  });

  els.progress.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-step]');
    if (!btn || btn.disabled) return;
    done = false;
    stepIndex = Number(btn.dataset.step);
    paintStep();
  });

  // 破百计时重播（P1）：数字本身永远来自引擎，这里只做"跑表"过程
  els.timing?.addEventListener('click', playAccelTiming);

  // 三视图切换（P1）：只换渲染函数，参数与数字一律不动
  els.viewTabs?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-view]');
    if (!btn) return;
    view = btn.dataset.view;
    for (const b of els.viewTabs.querySelectorAll('[data-view]')) {
      b.classList.toggle('on', b === btn);
    }
    paintCar();
  });

  // 预算滑块（P1）：只影响进度条与成本卡片标红，不参与任何计算
  els.bbBudget?.addEventListener('input', () => {
    budgetWan = Number(els.bbBudget.value);
    scheduleRender();   // 和滑块同一档 100ms 防抖，别每帧重建结果区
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
    matchUnlocked = true;   // 走完全部步骤才解锁结果区，之后回退改参数也留着并实时重算
    paintStep();
    render();               // 解锁后立刻算一次，别等下一次滑块输入
    playAccelTiming();      // P1：整备完成时放一次 0–100 计时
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
  const oneline = e.target.closest('[data-oneline]');
  if (oneline) {
    applyOneline(els.body.querySelector('#ol-input')?.value || '');
    return;
  }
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
  // 置灰的选项：只解释为什么不给选，不改任何状态（SPEC P1「置灰 + 解释」）
  if (btn.classList.contains('off')) {
    showWhy(btn.dataset.block);
    return;
  }
  choose(card.dataset.item, btn.dataset.choice);
}

let whyTimer = null;
function showWhy(text) {
  if (!els.why || !text) return;
  els.why.textContent = text;
  els.why.hidden = false;
  clearTimeout(whyTimer);
  whyTimer = setTimeout(() => { els.why.hidden = true; }, 4000);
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

  syncIsEv();
  // 换发动机形式后把排量抬到该形式的下限（V12 → 5.0 L），只抬不降
  if (itemId === 'engine_form') liftDisplacementToFloor();
  buildPlan();

  // 每次选择都整体重绘：置灰状态取决于"当前选择"，同一组里选一项会改变另一项的可选性
  paintStep();

  scheduleCar();
  scheduleRender();
}

/** 燃油专属 / 电池专属的配置项：切动力类型时必须清掉对方那一组，否则必然触发 conflicts */
const ENGINE_ITEMS = ['engine_form', 'intake_form'];
const BATTERY_ITEMS = ['battery_chemistry', 'voltage_platform', 'battery_brand'];
let batteryConfigStash = null;  // 切燃油时暂存电池类选择，切回纯电还原

/** 切到燃油 / HEV 时的默认排量（发动机形式已没有「无」选项，排量不能是 0） */
const DISP_MIN_L = 2;

/** 当前发动机形式要求的排量下限（纯电 / 找不到 → 0），来自 options.yaml 的 min_displacement_l */
function engineFormFloor() {
  if (state.is_ev) return 0;
  const item = itemsById.get('engine_form');
  if (!item) return 0;
  const picked = state.config.engine_form || item.default;
  const choice = (item.choices || []).find((c) => c.id === picked);
  return Number(choice?.min_displacement_l ?? 0) || 0;
}

/**
 * 把排量抬到当前发动机形式的下限（只抬不降）。
 * 选 V12 时排量自动跳到 5.0 L，避免出现「1.0 L 的 V12」这种组合；
 * 用户自己填的大排量不会被压回来。
 */
function liftDisplacementToFloor() {
  if (state.is_ev) return;
  const floor = engineFormFloor();
  if (Number(state.engine_displacement_l) < floor) state.engine_displacement_l = floor;
}

/** 按当前动力类型把排量归一到合法值（纯电 → 0；燃油 / HEV → 不低于默认值，也不低于形式下限） */
function normalizeDisplacement() {
  state.engine_displacement_l = state.is_ev
    ? 0
    : Math.max(Number(state.engine_displacement_l) || 0, DISP_MIN_L, engineFormFloor());
}

/**
 * 燃油 / HEV 的功率上限（2026-12-16）
 *
 * 内燃机做到 500 kW 已经是量产天花板级别，1200 kW 只有电机才谈得上；
 * 而且起步在 0.75 g 抓地封顶后，再往上加功率对破百毫无作用（约 500 kW 触顶）。
 * 老链接里的 `kw=1200` 会在切能源 / 加载时被压回上限。
 */
const POWER_MAX_ICE_KW = 500;

function normalizePower() {
  if (state.is_ev) return;
  if (Number(state.motor_power_kw) > POWER_MAX_ICE_KW) state.motor_power_kw = POWER_MAX_ICE_KW;
}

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
  normalizeDisplacement();
  normalizePower();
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
  // 燃油 / HEV 不提供电机布局，残留的「双电机」会和后悬架互斥、界面上却看不到，直接回落默认
  delete state.config.motor_layout;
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
  normalizeDisplacement();
  normalizePower();
  pruneDriveConfig();

  buildPlan();
  // 选完预设自动进第 1 步（只翻页，不锁定）
  stepIndex = Math.min(1, steps.length - 1);
  maxStep = Math.max(maxStep, stepIndex);

  paintCar();
  paintStep();
  scheduleRender();
}

/**
 * 懒人入口（P1）：把一句话解析成参数并落到当前状态
 *
 * 先套最像的预设包，再用具体关键词覆盖（"奶爸车但要五座"也成立）。
 * 解析器只给"想改什么"，合法性仍由 pruneDriveConfig + 引擎兜底。
 */
function applyOneline(text) {
  const out = parseSentence(text);
  if (!out.hits.length) {
    showWhy('没听懂这句话。可以试试「六座、空气悬架、四驱，预算 25 万」。');
    return;
  }

  if (out.preset) applyPreset(out.preset);

  Object.assign(state, out.car);
  for (const [itemId, choiceId] of Object.entries(out.config)) {
    const item = itemsById.get(itemId);
    if (!item || !item.choices.some((c) => c.id === choiceId)) continue;
    if (choiceId === item.default) delete state.config[itemId];
    else state.config[itemId] = choiceId;
  }
  // 听懂了四驱，就把旧的扭力梁撤掉，不然一进来就是配置不合法
  if (
    ['dual_awd', 'tri_awd', 'quad_wheel'].includes(state.config.motor_layout) &&
    state.config.rear_suspension === 'torsion'
  ) {
    delete state.config.rear_suspension;
  }

  const energy = state.config.energy_type || itemsById.get('energy_type')?.default || 'bev';
  const ev = isEvFromEnergyType(energy);
  if (ev !== state.is_ev) {
    state.is_ev = ev;
    if (ev) {
      state.battery_kwh = batteryStash > 0 ? batteryStash : DEFAULTS.battery_kwh;
    } else {
      batteryStash = state.battery_kwh > 0 ? state.battery_kwh : DEFAULTS.battery_kwh;
      state.battery_kwh = 0;
    }
  }
  pruneDriveConfig();

  if (out.budget) {
    budgetWan = out.budget;
    if (els.bbBudget) els.bbBudget.value = String(budgetWan);
  }

  buildPlan();
  stepIndex = Math.min(1, steps.length - 1);
  maxStep = Math.max(maxStep, stepIndex);
  paintCar();
  paintStep();
  scheduleRender();
  showWhy(`听懂：${out.hits.join(' · ')}`);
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
  const seatLayout =
    state.config.seat_layout || itemsById.get('seat_layout')?.default || 's5';
  const params = {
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
    seat_layout: seatLayout,
  };
  // 三视图（SPEC §13.3）：侧视是主视图，正视补车宽 / 轮距，俯视补座椅布局
  els.stage.innerHTML = view === 'front'
    ? buildFrontSvg(params)
    : view === 'top'
      ? buildTopSvg(params)
      : buildCarSvg(params);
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
  // 分母不含第 0 步预设，和上方圆点编号（起 / 1..N）对齐，别让人看到"5/7 却高亮 4"
  const total = steps.length - 1;
  const now = stepIndex === 0 ? '起点' : stepIndex;
  els.title.textContent = `${now}/${total} · ${step.title}`;
  const density = stepDensity(step);
  els.sub.textContent = (step.sub || '')
    + (density ? `　·　本页 ${density.total} 项，已改 ${density.changed} 项` : '');
}

/**
 * 本页有多少个决定、其中几项不是默认值（P2 步进节奏）
 * 只做读数，不改任何参数：预设页没有 controls，返回 null 不显示
 */
function stepDensity(step) {
  const list = step.controls || [];
  if (!list.length) return null;
  let changed = 0;
  for (const ctl of list) {
    if (ctl.kind === 'slider') {
      const key = ctl.spec && ctl.spec.key;
      if (key === undefined || DEFAULTS[key] === undefined) continue;
      if (Number(state[key]) !== Number(DEFAULTS[key])) changed += 1;
      continue;
    }
    const item = itemsById.get(ctl.key || ctl.item);
    if (!item) continue;
    if ((state.config[item.id] || item.default) !== item.default) changed += 1;
  }
  return { total: list.length, changed };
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
  return `
  <!-- 懒人入口（P1）：一句话 → 参数，手段是本地关键词匹配，不联网 -->
  <div class="oneline">
    <label class="ol-label" for="ol-input">懒人入口 · 一句话造车</label>
    <div class="ol-row">
      <input id="ol-input" type="text" maxlength="60" autocomplete="off"
             placeholder="六座、空气悬架、四驱，预算 25 万" />
      <button type="button" class="ol-go" data-oneline="1">照这个造</button>
    </div>
    <p class="ol-hint">本地关键词匹配，不联网；听懂了直接跳到第 1 步，听不懂就不改。</p>
  </div>
  <div class="preset">${PRESETS.map((p) => `
    <button type="button" data-preset="${p.id}">
      <span class="p-name">${p.name}</span>
      <span class="p-tag">${p.tagline}</span>
      <span class="p-spec">${(p.car.length_mm / 1000).toFixed(2)} m ·
        ${Math.round(p.car.motor_power_kw)} kW · ${p.car.battery_kwh} kWh</span>
    </button>`).join('')}
  </div>`;
}

/** 单个决定：滑块 or 选项组 or 大卡片 */
function controlMarkup(ctl) {
  if (ctl.kind === 'slider') return sliderMarkup(ctl.spec);
  if (ctl.kind === 'cards') return energyCardsMarkup(itemsById.get(ctl.key));
  return choiceMarkup(itemsById.get(ctl.item));
}

/**
 * 能源类型：五张大卡片，每张写清"由什么组成"和"最占便宜的地方"
 *
 * 复用 .chip 的选中 / 置灰逻辑（onChipClick 认 .chip + [data-item]），
 * 所以卡片也走同一套约束判定，不用另写事件。
 */
function energyCardsMarkup(item) {
  if (!item) return '';
  const picked = state.config[item.id] || item.default;
  const blocked = blockedChoices(item.id, state.config, options);
  return `
    <div class="ctl" data-item="${item.id}">
      <div class="energy-cards">
        ${item.choices.map((c) => {
          const meta = ENERGY_CARDS[c.id] || {};
          const cls = c.id === picked ? 'chip ecard on' : blocked.has(c.id) ? 'chip ecard off' : 'chip ecard';
          const block = blocked.get(c.id);
          const extra = block ? ` data-block="${escAttr(block)}" title="${escAttr(block)}"
            aria-disabled="true"` : '';
          return `<button type="button" class="${cls}" data-choice="${c.id}"${extra}>
            <span class="ec-name">${c.name}${c.id === picked ? '<em>当前</em>' : ''}</span>
            <span class="ec-role">${meta.role || ''}</span>
            <span class="ec-pros"><i>优点</i>${meta.pros || ''}</span>
          </button>`;
        }).join('')}
      </div>
      ${blocked.size ? '<div class="ctl-why">灰色卡片与当前选择冲突，点一下看原因</div>' : ''}
    </div>`;
}

function sliderMarkup(s) {
  const disabled = s.key === 'battery_kwh' && !state.is_ev;
  // 排量对纯电没有意义（引擎按 is_ev 直接归 0）：和"燃油时电池置灰"对称，纯电时也置灰，
  // 并且这一步必须把渲染下限降到 0——滑块 spec 的下限已经改成 1.0，否则拇指会贴在 1.0
  // 而读数写 0，看起来像坏了。
  const dispOfEv = s.key === 'engine_displacement_l' && state.is_ev;
  // 排量滑块的下限跟着发动机形式走：选了 V12 就拉不到 5.0 L 以下，
  // 这样「形式」和「排量」不会出现互相矛盾的状态，也不需要在卡片上置灰
  const floor = s.key === 'engine_displacement_l' && !state.is_ev ? engineFormFloor() : 0;
  const min = dispOfEv ? 0 : Math.max(s.min, floor);
  const value = dispOfEv ? 0 : state[s.key];
  // 燃油 / HEV 的功率上限比纯电低（内燃机 500 kW 已是量产天花板，再多也受抓地上限约束）
  const max = s.key === 'motor_power_kw' && !state.is_ev
    ? Math.min(s.max, POWER_MAX_ICE_KW)
    : s.max;
  // 燃油 / HEV 的 powerKw 是发动机功率，标签跟着改，别让人以为还有电机
  const label = s.key === 'motor_power_kw' && !state.is_ev ? '发动机功率' : s.label;
  const hint = s.key === 'motor_power_kw' && !state.is_ev
    ? `内燃机上限 ${POWER_MAX_ICE_KW} kW；再往上也受轮胎抓地约束，破百不再变快`
    : s.hint;
  const shapeOnly = SHAPE_KEYS.has(s.key);
  const badge = shapeOnly
    ? '<i class="badge">只改车图</i>'
    : s.wired
      ? ''
      : '<i class="badge">不影响结果</i>';
  return `
    <div class="ctl" data-key="${s.key}">
      <div class="ctl-head">
        <span class="ctl-label">${label}${badge}</span>
        <span class="ctl-value"><b>${disabled || dispOfEv ? '0' : fmtSlider(s.key, state[s.key])}</b><em>${s.unit}</em></span>
      </div>
      <input type="range" min="${min}" max="${max}" step="${s.step}"
             value="${value}" ${disabled || dispOfEv ? 'disabled' : ''} />
      <div class="ctl-hint">${dispOfEv
        ? '当前为纯电，没有发动机（切回燃油 / HEV 会自动回到 2.0 L 起）'
        : disabled
          ? '当前为燃油 / HEV，动力电池按 0 计（切回纯电自动还原）'
          : hint}</div>
    </div>`;
}

// ===== 选项对「总价」的影响（2026-12-16 口径 A）=====
// 总价 = BOM 成本 + 选装价差。某个选项的影响 =「BOM 变化」+「价差变化」，
// 两者都相对该配置项的默认选项、且其余选择保持不变。
// 为什么两项都要算：双电机 / V8 / 空气悬架这类是材料成本真的变高（价差却是 0），
// 真皮 / 音响 / 冰箱这类只动价差（BOM 恰好不变）。只显示其中一项，
// 右上角的总价增量就永远和卡片数字对不上。

let bomCache = new Map();
let bomCacheSig = '';

/** 当前滑块参数（不含配置），算某一选项的 BOM 影响时作为底座 */
function carInputBase() {
  return {
    length_mm: state.length_mm,
    width_mm: state.width_mm,
    height_mm: state.height_mm,
    battery_kwh: state.is_ev ? state.battery_kwh : 0,
    motor_power_kw: state.motor_power_kw,
    cd: state.cd,
    is_ev: state.is_ev,
    engine_displacement_l: state.engine_displacement_l,
  };
}

/**
 * 能源类型这一项会连带改动力形式（syncIsEv 干的就是这件事）。
 * 算它的 BOM 影响时必须先按候选类型切 is_ev / 电池 / 排量，
 * 否则会拿纯电的电机成本去算燃油车，得出一个不存在的价差。
 */
function inputForEnergyType(input, energyType) {
  const ev = isEvFromEnergyType(energyType);
  return {
    ...input,
    is_ev: ev,
    battery_kwh: ev ? (batteryStash > 0 ? batteryStash : DEFAULTS.battery_kwh) : 0,
    engine_displacement_l: ev
      ? 0
      : Math.max(Number(state.engine_displacement_l) || 0, DISP_MIN_L),
  };
}

/** 在"当前选择"基础上把某配置项钉成指定选项后的 BOM 成本（元）；组合非法时返回 null */
function bomWith(itemId, choiceId, input, sig) {
  if (sig !== bomCacheSig) {
    bomCache = new Map();
    bomCacheSig = sig;
  }
  const key = `${itemId}:${choiceId}`;
  if (bomCache.has(key)) return bomCache.get(key);
  let value = null;
  try {
    const base = itemId === 'energy_type' ? inputForEnergyType(input, choiceId) : input;
    value = simulate(
      { ...base, config: { ...state.config, [itemId]: choiceId } },
      options,
    ).manufacturing_cost_cny;
  } catch (err) {
    value = null; // requires 没满足等非法组合：不给数字，后面退回只显示价差
  }
  bomCache.set(key, value);
  return value;
}

/**
 * 某选项对总价的影响（元）= BOM 变化 + 价差变化，**相对当前已选的那一项**。
 * 相对"当前"而不是"默认"：用户点一下卡片，右上角变多少，卡片就该写多少。
 * 若相对默认，从 Nappa 换成织物时卡片写 −4000，右上角却掉 1 万，反而更乱。
 */
function choiceTotalDelta(item, choice, input, sig) {
  const pickedId = state.config[item.id] || item.default;
  const picked = item.choices.find((c) => c.id === pickedId);
  if (!picked || choice.id === picked.id) return 0;
  const dPrice =
    Number(choice.effects?.price_delta ?? 0) - Number(picked.effects?.price_delta ?? 0);
  const withChoice = bomWith(item.id, choice.id, input, sig);
  const withPicked = bomWith(item.id, picked.id, input, sig);
  if (withChoice === null || withPicked === null) return dPrice;
  return Math.round(withChoice - withPicked) + dPrice;
}

/** 钱：一万以上用「万」，避免卡片上出现 +18140 元 这种长数字 */
function fmtMoney(yuan) {
  const abs = Math.abs(yuan);
  const sign = yuan > 0 ? '+' : '−';
  return abs >= 10000 ? `${sign}${(abs / 10000).toFixed(1)} 万` : `${sign}${abs} 元`;
}

function choiceMarkup(item) {
  if (!item) return '';
  const picked = state.config[item.id] || item.default;
  // 不兼容选项置灰：原因由 rules/constraints.js 现算，规则仍来自 options.yaml
  const blocked = blockedChoices(item.id, state.config, options);
  // 卡片数字的口径和右上角一致：都相对"默认选项"、都含 BOM 变化
  const input = carInputBase();
  const sig = JSON.stringify(input);
  return `
    <div class="ctl" data-item="${item.id}">
      <div class="ctl-head">
        <span class="ctl-label">${item.name}</span>
      </div>
      <div class="choices">
        ${item.choices.map((c) => {
          const cls = c.id === picked ? 'chip on' : blocked.has(c.id) ? 'chip off' : 'chip';
          const block = blocked.get(c.id);
          const extra = block ? ` data-block="${escAttr(block)}" title="${escAttr(block)}"
            aria-disabled="true"` : '';
          // 说明直接用数据里的 tags（「结构简单 · 成本低」这种大白话），
          // 再补一行这个选项对总价的影响：BOM 变化 + 选装价差，合起来才是右上角会变的数
          const desc = (c.tags || []).join(' · ');
          const delta = choiceTotalDelta(item, c, input, sig);
          const price = delta ? `<span class="ch-price">${fmtMoney(delta)}</span>` : '';
          return `<button type="button" class="${cls}" data-choice="${c.id}"${extra}>
            <span class="ch-name">${c.name}</span>
            <span class="ch-desc">${desc}</span>${price}
          </button>`;
        }).join('')}
      </div>
      ${blocked.size ? '<div class="ctl-why">灰色选项与当前选择冲突，点一下看原因</div>' : ''}
    </div>`;
}

/** 属性值转义（原因文案里含中文书名号与分号，不该破坏属性） */
function escAttr(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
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

// ============ 渲染：必选设置 ============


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

    const input = {
      length_mm: state.length_mm,
      width_mm: state.width_mm,
      height_mm: state.height_mm,
      battery_kwh: state.is_ev ? state.battery_kwh : 0,
      motor_power_kw: state.motor_power_kw,
      cd: state.cd,
      is_ev: state.is_ev,
      // 排量只在燃油 / HEV 时有物理意义，引擎内部也会按 is_ev 再兜一次
      engine_displacement_l: state.engine_displacement_l,
    };
    const result = simulate({ ...input, config: state.config }, options);
    // 选装影响：与「全默认配置」对比。state.config 只存非默认项，{} 即全默认，
    // 所以这一对结果天然是「相对默认」的口径，不会和选装价差混在一起
    const base = Object.keys(state.config).length
      ? simulate({ ...input, config: {} }, options)
      : null;
    return { result, base, effects, errors };
  } catch (err) {
    return { result: null, effects, errors: [err.message] };
  }
}

function render() {
  const { result, base, effects, errors } = compute();
  const legal = errors.length === 0;

  // 警示条：不合法的原因照实说，不静默修正
  els.warn.hidden = legal;
  els.warn.textContent = legal ? '' : '配置不合法：' + errors.join('；');

  paintNumbers(result, legal);
  paintBudget(result, legal);
  paintExtras(result, effects, legal, base);
  paintMatch(result, legal, effects?.config_score ?? 0);

  // 状态进 URL：只写与默认不同的项，刷新与分享都能还原（ARCH 3.6，无 step 键）
  // built=1 / budget 是 UI 状态而非车辆参数：整备完成后才写 built
  const qs = encodeState(state, configOrder);
  const parts = qs ? [qs.slice(1)] : [];
  if (matchUnlocked) parts.push('built=1');
  if (budgetWan !== DEFAULT_BUDGET) parts.push(`budget=${budgetWan}`);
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
  // 制造成本卡显示的是「总价」= BOM 成本 + 选装价差（2026-12-16 口径 A）。
  // 理由：BOM 里没有选装溢价，光显示 BOM 的话，选真皮 / 音响时卡片写 +1 万、
  // 这个数字却一动不动；反过来双电机这种材料真变贵的，卡片又写 +0。两个数永远不相等。
  const totalWan =
    !legal || !result ? null : result.manufacturing_cost_wan + (result.config?.price_delta_cny || 0) / 10000;
  const cost = totalWan === null ? '—' : totalWan.toFixed(1);

  // 计时动画的目标值：重算时先停掉上一轮，避免两段动画抢同一个数字
  cancelAnimationFrame(timingRaf);
  accelTarget = canDrive ? result.acceleration_0_100s : null;

  els.values.accel.textContent = accel;
  els.values.range.textContent = range;
  els.values.cost.textContent = cost;

  // 涨跌高亮：利好=绿 / 利空=红（SPEC §19 #12）
  flash(els.cards.accel, last.accel, canDrive ? result.acceleration_0_100s : null, true);
  flash(els.cards.range, last.range, legal && result && state.is_ev ? result.range_cltc_km : null, false);
  flash(els.cards.cost, last.cost, totalWan, true);

  last.accel = canDrive ? result.acceleration_0_100s : null;
  last.range = legal && result && state.is_ev ? result.range_cltc_km : null;
  last.cost = totalWan;
}

/**
 * 预算进度条 + 悬浮总价条（P1）
 *
 * 总价 = 制造成本 + 选装价差（SPEC §4.3 的"超预算 → 成本卡片变红"），
 * 是造车口径的估算，不是售价；超了只标红，不拦着用户继续选（SPEC 硬约定：不阻止）。
 */
function paintBudget(result, legal) {
  const total =
    legal && result
      ? result.manufacturing_cost_wan + (result.config?.price_delta_cny || 0) / 10000
      : null;
  const ratio = total === null ? 0 : total / budgetWan;
  const over = ratio > 1;

  els.bbBudgetVal.textContent = String(budgetWan);
  els.bbTotal.textContent = total === null ? '—' : total.toFixed(1);
  els.bbFill.style.width = `${Math.min(ratio * 100, 100).toFixed(1)}%`;
  els.bbOver.hidden = !over;
  els.bbFill.classList.toggle('over', over);
  els.cards.cost.classList.toggle('over', over);
}

/**
 * 0–100 计时动画（P1）
 *
 * 数字从 0 跑到引擎算出的值，终点严格等于引擎结果（不插值、不美化）。
 * 这一段只改显示：动画结束写回 target.toFixed(2)，与静态渲染完全一致。
 */
function playAccelTiming() {
  if (accelTarget === null || !Number.isFinite(accelTarget)) return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;
  cancelAnimationFrame(timingRaf);
  const target = accelTarget;
  const dur = Math.min(1400, Math.max(520, target * 190));
  const t0 = performance.now();
  const tick = (now) => {
    const k = Math.min((now - t0) / dur, 1);
    const eased = 1 - Math.pow(1 - k, 2.2);   // 先快后慢，像跑表
    els.values.accel.textContent = (target * eased).toFixed(2);
    if (k < 1) {
      timingRaf = requestAnimationFrame(tick);
    } else {
      els.values.accel.textContent = target.toFixed(2);
    }
  };
  timingRaf = requestAnimationFrame(tick);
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
function paintExtras(result, effects, legal, base = null) {
  if (!legal || !result) {
    els.extras.textContent = '';
    return;
  }
  const parts = [
    `整备质量 ${Math.round(result.curb_weight_kg)} kg`,
    `迎风面积 ${result.frontal_area_m2} m²`,
  ];
  if (state.is_ev) parts.push(`能耗 ${result.consumption_kwh_per_100km} kWh/100km`);
  // 右上角那张卡现在是「总价」，这里把它的构成摊开：BOM 成本 + 选装价差。
  // 不写成"比默认配置 ±X"——卡片上的数字是"换成这个会变多少"（相对当前选择），
  // 两者本来就不能相加，写成同比口径会让人误算。
  const priceDelta = result.config?.price_delta_cny || 0;
  parts.push(`BOM 成本 ${result.manufacturing_cost_wan.toFixed(1)} 万`);
  parts.push(priceDelta ? `选装价差 ${fmtMoney(priceDelta)}` : '选装价差 0 元');
  parts.push(`配置丰富度 ${effects.config_score} 分`);
  const delta = extraDeltaLine(result, base);
  els.extras.innerHTML = `<div>${parts.join('　·　')}</div>`
    + (delta ? `<div class="extras-delta">${delta}</div>` : '');
}

/**
 * 选装影响：当前配置 vs 全默认配置的四个数之差（P1 配置 effects 可见性）
 * state.config 只存非默认项，base 为 null 说明全是默认值，不显示这一行
 */
function extraDeltaLine(result, base) {
  if (!result || !base) return '';
  const signed = (n) => (n > 0 ? `+${n}` : `−${Math.abs(n)}`);
  const items = [];

  const dMass = Math.round(result.curb_weight_kg) - Math.round(base.curb_weight_kg);
  if (dMass) items.push(`质量 ${signed(dMass)} kg`);

  if (state.is_ev) {
    const dRange = Math.round(result.range_cltc_km) - Math.round(base.range_cltc_km);
    if (dRange) items.push(`续航 ${signed(dRange)} km`);
  }

  const dAcc = result.acceleration_0_100s - base.acceleration_0_100s;
  if (Math.abs(dAcc) >= 0.05) {
    items.push(`破百 ${dAcc > 0 ? '+' : '−'}${Math.abs(dAcc).toFixed(2)} s`);
  }

  const dCost = Math.round(result.manufacturing_cost_cny) - Math.round(base.manufacturing_cost_cny);
  if (dCost) items.push(`BOM 成本 ${fmtMoney(dCost)}`);

  return items.length ? `选装影响（相对全默认）　${items.join('　·　')}` : '';
}

/**
 * 结果仪表 + 匹配卡片（板块 5）
 *
 * 数字全部来自 match.js（match.py 的翻译）：本函数只负责把 CarInput + EngineResult
 * 递进去、把 MatchResult 交给 result.js 渲染，不在前端重算距离、重排、截断。
 * 出现时机：走完全部步骤才解锁（验收①），解锁后回退改参数时留着并跟着实时重算。
 * 配置非法时（ARCH 3.8）没有可信的 EngineResult，匹配区整块隐藏，不给旧结果充数。
 */
function paintMatch(result, legal, configScore = 0) {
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
  els.match.innerHTML = renderResult(matchResult, matchCfg, {
    isEv: state.is_ev,
    configScore,
  });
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
