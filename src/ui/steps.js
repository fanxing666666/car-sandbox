/**
 * 步骤定义（板块 4.5）
 *
 * 把 33 个决定拆成「每次 1~3 个」的组，顺序由 HANDOFF 板块 4.5 卡硬约定 1 定死：
 *   第 0 步 预设 → ①尺寸 ②姿态 ③动力 ④电池/发动机 ⑤底盘 ⑥智驾
 *
 * 三条口径：
 * - 动力步定下 energy_type 后，第 ④ 步在「电池」与「发动机」之间切换（约定 7）；
 *   不出现的步骤不进 steps 数组，所以总步数会从 7 变成 7（数组长度不变，只换内容）；
 * - 基础设置（上面 6 步）装完全部 P0 项；剩下的 P1 16 项落到基础设置之后的「必选设置」，
 *   按 options.json 的 category 分组，且不再是"可不改"，而是必须逐项有值（2026-12-15 用户要求）；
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
 * 生成当前车型对应的步骤表
 *
 * @param {{isEv: boolean}} ctx isEv 来自 energy_type（ARCH 3.2）
 * @returns {Array<{id:string,title:string,sub:string,controls:Array}>}
 */
export function stepPlan({ isEv }) {
  const energyStep = isEv
    ? {
        id: 'battery',
        title: '电池',
        sub: '容量定续航，化学体系定单价与折损',
        controls: [pick('battery_chemistry'), pick('battery_brand'), slider('battery_kwh'), pick('voltage_platform')],
      }
    : {
        id: 'engine',
        title: '发动机',
        sub: '形式与排量都进物理：形式改功率增量，排量改整备质量与发动机成本',
        controls: [pick('engine_form'), pick('intake_form'), slider('engine_displacement_l')],
      };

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
      id: 'power',
      title: '动力',
      sub: '能源类型决定下一步出「电池」还是「发动机」',
      controls: [
        pick('energy_type'),
        pick('drivetrain'),
        pick('motor_layout'),
        slider('motor_power_kw'),
      ],
    },
    energyStep,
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
  ];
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
