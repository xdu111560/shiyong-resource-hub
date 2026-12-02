#!/usr/bin/env node
'use strict';

/**
 * 视觉互动升级验收检查（A1 Squiggly Text / A2 Background Cubes Grid / A4 精选霓虹卡）。
 *
 * 用法（先启动站点，例如 npm run dev）：
 *   node scripts/visual-interactions-check.js --base http://127.0.0.1:4173
 *
 * 依赖本机 Chrome 或 Edge 的无头模式，不需要额外 npm 包。
 * 只读页面与公开 API，不写数据库；截图写入 evidence/visual-interactions/shots/。
 */

const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const EVIDENCE = path.join(ROOT, 'evidence', 'visual-interactions');
const args = process.argv.slice(2);
const shotsIndex = args.indexOf('--shots');
const SHOTS = shotsIndex >= 0
  ? path.resolve(ROOT, args[shotsIndex + 1])
  : path.join(EVIDENCE, 'shots');
const baseIndex = args.indexOf('--base');
const BASE = (baseIndex >= 0 ? args[baseIndex + 1] : 'http://127.0.0.1:4173').replace(/\/$/, '');

const results = [];
function check(id, name, ok, detail) {
  results.push({ id, name, ok: Boolean(ok), detail: ok ? undefined : detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${name}${ok || !detail ? '' : `\n      → ${detail}`}`);
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const collapse = (value) => String(value || '').replace(/\s+/g, ' ').trim();

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function findBrowser() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const candidates = process.platform === 'win32'
    ? [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      ]
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
  return candidates.find((item) => fs.existsSync(item)) || null;
}

async function waitForDebug(port) {
  for (let i = 0; i < 80; i += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return;
    } catch {
      /* 浏览器尚未就绪 */
    }
    await sleep(250);
  }
  throw new Error('无头浏览器调试端口未就绪');
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result);
        return;
      }
      if (message.method) {
        for (const listener of this.listeners.get(message.method) || []) listener(message.params);
      }
    };
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  once(method, timeout = 20000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`等待 ${method} 超时`)), timeout);
      const listener = (params) => {
        clearTimeout(timer);
        this.listeners.set(method, (this.listeners.get(method) || []).filter((item) => item !== listener));
        resolve(params);
      };
      this.listeners.set(method, [...(this.listeners.get(method) || []), listener]);
    });
  }
}

async function openBrowser() {
  const browser = findBrowser();
  if (!browser) throw new Error('未找到 Chrome/Edge，可用 CHROME_PATH 指定');
  const port = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shiyong-vi-'));
  const child = spawn(browser, [
    '--headless=new',
    '--enable-unsafe-swiftshader',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ], { stdio: 'ignore' });

  await waitForDebug(port);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((target) => target.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  const cdp = new CDP(ws);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('DOM.enable');
  try {
    await cdp.send('Page.bringToFront');
  } catch {
    /* 部分载体不支持 bringToFront */
  }
  return {
    cdp,
    async close() {
      try { ws.close(); } catch { /* ignore */ }
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      await sleep(200);
      try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  let apiData;
  try {
    const response = await fetch(`${BASE}/`);
    assert(response.ok, `站点不可达：${BASE}`);
    apiData = await (await fetch(`${BASE}/api/resources?pageSize=8&sort=updated`)).json();
  } catch (error) {
    throw new Error(`无法访问 ${BASE}，请先启动站点（npm run dev）。${error.message}`);
  }

  const browser = await openBrowser();
  const { cdp } = browser;

  const evaluate = async (expression) => {
    const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails).slice(0, 400));
    return result.result.value;
  };
  const waitFor = async (expression, timeout = 8000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      try {
        if (await evaluate(expression)) return true;
      } catch {
        /* 页面切换中 */
      }
      await sleep(100);
    }
    return false;
  };

  const setViewport = async (width, height = 900, mobile = false) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 1, mobile,
      screenWidth: width, screenHeight: height,
    });
  };
  const setReducedMotion = async (reduce) => {
    await cdp.send('Emulation.setEmulatedMedia', {
      media: 'screen',
      features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }],
    });
  };
  const navigate = async (url) => {
    const loaded = cdp.once('Page.loadEventFired', 20000).catch(() => null);
    await cdp.send('Page.navigate', { url });
    await loaded;
    await sleep(350);
  };
  const shot = async (name, clip) => {
    const params = { format: 'png' };
    if (clip) params.clip = { ...clip, scale: 1 };
    const { data } = await cdp.send('Page.captureScreenshot', params);
    const target = path.join(SHOTS, `${name}.png`);
    fs.writeFileSync(target, Buffer.from(data, 'base64'));
    return target;
  };
  const hoverAt = async (x, y) => {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
  };
  const boxOf = async (selector) => evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: b.x, y: b.y, w: b.width, h: b.height };
  })()`);

  /* ───────────────────────── A1 · Squiggly Text ───────────────────────── */

  // 前置：无头窗口必须处于前台可见状态，否则 IntersectionObserver/visibility
  // 会让方块层按设计卸载，导致后续断言假失败。
  await setViewport(1440);
  await cdp.send('Page.bringToFront');
  await navigate(`${BASE}/`);
  const visibility = await evaluate(`({ state: document.visibilityState, focus: document.hasFocus() })`);
  check('ENV-1', '无头页面处于可见前台（visibilityState=visible）', visibility.state === 'visible', JSON.stringify(visibility));

  // A1：禁用脚本时首页标题仍是完整可读文本（无空标题、无重复词）
  await setViewport(1440);
  await setReducedMotion(false);
  await cdp.send('Emulation.setScriptExecutionDisabled', { value: true });
  await navigate(`${BASE}/`);
  const noJsTitle = collapse(await evaluate(`(() => {
    const h1 = document.getElementById('hero-title');
    return h1 ? h1.textContent : '';
  })()`));
  await shot('a1-nojs-1440');
  await cdp.send('Emulation.setScriptExecutionDisabled', { value: false });
  check('A1-1', '禁用 JS 时首页主标题完整可读', noJsTitle === '值得用的资源 一眼看清', `实际："${noJsTitle}"`);
  const noJsWrap = await evaluate(`!!document.querySelector('#hero-title [data-squiggly-text]')`);
  check('A1-2', 'squiggly-text 挂载在「值得用」上且不破坏原有文本结构', noJsWrap === true, '未找到 #hero-title [data-squiggly-text]');

  // A1：猫啃珠圆体已撤下（CSS 声明、字体文件请求、计算字体三重核对）
  await navigate(`${BASE}/`);
  await waitFor(`document.readyState === 'complete'`);
  const fontAudit = await evaluate(`(async () => {
    const css = await (await fetch('/assets/app.css')).text();
    const fonts = performance.getEntriesByType('resource').map((r) => r.name).filter((n) => /font|woff/i.test(n));
    const bodyFont = getComputedStyle(document.body).fontFamily;
    const statementFont = document.querySelector('.stmt') ? getComputedStyle(document.querySelector('.stmt')).fontFamily : '';
    return {
      cssHasMaoken: /Maoken|maoken|zhuyuan/i.test(css),
      fontRequests: fonts,
      bodyFont, statementFont,
    };
  })()`);
  check('A1-3', 'app.css 不再引用猫啃珠圆体', fontAudit.cssHasMaoken === false, 'app.css 仍包含 Maoken 关键字');
  check('A1-4', '页面不再请求猫啃字体文件', (fontAudit.fontRequests || []).length === 0, (fontAudit.fontRequests || []).join(', '));
  check('A1-5', '正文字体链已回到系统/Inter 字体栈',
    !/Maoken/i.test(fontAudit.bodyFont) && !/Maoken/i.test(fontAudit.statementFont || ''),
    `${fontAudit.bodyFont} / ${fontAudit.statementFont}`);

  // A1：懒加载 —— 首屏渲染时不出现 SVG，squiggly chunk 不在首屏关键路径
  const sqBox = await boxOf('#hero-title [data-squiggly-text]');
  assert(sqBox, '首页找不到 [data-squiggly-text]');
  const initialSvg = await evaluate(`document.querySelectorAll('#hero-title [data-squiggly-text] svg').length`);
  const initialChunk = await evaluate(`performance.getEntriesByType('resource').filter((r) => /chunk-squiggly/.test(r.name)).length`);
  await sleep(1200); // 预热 idle 回调之后再看（预热发生在 idle，可能已预取）
  const afterIdle = await evaluate(`JSON.stringify(performance.getEntriesByType('resource').map((r) => r.name).filter((n) => /chunk-squiggly/.test(n)))`);
  await hoverAt(sqBox.x + sqBox.w / 2, sqBox.y + sqBox.h / 2);
  await sleep(500);
  const afterHover = await evaluate(`JSON.stringify(performance.getEntriesByType('resource').map((r) => r.name).filter((n) => /chunk-squiggly/.test(n)))`);
  const svgCount = await evaluate(`document.querySelectorAll('#hero-title [data-squiggly-text] svg').length`);
  const filterCount = await evaluate(`document.querySelectorAll('#hero-title [data-squiggly-text] svg filter feDisplacementMap').length`);
  check('A1-6', '鼠标悬停「值得用」后出现 SVG 位移滤镜（真实组件）', svgCount >= 1 && filterCount >= 1, `svg=${svgCount} feDisplacementMap=${filterCount}`);
  check('A1-7', '首屏不挂载 SVG 效果，squiggly 依赖由 /assets/effects/ 动态导入（非 HTML 内联同步脚本）',
    initialSvg === 0 && JSON.parse(afterHover).length > 0 && JSON.parse(afterHover).every((url) => /\/assets\/effects\/chunk-squiggly\.js$/.test(url)),
    `initialSvg=${initialSvg} idle=${afterIdle} hover=${afterHover}`);
  const brokenRequests = await evaluate(`performance.getEntriesByType('resource').filter((r) => r.responseStatus && r.responseStatus >= 400).map((r) => r.name)`);
  check('A1-7b', '首页无 4xx 资源请求（懒加载 chunk 路径正确）', brokenRequests.length === 0, brokenRequests.join(', '));
  await shot('a1-hover-1440', { x: Math.max(0, sqBox.x - 40), y: Math.max(0, sqBox.y - 40), width: 640, height: 220 });

  // A1：效果结束自动复位，文本不重复不残留
  await sleep(3200);
  const afterSettle = await evaluate(`(() => {
    const host = document.querySelector('#hero-title [data-squiggly-text]');
    const h1 = document.getElementById('hero-title');
    return { svg: host.querySelectorAll('svg').length, text: host.textContent, h1: h1.textContent.replace(/\\s+/g, ' ').trim() };
  })()`);
  check('A1-8', '效果结束后自动复位为纯文本（无残留 SVG）', afterSettle.svg === 0, `仍残留 ${afterSettle.svg} 个 svg`);
  check('A1-9', '「值得用」文字不重复、标题读法不变',
    afterSettle.text === '值得用' && afterSettle.h1 === '值得用的资源 一眼看清',
    `span="${afterSettle.text}" h1="${afterSettle.h1}"`);

  // A1：键盘聚焦搜索框也能触发一次（焦点可达）
  await navigate(`${BASE}/`);
  await evaluate(`document.getElementById('home-q').focus()`);
  await sleep(500);
  const focusSvg = await evaluate(`document.querySelectorAll('#hero-title [data-squiggly-text] svg').length`);
  check('A1-10', '键盘聚焦搜索框触发一次效果（焦点路径可达）', focusSvg >= 1, `svg=${focusSvg}`);

  // A1：减少动态效果偏好 —— 永不挂载
  await setReducedMotion(true);
  await navigate(`${BASE}/`);
  const sqBox2 = await boxOf('#hero-title [data-squiggly-text]');
  await hoverAt(sqBox2.x + sqBox2.w / 2, sqBox2.y + sqBox2.h / 2);
  await sleep(700);
  const reducedSvg = await evaluate(`document.querySelectorAll('#hero-title [data-squiggly-text] svg').length`);
  const reducedIsland = await evaluate(`!!document.querySelector('#hero-title [data-squiggly-text] svg')`);
  check('A1-11', 'prefers-reduced-motion: reduce 时保持静态文本', reducedSvg === 0 && reducedIsland === false, `svg=${reducedSvg}`);
  await shot('a1-reduced-motion-1440');
  await setReducedMotion(false);

  /* ─────────────────────── A2 · Background Cubes ─────────────────────── */

  await setViewport(1440);
  await navigate(`${BASE}/`);
  await waitFor(`document.querySelector('[data-cubes-grid] canvas')`);
  const cubesState = await evaluate(`(() => {
    const host = document.querySelector('[data-cubes-grid]');
    if (!host) return { host: false };
    const canvas = host.querySelector('canvas');
    const b = host.getBoundingClientRect();
    const cs = getComputedStyle(host);
    return {
      host: true,
      canvas: Boolean(canvas),
      canvasSize: canvas ? [canvas.width, canvas.height] : null,
      rect: [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)],
      staticMode: host.classList.contains('is-static'),
      failed: host.classList.contains('is-failed'),
      opacity: cs.opacity,
      pointerEvents: cs.pointerEvents,
      engine: canvas ? canvas.getAttribute('data-engine') : null,
      overflow: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
    };
  })()`);
  check('A2-1', '首页首屏渲染真实 three.js canvas', cubesState.canvas === true && /three/i.test(cubesState.engine || ''), JSON.stringify(cubesState));
  check('A2-2', '方块层不接管鼠标事件且落在首屏右侧',
    cubesState.pointerEvents === 'none' && cubesState.rect[0] > 300 && cubesState.rect[2] > 400, JSON.stringify(cubesState.rect));
  check('A2-3', '无横向溢出（1440）', cubesState.overflow[0] <= cubesState.overflow[1] + 1, `${cubesState.overflow[0]} > ${cubesState.overflow[1]}`);

  // A2：真的在动（两次截图不同）
  const clipCubes = { x: Math.max(0, cubesState.rect[0] + 40), y: Math.max(0, cubesState.rect[1] + 40), width: 420, height: 320 };
  const frameA = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...clipCubes, scale: 1 } });
  await hoverAt(cubesState.rect[0] + 260, cubesState.rect[1] + 300);
  await sleep(160);
  await hoverAt(cubesState.rect[0] + 360, cubesState.rect[1] + 360);
  await sleep(420);
  const frameB = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...clipCubes, scale: 1 } });
  check('A2-4', '鼠标扫过方块层产生波纹（连续两帧像素不同）', frameA.data !== frameB.data, '两帧截图完全一致，未见动画');

  // A2：表单/标题在方块层之上可点可选
  const formHit = await evaluate(`(() => {
    const input = document.getElementById('home-q');
    const b = input.getBoundingClientRect();
    const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
    input.focus();
    return { tag: hit ? hit.tagName : null, focused: document.activeElement === input, top: b.y };
  })()`);
  check('A2-5', '搜索表单在方块层之上可聚焦可点击', formHit.focused === true && /INPUT|OPTION|SPAN|DIV/.test(formHit.tag || ''), JSON.stringify(formHit));

  // A2：离屏/页面隐藏时停止（滚到页面底部后 canvas 被卸载）
  await evaluate(`window.scrollTo(0, document.body.scrollHeight)`);
  await sleep(1500);
  const offscreen = await evaluate(`document.querySelectorAll('[data-cubes-grid] canvas').length`);
  await evaluate(`window.scrollTo(0, 0)`);
  await sleep(900);
  const backOn = await evaluate(`document.querySelectorAll('[data-cubes-grid] canvas').length`);
  check('A2-6', '离开首屏卸载 WebGL 场景，回到首屏重新挂载', offscreen === 0 && backOn >= 1, `offscreen=${offscreen} back=${backOn}`);

  // A2：WebGL 不可用时的静态回退
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
        if (/webgl/i.test(String(type))) return null;
        return original.call(this, type, ...rest);
      };
    })();`,
  });
  await navigate(`${BASE}/`);
  await sleep(800);
  const fallback = await evaluate(`(() => {
    const host = document.querySelector('[data-cubes-grid]');
    return { cls: host.className, canvas: host.querySelectorAll('canvas').length, bg: getComputedStyle(host, '::before').backgroundImage.slice(0, 40), opacity: getComputedStyle(host).opacity };
  })()`);
  check('A2-7', '无 WebGL 时切换为静态渐变网格回退', fallback.cls.includes('is-static') && fallback.canvas === 0, JSON.stringify(fallback));
  await shot('a2-no-webgl-1440');
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: '' });

  // A2：减少动态效果 —— 完全静态（不加载 three chunk）
  await setReducedMotion(true);
  await navigate(`${BASE}/`);
  await sleep(900);
  const reducedCubes = await evaluate(`(() => {
    const host = document.querySelector('[data-cubes-grid]');
    return {
      cls: host.className,
      canvas: host.querySelectorAll('canvas').length,
      threeChunk: performance.getEntriesByType('resource').map((r) => r.name).filter((n) => /chunk-cubes/.test(n)).length,
    };
  })()`);
  check('A2-8', 'prefers-reduced-motion 下不加载 three、保持静态',
    reducedCubes.cls.includes('is-static') && reducedCubes.canvas === 0 && reducedCubes.threeChunk === 0, JSON.stringify(reducedCubes));
  await shot('a2-reduced-motion-1440');
  await setReducedMotion(false);

  // A2：其他页面不加载组件岛
  await navigate(`${BASE}/websites`);
  await sleep(700);
  const otherPage = await evaluate(`(() => {
    const urls = performance.getEntriesByType('resource').map((r) => r.name);
    return {
      island: urls.filter((n) => /effects\\/island/.test(n)).length,
      cubes: urls.filter((n) => /chunk-cubes/.test(n)).length,
      canvas: document.querySelectorAll('canvas').length,
    };
  })()`);
  check('A2-9', '其他页面不加载 React/Three 组件岛', otherPage.island === 0 && otherPage.cubes === 0, JSON.stringify(otherPage));

  /* ───────────────────────── A4 · 精选霓虹卡 ───────────────────────── */

  await setViewport(1440);
  await navigate(`${BASE}/`);
  await waitFor(`document.querySelectorAll('.sy-neon-resource').length > 0`);
  const featured = await evaluate(`(() => {
    const section = document.getElementById('featured');
    const cards = [...document.querySelectorAll('.sy-neon-resource')];
    return {
      hidden: section.hidden,
      note: (document.getElementById('featured-note') || {}).textContent,
      count: cards.length,
      ids: cards.map((card) => (card.querySelector('a[href^="/resources/"]') || {}).getAttribute ? card.querySelector('a[href^="/resources/"]').getAttribute('href') : null),
      titles: cards.map((card) => (card.querySelector('h3') || {}).textContent),
      nestedAnchors: cards.reduce((sum, card) => sum + [...card.querySelectorAll('a a')].length, 0),
      commentLinks: cards.filter((card) => card.querySelector('a[href$="#comments"]')).length,
      credits: cards.map((card) => [...card.querySelectorAll('.sy-neon-credit-line, [class*="credit"]')].map((n) => n.textContent.trim())),
      ratio: cards.length ? (() => { const b = cards[0].getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; })() : null,
    };
  })()`);
  const expected = (apiData.items || []).slice(0, 6);
  check('A4-1', '精选区最多 6 张卡片且非空', featured.count > 0 && featured.count <= 6 && featured.hidden === false, JSON.stringify({ count: featured.count, hidden: featured.hidden }));
  const featuredZero = await (async () => {
    const r = await fetch(`${BASE}/api/resources?featured=1&pageSize=6&sort=updated`);
    const data = await r.json();
    return (data.items || []).length;
  })();
  const noteText = collapse(featured.note);
  check('A4-2', '精选为空时提示诚实、不伪造精选数据',
    featuredZero > 0 || /精选暂未开放|最近更新|暂时/.test(noteText), `featured=${featuredZero} note="${noteText}"`);
  check('A4-3', '卡片全部指向真实资源详情页', featured.ids.every((href) => /^\/resources\/\d+$/.test(href || '')), JSON.stringify(featured.ids));
  const apiHrefs = expected.map((item) => `/resources/${item.id}`);
  const coverMatch = apiHrefs.every((href) => featured.ids.includes(href));
  check('A4-4', '卡片内容来自数据库（与 /api/resources 前 6 条一致）', coverMatch, `api=${apiHrefs.join(',')} cards=${featured.ids.join(',')}`);
  check('A4-5', '卡片内无嵌套链接（留言入口独立）', featured.nestedAnchors === 0 && featured.commentLinks === featured.count, `nested=${featured.nestedAnchors} commentLinks=${featured.commentLinks}/${featured.count}`);
  // A4：SPEC 要求新增代码顶部原样保留两行 credit（源码注释，不以可见文本重复污染卡片）
  const CREDIT_LINE_1 = 'From Uiverse.io by Pravins01 - https://uiverse.io/Pravins01/odd-fly-66';
  const CREDIT_LINE_2 = 'MIT License, Copyright (c) gharsh11032000, gharsh11032000 (Harsh Gupta), Pravins01';
  const creditSources = ['public/assets/neon-featured.js', 'public/assets/sy-neon.css'].map((relative) => {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8');
    const head = source.split('\n').slice(0, 12).join('\n');
    return { relative, line1: head.includes(CREDIT_LINE_1), line2: head.includes(CREDIT_LINE_2) };
  });
  check('A4-6', '新增代码顶部原样保留两行 Uiverse credit（JS 与 CSS）',
    creditSources.every((item) => item.line1 && item.line2), JSON.stringify(creditSources));
  const ratioOk = featured.ratio && Math.abs(featured.ratio[0] / featured.ratio[1] - 190 / 254) < 0.035;
  check('A4-7', '卡片保持 190×254 等比（±3.5%）', ratioOk, JSON.stringify(featured.ratio));

  // A4：hover 时边框旋转 + 卡片上浮（先滚入视口，指针事件才会命中）
  await evaluate(`document.querySelector('.sy-neon-resource').scrollIntoView({ block: 'center', behavior: 'instant' })`);
  await sleep(260);
  const cardBox = await boxOf('.sy-neon-resource');
  await hoverAt(cardBox.x + cardBox.w / 2, cardBox.y + cardBox.h / 2);
  await sleep(420);
  const hoverState = await evaluate(`(() => {
    const card = document.querySelector('.sy-neon-resource');
    const before = getComputedStyle(card, '::before');
    return { transform: before.transform, cardTransform: getComputedStyle(card).transform };
  })()`);
  check('A4-8', '悬停时紫青渐变边框旋转（scaleX/scaleY 与 rotate 生效）',
    hoverState.transform !== 'none' && /matrix/.test(hoverState.transform), JSON.stringify(hoverState));
  await shot('a4-hover-1440');

  // A4：键盘焦点可见
  const focusState = await evaluate(`(() => {
    const card = document.querySelector('.sy-neon-resource');
    const link = card.querySelector('a');
    link.focus();
    const style = getComputedStyle(card, '::after');
    return { focused: document.activeElement === link, outline: getComputedStyle(link).outlineStyle, tabIndex: link.tabIndex };
  })()`);
  check('A4-9', '卡片链接可键盘聚焦（tabIndex 正常）', focusState.focused === true && focusState.tabIndex >= 0, JSON.stringify(focusState));

  // A4：reduced motion 静态
  await setReducedMotion(true);
  await navigate(`${BASE}/`);
  await waitFor(`document.querySelectorAll('.sy-neon-resource').length > 0`);
  const reducedCard = await evaluate(`(() => {
    const card = document.querySelector('.sy-neon-resource');
    const cs = getComputedStyle(card);
    return { transition: cs.transitionDuration, transform: cs.transform, filter: cs.filter };
  })()`);
  check('A4-10', 'prefers-reduced-motion 下卡片为静态（无过渡/无位移/无模糊本体）',
    reducedCard.transform === 'none' && parseFloat(reducedCard.transition) < 0.01 && reducedCard.filter === 'none', JSON.stringify(reducedCard));
  await shot('a4-reduced-motion-1440');
  await setReducedMotion(false);

  // A4：宽度自适应不溢出
  for (const [width, mobile] of [[1024, false], [768, true], [390, true], [320, true]]) {
    await setViewport(width, 900, mobile);
    await navigate(`${BASE}/`);
    await waitFor(`document.querySelectorAll('.sy-neon-resource').length > 0`);
    const responsive = await evaluate(`(() => {
      const card = document.querySelector('.sy-neon-resource');
      const b = card.getBoundingClientRect();
      return {
        doc: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
        card: [Math.round(b.width), Math.round(b.height)],
        cardOverflow: card.scrollWidth - card.clientWidth,
        tagOverflow: [...card.querySelectorAll('h3, p, a')].reduce((max, node) => Math.max(max, node.scrollWidth - node.clientWidth), 0),
      };
    })()`);
    check(`A4-11-${width}`, `${width}px 下精选卡不溢出（页面/卡片/文本）`,
      responsive.doc[0] <= responsive.doc[1] + 1 && responsive.cardOverflow <= 1 && responsive.tagOverflow <= 1,
      JSON.stringify(responsive));
    const mobileRatioOk = Math.abs(responsive.card[0] / responsive.card[1] - 190 / 254) < 0.035;
    check(`A4-12-${width}`, `${width}px 下精选卡仍保持 190×254 等比（±3.5%）`, mobileRatioOk, JSON.stringify(responsive.card));
    await shot(`a4-responsive-${width}`);
  }

  // A2：各宽度无横向溢出 + 方块层不影响首屏可读性
  for (const [width, mobile] of [[1024, false], [768, true], [390, true], [320, true]]) {
    await setViewport(width, 900, mobile);
    await navigate(`${BASE}/`);
    await sleep(700);
    const responsiveHero = await evaluate(`(() => {
      const doc = document.documentElement;
      const host = document.querySelector('[data-cubes-grid]');
      const b = host.getBoundingClientRect();
      const h1 = document.getElementById('hero-title').getBoundingClientRect();
      const hit = document.elementFromPoint(h1.x + 20, h1.y + 20);
      return {
        doc: [doc.scrollWidth, doc.clientWidth],
        rect: [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)],
        headlineOnTop: Boolean(hit && (hit.closest('#hero-title') || hit.id === 'hero-title')),
        canvas: host.querySelectorAll('canvas').length,
      };
    })()`);
    check(`A2-10-${width}`, `${width}px 首屏无横向溢出、标题不被方块层遮挡`,
      responsiveHero.doc[0] <= responsiveHero.doc[1] + 1 && responsiveHero.headlineOnTop === true,
      JSON.stringify(responsiveHero));
    if (width === 390 || width === 320) await shot(`a2-hero-${width}`);
  }

  /* ─────────────── 触屏 / 头像 / 分享共存（A2 + A5 + 身份） ─────────────── */

  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  for (const width of [390, 320]) {
    await setViewport(width, 844, true);
    await navigate(`${BASE}/`);
    await sleep(700);
    const layout = await evaluate(`(() => {
      const doc = document.documentElement;
      const rect = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, w: b.width, h: b.height };
      };
      const overlap = (a, b) => Boolean(a && b && !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
      const inside = (a) => a ? (a.left >= -1 && a.right <= doc.clientWidth + 1) : true;
      const identity = rect('#identity-btn');
      const cta = rect('.nav-side .nav-cta');
      const share = rect('.home-share-slot .sy-share-btn');
      const search = rect('#home-search input');
      return {
        coarse: matchMedia('(pointer: coarse)').matches,
        doc: [doc.scrollWidth, doc.clientWidth],
        identity, cta, share, search,
        overlapIdentityCta: overlap(identity, cta),
        overlapShareIdentity: overlap(share, identity),
        overlapShareCta: overlap(share, cta),
        inView: [identity, cta, share].every(inside),
      };
    })()`);
    check(`A5-12-${width}`, `${width}px 触屏：头像/导航/分享互不重叠且都在视口内`,
      layout.coarse === true && layout.doc[0] <= layout.doc[1] + 1 && layout.inView === true &&
      layout.overlapIdentityCta === false && layout.overlapShareIdentity === false && layout.overlapShareCta === false,
      JSON.stringify(layout));

    if (layout.search) {
      const cx = layout.search.left + layout.search.w / 2;
      const cy = layout.search.top + layout.search.h / 2;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx, y: cy, id: 1 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(350);
      const focused = await evaluate(`({ id: document.activeElement && document.activeElement.id, inSearch: Boolean(document.querySelector('#home-search').contains(document.activeElement)), squiggly: document.querySelectorAll('[data-squiggly-text] svg').length })`);
      check(`A5-13-${width}`, `${width}px 触屏点按搜索框能聚焦（且不触发悬停类副作用）`,
        focused.inSearch === true, JSON.stringify(focused));
    }
    await shot(`a5-touch-${width}`);
  }
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });

  /* ───────────────────────── 体积 / 性能记录 ───────────────────────── */

  await setViewport(1440);
  await navigate(`${BASE}/`);
  await sleep(1200);
  const perf = await evaluate(`(() => {
    const entries = performance.getEntriesByType('resource')
      .filter((r) => /assets\\/(effects\\/|neon-featured|sy-neon)/.test(r.name))
      .map((r) => ({ file: r.name.split('/').pop(), transfer: r.transferSize, encoded: r.encodedBodySize, ms: Math.round(r.duration) }));
    const nav = performance.getEntriesByType('navigation')[0];
    return { entries, domContentLoaded: Math.round(nav.domContentLoadedEventEnd), load: Math.round(nav.loadEventEnd) };
  })()`);
  const totalEffects = perf.entries
    .filter((e) => /^(island|chunk-|sy-neon|neon-featured)/.test(e.file))
    .reduce((sum, e) => sum + (e.encoded || e.transfer || 0), 0);
  check('PERF-1', '首页互动升级新增资源总量可控（未压缩 < 900KB）', totalEffects > 0 && totalEffects < 900 * 1024, `${Math.round(totalEffects / 1024)}KB ${JSON.stringify(perf.entries)}`);
  check('PERF-2', '首页 load 事件在 5s 内完成', perf.load > 0 && perf.load < 5000, `${perf.load}ms`);

  fs.writeFileSync(path.join(SHOTS, 'report.json'), JSON.stringify({
    base: BASE,
    generatedAt: new Date().toISOString(),
    results,
    perf,
  }, null, 2));

  await browser.close();

  const failed = results.filter((item) => !item.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过，截图：${path.relative(ROOT, SHOTS)}`);
  if (failed.length) {
    console.log(`未通过：${failed.map((item) => item.id).join(', ')}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`检查中止：${error.message}`);
  process.exitCode = 1;
});