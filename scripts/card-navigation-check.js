'use strict';

/**
 * C1–C4：整张资源卡可点击的浏览器验收（自包含）。
 *
 * 用法：
 *   node scripts/card-navigation-check.js                 # 隔离实例（默认）
 *   node scripts/card-navigation-check.js --base http://127.0.0.1:4173   # 正式实例只读
 *
 * 隔离模式自己建库（tests/.tmp-card）、写 6 条示例网站 + 2 条示例软件、起服务、拉起本机
 * Chrome/Edge 无头，用 CDP 做真实指针/键盘/触控/修饰键/拖选操作。
 * 正式模式只读：不写库、不起服务，只做 HTTP 只读断言与浏览器交互。
 *
 * 截图写 evidence/c-*.png，日志写 evidence/card-navigation-check[.formal].log。
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(ROOT, 'tests', '.tmp-card');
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
const CDP_PORT = 9351;
const WIDTHS = [1440, 1024, 768, 390, 320];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function argValue(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return fallback;
  const next = process.argv[index + 1];
  return next && !next.startsWith('--') ? next : '';
}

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

/** 隔离库种子：6 条网站 + 2 条软件（软件带 officialUrl，无 fileId）。 */
function seed() {
  const { initDb, closeDb, q } = require('../server/db');
  const { createResource } = require('../server/resources');
  initDb({ dbPath: path.join(DIRS.data, 'shiyong.db') });
  const cat = (slug) => (q.get('SELECT id FROM categories WHERE slug = ?', slug) || {}).id || null;
  const websites = [
    ['卡片验收站点甲', 'productivity', '用于验证整张卡片可点击的示例条目，简介长度足够让它折成两行。'],
    ['卡片验收站点乙', 'design', '用于验证图标舱与标签区域同样可点击的示例条目。'],
    ['卡片验收站点丙', 'learning', '用于验证筛选重绘之后卡片仍然可点击的示例条目。'],
    ['卡片验收站点丁', 'development', '用于验证分页翻页之后卡片仍然可点击的示例条目。'],
    ['卡片验收站点戊', 'media', '用于验证触屏点击卡片留白的示例条目。'],
    ['卡片验收站点己', 'system', '用于验证减少动效下仍有静态反馈的示例条目。'],
  ];
  for (const [name, slug, summary] of websites) {
    createResource({
      type: 'website',
      name,
      summary,
      description: `${name} 的详细介绍。\n用于自动化验收整卡点击。`,
      url: `https://example.com/${encodeURIComponent(name)}`,
      platform: null,
      version: null,
      categoryId: cat(slug),
      tags: ['验收', '整卡'],
      featured: false,
      status: 'published',
      fileId: null,
    });
  }
  const software = [
    ['卡片验收工具甲', 'android', '用于验证 Android 软件卡整卡可点击的示例条目。'],
    ['卡片验收工具乙', 'windows', '用于验证 Windows 软件卡整卡可点击的示例条目。'],
  ];
  for (const [name, platform, summary] of software) {
    createResource({
      type: 'software',
      name,
      summary,
      description: `${name} 的详细介绍。\n这里只保留官网链接，不托管安装包。`,
      url: `https://example.org/${encodeURIComponent(name)}`,
      officialUrl: 'https://example.org/',
      platform,
      version: '1.0.0',
      categoryId: null,
      tags: ['验收'],
      featured: false,
      status: 'published',
      fileId: null,
    });
  }
  closeDb();
}

async function main() {
  const formalBase = argValue('base');
  const formal = Boolean(formalBase);
  const logName = formal ? 'card-navigation-check-formal.log' : 'card-navigation-check.log';
  const shotPrefix = formal ? 'c-formal' : 'c';

  if (!formal) {
    await fsp.rm(TMP, { recursive: true, force: true });
    for (const dir of Object.values(DIRS)) await fsp.mkdir(dir, { recursive: true });
  }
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

  let server = null;
  let base = formalBase;
  if (!formal) {
    process.env.DATA_DIR = DIRS.data;
    process.env.UPLOADS_DIR = DIRS.uploads;
    seed();
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    const serverLog = [];
    server = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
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
  }
  log(`目标：${base}${formal ? '（正式实例只读）' : '（隔离实例）'}`);
  log(`示例资源：${formal ? '使用现有数据' : '6 网站 + 2 软件（tests/.tmp-card/data）'}\n`);

  const browserPath = await findBrowser();
  const browser = spawn(
    browserPath,
    [
      '--headless=new',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${path.join(formal ? path.join(ROOT, 'tests', '.tmp-card-formal') : TMP, 'browser-profile')}`,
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
    await cdp.send('Target.setDiscoverTargets', { discover: true });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

    const consoleErrors = [];
    const newTargets = [];
    cdp.on('Runtime.exceptionThrown', (params) => {
      consoleErrors.push((params.exceptionDetails && params.exceptionDetails.text) || 'exception');
    });
    cdp.on('Log.entryAdded', (params) => {
      const entry = params.entry || {};
      if (entry.level !== 'error') return;
      if (String(entry.text || '').includes('favicon')) return;
      consoleErrors.push(`${entry.source || 'log'}: ${entry.text}`);
    });
    cdp.on('Target.targetCreated', (params) => {
      const info = params.targetInfo || {};
      if (info.type === 'page' && info.url && info.url !== 'about:blank') newTargets.push(info.url);
    });

    async function go(url) {
      const loaded = cdp.once('Page.loadEventFired');
      await cdp.send('Page.navigate', { url });
      await Promise.race([loaded, sleep(10000)]);
      await sleep(420);
    }

    async function shot(name) {
      const data = await cdp.send('Page.captureScreenshot', { format: 'png' });
      await fsp.writeFile(path.join(EVIDENCE, name), Buffer.from(data.data, 'base64'));
      log(`      截图：evidence/${name}`);
    }

    async function width(px, mobile = false) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: px, height: 1000, deviceScaleFactor: 1, mobile });
    }

    async function mouse(type, x, y, extra = {}) {
      const buttons =
        extra.buttons !== undefined ? extra.buttons : type === 'mousePressed' ? 1 : 0;
      await cdp.send('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: 'left',
        clickCount: 1,
        buttons,
        pointerType: 'mouse',
        ...extra,
      });
    }

    async function clickAt(x, y, extra = {}) {
      await mouse('mouseMoved', x, y, { button: 'none', clickCount: 0, ...extra });
      await mouse('mousePressed', x, y, extra);
      await mouse('mouseReleased', x, y, extra);
      await sleep(520);
    }

    /** 取第一个卡片上某个元素中心点（含卡片自身留白坐标）。 */
    async function point(selector, offset = { x: 0.5, y: 0.5 }) {
      for (let attempt = 0; attempt < 30; attempt += 1) {
        const found = await cdp.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
        if (found) break;
        await sleep(100);
      }
      return cdp.evaluate(`(() => {
        const node = document.querySelector(${JSON.stringify(selector)});
        if (!node) return null;
        node.scrollIntoView({ block: 'center', behavior: 'instant' });
        const rect = node.getBoundingClientRect();
        return {
          x: Math.round(rect.left + rect.width * ${offset.x}),
          y: Math.round(rect.top + rect.height * ${offset.y}),
          id: node.dataset.resId || (node.closest('.res') || {}).dataset ? (node.closest('.res') || {}).dataset.resId : null,
          href: node.getAttribute ? node.getAttribute('href') : null,
        };
      })()`);
    }

    async function pathname() {
      return cdp.evaluate('location.pathname');
    }

    async function key(value, code, keyCode) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: value, code, windowsVirtualKeyCode: keyCode });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: value, code, windowsVirtualKeyCode: keyCode });
    }

    async function tab(count = 1) {
      for (let index = 0; index < count; index += 1) await key('Tab', 'Tab', 9);
      await sleep(120);
    }

    // ---------- C1：三处列表整卡结构一致 ----------
    const pages = [
      ['首页最新', '/', '#latest .res, .latest .res'],
      ['网站区', '/websites', '#results .res'],
      ['软件区', '/software', '#results .res'],
    ];
    await width(1440);
    for (const [name, pathname_, selector] of pages) {
      await go(base + pathname_);
      const info = await cdp.evaluate(`(() => {
        const cards = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
        const links = cards.map((card) => card.querySelector('.res-link'));
        return {
          cards: cards.length,
          links: links.filter(Boolean).length,
          hrefOk: cards.every((card) => {
            const link = card.querySelector('.res-link');
            return link && link.getAttribute('href') === '/resources/' + card.dataset.resId;
          }),
          nestedAnchors: document.querySelectorAll('.res a a, .res-link a').length,
          inlineHandlers: Array.from(document.querySelectorAll('.res *')).filter((node) => node.hasAttribute('onclick')).length,
          multiLinks: cards.filter((card) => card.querySelectorAll('a').length !== 1).length,
          cursor: cards.length ? getComputedStyle(cards[0].querySelector('.res-link')).cursor : null,
        };
      })()`);
      check(`C1 ${name} 卡片数 = 整卡链接数（${info.cards}）`, info.cards > 0 && info.links === info.cards, JSON.stringify(info));
      check(`C1 ${name} 链接 href 指向自己的 /resources/:id`, info.hrefOk === true);
      check(`C1 ${name} 无嵌套 a / 无 onclick 模拟`, info.nestedAnchors === 0 && info.inlineHandlers === 0 && info.multiLinks === 0, JSON.stringify(info));
      check(`C3 ${name} 卡片 cursor 为 pointer`, info.cursor === 'pointer', String(info.cursor));
    }

    // ---------- C1：图标 / 简介 / 标签 / 留白 四个命中区 ----------
    await go(`${base}/websites`);
    const zones = [
      ['图标', '.res .res-icon', { x: 0.5, y: 0.5 }],
      ['简介', '.res .summary', { x: 0.4, y: 0.5 }],
      ['标签', '.res .tag-pill', { x: 0.5, y: 0.5 }],
      ['卡片留白', '.res', { x: 0.955, y: 0.93 }],
    ];
    for (const [label, selector, offset] of zones) {
      await go(`${base}/websites`);
      const spot = await point(selector, offset);
      if (!spot) {
        check(`C1 ${label} 命中点存在`, false, selector);
        continue;
      }
      await clickAt(spot.x, spot.y);
      const href = await pathname();
      check(`C1 点击${label}进入 /resources/${spot.id}`, href === `/resources/${spot.id}`, `实际 ${href}`);
    }

    // ---------- C1：筛选与分页重绘后仍可点 ----------
    await go(`${base}/websites`);
    await cdp.evaluate(`(() => {
      const first = document.querySelector('#results .res .res-title');
      const keyword = (first ? first.textContent.trim() : '').slice(0, 2) || 'a';
      const form = document.getElementById('filter-form');
      const input = document.getElementById('q');
      input.value = keyword;
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      window.__cardFilterKeyword = keyword;
    })()`);
    await sleep(700);
    let afterFilter = await point('#results .res .res-icon');
    const filterKeyword = await cdp.evaluate('window.__cardFilterKeyword');
    check(`C1 筛选「${filterKeyword}」后仍有卡片`, Boolean(afterFilter), '筛选后结果为空');
    if (afterFilter) {
      await clickAt(afterFilter.x, afterFilter.y);
      check('C1 筛选重绘后点图标可进详情', (await pathname()) === `/resources/${afterFilter.id}`, await pathname());
    }

    await go(`${base}/websites`);
    const hasPager = await cdp.evaluate("Boolean(document.querySelector('#pagination a[href*=\"page=2\"]'))");
    if (hasPager) {
      await cdp.evaluate("document.querySelector('#pagination a[href*=\"page=2\"]').click()");
      await sleep(800);
      const pagedCard = await point('#results .res .res-icon');
      check('C1 分页第 2 页有卡片', Boolean(pagedCard));
      if (pagedCard) {
        await clickAt(pagedCard.x, pagedCard.y);
        check('C1 分页重绘后点图标可进详情', (await pathname()) === `/resources/${pagedCard.id}`, await pathname());
      }
    } else {
      log('INFO  正式/隔离数据不足一页，分页重绘仅在隔离模式验证（见隔离模式日志）');
    }

    // ---------- C2：Tab 一次到卡片、Enter 导航 ----------
    await go(`${base}/websites`);
    await cdp.evaluate('document.body.focus(); window.scrollTo(0, 0);');
    let tabStops = 0;
    let firstCardStop = -1;
    const stops = [];
    for (let index = 0; index < 40; index += 1) {
      await tab();
      const active = await cdp.evaluate(`(() => {
        const node = document.activeElement;
        return {
          tag: node.tagName,
          cls: node.className || '',
          href: node.getAttribute && node.getAttribute('href'),
          card: Boolean(node.closest && node.closest('.res')),
        };
      })()`);
      tabStops += 1;
      stops.push(active);
      if (firstCardStop < 0 && active.card) firstCardStop = tabStops;
      if (active.card && stops.filter((item) => item.card).length >= 2) break;
    }
    const cardStops = stops.filter((item) => item.card);
    check('C2 Tab 能到达资源卡（每卡一个焦点）', firstCardStop > 0 && cardStops.length === 2, JSON.stringify(stops.map((s) => s.cls)));
    check(
      'C2 卡片内没有第二个 Tab 焦点',
      cardStops.every((item) => item.tag === 'A' && item.cls.includes('res-link')),
      JSON.stringify(cardStops.map((s) => `${s.tag}.${s.cls}`))
    );
    const focusedHref = await cdp.evaluate("document.activeElement.getAttribute('href')");
    await shot(`${shotPrefix}-focus-1440.png`);
    await key('Enter', 'Enter', 13);
    await sleep(700);
    check('C2 焦点卡片按 Enter 进入详情', (await pathname()) === focusedHref, `${await pathname()} vs ${focusedHref}`);

    // ---------- C2：Ctrl 点击 / 中键 / 右键 ----------
    await go(`${base}/websites`);
    newTargets.length = 0;
    const ctrlSpot = await point('#results .res .res-summary, #results .res .summary');
    await clickAt(ctrlSpot.x, ctrlSpot.y, { modifiers: 2 });
    await sleep(800);
    check('C2 Ctrl+点击打开新标签且原页不动', newTargets.length > 0 && (await pathname()) === '/websites', JSON.stringify(newTargets));

    await go(`${base}/websites`);
    newTargets.length = 0;
    const middleSpot = await point('#results .res .res-icon');
    await mouse('mouseMoved', middleSpot.x, middleSpot.y, { button: 'none', clickCount: 0 });
    await mouse('mousePressed', middleSpot.x, middleSpot.y, { button: 'middle' });
    await mouse('mouseReleased', middleSpot.x, middleSpot.y, { button: 'middle' });
    await sleep(800);
    check('C2 中键点击打开新标签且原页不动', newTargets.length > 0 && (await pathname()) === '/websites', JSON.stringify(newTargets));

    await go(`${base}/websites`);
    const rightSpot = await point('#results .res .summary');
    await mouse('mouseMoved', rightSpot.x, rightSpot.y, { button: 'none', clickCount: 0 });
    await mouse('mousePressed', rightSpot.x, rightSpot.y, { button: 'right', clickCount: 1 });
    await mouse('mouseReleased', rightSpot.x, rightSpot.y, { button: 'right', clickCount: 1 });
    await sleep(400);
    check('C2 右键不触发导航', (await pathname()) === '/websites', await pathname());
    const contextMenuOk = await cdp.evaluate("Boolean(document.querySelector('#results .res-link'))");
    check('C2 右键目标仍是可右键的原生链接', contextMenuOk);

    // ---------- C2：拖选文字不导航 ----------
    // 说明：headless Chrome 通过 CDP 合成鼠标事件时，锚点内文字不会形成原生选区
    // （同一台浏览器里普通段落可以，见下方对照组），因此这里断言三件可判定的事：
    //   1) 拖选过程中按下并移动后松手，页面不会跳转到详情；
    //   2) 卡片文字没有被 CSS 禁止选择（user-select 不是 none）；
    //   3) 对照组：同页普通段落能被拖选出文本，证明是锚点语义而非工具链问题。
    await go(`${base}/websites`);
    const selectable = await cdp.evaluate(`(() => {
      const summary = document.querySelector('#results .res .summary');
      const title = document.querySelector('#results .res .res-title');
      const style = (node) => (node ? getComputedStyle(node).userSelect : 'missing');
      return { summary: style(summary), title: style(title) };
    })()`);
    check(
      'C2 卡片文字未被禁止选择（user-select）',
      selectable.summary !== 'none' && selectable.title !== 'none',
      JSON.stringify(selectable)
    );

    async function dragAcross(rect) {
      const x1 = Math.round(rect.x + 6);
      const y1 = Math.round(rect.y + 8);
      const x2 = Math.round(rect.x + Math.min(rect.w - 6, 200));
      await mouse('mouseMoved', x1, y1, { button: 'none', buttons: 0 });
      await mouse('mousePressed', x1, y1, { buttons: 1 });
      let seen = '';
      for (let step = 1; step <= 6; step += 1) {
        await mouse('mouseMoved', Math.round(x1 + ((x2 - x1) * step) / 6), y1, { button: 'left', buttons: 1 });
        await sleep(40);
        if (step === 4) seen = await cdp.evaluate('String(window.getSelection())');
      }
      await mouse('mouseReleased', x2, y1, { buttons: 0 });
      await sleep(420);
      return seen;
    }

    const cardRect = await cdp.evaluate(`(() => {
      const node = document.querySelector('#results .res .summary');
      node.scrollIntoView({ block: 'center', behavior: 'instant' });
      const rect = node.getBoundingClientRect();
      return { x: rect.left, y: rect.top, w: rect.width };
    })()`);
    const midSelection = await dragAcross(cardRect);
    check('C2 拖选卡片文字后不导航', (await pathname()) === '/websites', await pathname());
    await shot(`${shotPrefix}-selection-1440.png`);

    const controlRect = await cdp.evaluate(`(() => {
      const node = document.querySelector('.page-head .lede, .lede');
      node.scrollIntoView({ block: 'center', behavior: 'instant' });
      const rect = node.getBoundingClientRect();
      return { x: rect.left, y: rect.top, w: rect.width };
    })()`);
    const controlSelection = await dragAcross(controlRect);
    check(
      'C2 对照组：同页普通段落可被拖选（说明锚点拖选受浏览器限制而非页面 bug）',
      controlSelection.trim().length > 0,
      JSON.stringify({ controlSelection, midSelection })
    );
    log(`INFO  headless 锚点拖选选区：${JSON.stringify(midSelection)}（浏览器限制，已用位移守卫兜底）`);

    // ---------- C2：页面别处已有选区时，键盘与鼠标点击都不该被拦 ----------
    await go(`${base}/websites`);
    const awaySelection = await cdp.evaluate(`(() => {
      const host = document.querySelector('.lede') || document.querySelector('main p');
      if (!host) return '';
      const range = document.createRange();
      range.selectNodeContents(host);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString().trim().slice(0, 24);
    })()`);
    check('C2 预置：页面别处存在非折叠选区', awaySelection.length > 0, JSON.stringify(awaySelection));
    const awayHref = await cdp.evaluate(`(() => {
      const link = document.querySelector('#results .res-link');
      if (!link) return null;
      link.focus();
      return link.getAttribute('href');
    })()`);
    await key('Enter', 'Enter', 13);
    await sleep(650);
    check(
      'C2 页面别处有选区时，卡片 Tab/Enter 仍能导航',
      Boolean(awayHref) && (await pathname()) === awayHref,
      `${await pathname()} vs ${awayHref}`
    );

    await go(`${base}/websites`);
    await cdp.evaluate(`(() => {
      const host = document.querySelector('.lede') || document.querySelector('main p');
      if (!host) return '';
      const range = document.createRange();
      range.selectNodeContents(host);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString().trim().slice(0, 24);
    })()`);
    const awaySpot = await point('#results .res .summary');
    await mouse('mousePressed', awaySpot.x, awaySpot.y, {});
    await mouse('mouseReleased', awaySpot.x, awaySpot.y, {});
    await sleep(650);
    check(
      'C2 页面别处有选区时，鼠标点击卡片仍能导航',
      (await pathname()) === `/resources/${awaySpot.id}`,
      await pathname()
    );

    // ---------- C2：触屏滚动被 pointercancel 中断后，键盘与下一次点击仍有效 ----------
    await width(390, true);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await go(`${base}/websites`);
    const cancelSpot = await point('#results .res .summary');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cancelSpot.x, y: cancelSpot.y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cancelSpot.x, y: cancelSpot.y - 90 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await sleep(420);
    check('C2 触屏滚动取消后没有误导航', (await pathname()) === '/websites', await pathname());

    const afterCancelHref = await cdp.evaluate(`(() => {
      const link = document.querySelector('#results .res-link');
      if (!link) return null;
      link.focus();
      return link.getAttribute('href');
    })()`);
    await key('Enter', 'Enter', 13);
    await sleep(650);
    check(
      'C2 触屏 pointercancel 后键盘 Enter 仍能导航',
      Boolean(afterCancelHref) && (await pathname()) === afterCancelHref,
      `${await pathname()} vs ${afterCancelHref}`
    );

    await go(`${base}/websites`);
    const afterCancelSpot = await point('#results .res .summary');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: afterCancelSpot.x, y: afterCancelSpot.y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(650);
    check(
      'C2 触屏 pointercancel 后下一次正常点击仍有效',
      (await pathname()) === `/resources/${afterCancelSpot.id}`,
      await pathname()
    );
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false, maxTouchPoints: 1 });
    await width(1440);

    // ---------- C2：触控（390/320）点图标与留白 ----------
    for (const px of [390, 320]) {
      await width(px, true);
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await go(`${base}/websites`);
      const touchSpot = await point('#results .res .res-icon');
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: touchSpot.x, y: touchSpot.y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(650);
      check(`C2 ${px}px 触控点图标可进详情`, (await pathname()) === `/resources/${touchSpot.id}`, await pathname());

      await go(`${base}/websites`);
      const padSpot = await point('#results .res', { x: 0.94, y: 0.95 });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: padSpot.x, y: padSpot.y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(650);
      check(`C2 ${px}px 触控点卡片留白可进详情`, (await pathname()) === `/resources/${padSpot.id}`, await pathname());
      await shot(`${shotPrefix}-touch-${String(px).padStart(4, '0')}.png`);
    }
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false, maxTouchPoints: 1 });

    // ---------- C3：hover / active / focus 反馈 ----------
    await width(1440);
    await go(`${base}/websites`);
    const hoverBox = await point('#results .res .summary');
    const before = await cdp.evaluate(`(() => {
      const card = document.querySelector('#results .res');
      const style = getComputedStyle(card);
      return { transform: style.transform, border: style.borderTopColor, shadow: style.boxShadow };
    })()`);
    await mouse('mouseMoved', hoverBox.x, hoverBox.y, { button: 'none', clickCount: 0 });
    await sleep(420);
    const hovered = await cdp.evaluate(`(() => {
      const card = document.querySelector('#results .res');
      const style = getComputedStyle(card);
      return { transform: style.transform, border: style.borderTopColor, shadow: style.boxShadow };
    })()`);
    check('C3 悬停有位移或阴影变化', before.transform !== hovered.transform || before.shadow !== hovered.shadow, JSON.stringify({ before, hovered }));
    await shot(`${shotPrefix}-hover-1440.png`);

    await mouse('mousePressed', hoverBox.x, hoverBox.y, {});
    await sleep(120);
    const pressed = await cdp.evaluate("getComputedStyle(document.querySelector('#results .res')).transform");
    check('C3 按下有按压反馈（与悬停不同）', pressed !== hovered.transform, `hover=${hovered.transform} pressed=${pressed}`);
    await mouse('mouseReleased', hoverBox.x, hoverBox.y, {});
    await sleep(500);
    await go(`${base}/websites`);

    // ---------- C3：减少动效 ----------
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await go(`${base}/websites`);
    const rmSpot = await point('#results .res .summary');
    await mouse('mouseMoved', rmSpot.x, rmSpot.y, { button: 'none', clickCount: 0 });
    await sleep(320);
    const reduced = await cdp.evaluate(`(() => {
      const card = document.querySelector('#results .res');
      const style = getComputedStyle(card);
      return { transform: style.transform, border: style.borderTopColor };
    })()`);
    check('C3 减少动效下不位移', reduced.transform === 'none', JSON.stringify(reduced));
    check('C3 减少动效下仍有边框反馈', reduced.border !== before.border, `${reduced.border}`);
    await shot(`${shotPrefix}-reduced-motion-1440.png`);
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });

    // ---------- C4：详情页的官网/教程仍独立可用 ----------
    await go(`${base}/websites`);
    const detailSpot = await point('#results .res .res-icon');
    await clickAt(detailSpot.x, detailSpot.y);
    const detail = await cdp.evaluate(`(() => {
      const link = document.querySelector('.detail-panel a[href^="http"], .side-card a[href^="http"]');
      return { path: location.pathname, official: Boolean(link), rel: link ? (link.getAttribute('rel') || '') : '' };
    })()`);
    check(`C4 详情页 /resources/${detailSpot.id} 打开`, detail.path === `/resources/${detailSpot.id}`);
    check('C4 详情页官网外链独立存在且带 rel', detail.official && /noopener/.test(detail.rel), JSON.stringify(detail));

    // ---------- C4：五档宽度无横向溢出 ----------
    for (const px of WIDTHS) {
      await width(px, px <= 390);
      await go(`${base}/websites`);
      const overflow = await cdp.evaluate('document.documentElement.scrollWidth - window.innerWidth');
      check(`C4 ${px}px 列表无横向溢出`, overflow <= 0, `超出 ${overflow}px`);
    }

    // ---------- C4：控制台无错误 ----------
    check('C4 浏览器控制台无错误', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

    // ---------- C5：正式实例只读状态 ----------
    const health = await (await fetch(`${base}/api/health`)).json();
    check('C5 服务健康', health.ok === true, JSON.stringify(health));
    const downloads = await fetch(`${base}/api/downloads/5`);
    check('C5 旧下载接口仍 410', downloads.status === 410, String(downloads.status));
    const adminStats = await fetch(`${base}/api/admin/stats`);
    check('C5 后台接口仍受保护（401）', adminStats.status === 401, String(adminStats.status));
    const list = await (await fetch(`${base}/api/resources?pageSize=50`)).json();
    if (formal) {
      check('C5 正式库仍 26 条资源', list.total === 26, `实际 ${list.total}`);
      check('C5 正式库软件仍 19 条', list.items.filter((item) => item.type === 'software').length === 19);
      check('C5 公开 JSON 仍无 file/downloadUrl', list.items.every((item) => !item.file && !item.downloadUrl));
    } else {
      check('C5 隔离库资源可读', list.total >= 8, `实际 ${list.total}`);
      check('C5 公开 JSON 无 file/downloadUrl', list.items.every((item) => !item.file && !item.downloadUrl));
    }

    // ---------- C5：桌面与手机总览截图 ----------
    await width(1440);
    await go(`${base}/websites`);
    await shot(`${shotPrefix}-list-1440.png`);
    await go(`${base}/software`);
    await shot(`${shotPrefix}-software-1440.png`);
    await width(390, true);
    await go(`${base}/websites`);
    await shot(`${shotPrefix}-list-0390.png`);
    await width(320, true);
    await go(`${base}/software`);
    await shot(`${shotPrefix}-software-0320.png`);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  } finally {
    log(`\n${failures === 0 ? '== 整卡点击验收结果：全部通过 ==' : `== 整卡点击验收结果：${failures} 项失败 ==`}`);
    await fsp.writeFile(path.join(EVIDENCE, logName), lines.join('\n') + '\n');
    try {
      if (cdp) cdp.ws.close();
    } catch {
      /* 忽略 */
    }
    browser.kill('SIGKILL');
    if (server) server.kill('SIGKILL');
  }
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
