// P1/P2 真浏览器回归：不启动后端、不调用真实 AI；/api/explain 由路由拦截并返回固定文案。
// 运行：npm run test:e2e（自动起本地静态服务器；也可设 E2E_BASE_URL 指向已有服务）。
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARTIFACTS = path.join(ROOT, 'tests', 'artifacts');
mkdirSync(ARTIFACTS, { recursive: true });

function findBrowser() {
  const candidates = [
    process.env.PLAYWRIGHT_BROWSER_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  ].filter(Boolean);
  const found = candidates.find(existsSync);
  if (!found) throw new Error('未找到 Edge/Chrome；设置 PLAYWRIGHT_BROWSER_PATH 后重试');
  return found;
}

let server = null;
async function startServer() {
  if (process.env.E2E_BASE_URL) return process.env.E2E_BASE_URL;
  const port = process.env.E2E_PORT || '8161';
  const base = `http://127.0.0.1:${port}`;
  server = spawn(process.env.PYTHON || 'python', ['-m', 'http.server', port, '--bind', '127.0.0.1'], {
    cwd: ROOT, stdio: 'ignore', windowsHide: true,
  });
  let lastError = null;
  for (let i = 0; i < 50; i += 1) {
    try {
      const response = await fetch(`${base}/package.json`);
      if (response.ok) return base;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`静态服务器未就绪：${lastError?.message || base}`);
}

const base = await startServer();
const executablePath = findBrowser();
const browser = await chromium.launch({ executablePath, headless: true });
let totalAudits = 0;
let totalControls = 0;

try {
  async function openPage({ name, width, height, isMobile, interceptAI = true }) {
    const context = await browser.newContext({
      viewport: { width, height }, deviceScaleFactor: 1, isMobile, hasTouch: isMobile,
    });
    const page = await context.newPage();
    const errors = [];
    const requests = [];
    page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(`console.error: ${message.text()}`);
    });
    await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204, body: '' }));
    if (interceptAI) {
      await page.route('**/api/explain', async (route) => {
        requests.push(JSON.parse(route.request().postData() || '{}'));
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ text: `浏览器回归占位解读 · ${name}` }),
        });
      });
    }
    // 不带查询参数：项目把任意查询串当成“别人分享的半成品车”，会直接跳到第 1 步。
    await page.goto(`${base}/`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#progress .dot');
    return { context, page, errors, requests };
  }

  async function audit(page, label, enforceTouch) {
    const result = await page.evaluate(() => {
      const elements = [...document.querySelectorAll(
        'button, input, select, textarea, summary, a[href], [role="button"]'
      )];
      const small = [];
      const expanded = [];
      let checked = 0;

      const px = (value) => (value.endsWith('px') ? Number.parseFloat(value) : NaN);
      for (const el of elements) {
        if (el.disabled) continue;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        checked += 1;
        let box = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
        let wasExpanded = false;
        // 透明伪元素也可以承接点击；把它的绝对定位外扩计入“真实命中区”。
        for (const pseudo of ['::before', '::after']) {
          const css = getComputedStyle(el, pseudo);
          if (css.content === 'none' || css.pointerEvents === 'none' || css.position !== 'absolute') continue;
          const left = px(css.left);
          const right = px(css.right);
          const top = px(css.top);
          const bottom = px(css.bottom);
          if ([left, right, top, bottom].some(Number.isNaN)) continue;
          // 负的 left/top 向外扩；负的 right/bottom 也向外扩。
          box.left += left;
          box.right -= right;
          box.top += top;
          box.bottom -= bottom;
          wasExpanded = true;
        }
        const effectiveWidth = box.right - box.left;
        const effectiveHeight = box.bottom - box.top;
        const desc = {
          tag: el.tagName.toLowerCase(),
          text: (el.innerText || el.getAttribute('aria-label') || el.type || '').trim().slice(0, 24),
          width: Math.round(effectiveWidth * 10) / 10,
          height: Math.round(effectiveHeight * 10) / 10,
          rect: [Math.round(rect.width * 10) / 10, Math.round(rect.height * 10) / 10],
        };
        if (wasExpanded) expanded.push(desc);
        if (effectiveWidth < 43.5 || effectiveHeight < 43.5) small.push(desc);
      }
      return {
        title: document.querySelector('#step-title')?.innerText,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth,
        checked,
        small,
        expanded,
      };
    });
    totalAudits += 1;
    totalControls += result.checked;
    assert.ok(result.title && result.title !== '—', `${label}: 页面未完成初始化`);
    assert.ok(
      result.scrollWidth <= result.innerWidth + 1,
      `${label}: 横向溢出 ${result.scrollWidth} > ${result.innerWidth}`
    );
    if (enforceTouch) {
      assert.deepEqual(result.small, [], `${label}: 存在小于 44px 的可点区域 ${JSON.stringify(result.small)}`);
    }
    return result;
  }

  async function fullFlow({ name, width, height, isMobile, enforceTouch }) {
    const { context, page, errors, requests } = await openPage({ name, width, height, isMobile });
    try {
      await audit(page, `${name} 起点`, enforceTouch);
      await page.screenshot({ path: path.join(ARTIFACTS, `e2e-${name}-initial.png`), fullPage: true });

      let steps = 0;
      let title = '';
      while (steps < 16) {
        title = await page.locator('#step-title').innerText();
        if (title.includes('整备完成')) break;
        const next = page.locator('#step-next');
        assert.equal(await next.isDisabled(), false, `${name}: ${title} 的下一步不可用`);
        await next.click();
        await page.waitForFunction(
          (previous) => {
            const current = document.querySelector('#step-title')?.innerText;
            return current && current !== previous;
          },
          title,
          { timeout: 5000 }
        );
        steps += 1;
        await page.waitForTimeout(60);
        await audit(page, `${name} step ${steps}`, enforceTouch);
      }

      title = await page.locator('#step-title').innerText();
      assert.match(title, /整备完成/, `${name}: 未到达结果页，停在 ${title}`);
      await page.locator('#match').waitFor({ state: 'visible', timeout: 3000 });
      await page.waitForFunction(
        () => document.querySelectorAll('#match .mcard').length >= 3,
        null,
        { timeout: 3000 }
      );
      await page.waitForFunction(
        () => document.querySelector('#explain')?.hidden === false
        && document.querySelector('#explain')?.textContent.includes('浏览器回归占位解读'),
        null,
        { timeout: 5000 }
      );
      assert.equal(requests.length, 1, `${name}: 到达结果页后应只请求一次占位解读，实际 ${requests.length}`);
      const payload = requests[0];
      assert.equal(payload.car_input?.is_ev, true, `${name}: 解读请求未带 car_input`);
      assert.equal(payload.car_input?.motor_power_kw, 200);
      assert.equal(payload.car_input?.battery_kwh, 75);
      assert.equal(typeof payload.car_input?.config, 'object', `${name}: car_input.config 缺失`);
      assert.notEqual(payload.car_input?.config, null);
      assert.ok(Number.isFinite(payload.engine_result?.acceleration_0_100s));
      assert.ok(Number.isFinite(payload.engine_result?.range_cltc_km));
      assert.ok(Number.isFinite(payload.engine_result?.manufacturing_cost_wan));
      assert.ok(Array.isArray(payload.match_result?.matches));
      assert.equal(errors.length, 0, `${name}: 控制台/页面错误 ${errors.join(' | ')}`);

      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: path.join(ARTIFACTS, `e2e-${name}-result.png`), fullPage: true });
      return { name, steps, requestCount: requests.length, aiText: '浏览器回归占位解读' };
    } finally {
      await context.close();
    }
  }

  const mobile = await fullFlow({ name: 'mobile375', width: 375, height: 812, isMobile: true, enforceTouch: true });
  const desktop = await fullFlow({ name: 'desktop1280', width: 1280, height: 900, isMobile: false, enforceTouch: false });

  // 常用窄屏只做首屏几何（同一页 CSS/DOM，完整交互已由 375 覆盖）。
  for (const width of [320, 390, 414]) {
    const height = width === 320 ? 700 : 812;
    const { context, page, errors } = await openPage({ name: `smoke${width}`, width, height, isMobile: true, interceptAI: false });
    try {
      await audit(page, `smoke${width}`, true);
      assert.equal(errors.length, 0, `smoke${width}: ${errors.join(' | ')}`);
      if (width === 390) {
        await page.screenshot({ path: path.join(ARTIFACTS, 'e2e-mobile390-initial.png'), fullPage: true });
      }
    } finally {
      await context.close();
    }
  }

  console.log(JSON.stringify({
    status: 'PASS', base, browser: executablePath,
    fullFlows: [mobile, desktop], touchAudits: totalAudits, interactiveControlsChecked: totalControls,
    note: 'AI 请求全部由浏览器路由拦截并返回占位文案，没有调用真实模型。',
  }, null, 2));
} finally {
  await browser.close();
  if (server) server.kill();
}
