/**
 * 步骤定义（板块 4.5）
 *
 * 把 33 个决定拆成「每次 1~3 个」的组，顺序由 HANDOFF 板块 4.5 卡硬约定 1 定死：
 *   第 0 步 预设 → ①尺寸 ②姿态 ③能源类型 ④动力 ⑤电池/发动机 ⑥底盘 ⑦智驾
 *
 * 四条口径：
 * - 能源类型单独占一步（5 张大卡片），动力里的驱动形式 / 电机布局 / 功率再单独一步；
 * - 燃油与 HEV 不提供「电机布局」，发动机项并进动力页；电驱才有「电池」步（约定 7）；
 *   所以不含预设的总页数：电驱 11 页、燃油与 HEV 10 页（含第 0 步预设是 12 / 11）；
 * - 基础设置 7 步装完全部 P0 项；剩下 P1 16 项是同一条步骤条上的 4 页（座舱内选配 / 座椅 / 音响 / 外观），
 *   一组一页，点圆点就能翻页（2026-12-16 用户要求：页面太长），且必须逐项有值（2026-12-15 用户要求）；
 * - 姿态 4 项（轴距/离地间隙/溜背角/轮径）引擎未接入，界面必须标注"只改车图"
 *   （ARCH 3.2 ⏳），不许给它们编造数字反馈（约定 3）。
 */
import { SLIDERS } from '../state/car_input.js';

const BY_KEY = new Map(SLIDERS.map((s) => [s.key, s]));

/** 只改车图、不影响三个数字的参数（引擎未接入） */
export const SHAPE_KEYS = new Set([
  'wheelbase_mm',
  'ground_clearance_mm',
  'coupe_angle_deg',
  'wheel_diameter_in',
]);

/** 已经排进主流步骤的配置项，必选设置里要排除 */
const STEP_ITEMS = new Set([
  'energy_type',
  'motor_layout',
  'drivetrain',
  'battery_brand',
  'rear_suspension',
  'front_suspension',
  'elastic_element',
  'damper',
  'tuning',
  'brake',
  'adas_solution',
  'lidar_count',
  'adas_level',
]);

/** 只在条件步骤里出现的配置项，不进进阶设置（避免选出一堆必然冲突的组合） */
const CONDITIONAL_ITEMS = new Set([
  'engine_form',
  'intake_form',
  'battery_chemistry',
  'voltage_platform',
]);

const slider = (key) => ({ kind: 'slider', key, spec: BY_KEY.get(key) });
const pick = (item) => ({ kind: 'choice', item });

/**
 * 能源类型卡片的说明文案（纯展示层，不改 options.json）
 *
 * role：这套动力由什么组成，用户一眼能对上"有没有发动机"；
 * pros：这类动力最占便宜的地方，只讲差异、不下"值得买"的结论。
 */
export const ENERGY_CARDS = {
  bev: {
    role: '电池 + 电机',
    pros: '能耗最低、动力最直接，没有发动机保养项',
  },
  phev: {
    role: '发动机 + 电机（可插枪充电）',
    pros: '市区用电、长途用油，没有续航焦虑',
  },
  erev: {
    role: '电池 + 小排量发动机（仅作为发电机，不直接驱动车轮）',
    pros: '全程电驱手感，发动机只负责发电，越堵越省',
  },
  hev: {
    role: '发动机 + 小电机（不能外接充电）',
    pros: '不用充电，油耗比纯燃油低一截',
  },
  ice: {
    role: '发动机',
    pros: '补能最快、车价最低，高速长途最省心',
  },
};

/**
 * 生成当前车型对应的步骤表
 *
 * @param {{isEv: boolean}} ctx isEv 来自 energy_type（ARCH 3.2）
 * @returns {Array<{id:string,title:string,sub:string,controls:Array}>}
 */
export function stepPlan({ isEv, items }) {
  // 只有电驱侧才单开「电池」步；燃油 / HEV 的发动机项并进「动力」页（用户要求：动力和发动机在一起）
  const batteryStep = isEv
    ? {
        id: 'battery',
        title: '电池',
        sub: '容量定续航，化学体系定单价与折损',
        controls: [pick('battery_chemistry'), pick('battery_brand'), slider('battery_kwh'), pick('voltage_platform')],
      }
    : null;

  return [
    {
      id: 'preset',
      title: '选一个起点',
      sub: '预设只是起手式，后面每一步都能改；也可以直接往下走',
      controls: [],
    },
    {
      id: 'size',
      title: '尺寸',
      sub: '车长 / 车宽 / 车高直接进质量、迎风面积与成本公式',
      controls: [slider('length_mm'), slider('width_mm'), slider('height_mm')],
    },
    {
      id: 'stance',
      title: '姿态',
      sub: '这四项只改车图轮廓，不影响破百 / 续航 / 成本（引擎未接入）',
      controls: [
        slider('wheelbase_mm'),
        slider('ground_clearance_mm'),
        slider('coupe_angle_deg'),
        slider('wheel_diameter_in'),
      ],
    },
    {
      id: 'energy',
      title: '能源类型',
      sub: '先定动力从哪来：这五个卡片决定后面出「电池」还是「发动机」，也决定破百 / 续航 / 成本的口径',
      controls: [{ kind: 'cards', key: 'energy_type' }],
    },
    {
      id: 'power',
      title: '动力',
      sub: isEv
        ? '驱动形式与电机布局决定抓地力、成本，也和后悬架互相约束'
        : '驱动形式、发动机形式与排量一起进物理：排量改整备质量与发动机成本',
      // 燃油 / HEV 没有电机布局可选（HEV 的小电机固定不可选），功率按发动机功率算
      controls: isEv
        ? [pick('drivetrain'), pick('motor_layout'), slider('motor_power_kw')]
        : [
            pick('drivetrain'),
            slider('motor_power_kw'),
            pick('engine_form'),
            pick('intake_form'),
            slider('engine_displacement_l'),
          ],
    },
    ...(batteryStep ? [batteryStep] : []),
    {
      id: 'chassis',
      title: '底盘',
      sub: '后悬架与四驱互斥，冲突会立刻在顶部报出来',
      controls: [
        pick('rear_suspension'),
        pick('front_suspension'),
        pick('elastic_element'),
        pick('damper'),
        pick('tuning'),
        pick('brake'),
      ],
    },
    {
      id: 'adas',
      title: '智驾',
      sub: '高等级能力需要激光雷达支撑，选错会被拦下',
      controls: [pick('adas_solution'), pick('lidar_count'), pick('adas_level')],
    },
    // 必选设置并入同一套步骤：一组一页，点圆点就能翻过去（页面不再一屏铺 16 项）
    ...requiredSteps(items),
  ];
}

/** 必选设置的 4 组成步骤：座舱内选配 / 座椅 / 音响 / 外观 */
function requiredSteps(items) {
  if (!Array.isArray(items) || !items.length) return [];
  const groups = requiredGroups(items);
  return groups.map((g, i) => ({
    id: `required-${i}`,
    title: g.category === '座舱' ? '座舱内选配' : g.category,
    sub: `必选设置 ${i + 1}/${groups.length} · ${g.items.length} 项，全部都要选`,
    controls: g.items.map((it) => pick(it.id)),
  }));
}

/**
 * 「必选设置」的分组：P0 项全在基础设置里，这里只剩 P1 的 16 项，按 category 归组
 *
 * @param {Array} items data/options.json 的 items
 * @param {{isEv: boolean}} ctx
 * @returns {Array<{category:string, items:Array}>}
 */
export function requiredGroups(items) {
  const groups = new Map();
  for (const it of items) {
    if (it.tier === 'p2') continue;              // SPEC §9.4：P2 入库但不渲染
    if (STEP_ITEMS.has(it.id)) continue;
    if (CONDITIONAL_ITEMS.has(it.id)) continue;
    if (!groups.has(it.category)) groups.set(it.category, []);
    groups.get(it.category).push(it);
  }
  return [...groups].map(([category, list]) => ({ category, items: list }));
}
