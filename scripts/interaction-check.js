'use strict';

/**
 * 科技立体界面的浏览器验收（自包含）。
 *
 * 用法：node scripts/interaction-check.js
 *
 * 自己起一个隔离实例（tests/.tmp-inter），写入 6 条示例网站资源，
 * 自己拉起本机 Chrome/Edge 无头，用 CDP 做真实指针/键盘/网络/媒体查询操作，
 * 覆盖：指针光照、分类倾斜、键盘焦点、慢请求加载器、减少动效、粗指针、
 * 五个宽度不溢出、控制台与 CSP 无错误。
 *
 * 截图写 evidence/v-*.png，日志写 evidence/interaction-check.log。
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(ROOT, 'tests', '.tmp-inter');
const DIRS = {
  data: path.join(TMP, 'data'),
  uploads: path.join(TMP, 'uploads'),
  private: path.join(TMP, 'private'),
};
const EVIDENCE = path.join(ROOT, 'evidence');
const BROWSERS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];
const CDP_PORT = 9346;
const WIDTHS = [1440, 1024, 768, 390, 320];
const PAGES = [
  ['home', '/'],
  ['websites', '/websites'],
  ['software', '/software'],
  ['about', '/about'],
  ['submit', '/submit'],
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function findBrowser() {
  for (const candidate of BROWSERS) {
    try {
      await fsp.access(candidate);
      return candidate;
    } catch {
      /* 下一个 */
    }
  }
  throw new Error('没有找到 Chrome 或 Edge');
}

async function waitForServer(base, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return true;
    } catch {
      /* 还没起来 */
    }
    await sleep(150);
  }
  return false;
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
        return;
      }
      if (message.method) {
        (this.listeners.get(message.method) || []).forEach((handler) => handler(message.params));
      }
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP 连接失败')), { once: true });
    });
    return new CDP(ws);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP 超时：${method}`));
        }
      }, 20000).unref();
    });
  }

  once(method) {
    return new Promise((resolve) => {
      const handler = (params) => {
        const list = this.listeners.get(method) || [];
        this.listeners.set(method, list.filter((item) => item !== handler));
        resolve(params);
      };
      const list = this.listeners.get(method) || [];
      list.push(handler);
      this.listeners.set(method, list);
    });
  }

  on(method, handler) {
    const list = this.listeners.get(method) || [];
    list.push(handler);
    this.listeners.set(method, list);
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || '页面脚本失败');
    return result.result.value;
  }
}

/** 用真实 DB 模块把示例资源写进隔离库（不经过 HTTP，不污染正式库）。 */
async function seed(base) {
  const { initDb, closeDb, q } = require('../server/db');
  const { createResource } = require('../server/resources');
  initDb({ dbPath: path.join(DIRS.data, 'shiyong.db') });
  const cat = (slug) => (q.get('SELECT id FROM categories WHERE slug = ?', slug) || {}).id || null;
  const seeds = [
    ['交互验收站点甲', 'productivity', '用于检查资源卡光照与键盘焦点的示例条目。'],
    ['交互验收站点乙', 'design', '用来验证列表网格在多宽度下不溢出的示例条目。'],
    ['交互验收站点丙', 'learning', '用于检查慢请求加载器的示例条目。'],
    ['交互验收站点丁', 'development', '用于检查搜索框浮动标签的示例条目。'],
    ['交互验收站点戊', 'media', '用于检查列表卡片悬停层次的示例条目。'],
    ['交互验收站点己', 'system', '用于检查分页与筛选组合的示例条目。'],
  ];
  for (const [name, slug, summary] of seeds) {
    createResource({
      type: 'website',
      name,
      summary,
      description: `${name} 的详细介绍。\n用于自动化验收。`,
      url: `https://example.com/${encodeURIComponent(name)}`,
      platform: null,
      version: null,
      categoryId: cat(slug),
      tags: ['验收'],
      featured: false,
      status: 'published',
      fileId: null,
    });
  }
  closeDb();
  void base;
}

async function main() {
  await fsp.rm(TMP, { recursive: true, force: true });
  for (const dir of Object.values(DIRS)) await fsp.mkdir(dir, { recursive: true });
  await fsp.mkdir(EVIDENCE, { recursive: true });

  const lines = [];
  let failures = 0;
  function log(line) {
    console.log(line);
    lines.push(line);
  }
  function check(name, ok, detail) {
    if (!ok) failures += 1;
    log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      → ${detail}`}`);
  }

  process.env.DATA_DIR = DIRS.data;
  process.env.UPLOADS_DIR = DIRS.uploads;
  await seed(null);

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const serverLog = [];
  const server = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: DIRS.data,
      UPLOADS_DIR: DIRS.uploads,
      SUBMISSION_DIR: DIRS.private,
      LOG_REQUESTS: '0',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (chunk) => serverLog.push(chunk.toString()));
  server.stderr.on('data', (chunk) => serverLog.push(chunk.toString()));

  if (!(await waitForServer(base))) {
    console.error('隔离实例未启动：\n' + serverLog.join(''));
    server.kill('SIGKILL');
    process.exit(1);
  }
  log(`隔离实例：${base}`);
  log(`示例资源：6 条网站（tests/.tmp-inter/data）\n`);

  const browserPath = await findBrowser();
  const browser = spawn(
    browserPath,
    [
      '--headless=new',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${path.join(TMP, 'browser-profile')}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--hide-scrollbars',
      '--window-size=1440,1000',
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  let cdp = null;
  try {
    let version = null;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      try {
        version = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json();
        break;
      } catch {
        await sleep(150);
      }
    }
    if (!version) throw new Error('浏览器调试端口未就绪');
    log(`浏览器：${version.Browser}\n`);

    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const page = targets.find((item) => item.type === 'page');
    cdp = await CDP.connect(page.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

    const consoleErrors = [];
    cdp.on('Runtime.exceptionThrown', (params) => {
      consoleErrors.push((params.exceptionDetails && params.exceptionDetails.text) || 'exception');
    });
    cdp.on('Log.entryAdded', (params) => {
      const entry = params.entry || {};
      if (entry.level !== 'error') return;
      if (String(entry.text || '').includes('favicon')) return;
      consoleErrors.push(`${entry.source || 'log'}: ${entry.text}`);
    });

    async function go(url) {
      const loaded = cdp.once('Page.loadEventFired');
      await cdp.send('Page.navigate', { url });
      await Promise.race([loaded, sleep(10000)]);
      await sleep(450);
    }

    async function shot(name) {
      const data = await cdp.send('Page.captureScreenshot', { format: 'png' });
      await fsp.writeFile(path.join(EVIDENCE, name), Buffer.from(data.data, 'base64'));
      log(`      截图：evidence/${name}`);
    }

    async function pointer(type, x, y, extra = {}) {
      await cdp.send('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: type === 'mouseMoved' ? 'none' : 'left',
        clickCount: type === 'mouseMoved' ? 0 : 1,
        pointerType: 'mouse',
        ...extra,
      });
    }

    async function width(px, mobile = false) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: px, height: 900, deviceScaleFactor: 1, mobile });
    }

    // ---------- V5/V6 五宽度不溢出 ----------
    for (const px of WIDTHS) {
      await width(px);
      for (const [name, pathname] of PAGES) {
        await go(base + pathname);
        const overflow = await cdp.evaluate(
          'document.documentElement.scrollWidth - window.innerWidth'
        );
        check(`V6 ${px}px ${pathname} 无横向溢出`, overflow <= 0, `scrollWidth 超出 ${overflow}px`);
        await shot(`v-${name}-${String(px).padStart(4, '0')}.png`);
      }
    }

    // ---------- V3 光照：进入 / 离开 ----------
    await width(1440);
    await go(`${base}/websites`);
    const cardBox = await cdp.evaluate(`(() => {
      const card = document.querySelector('.grid-res .res');
      if (!card) return null;
      card.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = card.getBoundingClientRect();
      return { x: r.left + r.width * 0.4, y: r.top + r.height * 0.45, hasSpot: card.classList.contains('has-spot') };
    })()`);
    check('V3 资源卡挂上光照层（has-spot）', Boolean(cardBox && cardBox.hasSpot));

    // 改造前对照：CSP 禁止内联 <style>，所以直接用 CSSOM 摘掉新增层与阴影。
    await cdp.evaluate(`(() => {
      document.querySelectorAll('.spot-light, .spot-edge').forEach((node) => node.remove());
      document.querySelectorAll('.has-spot').forEach((node) => node.classList.remove('has-spot'));
      document.querySelectorAll('.has-tilt').forEach((node) => node.classList.remove('has-tilt'));
      document.querySelectorAll('.grid-res .res').forEach((node) => { node.style.boxShadow = 'none'; });
      return true;
    })()`);
    await shot('v-before-websites.png');
    await go(base + '/websites');
    await shot('v-after-websites.png');

    if (cardBox) {
      // 重新加载后页面回到顶部，卡片可能落在视口下方：先把目标卡滚到中间再取坐标。
      const liveBox = await cdp.evaluate(`(() => {
        const card = document.querySelector('.grid-res .res');
        if (!card) return null;
        card.scrollIntoView({ block: 'center', behavior: 'instant' });
        const r = card.getBoundingClientRect();
        return { x: r.left + r.width * 0.4, y: r.top + r.height * 0.45 };
      })()`);
      if (liveBox) {
        await pointer('mouseMoved', liveBox.x, liveBox.y);
      }
      const lit = await (async () => {
        for (let i = 0; i < 20; i += 1) {
          const value = await cdp.evaluate(
            "Number((document.querySelector('.grid-res .res .spot-light') || {style:{opacity:'0'}}).style.opacity || 0)"
          );
          if (value > 0.35) return value;
          await sleep(80);
        }
        return 0;
      })();
      check('V3 指针移入资源卡后光照出现', lit > 0.35, `opacity=${lit}`);
      await shot('v-spotlight-hover.png');

      await pointer('mouseMoved', 20, 20);
      let faded = 1;
      for (let i = 0; i < 25; i += 1) {
        faded = await cdp.evaluate(
          "Number((document.querySelector('.grid-res .res .spot-light') || {style:{opacity:'1'}}).style.opacity || 0)"
        );
        if (faded < 0.12) break;
        await sleep(100);
      }
      check('V3 指针离开后光照淡出', faded < 0.12, `opacity=${faded}`);
    }


    // ---------- V7 指针静止后必须停止排帧 ----------
    await width(1440);
    await go(`${base}/websites`);
    const stillBox = await cdp.evaluate(`(() => {
      const card = document.querySelector('.grid-res .res');
      const r = card.getBoundingClientRect();
      return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 };
    })()`);
    await pointer('mouseMoved', stillBox.x, stillBox.y);
    await sleep(900);
    const framesA = await cdp.evaluate('window.SYEffect.stats().frames');
    await sleep(700);
    const settled = await cdp.evaluate('window.SYEffect.stats()');
    check(
      'V7 指针静止在卡片上后停止排帧',
      settled.frames - framesA <= 1,
      `0.9s 后 frames=${framesA}，0.7s 后再测 frames=${settled.frames}，spotActive=${settled.spotActive}`
    );

    // ---------- V7 重复 refresh 不叠加监听器、不残留旧节点 ----------
    const beforeStats = await cdp.evaluate('window.SYEffect.stats()');
    for (let i = 0; i < 20; i += 1) {
      await cdp.evaluate(`(() => {
        const select = document.getElementById('sort');
        select.value = ${i % 2 === 0 ? "'name'" : "'updated'"};
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);
      await sleep(120);
    }
    await sleep(600);
    const afterStats = await cdp.evaluate(`(() => {
      const s = window.SYEffect.stats();
      return Object.assign({}, s, {
        domCards: document.querySelectorAll('.grid-res .res').length,
        domLights: document.querySelectorAll('.grid-res .res .spot-light').length
      });
    })()`);
    check(
      'V7 连续 20 次筛选后监听器数量不变',
      afterStats.listeners === beforeStats.listeners && beforeStats.listeners > 0,
      `before=${beforeStats.listeners} after=${afterStats.listeners}`
    );
    check(
      'V7 连续 20 次筛选后卡片与光照节点数量等于当前 DOM',
      afterStats.cards === afterStats.domCards && afterStats.domLights === afterStats.domCards && afterStats.liveCards === afterStats.domCards,
      `cards=${afterStats.cards} live=${afterStats.liveCards} domCards=${afterStats.domCards} domLights=${afterStats.domLights}`
    );

    // ---------- V7 页面隐藏时停止排帧 ----------
    // 指针要真的在排帧才算数：先移动到一个明显的偏移位置，再轮询等 spotActive 变 true。
    const spotBox = await cdp.evaluate(`(() => {
      const card = document.querySelector('.grid-res .res');
      if (!card) return null;
      const rect = card.getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    })()`);
    if (!spotBox) throw new Error('当前页面没有资源卡，无法测隐藏停帧');
    await pointer('mouseMoved', spotBox.x - 40, spotBox.y - 30);
    await pointer('mouseMoved', spotBox.x, spotBox.y);
    await sleep(60);
    let activeBefore = false;
    for (let i = 0; i < 30; i += 1) {
      const stats = await cdp.evaluate('window.SYEffect.stats()');
      if (stats.spotActive || stats.tiltActive) {
        activeBefore = true;
        break;
      }
      await pointer('mouseMoved', spotBox.x + (i % 5), spotBox.y + (i % 3));
      await sleep(40);
    }
    const hiddenState = await cdp.evaluate(`(() => {
      const before = window.SYEffect.stats();
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
      const after = window.SYEffect.stats();
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
      return { beforeActive: before.spotActive || before.tiltActive, afterActive: after.spotActive || after.tiltActive };
    })()`);
    hiddenState.activeBefore = activeBefore;
    check(
      'V7 页面隐藏时停止 rAF',
      hiddenState.beforeActive === true && hiddenState.afterActive === false,
      JSON.stringify(hiddenState)
    );

    // ---------- V6 媒体查询切换不刷新页面、不丢输入 ----------
    await go(`${base}/submit`);
    await cdp.evaluate("window.__stillHere = 'yes'");
    await cdp.evaluate(`(() => {
      const name = document.getElementById('sub-name');
      name.value = '媒体切换不应冲掉这段输入';
      name.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await sleep(700);
    const afterReduce = await cdp.evaluate(`(() => ({
      value: document.getElementById('sub-name').value,
      marker: window.__stillHere || '',
      off: document.documentElement.classList.contains('pointer-fx-off'),
      mode: window.SYEffect.stats().mode
    }))()`);
    check(
      'V6 切换减少动效后就地停用效果且不刷新页面',
      afterReduce.value === '媒体切换不应冲掉这段输入' && afterReduce.marker === 'yes' && afterReduce.off === true && afterReduce.mode === 'off',
      JSON.stringify(afterReduce)
    );
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    await sleep(600);
    const afterRestore = await cdp.evaluate(`(() => ({
      value: document.getElementById('sub-name').value,
      marker: window.__stillHere || '',
      off: document.documentElement.classList.contains('pointer-fx-off'),
      mode: window.SYEffect.stats().mode
    }))()`);
    check(
      'V6 恢复默认媒体查询后效果就地重新启用',
      afterRestore.value === '媒体切换不应冲掉这段输入' && afterRestore.marker === 'yes' && afterRestore.off === false && afterRestore.mode === 'on',
      JSON.stringify(afterRestore)
    );

    // ---------- V3 列表卡不倾斜 / 文本可选 / 点击可用 ----------
    await go(`${base}/websites`);
    await pointer('mouseMoved', 700, 620);
    const listTransform = await cdp.evaluate(`(() => {
      const card = document.querySelector('.grid-res .res');
      const m = getComputedStyle(card).transform;
      if (!m || m === 'none') return { rotate: 0, text: m };
      const d = new DOMMatrixReadOnly(m);
      return { rotate: Math.max(Math.abs(d.m13), Math.abs(d.m23)), text: m };
    })()`);
    check('V3 列表资源卡不转动（仅位移）', listTransform.rotate < 0.001, JSON.stringify(listTransform));

    const selectable = await cdp.evaluate(`(() => {
      const p = document.querySelector('.grid-res .res .summary');
      const range = document.createRange();
      range.selectNodeContents(p);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      const text = sel.toString();
      const userSelect = getComputedStyle(p).webkitUserSelect || getComputedStyle(p).userSelect;
      sel.removeAllRanges();
      return { len: text.length, userSelect };
    })()`);
    check('V3 卡片文字可选中且不被禁用', selectable.len > 8 && selectable.userSelect !== 'none', JSON.stringify(selectable));

    await go(`${base}/`);
    const catBox = await cdp.evaluate(`(() => {
      const cat = document.querySelector('.hero-cats .cat');
      if (!cat) return null;
      const r = cat.getBoundingClientRect();
      return { x: r.left + r.width * 0.8, y: r.top + r.height * 0.25, hasTilt: cat.classList.contains('has-tilt') };
    })()`);
    check('V3 首页分类入口挂上倾斜（has-tilt）', Boolean(catBox && catBox.hasTilt));
    await shot('v-after-home.png');
    await cdp.evaluate("document.querySelectorAll('.has-tilt').forEach((node) => node.classList.remove('has-tilt'))");
    await shot('v-before-home.png');
    await go(base + '/');

    if (catBox) {
      await pointer('mouseMoved', catBox.x, catBox.y);
      await sleep(420);
      const tilt = await cdp.evaluate(`(() => {
        const cat = document.querySelector('.hero-cats .cat');
        const m = getComputedStyle(cat).transform;
        if (!m || m === 'none') return { degX: 0, degY: 0, lift: 0 };
        const d = new DOMMatrixReadOnly(m);
        return {
          degX: Math.abs(Math.asin(Math.max(-1, Math.min(1, d.m23))) * 180 / Math.PI),
          degY: Math.abs(Math.asin(Math.max(-1, Math.min(1, d.m13))) * 180 / Math.PI),
          lift: Math.abs(d.m43)
        };
      })()`);
      check('V3 分类入口倾斜 ≤ 3° 且抬升 ≤ 4px', tilt.degX <= 3.05 && tilt.degY <= 3.05 && tilt.lift <= 4.2, JSON.stringify(tilt));
      await shot('v-tilt-hover.png');
    }

    // ---------- V4/V6 键盘焦点 ----------
    await width(1440);
    await go(`${base}/websites`);
    await cdp.send('Runtime.evaluate', { expression: 'document.body.focus()' });
    let focused = null;
    for (let i = 0; i < 10; i += 1) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      await sleep(60);
      focused = await cdp.evaluate(`(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        const style = getComputedStyle(el);
        return {
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          cls: el.className || '',
          outlineWidth: style.outlineWidth,
          outlineStyle: style.outlineStyle,
          shadow: style.boxShadow
        };
      })()`);
      if (focused && (focused.id === 'q' || String(focused.cls).includes('btn'))) break;
    }
    const focusVisible = focused && (parseFloat(focused.outlineWidth) > 0 || focused.shadow !== 'none');
    check('V6 键盘 Tab 可到达搜索框/按钮且焦点可见', Boolean(focusVisible), JSON.stringify(focused));
    await shot('v-focus.png');

    // ---------- V4/V6 慢请求加载器 ----------
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 900,
      downloadThroughput: 200 * 1024,
      uploadThroughput: 200 * 1024,
    });
    const loadingPromise = cdp.once('Page.loadEventFired');
    await cdp.send('Page.navigate', { url: `${base}/websites?sort=name` });
    await Promise.race([loadingPromise, sleep(10000)]);
    const cubeSeen = await (async () => {
      for (let i = 0; i < 30; i += 1) {
        const seen = await cdp.evaluate("Boolean(document.querySelector('#list-status .loader-cube'))");
        if (seen) return true;
        await sleep(80);
      }
      return false;
    })();
    check('V4 慢请求时显示立方加载器', cubeSeen);
    if (cubeSeen) await shot('v-loading-cube.png');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    const cubeGone = await (async () => {
      for (let i = 0; i < 40; i += 1) {
        const state = await cdp.evaluate(`(() => {
          const cube = document.querySelector('#list-status .loader-cube');
          const cards = document.querySelectorAll('.grid-res .res').length;
          return { cube: Boolean(cube), cards };
        })()`);
        if (!state.cube && state.cards > 0) return state;
        await sleep(150);
      }
      return null;
    })();
    check('V4 请求结束后加载器移除、卡片渲染', Boolean(cubeGone), JSON.stringify(cubeGone));

    // ---------- V6 减少动效 ----------
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await go(`${base}/`);
    const reducedState = await cdp.evaluate(`(() => {
      const card = document.querySelector('.grid-res .res');
      const light = card ? card.querySelector('.spot-light') : null;
      return {
        tilt: Boolean(document.querySelector('.hero-cats .cat.has-tilt')),
        spotClass: card ? card.classList.contains('has-spot') : null,
        lightOpacity: light ? Number(light.style.opacity || 0) : 0,
        mode: window.SYEffect.stats().mode,
        catTransform: getComputedStyle(document.querySelector('.hero-cats .cat')).transform
      };
    })()`);
    check(
      'V6 减少动效下不做倾斜与光照',
      !reducedState.tilt &&
        reducedState.spotClass === false &&
        reducedState.lightOpacity === 0 &&
        reducedState.mode === 'off' &&
        (reducedState.catTransform === 'none' || reducedState.catTransform === ''),
      JSON.stringify(reducedState)
    );
    await shot('v-reduced-motion.png');
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });

    // ---------- V6 粗指针（触屏） ----------
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await cdp.send('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' });
    // Chrome 的 Emulation.setEmulatedMedia 不支持 pointer/hover 特征，
    // 这里在文档创建前注入 stub matchMedia，模拟触屏设备的媒体查询结果。
    const coarseStub = await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        const original = window.matchMedia.bind(window);
        window.matchMedia = (query) => {
          if (query.includes('pointer: coarse')) return { matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} };
          if (query.includes('hover: none')) return { matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} };
          if (query.includes('hover: hover') && query.includes('pointer: fine')) return { matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} };
          return original(query);
        };
      })();`,
    });
    await go(`${base}/`);
    const coarseState = await cdp.evaluate(`(() => {
      const card = document.querySelector('.grid-res .res');
      return {
        tilt: Boolean(document.querySelector('.hero-cats .cat.has-tilt')),
        spotClass: card ? card.classList.contains('has-spot') : null,
        mode: window.SYEffect.stats().mode,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        coarse: matchMedia('(pointer: coarse)').matches,
        hoverNone: matchMedia('(hover: none)').matches,
        fine: matchMedia('(hover: hover) and (pointer: fine)').matches
      };
    })()`);
    check(
      'V6 触屏（粗指针）禁用倾斜与光照且不溢出',
      !coarseState.tilt && coarseState.spotClass === false && coarseState.mode === 'off' && coarseState.overflow <= 0,
      JSON.stringify(coarseState)
    );
    await shot('v-coarse-390.png');
    await cdp.send('Emulation.setEmitTouchEventsForMouse', { enabled: false });
    await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: coarseStub.identifier });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

    // ---------- V7 控制台与 CSP ----------
    check('V7 页面无未捕获异常 / 控制台错误', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '));
    const cspHeader = await (await fetch(`${base}/websites`)).headers.get('content-security-policy');
    check('V7 CSP 头存在且禁止内联脚本', Boolean(cspHeader) && cspHeader.includes("script-src 'self'"), String(cspHeader).slice(0, 80));

    // ---------- V5/V10 正式实例截图（等动画收敛，用真实 7 站内容） ----------
    const formalBase = process.env.SY_FORMAL_BASE || 'http://127.0.0.1:4173';
    async function settleHero() {
      for (let i = 0; i < 60; i += 1) {
        const settled = await cdp.evaluate(`(() => {
          const chars = Array.from(document.querySelectorAll('.hero h1 .ch'));
          if (!chars.length) return false;
          return chars.every((ch) => {
            const s = getComputedStyle(ch);
            const blur = s.filter && s.filter !== 'none' ? s.filter : '';
            return Number(s.opacity) > 0.99 && (blur === '' || blur === 'blur(0px)');
          });
        })()`);
        if (settled) return true;
        await sleep(120);
      }
      return false;
    }
    try {
      const health = await fetch(`${formalBase}/api/health`);
      if (!health.ok) throw new Error('正式实例未运行');
      await width(1440);
      await go(`${formalBase}/`);
      const heroSettled = await settleHero();
      check('V5 首屏逐字揭示结束后再截图', heroSettled === true);
      await shot('v-home-hero-settled.png');
      await go(`${formalBase}/websites`);
      await sleep(600);
      await shot('v-sites-seven.png');
      const formalCards = await cdp.evaluate("document.querySelectorAll('.grid-res .res').length");
      check('V1 正式网站列表展示 7 条', formalCards === 7, `卡片数 ${formalCards}`);
      await cdp.evaluate(`(() => {
        document.querySelectorAll('.spot-light, .spot-edge').forEach((node) => node.remove());
        document.querySelectorAll('.has-spot').forEach((node) => node.classList.remove('has-spot'));
        document.querySelectorAll('.grid-res .res').forEach((node) => { node.style.boxShadow = 'none'; });
        return true;
      })()`);
      await shot('v-before-websites-formal.png');
      await go(`${formalBase}/websites`);
      await sleep(600);
      await shot('v-after-websites-formal.png');
    } catch (error) {
      log(`      INFO 正式实例截图跳过：${error.message}`);
    }

    log('');
    log(failures === 0 ? '== 交互验收结果：全部通过 ==' : `== 交互验收结果：${failures} 项失败 ==`);
  } finally {
    if (cdp) {
      try {
        await cdp.send('Browser.close');
      } catch {
        /* ignore */
      }
    }
    browser.kill('SIGKILL');
    server.kill('SIGKILL');
    await sleep(300);
    await fsp.writeFile(path.join(EVIDENCE, 'interaction-check.log'), `${lines.join('\n')}\n`);
  }

  if (failures > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
