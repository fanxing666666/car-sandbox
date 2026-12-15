/**
 * 懒人入口（P1）：一句话 → 参数
 *
 * 纯本地关键词匹配，不联网、不调 LLM（SPEC §6.4 的兜底路径）。
 * 只返回"想改哪些东西"，合法性仍由 options.yaml 与 engine 决定：
 * 解析器不猜数字、不编数据，没听懂的词直接忽略。
 */

/** 一条规则：命中正则 → 写哪些参数 / 配置 */
const CAR_RULES = [
  { re: /(大空间|宽敞|车大|大一点|后排大)/, car: { length_mm: 5000, width_mm: 1960, wheelbase_mm: 3050 }, label: '大空间' },
  { re: /(小巧|好停车|紧凑|小车|代步)/, car: { length_mm: 4300, width_mm: 1800, wheelbase_mm: 2700 }, label: '小巧' },
  { re: /(低趴|跑车|轿跑|运动姿态)/, car: { height_mm: 1360, coupe_angle_deg: 32, ground_clearance_mm: 120 }, label: '低趴' },
  { re: /(suv|越野|高底盘|高车身)/i, car: { height_mm: 1780, ground_clearance_mm: 200 }, label: 'SUV 姿态' },
  { re: /(长续航|续航长|跑得远)/, car: { battery_kwh: 100 }, label: '长续航' },
  { re: /(性能|加速快|推背|马力大)/, car: { motor_power_kw: 420 }, label: '性能取向' },
  { re: /(省电|省油|经济|够用就行)/, car: { motor_power_kw: 140 }, label: '经济取向' },
  { re: /(19\s*寸)/, car: { wheel_diameter_in: 19 }, label: '19 寸轮径' },
  { re: /(20\s*寸)/, car: { wheel_diameter_in: 20 }, label: '20 寸轮径' },
  { re: /(21\s*寸)/, car: { wheel_diameter_in: 21 }, label: '21 寸轮径' },
  { re: /(22\s*寸)/, car: { wheel_diameter_in: 22 }, label: '22 寸轮径' },
];

/** 配置规则：多个 choice 一起写（例：四驱 = 驱动形式 + 电机布局） */
const CONFIG_RULES = [
  { re: /(四驱|四轮驱动|awd)/i, config: { drivetrain: 'awd', motor_layout: 'dual_awd' }, label: '四驱' },
  { re: /(后驱|后轮驱动|rwd)/i, config: { drivetrain: 'rwd', motor_layout: 'single_rwd' }, label: '后驱' },
  { re: /(前驱|前轮驱动|fwd)/i, config: { drivetrain: 'fwd' }, label: '前驱' },
  { re: /(空气悬架|空悬|空气悬挂)/, config: { elastic_element: 'air' }, label: '空气悬架' },
  { re: /(cdc|电磁悬架|可变阻尼)/i, config: { damper: 'cdc' }, label: 'CDC 减振' },
  { re: /(舒适|软一点)/, config: { tuning: 'comfort' }, label: '舒适调校' },
  { re: /(运动调校|硬一点|操控)/, config: { tuning: 'sport' }, label: '运动调校' },
  { re: /(冰箱)/, config: { fridge: 'compressor' }, label: '车载冰箱' },
  { re: /(后排屏|彩电|后排娱乐)/, config: { rear_screen: 'has_rear' }, label: '后排屏' },
  { re: /(大屏|中控屏大)/, config: { center_screen: 's172' }, label: '17.2 寸中控屏' },
  { re: /(hud|抬头显示)/i, config: { hud: 'arhud' }, label: 'AR-HUD' },
  { re: /(天幕|全景天窗)/, config: { panoramic_roof: 'has_roof' }, label: '全景天幕' },
  { re: /(氛围灯)/, config: { ambient_light: 'l64' }, label: '64 色氛围灯' },
  { re: /(电吸门)/, config: { soft_close_door: 'has' }, label: '电吸门' },
  { re: /(nappa|真皮)/i, config: { seat_material: 'nappa' }, label: 'Nappa 真皮' },
  { re: /(座椅加热)/, config: { seat_function: 'heat' }, label: '座椅加热' },
  { re: /(座椅通风|通风座椅)/, config: { seat_function: 'vent' }, label: '座椅通风' },
  { re: /(座椅按摩|按摩座椅)/, config: { seat_function: 'massage' }, label: '座椅按摩' },
  { re: /(零重力)/, config: { zero_gravity: 'has_zg' }, label: '零重力座椅' },
  { re: /(智驾|noa|辅助驾驶|自动驾驶)/i, config: { adas_solution: 'huawei_qiankun', lidar_count: 'one', adas_level: 'city_noa' }, label: '城市 NOA 智驾' },
  { re: /(激光雷达)/, config: { lidar_count: 'one' }, label: '激光雷达' },
  { re: /(柏林之声|品牌音响|好音响)/, config: { audio_brand: 'burmester', speaker_count: 'sp20' }, label: '品牌音响' },
  { re: /(800v)/i, config: { voltage_platform: 'v800' }, label: '800V 平台' },
  { re: /(三元锂)/, config: { battery_chemistry: 'ncm' }, label: '三元锂' },
  { re: /(磷酸铁锂|刀片电池)/, config: { battery_chemistry: 'lfp' }, label: '磷酸铁锂' },
  { re: /(尾翼|包围)/, config: { spoiler_kit: 'has_kit' }, label: '尾翼包围' },
  { re: /(后轮转向)/, config: { rear_wheel_steer: 'has_rws' }, label: '后轮转向' },
  { re: /(全铝|铝车身)/, config: { body_material: 'aluminum' }, label: '全铝车身' },
  { re: /(香氛)/, config: { extras_cockpit: 'has_extras' }, label: '香氛套装' },
  { re: /(双拼)/, config: { exterior_tweaks: 'has_ext' }, label: '双拼色车顶' },
  // 能源类型放最后：前面的 800V / 三元锂 只在纯电下成立，由 app 的 pruneDriveConfig 兜底
  { re: /(增程|增程式)/, config: { energy_type: 'erev' }, label: '增程' },
  { re: /(插混|插电混动)/, config: { energy_type: 'phev' }, label: '插混' },
  { re: /(油电混动|hev)/i, config: { energy_type: 'hev' }, label: 'HEV' },
  { re: /(燃油|汽油|油车)/, config: { energy_type: 'ice', engine_form: 'l4' }, label: '燃油' },
  { re: /(纯电|电车|电动)/, config: { energy_type: 'bev' }, label: '纯电' },
];

const SEAT_RULES = [
  { re: /(四座|4\s*座)/, id: 's4', label: '4 座' },
  { re: /(五座|5\s*座)/, id: 's5', label: '5 座' },
  { re: /(六座|6\s*座)/, id: 's6', label: '6 座' },
  { re: /(七座|7\s*座)/, id: 's7', label: '7 座' },
];

/** 预设：一句话很像某个套餐时先整套套用，再让具体关键词覆盖 */
const PRESET_RULES = [
  { re: /(奶爸|带娃|两个孩子|三胎)/, id: 'dad', label: '奶爸车' },
  { re: /(性能玩家|赛道|激情|零百快)/, id: 'sport', label: '性能玩家' },
  { re: /(通勤|上班|代步车)/, id: 'commute', label: '极简通勤' },
  { re: /(家用|家庭|省心)/, id: 'family', label: '家用舒适' },
];

/**
 * @param {string} text 用户的一句话
 * @returns {{preset: string|null, car: object, config: object, budget: number|null, hits: string[]}}
 */
export function parseSentence(text) {
  const t = String(text || '').trim().toLowerCase();
  const car = {};
  const config = {};
  const hits = [];
  const say = (label) => {
    if (label && !hits.includes(label)) hits.push(label);
  };
  if (!t) return { preset: null, car, config, budget: null, hits };

  let preset = null;
  for (const p of PRESET_RULES) {
    if (p.re.test(t)) {
      preset = p.id;
      say(p.label);
      break;
    }
  }

  for (const r of SEAT_RULES) {
    if (r.re.test(t)) {
      config.seat_layout = r.id;
      say(r.label);
      break;
    }
  }
  for (const r of CAR_RULES) {
    if (r.re.test(t)) {
      Object.assign(car, r.car);
      say(r.label);
    }
  }
  for (const r of CONFIG_RULES) {
    if (r.re.test(t)) {
      Object.assign(config, r.config);
      say(r.label);
    }
  }

  // 预算：25 万 / 25万以内 / 预算 18.5 万
  let budget = null;
  const m = t.match(/(?:预算\s*)?(\d{1,2}(?:\.\d+)?)\s*万/);
  if (m) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n >= 5 && n <= 40) {
      budget = n;
      say(`预算 ${n} 万`);
    }
  }

  return { preset, car, config, budget, hits };
}
