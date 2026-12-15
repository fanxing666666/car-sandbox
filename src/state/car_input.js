/**
 * 造车台的状态定义（ARCH 3.2 CarInput + SPEC §8 的 11 个滑块）
 *
 * 这里集中放"用户能调的量"：默认值、范围、单位、人话提示、是否已接入引擎。
 * 默认值与 ARCH 3.2 表格逐项对齐；改这里必须同步改 ARCH 3.2 和 URL 短名表。
 */

/**
 * CarInput 默认值（ARCH 3.2）——同时也是 URL 编码的"省略基准"：
 * 与默认值相同的项不写进 URL。
 */
export const DEFAULTS = {
  length_mm: 4700,
  width_mm: 1850,
  height_mm: 1440,
  wheelbase_mm: 2875,
  ground_clearance_mm: 150,
  coupe_angle_deg: 15,
  wheel_diameter_in: 18,
  battery_kwh: 75,
  motor_power_kw: 200,
  engine_displacement_l: 0,
  cd: 0.22,
  is_ev: true,
};

/**
 * 11 个滑块（SPEC §8.1 尺寸造型 7 个 + §8.2 动力 4 个）
 *
 * url：ARCH 3.6 的短名
 * wired：引擎当前是否真的用到了它（ARCH 3.2 的 ✅ / ⏳ 状态列）
 *   false 的滑块照样渲染、照样进 URL，但界面必须标注"不影响结果"，
 *   不许让用户拖了没反应还以为坏了。
 */
export const SLIDERS = [
  {
    key: 'length_mm', url: 'len', label: '车长', unit: 'mm',
    min: 3800, max: 5300, step: 10, wired: true,
    hint: '4.6 m 紧凑型，4.9 m 中大型',
  },
  {
    key: 'width_mm', url: 'wid', label: '车宽', unit: 'mm',
    min: 1600, max: 2100, step: 5, wired: true,
    hint: '越宽越稳，越难停',
  },
  {
    key: 'height_mm', url: 'hgt', label: '车高', unit: 'mm',
    min: 1300, max: 1900, step: 5, wired: true,
    hint: '1.45 m 轿车，1.7 m SUV',
  },
  {
    key: 'wheelbase_mm', url: 'wb', label: '轴距', unit: 'mm',
    min: 2400, max: 3300, step: 10, wired: false,
    hint: '决定后排腿部空间',
  },
  {
    key: 'ground_clearance_mm', url: 'gc', label: '离地间隙', unit: 'mm',
    min: 100, max: 250, step: 5, wired: false,
    hint: '高＝SUV，低＝轿跑',
  },
  {
    key: 'coupe_angle_deg', url: 'angle', label: '溜背角', unit: '°',
    min: 0, max: 45, step: 1, wired: false,
    hint: '越大越运动，后排头越挤',
  },
  {
    key: 'wheel_diameter_in', url: 'wheel', label: '轮径', unit: 'inch',
    min: 16, max: 22, step: 1, wired: false,
    hint: '好看，但费电、颠',
  },
  {
    key: 'battery_kwh', url: 'batt', label: '电池容量', unit: 'kWh',
    min: 0, max: 130, step: 1, wired: true,
    hint: '60 度≈450km，100 度≈700km',
  },
  {
    key: 'motor_power_kw', url: 'kw', label: '电机总功率', unit: 'kW',
    // max 是纯电上限；燃油 / HEV 在 app.js 里压到 500 kW（POWER_MAX_ICE_KW）
    min: 0, max: 1200, step: 5, wired: true,
    hint: '家用 150 够，5 秒破百要 300+',
  },
  {
    key: 'engine_displacement_l', url: 'disp', label: '发动机排量', unit: 'L',
    // 下限 1.0（2026-12-16）：发动机形式已不许选「无」，排量为 0 就等于"有车没发动机"。
    // 纯电不显示这一项的有效值（渲染时按 0 处理），详见 app.js 的 normalizeDisplacement。
    min: 1, max: 6.5, step: 0.1, wired: true,
    hint: '排量只影响重量与成本，快不快请调上面的功率；3.0L 以上每升增重更明显',
  },
  {
    key: 'cd', url: 'cd', label: '风阻系数', unit: '',
    min: 0.20, max: 0.45, step: 0.01, wired: true,
    hint: 'SUV 很难低于 0.30',
  },
];

/**
 * URL 短名 → CarInput 字段名（ARCH 3.6 的短名表），顺序即编码顺序。
 *
 * 注意：这里的顺序与 SLIDERS 的界面顺序**故意不同**——
 * 界面按 SPEC §8 排（电池→功率→排量→风阻），URL 按 ARCH 3.6 表排（…→cd→ev→cfg→disp）。
 * 排量 `disp` 在 ARCH 里排最后（cfg 之后），由 url.js 单独追加，不在此列表。
 */
export const URL_KEY_ORDER = [
  { url: 'len', key: 'length_mm' },
  { url: 'wid', key: 'width_mm' },
  { url: 'hgt', key: 'height_mm' },
  { url: 'wb', key: 'wheelbase_mm' },
  { url: 'gc', key: 'ground_clearance_mm' },
  { url: 'angle', key: 'coupe_angle_deg' },
  { url: 'wheel', key: 'wheel_diameter_in' },
  { url: 'batt', key: 'battery_kwh' },
  { url: 'kw', key: 'motor_power_kw' },
  { url: 'cd', key: 'cd' },
  { url: 'ev', key: 'is_ev' },
];

/** 排序在 cfg 之后的字段（ARCH 3.6 表里排最后） */
export const URL_KEY_TRAILING = [{ url: 'disp', key: 'engine_displacement_l' }];

const SLIDER_BY_KEY = new Map(SLIDERS.map((s) => [s.key, s]));

/** 取某个字段的范围（用于 clamp） */
export function limitsOf(key) {
  const s = SLIDER_BY_KEY.get(key);
  return s ? { min: s.min, max: s.max } : null;
}

/** 把数值 clamp 到该字段的合法区间（ARCH 3.2「超出范围前端 clamp」） */
export function clampValue(key, value) {
  const lim = limitsOf(key);
  if (!lim) return value;
  return Math.min(Math.max(value, lim.min), lim.max);
}

/**
 * 能源类型 → is_ev（ARCH 3.2）
 * bev / erev → true；ice / hev → false；phev 暂按 true（起步按电驱近似，待实测校准）
 */
export function isEvFromEnergyType(energyType) {
  if (energyType === 'ice' || energyType === 'hev') return false;
  return true;
}

/** 该能源类型是否带动力电池（用于禁用电池滑块） */
export function hasBattery(energyType) {
  return isEvFromEnergyType(energyType);
}
