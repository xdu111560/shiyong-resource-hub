/*  B3 证据脚本：详情语义、官方图标、分页/菜单焦点、异常恢复。
 *  由 scripts/b2-layout-evidence.js 的工具头 + .b3-tail.js 断言体生成。
 *  用法：node scripts/b3-layout-evidence.js
 *  产物：evidence/layout-polish-batches/b3/
 */
'use strict';

/**
 * B2 布局证据采集器（B2-R1–B2-R5）
 *
 * 做法：
 *  1. 把 data/shiyong.db（含 -wal/-shm）复制到系统临时目录，作为隔离 DATA_DIR；
 *  2. 只在副本里把 6 条资源置为 featured=1（含 Epic、VoiceStudio 与长摘要条目），
 *     真实数据库一个字节都不改；
 *  3. 用空闲端口启动 `node server/index.js`，跑完自动关闭；
 *  4. 用本机 Chrome/Edge 的 DevTools 协议在 1440/768/390/320 四个断点测量并截图，
 *     等精选卡渲染完成、字体就绪后才截，不用首帧占位判断；
 *  5. 产物写 evidence/layout-polish-batches/b2/，进程退出码非 0 表示有断言未过。
 *
 * 用法：node scripts/b2-layout-evidence.js
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const OUT = process.env.B3_OUT
  ? path.resolve(process.env.B3_OUT)
  : path.join(ROOT, 'evidence', 'layout-polish-batches', 'b3');
const FEATURED_IDS = [41, 44, 33, 35, 36, 32]; // 与 b1 相同的精选样本，保证首页有卡可测
const COMMENT_SAMPLE_ID = 33; // 隔离副本里给 Termux 造一条已审核留言，验证非零留言可达
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const VIEWPORTS = [
  { name: '1440', width: 1440, height: 1000, mobile: false },
  { name: '768', width: 768, height: 1024, mobile: false },
  { name: '390', width: 390, height: 844, mobile: true },
  { name: '320', width: 320, height: 844, mobile: true },
];

function log(...args) {
  console.log('[b3]', ...args);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findBrowser() {
  const local = process.env.LOCALAPPDATA || '';
  const candidates = [
    process.env.B1_BROWSER,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(local, 'Google\\Chrome\\Application\\chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  throw new Error('未找到 Chrome/Edge，可用 B1_BROWSER 环境变量指定浏览器路径');
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(3000, () => req.destroy(new Error('timeout')));
  });
}

async function waitJson(url, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      return await getJson(url);
    } catch (err) {
      lastError = err;
      await sleep(200);
    }
  }
  throw new Error(`${label} 等待超时：${url} (${lastError && lastError.message})`);
}

function request(method, url, body) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = http.request(
      { method, hostname: target.hostname, port: target.port, path: target.pathname + target.search },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode, text }));
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

/* ---------------- 隔离数据库 ---------------- */

function prepareIsolatedData() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'b3-data-'));
  const src = path.join(ROOT, 'data');
  for (const name of ['shiyong.db', 'shiyong.db-wal', 'shiyong.db-shm']) {
    const from = path.join(src, name);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(base, name));
  }
  const iconSrc = path.join(src, 'resource-icons');
const iconDest = path.join(base, 'resource-icons');
if (fs.existsSync(iconSrc)) {
  fs.mkdirSync(iconDest, { recursive: true });
  for (const name of fs.readdirSync(iconSrc)) {
    const from = path.join(iconSrc, name);
    if (fs.statSync(from).isFile()) fs.copyFileSync(from, path.join(iconDest, name));
  }
}
const db = new DatabaseSync(path.join(base, 'shiyong.db'));
  const mark = db.prepare(
    "UPDATE resources SET featured = 1, updated_at = ? WHERE id = ? AND status = 'published' AND deleted_at IS NULL"
  );
  const stamp = new Date().toISOString();
  const seeded = [];
  for (const id of FEATURED_IDS) {
    const info = mark.run(stamp, id);
    const row = db.prepare('SELECT id, name, type FROM resources WHERE id = ?').get(id);
    seeded.push({ id, name: row && row.name, changed: info.changes });
  }
  const comment = db
    .prepare('INSERT INTO comments (resource_id, nickname, body, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(COMMENT_SAMPLE_ID, '路过的拾友', '在旧手机上跑 Termux 很稳，先装好基础包再按需扩展。', 'approved', stamp, stamp);
  db.close();
  return { base, seeded, commentId: Number(comment.lastInsertRowid) };
}

function expectedCounts(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, 'shiyong.db'), { readOnly: true });
  const software = db
    .prepare("SELECT COUNT(*) AS n FROM resources WHERE type='software' AND status='published' AND deleted_at IS NULL")
    .get().n;
  const rows = db
    .prepare(
      `SELECT platform, COUNT(DISTINCT id) AS n FROM (
         SELECT r.id AS id, rp.platform AS platform
           FROM resources r JOIN resource_platforms rp ON rp.resource_id = r.id
          WHERE r.type='software' AND r.status='published' AND r.deleted_at IS NULL
         UNION ALL
         SELECT r.id AS id, r.platform AS platform
           FROM resources r
          WHERE r.type='software' AND r.status='published' AND r.deleted_at IS NULL
            AND r.platform IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM resource_platforms rp WHERE rp.resource_id = r.id)
       ) GROUP BY platform`
    )
    .all();
  const order = ['windows', 'android', 'macos', 'linux', 'ios'];
  const labels = { windows: 'Windows', android: 'Android', macos: 'macOS', linux: 'Linux', ios: 'iOS' };
  const byPlatform = {};
  for (const row of rows) byPlatform[row.platform] = row.n;
  const coverage = order.filter((p) => byPlatform[p] > 0);
  db.close();
  return {
    software,
    coverage: coverage.map((p) => ({ platform: p, label: labels[p], count: byPlatform[p] })),
    platformCoverage: coverage.length,
    platformLinkCount: coverage.reduce((sum, p) => sum + byPlatform[p], 0),
    breakdown: coverage.map((p) => `${labels[p]} ${byPlatform[p]}`).join(' · '),
  };
}

/* ---------------- 服务端进程 ---------------- */

async function startServer(dataDir) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const logs = [];
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  const base = `http://127.0.0.1:${port}`;
  await waitJson(`${base}/api/settings`, 30000, '隔离实例启动');
  return { child, base, port, logs };
}

/* ---------------- CDP ---------------- */

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.onmessage = (event) => {
      const data = JSON.parse(event.data);
      if (data.id && this.pending.has(data.id)) {
        const { resolve, reject } = this.pending.get(data.id);
        this.pending.delete(data.id);
        if (data.error) reject(new Error(`${data.error.message || 'CDP error'} (${data.error.code})`));
        else resolve(data.result);
        return;
      }
      if (data.method) {
        const list = this.listeners.get(data.method) || [];
        for (const fn of list.slice()) fn(data.params);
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

  once(method, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`等待 ${method} 超时`)), timeoutMs);
      const fn = (params) => {
        clearTimeout(timer);
        const list = this.listeners.get(method) || [];
        this.listeners.set(
          method,
          list.filter((item) => item !== fn)
        );
        resolve(params);
      };
      const list = this.listeners.get(method) || [];
      list.push(fn);
      this.listeners.set(method, list);
    });
  }
}

async function startBrowser() {
  const exe = findBrowser();
  const port = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'b1-chrome-'));
  const child = spawn(
    exe,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-gpu',
      '--enable-unsafe-swiftshader',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true }
  );
  const version = await waitJson(`http://127.0.0.1:${port}/json/version`, 30000, '浏览器调试端口');
  await request('PUT', `http://127.0.0.1:${port}/json/new?about:blank`);
  const targets = await getJson(`http://127.0.0.1:${port}/json/list`);
  const page = targets.find((item) => item.type === 'page');
  if (!page) throw new Error('未找到可用的页面 target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('CDP WebSocket 连接失败'));
  });
  const cdp = new CDP(ws);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
  });
  return { cdp, child, profile, port };
}

async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (result.exceptionDetails) {
    throw new Error(
      `页面脚本异常：${result.exceptionDetails.exception && result.exceptionDetails.exception.description}` ||
        result.exceptionDetails.text
    );
  }
  return result.result.value;
}

async function waitFor(cdp, expression, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      last = await evaluate(cdp, expression);
      if (last) return last;
    } catch (err) {
      last = err.message;
    }
    await sleep(120);
  }
  throw new Error(`${label} 等待超时（${expression}），最后结果：${JSON.stringify(last)}`);
}

async function navigate(cdp, url) {
  const loaded = cdp.once('Page.loadEventFired', 30000).catch(() => null);
  await cdp.send('Page.navigate', { url });
  await loaded;
  await waitFor(cdp, "document.readyState === 'complete'", 15000, '页面加载完成');
  await sleep(150);
}

async function settle(cdp, extraExpression) {
  await evaluate(
    cdp,
    `(async () => { if (document.fonts && document.fonts.ready) { await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 2500))]); } return true; })()`
  );
  if (extraExpression) {
    await waitFor(cdp, extraExpression, 20000, `页面就绪：${extraExpression}`);
  }
  await sleep(250);
}

async function screenshot(cdp, file, fullPage) {
  const params = { format: 'png', fromSurface: true, captureBeyondViewport: false };
  if (fullPage) {
    const metrics = await cdp.send('Page.getLayoutMetrics');
    const width = Math.ceil(metrics.cssContentSize.width);
    const height = Math.ceil(metrics.cssContentSize.height);
    params.captureBeyondViewport = true;
    params.clip = { x: 0, y: 0, width, height, scale: 1 };
  }
  const { data } = await cdp.send('Page.captureScreenshot', params);
  const target = path.join(OUT, file);
  fs.writeFileSync(target, Buffer.from(data, 'base64'));
  return target;
}
/* ---------------- B2 追加的隔离样本与测量 ---------------- */
const B2_ASSERTIONS = [];
function assert(ok, message) {
  B2_ASSERTIONS.push({ ok: !!ok, message });
  log(ok ? `  PASS ${message}` : `  FAIL ${message}`);
}

async function setViewport(cdp, vp) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: 1,
    mobile: !!vp.mobile,
  });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: !!vp.mobile });
  await sleep(140);
}

const PAGES = [
  { key: 'home', path: '/' },
  { key: 'websites', path: '/websites' },
  { key: 'software', path: '/software' },
  { key: 'detail', path: '/resources/33' },
  { key: 'submit', path: '/submit' },
  { key: 'about', path: '/about' },
];

function pageSnapshot() {
  const px = (v) => parseFloat(v) || 0;
  const cs = (el) => (el ? getComputedStyle(el) : null);
  const h1 = document.querySelector('h1');
  const head = document.querySelector('.page-head .eyebrow, .hero .eyebrow, .detail-head .eyebrow, .eyebrow');
  const cards = [...document.querySelectorAll('#latest-list .res, #results .res')].slice(0, 6).map((card) => {
    const link = card.querySelector('.res-link');
    const summary = card.querySelector('.summary');
    const badge = card.querySelector('.badge.platform');
    const comments = card.querySelector('.res-comments');
    const rec = card.querySelector('.res-rec');
    const meta = card.querySelector('.res-meta');
    const cat = card.querySelectorAll('.res-category');
    const nested = [...link.querySelectorAll('a')].length;
    const summaryStyle = cs(summary);
    const lead = card.querySelector('.summary-lead');
    const rest = card.querySelector('.summary-rest');
    const leadText = lead ? lead.textContent.trim() : '';
    return {
      leadText,
      leadComplete: /[。！；;]$/.test(leadText),
      leadClipped: lead ? lead.scrollHeight > lead.clientHeight + 1 : null,
      hasRest: !!rest,
      hasRec: !!rec,
      id: card.getAttribute('data-res-id'),
      height: Math.round(card.getBoundingClientRect().height * 10) / 10,
      platform: badge ? badge.textContent.trim() : null,
      comments: comments ? comments.textContent.trim() : null,
      nestedLinks: nested,
      price: (card.querySelector('.res-price') || {}).textContent || '',
      categoryCount: cat.length,
      metaCount: meta ? meta.children.length : 0,
      summaryClamp: summaryStyle ? summaryStyle.webkitLineClamp : null,
      href: link ? link.getAttribute('href') : null,
      platformInside: badge ? badge.getBoundingClientRect().right <= card.getBoundingClientRect().right - 0.5 : null,
    };
  });
  const focusables = [document.querySelector('.res-link, .btn, .nav-links a, a[href]')].filter(Boolean);
  let focusRing = null;
  if (focusables[0]) {
    try { focusables[0].focus({ focusVisible: true }); } catch (err) { focusables[0].focus(); }
    const style = cs(focusables[0]);
    focusRing = {
      visible: focusables[0].matches(':focus-visible'),
      width: style.outlineWidth,
      style: style.outlineStyle,
    };
  }
  return {
    path: location.pathname,
    docWidth: document.documentElement.scrollWidth,
    viewport: innerWidth,
    docHeight: document.documentElement.scrollHeight,
    h1: h1
      ? {
          text: h1.textContent.trim(),
          size: px(cs(h1).fontSize),
          lineHeight: px(cs(h1).lineHeight),
          weight: cs(h1).fontWeight,
        }
      : null,
    eyebrow: head ? head.textContent.trim() : '',
    cards,
    focusRing,
    primaryButton: (() => {
      const b = document.querySelector('.home-results .btn, #results ~ * .btn, .list-area .btn, .btn');
      if (!b) return null;
      const s = cs(b);
      return { h: Math.round(b.getBoundingClientRect().height), radius: s.borderRadius, bg: s.backgroundColor };
    })(),
  };
}

function homeSearchSnapshot() {
  const px = (v) => parseFloat(v) || 0;
  const input = document.getElementById('home-q');
  const style = getComputedStyle(input);
  const quick = document.querySelector('.home-quick');
  const groupMain = document.querySelectorAll('.home-quick-main a').length;
  const groupPlatform = [...document.querySelectorAll('.home-quick-platforms a')].map((a) => a.getAttribute('href'));
  const opt = [...document.querySelectorAll('#home-type option')].map((o) => o.value);
  const submit = document.querySelector('#home-search button.sy-search-submit');
  const poda = document.querySelector('.sy-search-poda');
  return {
    inputValue: input.value,
    inputClient: input.clientWidth,
    inputOffset: input.offsetWidth,
    inputRect: Math.round(input.getBoundingClientRect().width * 10) / 10,
    inputCssWidth: style.width,
    inputBoxSizing: style.boxSizing,
    mainWidth: document.querySelector('.sy-search-main') ? Math.round(document.querySelector('.sy-search-main').getBoundingClientRect().width) : null,
    // input 的 clientWidth 是内容区宽度（Chrome 对表单控件的口径），already 不含 padding
    editable: Math.round(input.clientWidth * 10) / 10,
    fontSize: px(style.fontSize),
    typeChip: (() => {
      const trigger = document.querySelector('.sy-search-filter-icon .select-trigger') || document.querySelector('#home-type');
      if (!trigger) return null;
      return { text: trigger.textContent.trim(), truncated: trigger.scrollWidth > trigger.clientWidth + 1 };
    })(),
    typeOptions: opt,
    quickMain: groupMain,
    quickPlatforms: groupPlatform,
    submitHeight: submit ? Math.round(submit.getBoundingClientRect().height) : null,
    podaWidth: poda ? Math.round(poda.getBoundingClientRect().width) : null,
    podaScroll: poda ? poda.scrollWidth : null,
    searchRowScroll: document.querySelector('.home-search-row').scrollWidth,
  };
}

function listFilterSnapshot() {
  const px = (v) => parseFloat(v) || 0;
  const input = document.getElementById('q');
  const select = document.getElementById('category');
  const platform = document.getElementById('platform');
  const form = document.getElementById('filter-form');
  const btn = form ? form.querySelector('button[type="submit"]') : null;
  return {
    inputH: input ? Math.round(input.getBoundingClientRect().height) : null,
    inputRadius: input ? getComputedStyle(input).borderRadius : null,
    inputFont: input ? px(getComputedStyle(input).fontSize) : null,
    selectH: select ? Math.round(select.getBoundingClientRect().height) : null,
    selectRadius: select ? getComputedStyle(select).borderRadius : null,
    platformOptions: platform ? [...platform.options].filter((o) => o.value).length : null,
    buttonH: btn ? Math.round(btn.getBoundingClientRect().height) : null,
    formScroll: form ? form.scrollWidth : null,
    status: (document.getElementById('list-status') || {}).textContent || '',
    resultCount: document.querySelectorAll('#results .res').length,
  };
}

function softwareSnapshot() {
  const px = (v) => parseFloat(v) || 0;
  const count = document.querySelector('.page-count');
  const details = document.querySelector('.platform-stats');
  const h2 = document.querySelector('.section-head h2');
  return {
    countText: count ? count.textContent.trim() : '',
    detailsOpen: details ? details.open : null,
    detailsText: details ? details.textContent.replace(/\s+/g, ' ').trim() : '',
    countSize: count ? px(getComputedStyle(count).fontSize) : null,
    h2: h2 ? h2.textContent.trim() : '',
  };
}

function submitSnapshot() {
  const name = document.getElementById('sub-name');
  const card = document.querySelector('.sy-editorial-stage');
  return {
    nameTop: name ? Math.round(name.getBoundingClientRect().top) : null,
    inviteCardVisible: card ? getComputedStyle(card).display !== 'none' : null,
    h1: (document.querySelector('h1') || {}).textContent || '',
  };
}

function aboutSnapshot() {
  return {
    sections: document.querySelectorAll('main section').length,
    h2s: [...document.querySelectorAll('main h2')].map((h) => h.textContent.trim()).slice(0, 6),
    cards: document.querySelectorAll('.about-card, .about-grid > *').length,
  };
}

async function keyboardFocusRing(cdp) {
  await evaluate(cdp, 'document.activeElement && document.activeElement.blur(); document.body.setAttribute("tabindex","-1"); document.body.focus(); true');
  for (let i = 0; i < 60; i += 1) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    const info = await evaluate(
      cdp,
      `(() => {
        const a = document.activeElement;
        if (!a || a === document.body) return null;
        const s = getComputedStyle(a);
        return { tag: a.tagName, cls: String(a.className || ''), visible: a.matches(':focus-visible'), width: s.outlineWidth, style: s.outlineStyle, color: s.outlineColor };
      })()`
    );
    if (!info) return null;
    if (/skip/i.test(info.cls)) continue;
    if (info.visible && info.style !== 'none' && parseFloat(info.width) >= 2) return info;
  }
  return null;
}

function decoSnapshot() {
  const stars = document.getElementById('home-stars');
  const cubes = document.querySelector('[data-cubes-grid]');
  const logo = document.querySelector('.nav-logo, .brand, .logo');
  return {
    starsReady: !!(stars && stars.hasAttribute('data-ready')),
    starLayers: stars ? [...stars.children].filter((el) => /sy-home-stars__/.test(el.className)).length : 0,
    cubesMounted: !!(cubes && cubes.children.length > 0),
    cubesFailed: !!(cubes && cubes.classList.contains('is-failed')),
    shareSlot: !!document.querySelector('[data-sy-share="site"]'),
    logoText: logo ? logo.textContent.trim() : (document.querySelector('.brand') || {}).textContent || ''
  };
}
/* B3 证据：详情语义、官方图标、分页/菜单焦点、异常恢复。 */

const B3_VIEWPORTS = [
  { name: '1440', width: 1440, height: 1000, mobile: false },
  { name: '768', width: 768, height: 1000, mobile: false },
  { name: '390', width: 390, height: 844, mobile: true },
  { name: '320', width: 320, height: 844, mobile: true },
];

const SOFTWARE_MULTI = 44; // VoiceStudio：Windows/macOS/Linux 三个官方入口
const WEBSITE_SAMPLE = 26; // Uiverse：单入口网站
const ICON_TARGETS = [23, 24, 25, 26, 27, 28, 47, 48];

function detailSnapshot() {
  const root = document.getElementById('detail-root');
  const actions = document.querySelector('.resource-actions');
  const select = document.getElementById('resource-platform');
  const primary = document.querySelector('.resource-official');
  const panel = document.querySelector('.download-panel');
  const panelTitle = panel ? (panel.querySelector('.dl-title') || {}).textContent || '' : '';
  const panelCta = panel ? panel.querySelector('a') : null;
  const y = (node) => (node ? Math.round(node.getBoundingClientRect().top + window.scrollY) : null);
  const summary = root.querySelector('p.summary');
  const facts = root.querySelector('.detail-facts');
  const body = root.querySelector('.detail-body');
  return {
    name: (root.querySelector('h1') || {}).textContent || '',
    summary: summary ? summary.textContent.trim().slice(0, 60) : '',
    hasActions: !!actions,
    navControlsInside: [...document.querySelectorAll('.nav-toggle,#identity-btn,.nav-side > a')].filter(n=>n.getBoundingClientRect().width>0).every(n=>{const r=n.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth;}),
    actionLabel: ((actions && actions.querySelector('.resource-action-label')) || {}).textContent || '',
    actionNote: ((actions && actions.querySelector('.resource-action-note')) || {}).textContent || '',
    selectOptions: select ? [...select.options].map((o) => o.value) : [],
    selectDefault: select ? select.value : '',
    primaryText: primary ? primary.textContent.trim() : '',
    primaryHref: primary ? primary.getAttribute('href') : '',
    primarySolid: primary ? primary.classList.contains('btn-solid') : false,
    panelTitle,
    panelCtaText: panelCta ? panelCta.textContent.trim() : '',
    panelCtaClass: panelCta ? String(panelCta.className) : '',
    order: { summary: y(summary), actions: y(actions), facts: y(facts), body: y(body) },
    bodyTop: y(body),
    viewportBottom: window.innerHeight,
    iconSrc: (root.querySelector('.detail-icon img') || {}).getAttribute ? root.querySelector('.detail-icon img').getAttribute('src') : '',
    iconNatural: (() => {
      const img = root.querySelector('.detail-icon img');
      return img ? img.naturalWidth : 0;
    })(),
    links: [...root.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')).filter(Boolean),
  };
}

function listIconSnapshot() {
  const cards = [...document.querySelectorAll('#results .res')];
  return cards.map((card) => {
    const img = card.querySelector('.res-icon img');
    const name = ((card.querySelector('.res-title') || {}).textContent || '').trim();
    return {
      name,
      src: img ? img.getAttribute('src') : '',
      natural: img ? img.naturalWidth : 0,
      complete: img ? img.complete : false,
    };
  });
}

function errorSnapshot() {
  const root = document.getElementById('detail-root') || document.querySelector('main');
  const big = root.querySelector('.big');
  const links = [...root.querySelectorAll('a[href]')].map((a) => ({ text: a.textContent.trim(), href: a.getAttribute('href') }));
  const buttons = [...root.querySelectorAll('button')].map((b) => b.textContent.trim());
  return {
    eyebrow: ((root.querySelector('.eyebrow') || {}).textContent || '').trim(),
    big: big ? big.textContent.trim() : '',
    detail: [...root.querySelectorAll('p')].map((p) => p.textContent.trim()).slice(0, 6),
    links,
    buttons,
    busy: root.getAttribute('aria-busy'),
  };
}

async function pressKey(cdp, key, code, vk) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode:vk, ...(key==='Enter'?{text:'\r',unmodifiedText:'\r'}:{}) });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
}

async function clickSelector(cdp, selector) {
  const point = await evaluate(
    cdp,
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`
  );
  if (!point) return false;
  await sleep(120);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  return true;
}

async function hoverSelector(cdp, selector) {
  const point = await evaluate(
    cdp,
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`
  );
  if (!point) return false;
  await sleep(120);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await sleep(260);
  return true;
}

function activeInfo() {
  const a = document.activeElement;
  if (!a) return null;
  return {
    tag: a.tagName,
    text: (a.textContent || '').trim().slice(0, 40),
    tabindex: a.getAttribute('tabindex'),
    inResults: !!a.closest('#latest, #results, .page-head'),
    outline: (() => {
      const s = getComputedStyle(a);
      return `${s.outlineStyle} ${s.outlineWidth}`;
    })(),
  };
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const report = { generatedAt: new Date().toISOString(), viewports: B3_VIEWPORTS, checks: [], shots: [] };
  const data = prepareIsolatedData();
  let server;
  let browser;
  const failures = [];
  try {
    server = await startServer(data.base);
    browser = await startBrowser();
    const cdp = browser.cdp;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.bringToFront');
    await cdp.send('Emulation.setFocusEmulationEnabled', {enabled:true});

    for (const vp of B3_VIEWPORTS) {
      await setViewport(cdp, vp);
      // R1：多平台软件详情
      await navigate(cdp, `${server.base}/resources/${SOFTWARE_MULTI}`);
      await settle(cdp, 'document.querySelector(".resource-official") && document.querySelector(".detail-body")');
      const before = await evaluate(cdp, `(${detailSnapshot.toString()})()`);
      report.checks.push({ id: `R1-detail-${vp.name}`, data: before });
      assert(before.hasActions, `[R1][${vp.name}] 详情页有平台入口区`);
      assert(before.navControlsInside, `[R1][${vp.name}] 身份、菜单和可见导航按钮均未被裁切`);
      assert(before.selectOptions.length === 3, `[R1][${vp.name}] 多平台软件显示 3 个平台选项`);
      assert(before.primarySolid, `[R1][${vp.name}] 主操作是实心主按钮`);
      assert(before.panelTitle === '项目主页', `[R1][${vp.name}] 侧栏通用页命名为项目主页（实际 ${before.panelTitle}）`);
      assert(before.panelCtaText === '访问项目主页', `[R1][${vp.name}] 侧栏按钮为访问项目主页（实际 ${before.panelCtaText}）`);
      assert(!before.panelCtaClass.includes('btn-solid'), `[R1][${vp.name}] 侧栏不是主按钮样式`);
      assert(before.order.actions > before.order.summary, `[R1][${vp.name}] 平台入口在简介之后`);
      assert(before.order.actions < before.order.facts, `[R1][${vp.name}] 平台入口在费用/限制之前`);
      assert(before.order.actions < before.bodyTop, `[R1][${vp.name}] 平台入口在长正文之前`);
      assert(before.iconSrc.includes('/media/icons/'), `[R1][${vp.name}] 详情图标来自私有图标库（实际 ${before.iconSrc}）`);
      assert(before.iconNatural >= 64, `[R1][${vp.name}] 详情图标分辨率 ≥64（实际 ${before.iconNatural}）`);
      if (vp.name !== '1440') {
        assert(before.order.actions < vp.height, `[R1][${vp.name}] 官方入口在首屏内（y=${before.order.actions}）`);
      }
      // 切换平台后主按钮指向对应平台入口
      const switched = await evaluate(
        cdp,
        `(() => {
          const select = document.getElementById('resource-platform');
          if (!select) return null;
          select.value = 'macos';
          select.dispatchEvent(new Event('change', { bubbles: true }));
          const primary = document.querySelector('.resource-official');
          return { value: select.value, text: primary.textContent.trim(), href: primary.getAttribute('href') };
        })()`
      );
      report.checks.push({ id: `R1-switch-${vp.name}`, data: switched });
      assert(switched && switched.text === '访问 macOS 官方入口', `[R1][${vp.name}] 切换平台后主按钮文案跟随平台`);
      {
        await screenshot(cdp, `detail-${vp.name}-first.png`, false);
        await screenshot(cdp, `detail-${vp.name}-full.png`, true);
      }
      // 单入口网站：没有平台选择器，主按钮直接访问网站
      await navigate(cdp, `${server.base}/resources/${WEBSITE_SAMPLE}`);
      await settle(cdp, 'document.querySelector(".resource-official")');
      const site = await evaluate(cdp, `(${detailSnapshot.toString()})()`);
      report.checks.push({ id: `R1-site-${vp.name}`, data: site });
      assert(site.selectOptions.length === 0, `[R1][${vp.name}] 单入口网站不出现平台选择器`);
      assert(site.primaryText === '访问网站', `[R1][${vp.name}] 网站主按钮文案为访问网站`);
      assert(site.panelTitle === '', `[R1][${vp.name}] 网站侧栏不套用下载面板语义`);
    }

    // R2：官方图标真实入库（网站目录逐卡检查）
    await setViewport(cdp, VIEWPORTS[0]);
    await navigate(cdp, `${server.base}/websites`);
    await settle(cdp, 'document.querySelectorAll("#results .res").length > 0');
    await evaluate(cdp, "document.querySelectorAll('#results img').forEach(i=>i.loading='eager')");
    await waitFor(cdp, "Array.from(document.querySelectorAll('#results img')).every(i=>i.complete && i.naturalWidth>0)",10000,'所有官网图标完成解码');
    const icons = await evaluate(cdp, `(${listIconSnapshot.toString()})()`);
    report.checks.push({ id: 'R2-icons', data: icons });
    for (const id of ICON_TARGETS) {
      const res = await getJson(`${server.base}/api/resources/${id}`);
      const icon = res.resource && res.resource.iconUrl;
      const row = icons.find((c) => c.name === res.resource.name);
      assert(icon && /\/media\/icons\//.test(icon), `[R2] #${id} ${res.resource.name} 接口返回私有图标 URL`);
      assert(row && row.src === icon && row.natural >= 64 && row.complete, `[R2] #${id} ${res.resource.name} 列表卡真实图标加载（${row && row.natural}px）`);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'content', 'official-icons.json'), 'utf8'));
    const boundEntries = manifest.entries.filter((e) => !e.blockedReason);
    assert(boundEntries.length === 8, `[R2] 清单中 8 条可导入官方图标（实际 ${boundEntries.length}）`);
    assert(boundEntries.every((e) => /^https:\/\//.test(e.iconUrl) && e.sourcePage), '[R2] 每条图标都记录第一方来源地址');
    const blockedEntries = manifest.entries.filter((e) => e.blockedReason);
    assert(blockedEntries.length === 0, '[R2] 两款绘图工具及六个网站均有可用第一方图标来源');
    await screenshot(cdp, 'icons-websites-1440.png', false);
    await screenshot(cdp, 'icons-websites-1440-full.png', true);

    // R3：分页焦点、前进后退、菜单状态
    await setViewport(cdp, VIEWPORTS[0]);
    await navigate(cdp, `${server.base}/`);
    await settle(cdp, 'document.querySelectorAll("#latest-list .res").length > 0');
    const homePager = await evaluate(cdp, 'document.querySelectorAll("#results-pager .page-btn").length');
    assert(homePager === 2, '[R3] 首页存在上一页/下一页按钮');
    // 键盘操作：Tab 聚焦下一页并回车
    const nextFocused = await evaluate(
      cdp,
      `(() => { const b = [...document.querySelectorAll('#results-pager .page-btn')].find(x => x.textContent.includes('下一页')); if(!b) return false; b.focus(); return document.activeElement === b; })()`
    );
    assert(nextFocused, '[R3] 下一页按钮可获得键盘焦点');
    await pressKey(cdp, 'Enter', 'Enter', 13);
    await waitFor(cdp, "/page=2/.test(location.search) && document.activeElement.tagName==='H2'",10000,'首页键盘翻页与焦点');
    const afterPage = await evaluate(cdp, `(() => ({ url: location.search, active: (${activeInfo.toString()})() }))()`);
    report.checks.push({ id: 'R3-home-page', data: afterPage });
    assert(/page=2/.test(afterPage.url), '[R3] 首页翻页后地址栏带 page=2');
    assert(afterPage.active && afterPage.active.tag === 'H2' && afterPage.active.tabindex === '-1', `[R3] 首页翻页后焦点落在结果标题（实际 ${afterPage.active && afterPage.active.tag}）`);
    await cdp.send('Runtime.evaluate', { expression: 'history.back()' });
    await waitFor(cdp, '!/page=2/.test(location.search) && document.querySelectorAll("#latest-list .res").length > 0', 8000, '首页后退');
    const backState = await evaluate(cdp, 'location.search');
    assert(!/page=2/.test(backState), '[R3] 浏览器后退回到第 1 页');
    await cdp.send('Runtime.evaluate', { expression: 'history.forward()' });
    await waitFor(cdp, '/page=2/.test(location.search)', 8000, '首页前进');
    assert(true, '[R3] 浏览器前进恢复第 2 页');

    await navigate(cdp, `${server.base}/software?platform=windows`);
    await settle(cdp, 'document.querySelectorAll("#results .res").length > 0 && document.querySelector("#pagination a")');
    const listNext = await evaluate(
      cdp,
      `(() => { const a = [...document.querySelectorAll('#pagination a')].find(x => x.textContent.includes('下一页')); if(!a) return false; a.focus(); return document.activeElement === a; })()`
    );
    assert(listNext, '[R3] 软件目录下一页链接可获得键盘焦点');
    await pressKey(cdp, 'Enter', 'Enter', 13);
    await waitFor(cdp, "/page=2/.test(location.search) && document.activeElement.tagName==='H1'",10000,'目录键盘翻页与焦点');
    const listAfter = await evaluate(cdp, `(() => ({ url: location.search, active: (${activeInfo.toString()})() }))()`);
    report.checks.push({ id: 'R3-list-page', data: listAfter });
    assert(/page=2/.test(listAfter.url), '[R3] 软件目录翻页后地址栏带 page=2');
    assert(listAfter.active && listAfter.active.tag === 'H1' && listAfter.active.tabindex === '-1', `[R3] 软件目录翻页后焦点落在页面标题（实际 ${listAfter.active && listAfter.active.tag}）`);
    await cdp.send('Runtime.evaluate', { expression: 'history.back()' });
    await waitFor(cdp, '!/page=2/.test(location.search)', 8000, '软件目录后退');
    assert((await evaluate(cdp, 'location.search')).includes('platform=windows'), '[R3] 软件目录后退保留平台筛选条件与第1页');

    // 菜单状态与名称
    await setViewport(cdp, B3_VIEWPORTS.find(v=>v.name==='390'));
    await navigate(cdp, `${server.base}/`);
    await settle(cdp, 'document.querySelector(".nav-toggle")');
    const opened = await evaluate(
      cdp,
      `(() => {
        const t = document.querySelector('.nav-toggle');
        t.click();
        return { expanded: t.getAttribute('aria-expanded'), label: t.getAttribute('aria-label') };
      })()`
    );
    assert(opened.expanded === 'true' && opened.label === '关闭菜单', `[R3] 手机菜单展开后 aria-expanded=true 且名称为关闭菜单（${opened.expanded}/${opened.label}）`);
    await screenshot(cdp, 'menu-open-390.png', false);
    await pressKey(cdp, 'Escape', 'Escape', 27);
    await sleep(200);
    const closed = await evaluate(
      cdp,
      `(() => {
        const t = document.querySelector('.nav-toggle');
        return { expanded: t.getAttribute('aria-expanded'), label: t.getAttribute('aria-label'), focused: document.activeElement === t };
      })()`
    );
    assert(closed.expanded === 'false' && closed.label === '打开菜单', `[R3] Escape 关闭菜单后名称恢复为打开菜单（${closed.label}）`);
    assert(closed.focused, '[R3] Escape 关闭后焦点回到菜单按钮');

    // R4：404 / 500 / 断网
    await setViewport(cdp, B3_VIEWPORTS.find(v=>v.name==='390'));
    await navigate(cdp, `${server.base}/software?platform=macos`);
    await settle(cdp, 'document.querySelectorAll("#results .res").length > 0');
    await navigate(cdp, `${server.base}/resources/999999`);
    await settle(cdp, 'document.querySelector("#detail-root .empty, main .empty")');
    const notFound = await evaluate(cdp, `(${errorSnapshot.toString()})()`);
    report.checks.push({ id: 'R4-404', data: notFound });
    assert(/不存在|已下架/.test(notFound.big), '[R4] 404 说明条目不存在或已下架');
    assert(!/网络/.test(notFound.big), '[R4] 404 不误报为网络问题');
    assert(notFound.links.some((l) => l.href === '/software?platform=macos'), `[R4] 404 返回软件目录并保留筛选（${JSON.stringify(notFound.links)}）`);
    await screenshot(cdp, 'error-404-390.png', false);

    // 500：拦截详情接口
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/resources/44*' }] });
    const paused = [];
    const onPaused = (params) => paused.push(params);
    cdp.listeners.set('Fetch.requestPaused', [onPaused]);
    const navPromise = navigate(cdp, `${server.base}/resources/44`);
    await sleep(500);
    const request = paused.find((p) => /\/api\/resources\/44/.test(p.request.url));
    if (request) {
      await cdp.send('Fetch.fulfillRequest', {
        requestId: request.requestId,
        responseCode: 500,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
        body: Buffer.from(JSON.stringify({ error: { message: '服务器内部错误' } })).toString('base64'),
      });
    }
    await navPromise.catch(() => {});
    await waitFor(cdp, 'document.querySelector("#detail-root .empty, main .empty")', 10000, '500 状态页');
    const server500 = await evaluate(cdp, `(${errorSnapshot.toString()})()`);
    report.checks.push({ id: 'R4-500', data: server500 });
    assert(/服务器|服务暂不可用/.test(server500.big), `[R4] 500 显示服务不可用（实际 ${server500.big}）`);
    assert(server500.buttons.some((b) => b.includes('重试')), '[R4] 500 提供重试按钮');
    assert(await evaluate(cdp, "document.querySelector('#comments').hidden"), '[R4] 详情不可用时隐藏下游留言表单');
    await cdp.send('Fetch.disable');
    cdp.listeners.set('Fetch.requestPaused', []);
    await screenshot(cdp, 'error-500-390.png', false);
    await clickSelector(cdp, '#detail-root .empty .cta-row button');
    await waitFor(cdp, 'document.querySelector("#detail-root h1")', 10000, '重试后加载成功');
    assert(true, '[R4] 点击重试后详情加载成功');

    // 网络失败：模拟离线
    await cdp.send('Network.enable');
    cdp.listeners.set('Fetch.requestPaused', [(p)=>cdp.send('Fetch.failRequest',{requestId:p.requestId,errorReason:'InternetDisconnected'})]);
    await cdp.send('Fetch.enable',{patterns:[{urlPattern:'*/api/resources/'+SOFTWARE_MULTI,requestStage:'Request'}]});
    await navigate(cdp, `${server.base}/resources/${SOFTWARE_MULTI}`);
    await waitFor(cdp, 'document.querySelector("#detail-root .empty, main .empty")', 10000, '断网状态页');
    const offline = await evaluate(cdp, `(${errorSnapshot.toString()})()`);
    report.checks.push({ id: 'R4-offline', data: offline });
    assert(/暂时无法连接/.test(offline.big) && !/已下架|并未下架/.test(offline.big), `[R4] 断网提示区分为网络问题且不宣称下架（实际 ${offline.big}）`);
    assert(offline.buttons.some((b) => b.includes('重试')), '[R4] 断网提供重试按钮');
    await screenshot(cdp, 'error-offline-390.png', false);
    await cdp.send('Fetch.disable');cdp.listeners.set('Fetch.requestPaused', []);
    await clickSelector(cdp, '#detail-root .empty .cta-row button');
    await waitFor(cdp, 'document.querySelector("#detail-root h1")', 10000, '恢复网络后重试成功');
    assert(true, '[R4] 恢复网络后重试成功');

    await evaluate(cdp, "sessionStorage.setItem('sy:lastList','https://evil.example/steal');sessionStorage.setItem('sy:resourceReturn',JSON.stringify({id:'999999',type:'software',href:'//evil.example/steal'}))");
    // 参数化 returnUrl 不得生效
    await navigate(cdp, `${server.base}/resources/999999?returnUrl=https://evil.example/steal`);
    await settle(cdp, 'document.querySelector("#detail-root .empty, main .empty")');
    const evil = await evaluate(cdp, `(${errorSnapshot.toString()})()`);
    assert(evil.links.every((l) => !/evil\.example/.test(l.href)), '[R4] 不接受外部 returnUrl 参数');

    // R5：文件落盘
    fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(report, null, 2) + '\n');
  } catch (error) {
    failures.push(String(error && error.stack ? error.stack : error));
    report.failures = failures;
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(report, null, 2) + '\n');
  } finally {
    if (browser) {
      try {
        browser.child.kill();
      } catch {}
      await sleep(400);
      try {
        fs.rmSync(browser.profile, { recursive: true, force: true });
      } catch {}
    }
    if (server) {
      try {
        server.child.kill();
      } catch {}
    }
    try {
      fs.rmSync(data.base, { recursive: true, force: true });
    } catch {}
  }
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exitCode = 1;
  }
}

main();
