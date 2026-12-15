/**
 * 约束规则解释器（P1「不兼容选项置灰 + 解释」）
 *
 * 规则本身仍来自 data/options.yaml 的 requires / conflicts，判定复用
 * src/engine/config.js 的 checkSelection —— 这里不新增规则、不改口径，
 * 只把"选了这个会怎样"翻译成一句人话，供界面置灰与点击解释。
 *
 * 做法：对每个候选选项，把它放进当前选择里跑一次全量校验，
 * 只挑出"当前选择没有、选了它才会出现"的新错误。
 * 这样既不会误伤本来就合法的选项，也不会把链接里已存在的老问题算到它头上。
 */
import { checkSelection } from '../engine/config.js';

/** 与 app.js 的 pruneDriveConfig 保持一致：切动力类型时自动清理对方那一组 */
const ENGINE_ITEMS = ['engine_form', 'intake_form'];
const BATTERY_ITEMS = ['battery_chemistry', 'voltage_platform', 'battery_brand'];

const CONFLICT_RE = /^(\S+)=(\S+) 与 (\S+) 冲突$/;
const NEED_RE = /^(\S+)=(\S+) 需要先选中 (\S+)$/;

/** 当前能源类型是否按纯电处理（ARCH 3.2：bev / erev / phev → true） */
function isEvOf(selection) {
  const et = selection.energy_type;
  return et !== 'ice' && et !== 'hev';
}

/** 全默认 + 用户选择 */
function fullSelection(selection, items) {
  const full = {};
  for (const it of items) full[it.id] = it.default;
  for (const [k, v] of Object.entries(selection || {})) {
    if (items.some((it) => it.id === k)) full[k] = v;
  }
  return full;
}

/** 把 errors 里的 item_id / choice_id 翻成「中文名」 */
function labelToken(token, items) {
  const item = items.find((it) => it.id === token);
  if (item) return `「${item.name}」`;
  for (const it of items) {
    const prefix = `${it.id}_`;
    if (!token.startsWith(prefix)) continue;
    const choice = (it.choices || []).find((c) => c.id === token.slice(prefix.length));
    if (choice) return `「${it.name} · ${choice.name}」`;
  }
  return `「${token}」`;
}

/** `item=choice` / `item_choice` 两种写法统一成后者，便于判断题里说的是不是同一对 */
function normToken(text) {
  const m = text.match(/^(\S+)=(\S+)$/);
  return m ? `${m[1]}_${m[2]}` : text;
}

/** 单条校验错误 → 人话 */
function humanize(message, items) {
  const conflict = message.match(CONFLICT_RE);
  if (conflict) {
    const a = labelToken(`${conflict[1]}_${conflict[2]}`, items);
    return `不能同时选${a}和${labelToken(conflict[3], items)}`;
  }
  const need = message.match(NEED_RE);
  if (need) {
    const a = labelToken(`${need[1]}_${need[2]}`, items);
    return `${a}需要先选${labelToken(need[3], items)}`;
  }
  return message;
}

/**
 * 同一条冲突会在两个选项上各报一次（ARCH 3.8 已知问题：Python 侧双向报）。
 * 这里按"两个 token 的无序组合"去重，只留第一条，避免同一句话念两遍。
 */
function dedupe(messages) {
  const seen = new Set();
  const out = [];
  for (const msg of messages) {
    const conflict = msg.match(CONFLICT_RE);
    const key = conflict
      ? `c:${[normToken(`${conflict[1]}=${conflict[2]}`), normToken(conflict[3])].sort().join('|')}`
      : `r:${msg}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(msg);
  }
  return out;
}

/**
 * 某个配置项下，哪些选项现在不能选
 *
 * @param {string} itemId 配置项 id
 * @param {object} selection 用户当前选择（state.config，只含偏离默认的项）
 * @param {array}  items data/options.json 的 items
 * @returns {Map<string, string>} choice_id → 不能选的原因（人话）
 */
export function blockedChoices(itemId, selection, items) {
  const item = items.find((it) => it.id === itemId);
  const blocked = new Map();
  if (!item) return blocked;

  const full = fullSelection(selection, items);
  // 只检查用户显式选过的项，与引擎运行时口径一致（app.js 传进来的 state.config 只含偏离默认的项）。
  // 否则"补全过来的默认值"会被当成用户选择：燃油车的 engine_form 默认是 none，
  // 而 none 与 energy_type=bev 冲突，于是纯电会被自己的默认值锁死、永远点不了。
  const explicit = new Set(
    Object.keys(selection || {}).filter((k) => items.some((it) => it.id === k)),
  );
  // 当前选择本来就可能不合法（链接直达 / 老数据），先记下来，后面做差集
  const baseline = new Set(checkSelection(full, items, explicit));

  for (const choice of item.choices || []) {
    if (choice.id === full[itemId]) continue; // 已选中的永远可点

    let candidate = { ...full, [itemId]: choice.id };
    const only = new Set(explicit);
    only.add(itemId);
    if (itemId === 'energy_type') {
      const ev = isEvOf(candidate);
      const drop = ev ? [...ENGINE_ITEMS, 'motor_layout'] : [...BATTERY_ITEMS, 'motor_layout'];
      candidate = { ...candidate };
      // 回落到默认值而不是删键：tokenActive 把"缺键"也当偏离默认，删了反而误报冲突
      for (const id of drop) {
        const it = items.find((x) => x.id === id);
        if (!it) continue;
        // 纯电要保留用户真正选的电机布局（已经没有「无」这个选项了）；
        // 燃油 / HEV 界面不提供这一项，一律回落
        if (id === 'motor_layout' && ev) continue;
        candidate[id] = it.default;
        // 运行时这些项会被 pruneDriveConfig 删掉，不再参与校验；
        // 否则燃油车的 engine_form / intake_form 默认值会把「纯电」锁死
        only.delete(id);
      }
    }

    const fresh = dedupe(
      checkSelection(candidate, items, only).filter((msg) => !baseline.has(msg)),
    ).map((msg) => humanize(msg, items));

    if (fresh.length) blocked.set(choice.id, [...new Set(fresh)].join('；'));
  }
  return blocked;
}
