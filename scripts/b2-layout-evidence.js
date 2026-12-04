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
const OUT = process.env.B2_OUT
  ? path.resolve(process.env.B2_OUT)
  : path.join(ROOT, 'evidence', 'layout-polish-batches', 'b2');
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
  console.log('[b2]', ...args);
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
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'b2-data-'));
  const src = path.join(ROOT, 'data');
  for (const name of ['shiyong.db', 'shiyong.db-wal', 'shiyong.db-shm']) {
    const from = path.join(src, name);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(base, name));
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

async function collect(cdp) {
  return {
    page: await evaluate(cdp, `(${pageSnapshot.toString()})()`),
    homeSearch: await evaluate(cdp, `(() => { try { return (${homeSearchSnapshot.toString()})(); } catch (e) { return null; } })()`),
    listFilter: await evaluate(cdp, `(() => { try { return (${listFilterSnapshot.toString()})(); } catch (e) { return null; } })()`),
    software: await evaluate(cdp, `(() => { try { return (${softwareSnapshot.toString()})(); } catch (e) { return null; } })()`),
    submit: await evaluate(cdp, `(() => { try { return (${submitSnapshot.toString()})(); } catch (e) { return null; } })()`),
    about: await evaluate(cdp, `(() => { try { return (${aboutSnapshot.toString()})(); } catch (e) { return null; } })()`),
    deco: await evaluate(cdp, `(() => { try { return (${decoSnapshot.toString()})(); } catch (e) { return null; } })()`),
  };
}

/* ---------------- 交互：首页搜索（长中文、清除、类型、Tab、Enter） ---------------- */
async function homeTypeValue(cdp) {
  return evaluate(cdp, "document.getElementById('home-type').value");
}

async function tapButton(cdp, selector, mode) {
  const box = await evaluate(
    cdp,
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`
  );
  if (mode === 'touch') {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x, y: box.y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  }
  await sleep(1200);
  return evaluate(
    cdp,
    `(() => ({
      count: (document.getElementById('results-count') || {}).textContent || '',
      cards: document.querySelectorAll('#latest-list .res').length,
      search: window.location.search,
      badges: [...new Set([...document.querySelectorAll('#latest-list .res .badge')].map((b) => b.textContent.trim()))]
    }))()`
  );
}

/* ---------------- 交互：首页搜索（390：长中文、Tab、清除、Enter、触屏） ---------------- */
async function interactHomeSearch(cdp, base, vpName) {
  const out = { viewport: vpName };
  await setViewport(cdp, { width: 390, height: 844, mobile: true });
  await navigate(cdp, base + '/');
  await settle(cdp, "document.querySelectorAll('#latest-list .res').length > 0");
  const phrase = '剪视频和做流程图传文件的工具';
  await evaluate(cdp, "document.getElementById('home-q').focus(); true");
  await cdp.send('Input.insertText', { text: phrase });
  await sleep(150);
  out.typed = await evaluate(
    cdp,
    `(() => { const i = document.getElementById('home-q'); return { value: i.value, len: i.value.length, editable: i.clientWidth, inputWidth: Math.round(i.getBoundingClientRect().width), podaWidth: Math.round(i.closest('.sy-search-poda').getBoundingClientRect().width) }; })()`
  );
  out.typedExpected = phrase;
  await screenshot(cdp, 'interaction-search-390-typed.png', false);

  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await sleep(150);
  out.afterTab = await evaluate(cdp, "document.activeElement ? (document.activeElement.id || document.activeElement.className) : null");

  // 清除：Ctrl+A + Backspace
  await evaluate(cdp, "document.getElementById('home-q').focus(); true");
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
  await sleep(300);
  out.afterClear = await evaluate(cdp, "({ value: document.getElementById('home-q').value, cards: document.querySelectorAll('#latest-list .res').length })");

  // 换成短词后用 Enter 提交，确保结果非空
  await evaluate(
    cdp,
    `(() => {
      const input = document.getElementById('home-q');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '视频');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
      return input.value;
    })()`
  );
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'char', key: 'Enter', text: '\r', unmodifiedText: '\r', windowsVirtualKeyCode: 13 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await sleep(1200);
  out.afterEnter = await evaluate(
    cdp,
    `(() => ({ value: document.getElementById('home-q').value, count: (document.getElementById('results-count') || {}).textContent || '', cards: document.querySelectorAll('#latest-list .res').length, search: window.location.search }))()`
  );
  await screenshot(cdp, 'interaction-search-390-enter.png', false);

  // 触屏：点搜索按钮再提交一次，验证触屏路径
  out.afterTouch = await tapButton(cdp, 'button.sy-search-submit', 'touch');
  return out;
}

/* ---------------- 交互：320 窄屏（长中文、清除、类型切换、鼠标提交） ---------------- */
async function interactSearchNarrow(cdp, base) {
  const out = {};
  await setViewport(cdp, { width: 320, height: 844, mobile: true });
  await navigate(cdp, base + '/');
  await settle(cdp, "document.querySelectorAll('#latest-list .res').length > 0");
  const phrase = '剪视频和做流程图传文件的工具';
  await evaluate(cdp, "document.getElementById('home-q').focus(); true");
  await cdp.send('Input.insertText', { text: phrase });
  await sleep(200);
  out.typed = await evaluate(
    cdp,
    `(() => { const i = document.getElementById('home-q'); return { value: i.value, len: i.value.length, editable: i.clientWidth }; })()`
  );
  await screenshot(cdp, 'interaction-search-320-typed.png', false);

  await evaluate(cdp, "document.getElementById('home-q').focus(); true");
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
  await sleep(250);
  out.afterClear = await evaluate(cdp, "document.getElementById('home-q').value");

  await evaluate(
    cdp,
    `(() => {
      const sel = document.getElementById('home-type');
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(sel, 'software');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return sel.value;
    })()`
  );
  out.typeValue = await homeTypeValue(cdp);
  out.afterSubmit = await tapButton(cdp, 'button.sy-search-submit', 'mouse');
  await screenshot(cdp, 'interaction-search-320-submit.png', false);
  return out;
}

/* ---------------- 交互：列表筛选与卡片语义 ---------------- */
async function interactList(cdp, base) {
  const out = {};
  await setViewport(cdp, { width: 390, height: 844, mobile: true });
  await navigate(cdp, base + '/software');
  await settle(cdp, "document.querySelectorAll('#results .res').length > 0");
  await evaluate(cdp, "document.getElementById('q').focus(); true");
  await cdp.send('Input.insertText', { text: '绘' });
  await evaluate(cdp, "document.getElementById('filter-form').requestSubmit(); true");
  await sleep(900);
  out.filtered = await evaluate(
    cdp,
    `(() => ({ status: (document.getElementById('list-status') || {}).textContent || '', count: document.querySelectorAll('#results .res').length, url: location.search }))()`
  );
  await screenshot(cdp, 'interaction-list-390-filter.png', false);

  await setViewport(cdp, { width: 1440, height: 1000, mobile: false });
  await navigate(cdp, base + '/');
  await settle(cdp, "document.querySelectorAll('#latest-list .res').length > 0");
  out.card = { href: await evaluate(cdp, "document.querySelector('#latest-list .res-link').getAttribute('href')") };
  await evaluate(cdp, 'document.activeElement && document.activeElement.blur(); true');
  for (let i = 0; i < 40; i += 1) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    const hit = await evaluate(
      cdp,
      `(() => { const a = document.activeElement; return a && a.classList.contains('res-link') ? { focusVisible: a.matches(':focus-visible'), outline: getComputedStyle(a).outlineWidth } : null; })()`
    );
    if (hit) { out.card = { ...out.card, ...hit }; break; }
  await evaluate(cdp, "(function(){ const a = document.activeElement; if (a && a.scrollIntoView) a.scrollIntoView({ block: 'center' }); return true; })()");
  await new Promise((r) => setTimeout(r, 250));
  }
  await screenshot(cdp, 'interaction-card-1440-focus.png', false);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await sleep(1000);
  out.afterEnter = await evaluate(cdp, "({ path: location.pathname, title: (document.querySelector('h1') || {}).textContent || '' })");
  return out;
}


/* ---------------- 对比度测量（返工 A） ---------------- */
const CONTRAST_PROBE = "function b2ContrastProbe(selectors) {\n  const parse = (c) => {\n    const m = String(c).match(/rgba?\\(([^)]+)\\)/);\n    if (!m) return null;\n    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);\n    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };\n  };\n  const lum = (c) => {\n    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };\n    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);\n  };\n  const blend = (top, bottom) => ({\n    r: top.r * top.a + bottom.r * (1 - top.a),\n    g: top.g * top.a + bottom.g * (1 - top.a),\n    b: top.b * top.a + bottom.b * (1 - top.a),\n    a: 1,\n  });\n  const bgOf = (el) => {\n    const stack = [];\n    let n = el;\n    while (n) {\n      const b = parse(getComputedStyle(n).backgroundColor);\n      if (b && b.a > 0) { stack.push(b); if (b.a >= 1) break; }\n      n = n.parentElement;\n    }\n    let base = { r: 255, g: 255, b: 255, a: 1 };\n    for (let i = stack.length - 1; i >= 0; i -= 1) base = blend(stack[i], base);\n    return base;\n  };\n  const ratio = (fg, bg) => {\n    const a = lum(fg), b = lum(bg);\n    const hi = Math.max(a, b), lo = Math.min(a, b);\n    return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;\n  };\n  const inspect = (sel) => {\n    const el = document.querySelector(sel);\n    if (!el) return null;\n    const st = getComputedStyle(el);\n    const bg = bgOf(el);\n    const fg = parse(st.color);\n    return {\n      sel,\n      text: el.textContent.replace(/\\s+/g, ' ').trim().slice(0, 50),\n      color: st.color,\n      bg: 'rgb(' + Math.round(bg.r) + ',' + Math.round(bg.g) + ',' + Math.round(bg.b) + ')',\n      ratio: ratio(blend({ ...fg, a: fg.a }, bg), bg),\n      fontSize: parseFloat(st.fontSize),\n      hover: el.matches(':hover'),\n      focusVisible: el.matches(':focus-visible'),\n      outline: st.outlineStyle + ' ' + st.outlineWidth + ' ' + st.outlineColor,\n      outlineRatio: ratio(parse(st.outlineColor) || { r: 0, g: 0, b: 0, a: 1 }, bg),\n      detailsOpen: !!(el.closest('details') && el.closest('details').open),\n      clipped: el.scrollHeight > el.clientHeight + 1,\n    };\n  };\n  return selectors.map(inspect).filter(Boolean);\n}";
const SUMMARY_SELECTOR = '#latest-list .res .summary-lead, #results .res .summary-lead';
const BADGE_SELECTOR = '#latest-list .res .badge.platform, #results .res .badge.platform';

async function contrastProbe(cdp) {
  const selectors = ['.page-count', '.platform-stats summary', '.platform-stats p', SUMMARY_SELECTOR, BADGE_SELECTOR];
  return (await evaluate(cdp, '(' + CONTRAST_PROBE + ')(' + JSON.stringify(selectors) + ')')) || [];
}

async function interactSoftwareDetails(cdp, base, vpName) {
  await setViewport(cdp, { name: vpName, width: Number(vpName), height: 844, mobile: true, touch: true });
  await navigate(cdp, base + '/software');
  await settle(cdp, "!!document.querySelector('.platform-stats')");
  await evaluate(cdp, "document.querySelector('.platform-stats').scrollIntoView({ block: 'center' }); true");
  await sleep(250);
  const box = await evaluate(
    cdp,
    "(() => { const r = document.querySelector('.platform-stats summary').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()"
  );
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(450);
  const opened = await evaluate(
    cdp,
    "(() => { const d = document.querySelector('.platform-stats'); const el = d.querySelector('p'); return { open: d.open, text: el ? el.textContent.trim() : '', height: el ? Math.round(el.getBoundingClientRect().height) : 0 }; })()"
  );
  const hover = await evaluate(cdp, "document.querySelector('.platform-stats summary').matches(':hover')");
  const pairs = await contrastProbe(cdp);
  const shots = [
    await screenshot(cdp, 'software-' + vpName + '-details-open.png', false),
    await screenshot(cdp, 'software-' + vpName + '-details-open-full.png', true),
  ];
  await evaluate(cdp, "document.activeElement && document.activeElement.blur(); document.body.setAttribute('tabindex','-1'); document.body.focus(); true");
  let focus = null;
  for (let i = 0; i < 40; i += 1) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    const info = await evaluate(
      cdp,
      "(() => { const a = document.activeElement; if (!a) return null; const st = getComputedStyle(a); return { cls: String(a.className || ''), isSummary: a.matches('.platform-stats summary'), outlineStyle: st.outlineStyle, outlineWidth: st.outlineWidth, outlineColor: st.outlineColor }; })()"
    );
    if (!info) break;
    if (info.isSummary) { focus = info; break; }
  }
  let focusRatio = null;
  if (focus) {
    const probe = await evaluate(cdp, '(' + CONTRAST_PROBE + ')([".platform-stats summary"])');
    focusRatio = probe && probe[0] ? probe[0].outlineRatio : null;
  }
  return { vp: vpName, open: opened, hover, pairs, focus, focusRatio, shots };
}

/* ---------------- 主流程 ---------------- */
async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const data = prepareIsolatedData();
  const server = await startServer(data.base);
  const browser = await startBrowser();
  const results = { generatedAt: new Date().toISOString(), pages: {}, interactions: {}, screenshots: [] };
  try {
    const cdp = browser.cdp;
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

    for (const vp of VIEWPORTS) {
      await setViewport(cdp, vp);
      for (const page of PAGES) {
        await navigate(cdp, server.base + page.path);
        await settle(cdp, page.key === 'home' ? "document.querySelectorAll('#latest-list .res').length > 0" : 'true');
        const measured = await collect(cdp);
        results.pages[`${page.key}-${vp.name}`] = measured;
        results.screenshots.push(await screenshot(cdp, `${page.key}-${vp.name}-first.png`, false));
        if (['home', 'about', 'software', 'submit'].includes(page.key) && ['1440', '390'].includes(vp.name)) {
          results.screenshots.push(await screenshot(cdp, `${page.key}-${vp.name}-full.png`, true));
        }
        if (vp.name === '1440') {
          results.focus = results.focus || {};
          results.focus[page.key] = await keyboardFocusRing(cdp);
        }
      }
    }

    results.interactions.homeSearch = await interactHomeSearch(cdp, server.base, '390');
  results.interactions.homeSearch320 = await interactSearchNarrow(cdp, server.base);
    results.interactions.list = await interactList(cdp, server.base);
    results.interactions.softwareDetails390 = await interactSoftwareDetails(cdp, server.base, '390');
    results.interactions.softwareDetails320 = await interactSoftwareDetails(cdp, server.base, '320');
    for (const key of ['softwareDetails390', 'softwareDetails320']) {
      results.screenshots.push(...results.interactions[key].shots);
    }

    // ---- 断言 ----
    const names = Object.keys(results.pages);
    const pageKeys = PAGES.map((p) => p.key);

    // B2-R1 统一规格
    for (const key of pageKeys) {
      const a = results.pages[`${key}-1440`];
      assert(a.page.h1 && a.page.h1.size >= 28 && a.page.h1.size <= (key === 'home' ? 96 : 60), `[R1][${key}] 主标题字号在 ${key === 'home' ? '28–96' : '28–60'}px（实测 ${a.page.h1 && a.page.h1.size}）`);
      assert(a.page.h1 && a.page.h1.lineHeight / a.page.h1.size >= (key === 'home' ? 0.95 : 1.05), `[R1][${key}] 主标题行距比例达标（${(a.page.h1.lineHeight / a.page.h1.size).toFixed(2)}）`);
      const ring = results.focus && results.focus[key];
      assert(ring && ring.visible && ring.style !== 'none', `[R1][${key}] Tab 焦点态有可见轮廓（${ring && ring.cls}: ${ring && ring.width} ${ring && ring.style}）`);
    }
    for (const vp of ['1440', '390']) {
      const list = results.pages[`software-${vp}`].listFilter;
      assert(list && list.inputH === list.selectH, `[R1][${vp}] 列表筛选输入/下拉等高（${list && list.inputH}/${list && list.selectH}）`);
      assert(list && list.inputRadius === list.selectRadius, `[R1][${vp}] 列表筛选输入/下拉同圆角（${list && list.inputRadius}）`);
      assert(list && list.buttonH >= 40, `[R1][${vp}] 筛选主按钮高度 ≥40（${list && list.buttonH}）`);
    }

    // B2-R2 搜索与筛选
    for (const vp of ['390', '320']) {
      const s = results.pages[`home-${vp}`].homeSearch;
      assert(s && s.editable >= 128, `[R2][${vp}] 首页搜索可编辑宽度 ≥128px（实测 ${s && s.editable}）`);
      assert(s && s.typeOptions.length === 3, `[R2][${vp}] 类型选择三项完整（${s && s.typeOptions.join('/')}）`);
      assert(s && s.typeChip && !s.typeChip.truncated, `[R2][${vp}] 类型选择文案未被截断（${s && s.typeChip && s.typeChip.text}）`);
      assert(s && s.submitHeight >= 40 && s.submitHeight <= 48, `[R2][${vp}] 搜索按钮高度 40–48（${s && s.submitHeight}）`);
      const lf = results.pages[`software-${vp}`].listFilter;
      assert(lf && lf.platformOptions === 5, `[R2][${vp}] 列表平台筛选项 5 个（${lf && lf.platformOptions}）`);
      for (const key of pageKeys) {
        const p = results.pages[`${key}-${vp}`].page;
        assert(p.docWidth <= p.viewport + 1, `[R2][${vp}][${key}] 无横向溢出（doc ${p.docWidth} / vp ${p.viewport}）`);
      }
    }
    const hs = results.interactions.homeSearch;
    assert(hs.typed.value === hs.typedExpected && hs.typed.len >= 12, `[R2] 长中文可完整输入（${hs.typed.len} 字）`);
    assert(hs.typed.editable >= 128, `[R2] 输入长中文时编辑宽度仍 ≥128px（${hs.typed.editable}）`);
    assert(hs.typed.inputWidth === hs.typed.podaWidth, `[R2] 输入长文本不撑宽搜索条（input ${hs.typed.inputWidth} / poda ${hs.typed.podaWidth}）`);
    assert(hs.afterTab === 'home-type' || /select-trigger/.test(hs.afterTab || ''), `[R2] Tab 从输入框到类型选择（实际 ${hs.afterTab}）`);
    assert(/共|找到/.test(hs.afterEnter.count), `[R2] Enter 提交后结果计数可见（${hs.afterEnter.count}）`);
    assert(hs.afterClear.value === '' , '[R2] Ctrl+A/Delete 可清除关键词');
    assert(hs.afterTouch && hs.afterTouch.cards >= 1, `[R2] 触屏点搜索按钮可提交（${hs.afterTouch && hs.afterTouch.count}`);
    const hs320 = results.interactions.homeSearch320;
    assert(hs320.typed.value === hs.typedExpected && hs320.typed.len >= 12, `[R2][320] 长中文可完整输入（${hs320.typed.len} 字）`);
    assert(hs320.typed.editable >= 128, `[R2][320] 编辑宽度仍 ≥128px（${hs320.typed.editable}）`);
    assert(hs320.afterClear === '', '[R2][320] 可控清除关键词');
    assert(hs320.typeValue === 'software', `[R2][320] 类型可切换到软件（${hs320.typeValue}）`);
    assert(hs320.afterSubmit.cards >= 1 && /software/.test(hs320.afterSubmit.search), `[R2][320] 鼠标点搜索按钮提交成功（${hs320.afterSubmit.search}）`);
    assert(hs320.afterSubmit.badges.includes('软件') && !hs320.afterSubmit.badges.includes('网站'), `[R2][320] 切换类型后结果均为软件（${hs320.afterSubmit.badges.join('/')}）`);

    // B2-R3 卡片信息
    for (const vp of ['1440', '390', '320']) {
      const cards = results.pages[`home-${vp}`].page.cards;
      assert(cards.length > 0, `[R3][${vp}] 首页列表有卡片`);
      for (const card of cards) {
        assert(card.nestedLinks === 0, `[R3][${vp}] 卡内无嵌套链接（id ${card.id}）`);
        assert(card.price.trim().length > 0, `[R3][${vp}] 卡片展示费用（id ${card.id}）`);
        assert(card.categoryCount === 1, `[R3][${vp}] 分类只出现一次（id ${card.id} 实测 ${card.categoryCount}）`);
        assert(card.leadText.length > 0 && card.leadComplete, `[R3][${vp}] 卡片展示完整首句用途（id ${card.id}：${card.leadText.slice(0, 24)}）`);
        assert(card.leadClipped === false, `[R3][${vp}] 首句未被裁切（id ${card.id}）`);
        assert(card.leadComplete, `[R3][${vp}] 首句以陈述句收束、非仅提问（id ${card.id}）`);
        assert(card.hasRec === false, `[R3][${vp}] 卡片不再重复推荐块（id ${card.id}）`);
        assert(card.platformInside !== false, `[R3][${vp}] 平台名不撑出卡片（id ${card.id} inside ${card.platformInside}）`);
      }
      const multi = cards.find((c) => c.platform && c.platform.includes('/'));
      assert(multi, `[R3][${vp}] 跨平台卡直接列出平台名（${multi && multi.platform}）`);
      const withComments = cards.find((c) => c.comments && /留言/.test(c.comments));
      assert(withComments && /留言 · [1-9]/.test(withComments.comments), `[R3][${vp}] 非零留言可见且可点（${withComments && withComments.comments}）`);
      const zero = cards.filter((c) => !c.comments);
      assert(zero.length === cards.length - (withComments ? 1 : 0), `[R3][${vp}] 0 条留言不渲染按钮位`);
    }

    // 返工 A：深色舞台统计文字 / 悬停 / 焦点的真实对比度
    for (const key of ['softwareDetails390', 'softwareDetails320']) {
      const d = results.interactions[key];
      const vp = d.vp;
      assert(d.open.open && d.open.height > 0, `[R1][${vp}] 分平台明细可展开且文字可见（h ${d.open.height}）`);
      const bySel = (sel) => d.pairs.find((pair) => pair.sel === sel);
      const sum = bySel('.platform-stats summary');
      const body = bySel('.platform-stats p');
      assert(sum && sum.ratio >= 4.5, `[R1][${vp}] 明细 summary 对比度 ≥4.5:1（${sum && sum.ratio}:1，${sum && sum.color} on ${sum && sum.bg}）`);
      assert(body && body.ratio >= 4.5, `[R1][${vp}] 展开文字对比度 ≥4.5:1（${body && body.ratio}:1，${body && body.color} on ${body && body.bg}）`);
      assert(d.hover === true, `[R1][${vp}] 鼠标悬停 summary 生效`);
      assert(d.focus && d.focus.outlineStyle !== 'none' && parseFloat(d.focus.outlineWidth) >= 2, `[R1][${vp}] summary 焦点态有可见描边（${d.focus && d.focus.outlineWidth} ${d.focus && d.focus.outlineStyle}）`);
      assert(d.focusRatio >= 3, `[R1][${vp}] 焦点描边对比度 ≥3:1（${d.focusRatio}）`);
      const badge = bySel(BADGE_SELECTOR);
      if (badge) assert(badge.ratio >= 4.5, `[R1][${vp}] 平台标签对比度 ≥4.5:1（${badge.ratio}）`);
      const lead = bySel(SUMMARY_SELECTOR);
      if (lead) assert(lead.ratio >= 4.5, `[R1][${vp}] 卡片首句对比度 ≥4.5:1（${lead.ratio}）`);
    }

    // B2-R4 文案
    for (const key of pageKeys) {
      const p = results.pages[`${key}-1440`].page;
      assert(!/^[A-Za-z&\s]+$/.test(p.eyebrow), `[R4][${key}] 眉题不再是英文装饰（${p.eyebrow}）`);
    }
    assert(/？/.test(results.pages['home-1440'].page.h1.text), '[R4] 首页保留疑问句标题');
    assert(results.pages['home-1440'].homeSearch.quickMain === 3, `[R4] 快捷主入口 3 个（${results.pages['home-1440'].homeSearch.quickMain}）`);
    const qp = results.pages['home-1440'].homeSearch.quickPlatforms;
    assert(qp.length === 5 && qp.join(',').includes('platform=ios'), `[R4] 五个平台入口全在（${qp.length}）`);
    const sw = results.pages['software-1440'].software;
    assert(sw && sw.detailsOpen === false && /Windows \d+/.test(sw.detailsText), `[R4] 分平台明细折叠且包含明细（open=${sw && sw.detailsOpen}）`);

    // 保留的用户指定视觉与功能
    const deco = results.pages['home-1440'].deco;
    assert(deco && deco.starsReady && deco.starLayers >= 3, `[R5] 星空三层保留（ready=${deco && deco.starsReady}, layers=${deco && deco.starLayers}）`);
    assert(deco && deco.cubesMounted && !deco.cubesFailed, `[R5] 立方体网格仍挂载（mounted=${deco && deco.cubesMounted}, failed=${deco && deco.cubesFailed}）`);
    assert(deco && /拾用/.test(deco.logoText), `[R5] Logo 文字未改（${deco && deco.logoText}）`);
    assert(deco && deco.shareSlot, '[R5] 分享挂载点保留');
    assert(/Uiverse/.test(INDEX_HTML) && /Lakshay-art/.test(INDEX_HTML), '[R5] 搜索组件 Uiverse 作者署名保留');

    // B2-R5 交互
    assert(results.interactions.list.filtered.count >= 1 || /共|找到/.test(results.interactions.list.filtered.status), '[R5] 列表关键词筛选返回结果');
    assert(results.interactions.list.card.focusVisible, '[R5] 卡片链接键盘焦点可见');
    assert(/^\/resources\//.test(results.interactions.list.afterEnter.path), `[R5] Enter 打开卡片详情（${results.interactions.list.afterEnter.path}）`);

    results.assertions = B2_ASSERTIONS;
    results.summary = {
      total: B2_ASSERTIONS.length,
      passed: B2_ASSERTIONS.filter((a) => a.ok).length,
      failed: B2_ASSERTIONS.filter((a) => !a.ok).map((a) => a.message),
    };
    fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(results, null, 2));
    log(`[b2] 断言 ${results.summary.passed}/${results.summary.total} 通过`);
    if (results.summary.failed.length) {
      for (const f of results.summary.failed) log('  FAILED:', f);
      process.exitCode = 1;
    }
    log(`[b2] 证据目录：${OUT}`);
  } finally {
    try { browser.child.kill(); } catch (err) { /* ignore */ }
    await sleep(400);
    try { fs.rmSync(browser.profile, { recursive: true, force: true }); } catch (err) { /* ignore */ }
    try { server.child.kill(); } catch (err) { /* ignore */ }
    await sleep(300);
    fs.rmSync(data.base, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
