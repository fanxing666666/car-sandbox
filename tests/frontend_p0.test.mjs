// P0 回归：实际加载 src/app.js，调用它的 applyOneline，而不是另写一份判断逻辑。
// 只为这个测试绕开启动和 DOM 绘制；解析、预设、状态归一等业务函数全部走真实实现。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const appPath = path.join(root, 'src', 'app.js');
const source = fs.readFileSync(appPath, 'utf8');
assert.match(source, /init\(\);\s*$/, 'app.js 的启动行已变化，请更新前端 P0 测试的注入点');

globalThis.document = { querySelector: () => null };

const instrumented = source.replace(
  /init\(\);\s*$/,
  `
function __p0Setup(items) {
  options = items;
  itemsById = new Map(items.map((item) => [item.id, item]));
  configOrder = items.map((item) => item.id);
  for (const key of Object.keys(state)) delete state[key];
  Object.assign(state, structuredClone(DEFAULTS));
  state.config = {};
  batteryStash = DEFAULTS.battery_kwh;
  batteryConfigStash = null;
  steps = [];
  stepIndex = 0;
  maxStep = 0;
  done = false;
  budgetWan = DEFAULT_BUDGET;
  matchUnlocked = false;
}
function __p0Apply(text) {
  const originals = { paintCar, paintStep, scheduleRender, showWhy };
  paintCar = () => {};
  paintStep = () => {};
  scheduleRender = () => {};
  showWhy = () => {};
  try { applyOneline(text); } finally { Object.assign(originals); }
}
function __p0ComputeState() {
  const { result, effects, errors } = compute();
  return { legal: errors.length === 0, errors, result, config_score: effects?.config_score };
}
export { __p0Setup, __p0Apply, __p0ComputeState, state, referenceTotalWan as __p0ReferenceTotalWan };
`,
);

const tmpPath = path.join(root, 'src', `.p0-app-${process.pid}.mjs`);
fs.writeFileSync(tmpPath, instrumented, 'utf8');
try {
  const app = await import(pathToFileURL(tmpPath).href);
  const payload = JSON.parse(fs.readFileSync(path.join(root, 'data', 'options.json'), 'utf8'));

  // 初始是默认纯电：切燃油后必须像手动选能源一样补齐排量、清电池、保留合法配置。
  app.__p0Setup(payload.items);
  const originalBattery = app.state.battery_kwh;
  app.state.battery_kwh = 80;
  app.state.motor_power_kw = 700;
  app.__p0Apply('燃油');
  assert.equal(app.state.is_ev, false);
  assert.equal(app.state.config.energy_type, 'ice');
  assert.ok(app.state.engine_displacement_l >= 2, '切燃油后排量仍为 0 / 过小');
  assert.equal(app.state.motor_power_kw, 500, '切燃油后功率未压到燃油上限');
  assert.equal(app.state.battery_kwh, 0);
  assert.equal(app.state.config.battery_chemistry, undefined);
  let computed = app.__p0ComputeState();
  assert.equal(computed.legal, true, `切燃油后配置不合法：${computed.errors.join('；')}`);
  assert.ok(computed.result && computed.result.manufacturing_cost_wan > 0);

  // 再切回纯电：排量归零、电池还原、燃油互斥配置被清掉。
  app.__p0Apply('纯电');
  assert.equal(app.state.is_ev, true);
  assert.equal(app.state.engine_displacement_l, 0);
  assert.equal(app.state.battery_kwh, 80, '切回纯电后没有还原之前暂存的电量');
  assert.equal(app.state.config.energy_type, undefined, '纯电是默认能源，不应把默认值写进配置');
  assert.equal(app.state.config.engine_form, undefined);
  computed = app.__p0ComputeState();
  assert.equal(computed.legal, true, `切回纯电后配置不合法：${computed.errors.join('；')}`);
  assert.ok(computed.result && computed.result.range_cltc_km > 0);

  // 命中预设后再被句内「燃油」覆盖：必须按最终能源归一，而不是停在预设的纯电状态。
  app.__p0Setup(payload.items);
  app.__p0Apply('家用燃油');
  assert.equal(app.state.is_ev, false);
  assert.equal(app.state.config.energy_type, 'ice');
  assert.ok(app.state.engine_displacement_l >= 2);
  assert.equal(app.state.battery_kwh, 0);
  assert.equal(app.state.config.motor_layout, undefined);
  computed = app.__p0ComputeState();
  assert.equal(computed.legal, true, `预设+燃油覆盖后配置不合法：${computed.errors.join('；')}`);

  // 保留原电池默认值，避免不小心把初始默认值改了却由第一段测试的显式赋值掩盖。
  assert.ok(originalBattery > 0);

  // 参考总价只有一套前端公式：BOM + 选装价差，与后端派生值同口径。
  const total = app.__p0ReferenceTotalWan({
    manufacturing_cost_wan: 17.3,
    config: { price_delta_cny: 14500 },
  });
  assert.ok(Math.abs(total - 18.75) < 1e-9);
  assert.ok(Math.abs(app.__p0ReferenceTotalWan({ manufacturing_cost_wan: 20, config: {} }) - 20) < 1e-9);

  console.log('frontend P0 checks passed');
} finally {
  fs.rmSync(tmpPath, { force: true });
}
