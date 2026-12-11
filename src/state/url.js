/**
 * URL 状态编解码（ARCH 3.6）
 *
 * 规则：
 * - query string，只写**与默认值不同**的项，键顺序固定（见 car_input.js 的 URL_KEY_ORDER）；
 * - 数字最多 2 位小数，不补零，不带单位；
 * - cfg 编码 `item_id:choice_id`，逗号分隔，顺序按 options.yaml 出现顺序；
 * - 解码：缺省项用默认值；越界 clamp；未知 item / choice 忽略并 console.warn，
 *   **不得让页面崩掉**，也不许静默改用户的其他参数；
 * - 编码后超过 2000 字符视为异常（当前不可能，留作防御）。
 */
import { DEFAULTS, URL_KEY_ORDER, URL_KEY_TRAILING, clampValue } from './car_input.js';

/** 数字 → URL 片段：最多 2 位小数，不补零 */
function fmtNum(v) {
  return String(Number(Number(v).toFixed(2)));
}

/**
 * 把当前状态编码成 query string（以 '?' 开头；全默认时返回空串）
 *
 * 键顺序：URL_KEY_ORDER（len…ev）→ cfg → disp（ARCH 3.6 表顺序）
 *
 * @param {object} state  含 CarInput 字段 + config 对象
 * @param {string[]} configOrder 配置项 id 的固定顺序（options.yaml 顺序）
 */
export function encodeState(state, configOrder = []) {
  const parts = [];

  for (const { url, key } of URL_KEY_ORDER) {
    if (key === 'is_ev') {
      // 布尔量编码成 1/0，且只在偏离默认时写
      if (Boolean(state.is_ev) !== Boolean(DEFAULTS.is_ev)) parts.push(`${url}=${state.is_ev ? 1 : 0}`);
      continue;
    }
    const v = state[key];
    if (v === undefined || v === null) continue;
    if (Number(v) === Number(DEFAULTS[key])) continue;
    parts.push(`${url}=${fmtNum(v)}`);
  }

  // 配置：按 options.yaml 顺序，只写非空项
  const cfg = state.config || {};
  const pairs = [];
  const ordered = new Set(configOrder);
  for (const itemId of configOrder) {
    const choiceId = cfg[itemId];
    if (choiceId) pairs.push(`${itemId}:${choiceId}`);
  }
  // 兜底：不在 order 里的已知项（正常情况下不会出现）
  for (const [itemId, choiceId] of Object.entries(cfg)) {
    if (!ordered.has(itemId) && choiceId) pairs.push(`${itemId}:${choiceId}`);
  }
  if (pairs.length) parts.push('cfg=' + pairs.join(','));

  // 排在 cfg 之后的字段（ARCH 3.6 表里排量在最后）
  for (const { url, key } of URL_KEY_TRAILING) {
    const v = state[key];
    if (v === undefined || v === null) continue;
    if (Number(v) === Number(DEFAULTS[key])) continue;
    parts.push(`${url}=${fmtNum(v)}`);
  }

  const qs = parts.length ? '?' + parts.join('&') : '';

  // 防御：长度异常说明编码逻辑出问题了，宁可报错也不静默截断
  if (qs.length > 2000) console.warn('[url] 状态串超过 2000 字符，可能编码异常');

  return qs;
}

/**
 * 从 query string 还原状态
 *
 * @param {string} search location.search，如 '?len=4720&cfg=motor_layout:dual_awd'
 * @param {(itemId: string, choiceId: string) => boolean} [isKnownChoice]
 *        判断配置项/选项是否存在于 options.json；不传则全部接受
 * @returns {object} 含 CarInput 字段 + config 的部分状态（缺失项已用默认值补齐）
 */
export function decodeState(search, isKnownChoice = null) {
  const state = { ...DEFAULTS, config: {} };
  const params = new URLSearchParams(search || '');
  const byUrl = new Map([...URL_KEY_ORDER, ...URL_KEY_TRAILING].map((k) => [k.url, k.key]));

  for (const [url, raw] of params.entries()) {
    if (url === 'cfg') continue; // 配置串单独处理（见函数末尾）

    const key = byUrl.get(url);
    if (!key) {
      // 未知短名：忽略，但要说出来，方便排查别人手改链接
      console.warn(`[url] 忽略未知参数: ${url}=${raw}`);
      continue;
    }

    if (key === 'is_ev') {
      state.is_ev = raw === '1' || raw === 'true';
      continue;
    }

    const n = Number(raw);
    if (!Number.isFinite(n)) {
      console.warn(`[url] 参数 ${url} 不是有效数字，已忽略: ${raw}`);
      continue;
    }
    state[key] = clampValue(key, n);
    if (state[key] !== n) console.warn(`[url] 参数 ${url}=${n} 越界，已收敛到 ${state[key]}`);
  }

  // cfg=item:choice,item:choice
  const cfgRaw = params.get('cfg');
  if (cfgRaw) {
    for (const pair of cfgRaw.split(',')) {
      const idx = pair.indexOf(':');
      if (idx <= 0) {
        console.warn(`[url] 忽略无法解析的配置: ${pair}`);
        continue;
      }
      const itemId = pair.slice(0, idx).trim();
      const choiceId = pair.slice(idx + 1).trim();
      if (isKnownChoice && !isKnownChoice(itemId, choiceId)) {
        console.warn(`[url] 忽略未知配置项/选项: ${itemId}:${choiceId}`);
        continue;
      }
      state.config[itemId] = choiceId;
    }
  }

  return state;
}
