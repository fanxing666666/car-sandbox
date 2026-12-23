/**
 * LLM 解读段落（板块 6）
 *
 * 只做四件事：防抖 → 调 /api/explain → 渲染一段话 → 失败静默收起。
 * 它不是首屏关键路径：没 key / 断网 / 超时 / 后端校验不过，本块直接不出现，
 * 上面的三个数字与三张卡片不受任何影响（交接卡硬约定 6）。
 *
 * 三条口径（交接卡硬约定）：
 * 1. 同参数不重复请求：以"车辆参数 + 匹配结果"整体做指纹缓存（硬约定 7）；
 * 2. 拖动防抖 ≥600ms，拖动过程中不发请求（硬约定 7）；
 * 3. 失败最多留一条 console.warn，不重试、不转圈、不白屏（硬约定 6）。
 */

const ENDPOINT = '/api/explain';
const DEBOUNCE_MS = 600;      // 硬约定 7：停止拖动 600ms 后才发请求
const CLIENT_TIMEOUT_MS = 10000; // 服务端 8s 上限 + 一点余量，防止请求悬挂
const CACHE_MAX = 24;

const cache = new Map();      // 指纹 → 文案
let timer = 0;
let controller = null;
let token = 0;                // 请求序号：参数变了就丢弃旧响应
let warned = false;           // 一次会话最多一条 warn

/** HTML 转义：模型输出同样不能直接当 HTML 塞进去 */
function esc(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fingerprint(payload) {
  return JSON.stringify(payload);
}

/** 收起并作废在途请求（结果区被隐藏、参数非法、重新开始时调用） */
export function hideExplain(container) {
  if (!container) return;
  token += 1;
  clearTimeout(timer);
  if (controller) {
    controller.abort();
    controller = null;
  }
  container.hidden = true;
  container.innerHTML = '';
}

/**
 * 请求一段解读（带防抖与缓存）
 *
 * @param {{container: HTMLElement, engineResult: object, matchResult: object, carInput: object, carBrief: object}} opts
 */
export function scheduleExplain({ container, engineResult, matchResult, carInput, carBrief }) {
  if (!container) return;

  const payload = {
    engine_result: engineResult,
    match_result: matchResult,
    car_input: carInput,
    car_brief: carBrief,
  };
  const key = fingerprint(payload);

  // 参数又变了：取消上一轮等待与在途请求，重新计时
  clearTimeout(timer);
  if (controller) {
    controller.abort();
    controller = null;
  }
  token += 1;

  timer = setTimeout(() => run(container, payload, key), DEBOUNCE_MS);
}

async function run(container, payload, key) {
  const myToken = ++token;

  // 同参数直接复用上次结果，不发请求
  if (cache.has(key)) {
    paint(container, cache.get(key));
    return;
  }

  controller = new AbortController();
  const guard = setTimeout(() => controller && controller.abort(), CLIENT_TIMEOUT_MS);

  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (myToken !== token) return;          // 参数已变，丢弃这次结果
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = await res.json();
    const text = String(data.text || '').trim();
    if (!text) throw new Error('empty text');
    if (myToken !== token) return;

    cache.set(key, text);
    if (cache.size > CACHE_MAX) {
      cache.delete(cache.keys().next().value); // 简单的 FIFO 淘汰
    }
    paint(container, text);
  } catch (err) {
    if (myToken !== token) return;          // 旧请求失败不影响当前参数
    // 降级：整块不出现，页面其余部分照常
    container.hidden = true;
    container.innerHTML = '';
    if (!warned) {
      warned = true;
      console.warn('[explain] 解读不可用，已静默降级：', err && err.message ? err.message : err);
    }
  } finally {
    clearTimeout(guard);
    if (myToken === token) controller = null;
  }
}

function paint(container, text) {
  container.innerHTML = `<p class="explain-text">${esc(text)}</p>
    <p class="explain-tag">AI 解读 · 只复述引擎与匹配结果里的数字</p>`;
  container.hidden = false;
}
