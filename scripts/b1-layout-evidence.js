'use strict';

/**
 * B1 布局证据采集器（R1–R5）
 *
 * 做法：
 *  1. 把 data/shiyong.db（含 -wal/-shm）复制到系统临时目录，作为隔离 DATA_DIR；
 *  2. 只在副本里把 6 条资源置为 featured=1（含 Epic、VoiceStudio 与长摘要条目），
 *     真实数据库一个字节都不改；
 *  3. 用空闲端口启动 `node server/index.js`，跑完自动关闭；
 *  4. 用本机 Chrome/Edge 的 DevTools 协议在 1440/768/390/320 四个断点测量并截图，
 *     等精选卡渲染完成、字体就绪后才截，不用首帧占位判断；
 *  5. 产物写 evidence/layout-polish-batches/b1/，进程退出码非 0 表示有断言未过。
 *
 * 用法：node scripts/b1-layout-evidence.js
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'evidence', 'layout-polish-batches', 'b1');
const FEATURED_IDS = [41, 44, 33, 35, 36, 32]; // Epic、VoiceStudio、Termux、Anaconda、Chatbox、Pydroid 3
const VIEWPORTS = [
  { name: '1440', width: 1440, height: 1000, mobile: false },
  { name: '768', width: 768, height: 1024, mobile: false },
  { name: '390', width: 390, height: 844, mobile: true },
  { name: '320', width: 320, height: 844, mobile: true },
];

function log(...args) {
  console.log('[b1]', ...args);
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
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'b1-data-'));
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
  db.close();
  return { base, seeded };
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

/* ---------------- 页面内测量 ---------------- */

function homeMetrics() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // 被祖先 overflow 裁剪的装饰层（例如 hero 里的立方体画布有意出血）不算横向溢出。
  const clippedByAncestor = (el) => {
    let node = el.parentElement;
    while (node && node !== document.documentElement) {
      const cs = getComputedStyle(node);
      if (/(hidden|clip|auto|scroll)/.test(cs.overflowX)) return true;
      node = node.parentElement;
    }
    return false;
  };
  const rectOf = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      top: +r.top.toFixed(1),
      bottom: +r.bottom.toFixed(1),
      left: +r.left.toFixed(1),
      right: +r.right.toFixed(1),
      width: +r.width.toFixed(1),
      height: +r.height.toFixed(1),
    };
  };
  const featured = document.getElementById('featured');
  const grid = document.getElementById('featured-grid');
  const cards = grid ? [...grid.querySelectorAll('.sy-neon-card')] : [];
  const cardInfo = cards.map((card) => {
    const titleEl = card.querySelector('.sy-neon-card-title');
    const sumEl = card.querySelector('.sy-neon-card-summary');
    const metaEl = card.querySelector('.sy-neon-card-meta');
    const comEl = card.querySelector('.sy-neon-card-comments');
    const sumStyle = sumEl ? getComputedStyle(sumEl) : null;
    const lineHeight = sumStyle ? parseFloat(sumStyle.lineHeight) : 0;
    const sumRect = rectOf(sumEl);
    return {
      title: titleEl ? titleEl.textContent.trim() : '',
      height: +card.getBoundingClientRect().height.toFixed(1),
      width: +card.getBoundingClientRect().width.toFixed(1),
      summaryChars: sumEl ? sumEl.textContent.trim().length : 0,
      summaryLines: sumRect && lineHeight ? Math.round(sumRect.height / lineHeight) : 0,
      summaryOverflowClipped: sumEl ? sumEl.scrollHeight > sumEl.clientHeight + 1 : null,
      gapSummaryToMeta: sumRect && metaEl ? +(metaEl.getBoundingClientRect().top - sumRect.bottom).toFixed(1) : null,
      gapMetaToComments:
        metaEl && comEl ? +(comEl.getBoundingClientRect().top - metaEl.getBoundingClientRect().bottom).toFixed(1) : null,
      metaText: metaEl ? metaEl.textContent.trim() : '',
      commentsText: comEl ? comEl.textContent.trim() : '',
      top: +card.getBoundingClientRect().top.toFixed(1),
      bottom: +card.getBoundingClientRect().bottom.toFixed(1),
    };
  });

  const firstCard =
    document.querySelector('#featured:not([hidden]) .sy-neon-card') || document.querySelector('#latest-list .res');
  const firstTitle = firstCard ? firstCard.querySelector('.sy-neon-card-title, .res-title') : null;
  const firstSummary = firstCard ? firstCard.querySelector('.sy-neon-card-summary, .summary') : null;
  const titleRect = rectOf(firstTitle);
  const summaryRect = rectOf(firstSummary);
  const summaryLine = firstSummary ? parseFloat(getComputedStyle(firstSummary).lineHeight) : 0;
  const shareBtn = document.querySelector('.home-share-slot .sy-share-btn');
  const searchBtn = document.querySelector('.sy-search-submit');
  const starsBox = document.getElementById('home-stars');
  const starLayers = ['near', 'middle', 'far'].map((layer) => {
    const el = document.querySelector('.sy-home-stars__' + layer);
    const cs = el ? getComputedStyle(el) : null;
    return { layer, opacity: cs ? cs.opacity : null, rect: rectOf(el), hasShadow: cs ? cs.boxShadow !== 'none' : null };
  });
  const cubes = document.querySelector('[data-cubes-grid]');
  const overflowers = [...document.querySelectorAll('body *')]
    .filter((el) => {
      const cs = getComputedStyle(el);
      if (cs.position === 'fixed' || cs.visibility === 'hidden' || cs.display === 'none') return false;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return false;
      if (!(r.right > vw + 1 || r.left < -1)) return false;
      return !clippedByAncestor(el);
    })
    .slice(0, 8)
    .map((el) => ({
      tag: el.tagName.toLowerCase(),
      cls: String(el.className || '').slice(0, 60),
      right: +el.getBoundingClientRect().right.toFixed(1),
    }));

  return {
    vw,
    vh,
    docScrollWidth: document.documentElement.scrollWidth,
    docHeight: document.documentElement.scrollHeight,
    featuredVisible: featured ? !featured.hidden : false,
    featuredCount: cards.length,
    cards: cardInfo,
    firstCard: {
      title: firstTitle ? firstTitle.textContent.trim() : '',
      titleRect,
      summaryRect,
      titleInFirstScreen: !!titleRect && titleRect.top >= 0 && titleRect.bottom <= vh,
      summaryLinesVisible: summaryRect && summaryLine ? Math.max(0, Math.floor((vh - summaryRect.top) / summaryLine)) : 0,
    },
    listCards: [...document.querySelectorAll('#latest-list .res')].map((el) => +el.getBoundingClientRect().height.toFixed(1)),
    featuredBeforeLatest: (() => {
      const latest = document.getElementById('latest');
      return !!(featured && latest && featured.compareDocumentPosition(latest) & Node.DOCUMENT_POSITION_FOLLOWING);
    })(),
    share: shareBtn ? { rect: rectOf(shareBtn), text: shareBtn.textContent.trim(), animationName: getComputedStyle(shareBtn).animationName } : null,
    searchBtn: searchBtn ? { rect: rectOf(searchBtn) } : null,
    shareVsSearchHeight:
      shareBtn && searchBtn ? +(shareBtn.getBoundingClientRect().height / searchBtn.getBoundingClientRect().height).toFixed(2) : null,
    searchPoda: document.querySelectorAll('.sy-search-poda .sy-search-darkBorderBg').length,
    stars: starsBox ? { ready: starsBox.dataset.ready || '', paused: starsBox.dataset.paused || '', layers: starLayers } : null,
    cubes: cubes ? { classes: cubes.className, children: cubes.children.length } : null,
    neonFrameGradient: cards[0] ? getComputedStyle(cards[0], '::before').backgroundImage.slice(0, 70) : null,
    logoPresent: !!document.querySelector('header .brand img'),
    overflowers,
  };
}

function softwareMetrics() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const pageCount = document.querySelector('.page-head--stage .page-count');
  const lede = document.querySelector('.page-head--stage .lede');
  const options = [...document.querySelectorAll('#platform option')]
    .filter((o) => o.value)
    .map((o) => o.value);
  const footLinks = [...document.querySelectorAll('.footer a[href*="/software?platform="]')]
    .map((a) => ({ href: a.getAttribute('href'), text: a.textContent.trim(), rect: a.getBoundingClientRect().width }))
    .filter((item) => item.rect > 0);
  const items = [...document.querySelectorAll('#results .res')];
  const overflowers = [...document.querySelectorAll('body *')]
    .filter((el) => {
      const cs = getComputedStyle(el);
      if (cs.position === 'fixed' || cs.visibility === 'hidden' || cs.display === 'none') return false;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return false;
      return r.right > vw + 1 || r.left < -1;
    })
    .slice(0, 8)
    .map((el) => ({ tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 60), right: +el.getBoundingClientRect().right.toFixed(1) }));
  return {
    vw,
    vh,
    pageCount: text(pageCount),
    lede: text(lede),
    platformOptions: options,
    footerPlatformLinks: footLinks.map((item) => item.text),
    resultCount: items.length,
    firstResultTitle: items[0] ? text(items[0].querySelector('.res-title')) : '',
    docScrollWidth: document.documentElement.scrollWidth,
    docHeight: document.documentElement.scrollHeight,
    overflowers,
  };
}

function submitMetrics() {
  const vh = window.innerHeight;
  const name = document.getElementById('sub-name');
  const r = name ? name.getBoundingClientRect() : null;
  const stage = document.querySelector('.sy-editorial-stage');
  const hint = document.querySelector('.submit-quick-hint');
  const rectOf = (selector) => {
    const el = document.querySelector(selector);
    if (!el) return null;
    const box = el.getBoundingClientRect();
    return { top: +box.top.toFixed(1), height: +box.height.toFixed(1) };
  };
  return {
    vh,
    h1: document.querySelector('.page-head--stage h1') ? document.querySelector('.page-head--stage h1').textContent.trim() : '',
    nameTop: r ? +r.top.toFixed(1) : null,
    nameBottom: r ? +r.bottom.toFixed(1) : null,
    nameInFirstScreen: !!r && r.top >= 0 && r.bottom <= vh,
    nameFocusable: (() => {
      if (!name || name.offsetParent === null) return false;
      name.focus();
      return document.activeElement === name;
    })(),
    cardDisplay: stage ? getComputedStyle(stage).display : null,
    hintDisplay: hint ? getComputedStyle(hint).display : null,
    hintText: hint ? hint.textContent.replace(/\s+/g, ' ').trim() : '',
    blocks: {
      head: rectOf('.page-head--stage'),
      stageCopy: rectOf('.stage-copy'),
      shell: rectOf('.submit-shell'),
      form: rectOf('#submit-form'),
      seg: rectOf('.seg'),
      legend: rectOf('.req-legend'),
    },
    h1FontSize: document.querySelector('.page-head--stage h1') ? getComputedStyle(document.querySelector('.page-head--stage h1')).fontSize : null,
    requiredMarks: document.querySelectorAll('.submit-form .req-star').length,
    docScrollWidth: document.documentElement.scrollWidth,
  };
}

/* ---------------- 交互检查 ---------------- */

/* 交互截图固定回到桌面视口，避免沿用上一轮的最后断点（320）导致截图与命名不符 */
async function useDesktopViewport(cdp) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: 1440,
    screenHeight: 1000,
  });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
}

async function checkHomeSearch(cdp, base) {
  await useDesktopViewport(cdp);
  await navigate(cdp, `${base}/`);
  await settle(cdp, "document.querySelectorAll('#featured-grid .sy-neon-card').length > 0");
  await evaluate(
    cdp,
    `(() => {
      const input = document.getElementById('home-q');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '视频');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.sy-search-submit').click();
      return true;
    })()`
  );
  await sleep(800);
  const result = await waitFor(
    cdp,
    `(() => {
      const count = document.getElementById('results-count');
      const items = [...document.querySelectorAll('#latest-list .res')];
      if (!count || !items.length) return null;
      return { countText: count.textContent.trim(), titles: items.slice(0, 3).map(el => (el.querySelector('.res-title') || {}).textContent || '') };
    })()`,
    8000,
    '首页搜索结果'
  );
  await screenshot(cdp, 'interaction-1440-home-search.png', false);
  return result;
}

async function checkPlatformFilter(cdp, base) {
  await useDesktopViewport(cdp);
  await navigate(cdp, `${base}/software?platform=macos`);
  const result = await waitFor(
    cdp,
    `(() => {
      const items = [...document.querySelectorAll('#results .res')];
      if (!items.length) return null;
      return {
        count: items.length,
        chips: [...document.querySelectorAll('.filter-chips .chip, .chips .chip')].map(el => el.textContent.trim()).slice(0, 4),
        titles: items.slice(0, 5).map(el => (el.querySelector('.res-title') || {}).textContent || ''),
        platformBadges: items.slice(0, 5).map(el => [...el.querySelectorAll('.badge.platform')].map(b => b.textContent.trim()).join('|'))
      };
    })()`,
    10000,
    'macOS 平台筛选结果'
  );
  await screenshot(cdp, 'interaction-1440-software-macos.png', false);
  return result;
}

async function checkDetail(cdp, base, id) {
  await useDesktopViewport(cdp);
  await navigate(cdp, `${base}/resources/${id}`);
  await settle(cdp, "!!document.querySelector('h1')");
  const result = await evaluate(
    cdp,
    `(() => {
      const h1 = document.querySelector('h1');
      const platformLinks = [...document.querySelectorAll('a[href*="platform="], .detail-platform a, [data-platform-link]')];
      return {
        title: h1 ? h1.textContent.replace(/\\s+/g, ' ').trim() : '',
        hasComments: !!document.getElementById('comments'),
        platformEntryCount: platformLinks.length,
        bodyText: document.body.innerText.length
      };
    })()`
  );
  await screenshot(cdp, `interaction-1440-detail-${id}.png`, false);
  return result;
}

async function checkMobileMenu(cdp, base) {
  await navigate(cdp, `${base}/`);
  await settle(cdp, "!!document.querySelector('.nav-toggle')");
  const result = await evaluate(
    cdp,
    `(() => {
      const toggle = document.querySelector('.nav-toggle');
      const menu = document.querySelector('.mobile-menu');
      toggle.click();
      const open = menu.classList.contains('is-open');
      const expanded = toggle.getAttribute('aria-expanded');
      const links = [...menu.querySelectorAll('a')].filter(a => a.getBoundingClientRect().width > 0).map(a => a.textContent.trim());
      return { open, expanded, linkCount: links.length, links: links.slice(0, 8) };
    })()`
  );
  await sleep(300);
  await screenshot(cdp, 'interaction-390-mobile-menu.png', false);
  return result;
}

async function checkSubmission(cdp, base, stamp) {
  await navigate(cdp, `${base}/submit`);
  await waitFor(cdp, "document.cookie.includes('submit_token')", 15000, '投稿凭证就绪');
  await evaluate(
    cdp,
    `(() => {
      const set = (id, value) => {
        const el = document.getElementById(id);
        if (!el) return;
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const website = document.querySelector('.submit-form input[name="type"][value="website"]');
      if (website && !website.checked) website.click();
      set('sub-name', 'B1 回归样本 ${stamp}');
      set('sub-summary', '这是 B1 回归自检提交的隔离样本，只写入临时数据目录，用于确认真实投稿链路仍然可用。');
      set('sub-description', 'B1 回归证据脚本在隔离实例里提交的样本，跑完即随临时目录删除。');
      set('sub-url', 'https://example.com/b1-evidence-${stamp}');
      set('sub-contact-name', 'B1 自检');
      set('sub-contact-email', 'b1-selfcheck@example.com');
      const consent = document.getElementById('sub-consent');
      if (consent && !consent.checked) consent.click();
      return true;
    })()`
  );
  await evaluate(cdp, "document.getElementById('submit-button').click()");
  const result = await waitFor(
    cdp,
    `(() => {
      const receipt = document.getElementById('submit-receipt');
      const status = document.getElementById('submit-status');
      const error = document.getElementById('submit-error');
      if (error && !error.hidden && error.textContent.trim()) return { ok: false, error: error.textContent.trim() };
      if (receipt && !receipt.hidden) {
        const code = document.getElementById('receipt-code');
        return { ok: true, code: code ? code.textContent.trim() : '', receiptVisible: true };
      }
      if (status && /失败|错误/.test(status.textContent)) return { ok: false, error: status.textContent.trim() };
      return null;
    })()`,
    20000,
    '投稿回执'
  );
  await sleep(200);
  await screenshot(cdp, 'interaction-390-submit-receipt.png', false);
  return result;
}

async function hoverFeatured(cdp, base) {
  // 回到桌面视口并关掉触摸模拟：触摸设备上 (hover: hover) 不成立，鼠标悬停事件也不会生效。
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: 1440,
    screenHeight: 1000,
  });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await navigate(cdp, `${base}/`);
  await settle(cdp, "document.querySelectorAll('#featured-grid .sy-neon-card').length > 0");
  // 1440 首屏看不到精选区，先把第一张卡滚到视口内再悬停，否则鼠标坐标落在视口外。
  await evaluate(
    cdp,
    `(() => { const card = document.querySelector('#featured-grid .sy-neon-card'); if (card) card.scrollIntoView({ block: 'center' }); return true; })()`
  );
  await sleep(500);
  const box = await evaluate(
    cdp,
    `(() => {
      const card = document.querySelector('#featured-grid .sy-neon-card');
      if (!card) return null;
      const before = getComputedStyle(card, '::before').transform;
      const r = card.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, before };
    })()`
  );
  if (!box) return null;
  // 浏览器以 --force-prefers-reduced-motion 启动，悬停位移会被 reduced-motion 规则关掉；
  // 这里临时切到 no-preference，确认鼠标悬停的动效代码本身仍然生效，读完再恢复。
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
  });
  await sleep(200);
  const reducedMotion = await evaluate(cdp, "matchMedia('(prefers-reduced-motion: reduce)').matches");
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y, buttons: 0 });
  await sleep(900);
  const after = await evaluate(
    cdp,
    `(() => {
      const card = document.querySelector('#featured-grid .sy-neon-card');
      const heading = document.querySelector('#featured .section-head');
      const cardBox = card.getBoundingClientRect();
      const headBox = heading ? heading.getBoundingClientRect() : null;
      return {
        cardTransform: getComputedStyle(card).transform,
        before: getComputedStyle(card, '::before').transform,
        isHovered: card.matches(':hover'),
        hoverMedia: matchMedia('(hover: hover)').matches,
        clipPath: getComputedStyle(card).clipPath,
        cardTop: +cardBox.top.toFixed(1),
        headingBottom: headBox ? +headBox.bottom.toFixed(1) : null,
        clearance: headBox ? +(cardBox.top - headBox.bottom).toFixed(1) : null,
      };
    })()`
  );
  await screenshot(cdp, 'interaction-1440-featured-hover.png', false);
  await cdp.send('Emulation.setEmulatedMedia', { features: [] });
  return { before: box.before, after, reducedMotion };
}

/* ---------------- 断言 ---------------- */

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertNoOverflow(metrics, label) {
  assert(
    metrics.docScrollWidth <= metrics.vw + 1,
    `${label}：文档横向溢出，scrollWidth=${metrics.docScrollWidth} > ${metrics.vw}`
  );
  assert(
    !metrics.overflowers || metrics.overflowers.length === 0,
    `${label}：存在越界元素 ${JSON.stringify(metrics.overflowers)}`
  );
}

/* 空表单提交必须就地给出可见错误提示（B1-R3：错误提示） */
async function probeSubmitError(cdp) {
  await evaluate(
    cdp,
    `(() => {
      const set = (id, value) => {
        const el = document.getElementById(id);
        if (!el) return;
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      set('sub-name', '');
      set('sub-summary', '');
      set('sub-url', '');
      const consent = document.getElementById('sub-consent');
      if (consent && consent.checked) consent.click();
      const button = document.getElementById('submit-button');
      if (button) button.click();
      return true;
    })()`
  );
  await sleep(700);
  // 程序化点击不会像真人那样先把按钮滚进视口，这里把错误提示滚进视口后再量可见性
  await evaluate(cdp, "(() => { const box = document.getElementById('submit-error'); if (box) box.scrollIntoView({ block: 'center' }); return true; })()");
  await sleep(300);
  return evaluate(
    cdp,
    `(() => {
      const box = document.getElementById('submit-error');
      if (!box) return { hidden: true, text: '', height: 0 };
      const rect = box.getBoundingClientRect();
      const vh = window.innerHeight;
      return {
        hidden: box.hidden,
        text: box.textContent.trim().slice(0, 80),
        height: +rect.height.toFixed(1),
        inViewport: rect.top >= 0 && rect.bottom <= vh && rect.height > 0,
      };
    })()`
  );
}

/* ---------------- 主流程 ---------------- */

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  for (const name of fs.readdirSync(OUT)) {
    if (name.endsWith('.png')) fs.unlinkSync(path.join(OUT, name));
  }

  const { base: dataDir, seeded } = prepareIsolatedData();
  const expected = expectedCounts(dataDir);
  log('隔离数据目录：', dataDir);
  log('精选样本：', JSON.stringify(seeded));
  log('期望统计：', JSON.stringify(expected));

  let server = null;
  let browser = null;
  const report = {
    generatedAt: new Date().toISOString(),
    isolatedDataDir: dataDir,
    seeded,
    expected,
    viewports: {},
    interactions: {},
    assertions: [],
    screenshots: [],
  };

  try {
    server = await startServer(dataDir);
    log('隔离实例：', server.base);
    browser = await startBrowser();
    const { cdp } = browser;

    for (const vp of VIEWPORTS) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: vp.mobile,
        screenWidth: vp.width,
        screenHeight: vp.height,
      });
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: vp.mobile, maxTouchPoints: vp.mobile ? 5 : 1 });

      const vpReport = {};

      // 首页：首屏 + 长内容整页
      await navigate(cdp, `${server.base}/`);
      // 等设置回填（站点描述被 /api/settings 覆盖成五平台文案）与精选卡渲染都完成再截图
      await settle(
        cdp,
        "document.querySelectorAll('#featured-grid .sy-neon-card').length > 0 && !!document.querySelector('[data-site-description]') && document.querySelector('[data-site-description]').textContent.indexOf('macOS') >= 0"
      );
      vpReport.home = await evaluate(cdp, `(${homeMetrics.toString()})()`);
      vpReport.home.descriptionText = await evaluate(cdp, "document.querySelector('[data-site-description]').textContent.trim()");
      report.screenshots.push(await screenshot(cdp, `home-${vp.name}-first-screen.png`, false));
      report.screenshots.push(await screenshot(cdp, `home-${vp.name}-full.png`, true));

      // 软件页：统计文案 + 长列表整页
      await navigate(cdp, `${server.base}/software`);
      await settle(cdp, "document.querySelectorAll('#results .res').length > 0");
      vpReport.software = await evaluate(cdp, `(${softwareMetrics.toString()})()`);
      report.screenshots.push(await screenshot(cdp, `software-${vp.name}-first-screen.png`, false));
      report.screenshots.push(await screenshot(cdp, `software-${vp.name}-full.png`, true));

      // 投稿页：名称输入框是否进首屏
      await navigate(cdp, `${server.base}/submit`);
      await settle(cdp, "!!document.getElementById('sub-name')");
      vpReport.submit = await evaluate(cdp, `(${submitMetrics.toString()})()`);
      report.screenshots.push(await screenshot(cdp, `submit-${vp.name}-first-screen.png`, false));
      report.screenshots.push(await screenshot(cdp, `submit-${vp.name}-full.png`, true));
      vpReport.submitError = await probeSubmitError(cdp);

      // 详情页长内容
      await navigate(cdp, `${server.base}/resources/44`);
      await settle(cdp, "!!document.querySelector('h1')");
      vpReport.detail = await evaluate(
        cdp,
        `(() => ({
          title: document.querySelector('h1') ? document.querySelector('h1').textContent.replace(/\\s+/g,' ').trim() : '',
          docHeight: document.documentElement.scrollHeight,
          docScrollWidth: document.documentElement.scrollWidth,
          vw: innerWidth
        }))()`
      );
      report.screenshots.push(await screenshot(cdp, `detail-${vp.name}-full.png`, true));

      report.viewports[vp.name] = vpReport;
      log(`断点 ${vp.name} 完成：精选 ${vpReport.home.featuredCount} 张，首页文档高 ${vpReport.home.docHeight}px`);
    }

    // 交互回归
    report.interactions.homeSearch = await checkHomeSearch(cdp, server.base);
    report.interactions.platformFilter = await checkPlatformFilter(cdp, server.base);
    report.interactions.detail = await checkDetail(cdp, server.base, 44);
    report.interactions.featuredHover = await hoverFeatured(cdp, server.base);

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
      screenWidth: 390,
      screenHeight: 844,
    });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    report.interactions.mobileMenu = await checkMobileMenu(cdp, server.base);
    report.interactions.submission = await checkSubmission(cdp, server.base, Date.now().toString(36));

    // ---- 断言 ----
    const check = (name, fn) => {
      try {
        fn();
        report.assertions.push({ name, ok: true });
        log(`PASS ${name}`);
      } catch (err) {
        report.assertions.push({ name, ok: false, message: err.message });
        log(`FAIL ${name}：${err.message}`);
      }
    };

    for (const vp of VIEWPORTS) {
      const vpReport = report.viewports[vp.name];
      const home = vpReport.home;
      check(`[${vp.name}] 无横向溢出`, () => assertNoOverflow(home, `首页 ${vp.name}`));
      check(`[${vp.name}] 软件页无横向溢出`, () => assertNoOverflow(vpReport.software, `软件页 ${vp.name}`));
      check(`[${vp.name}] 精选卡内容决定高度（无固定比例）`, () => {
        assert(home.featuredCount > 0, `精选区没有卡片`);
        const heights = new Set(home.cards.map((card) => Math.round(card.height)));
        assert(home.cards.length > 1, '精选卡少于 2 张');
        assert(heights.size > 1, `所有精选卡高度完全相同（${[...heights]}），仍被固定比例约束`);
      });
      check(`[${vp.name}] 精选卡摘要不被裁切`, () => {
        const clipped = home.cards.filter((card) => card.summaryOverflowClipped);
        assert(clipped.length === 0, `这些卡片摘要被裁切：${clipped.map((card) => card.title).join('、')}`);
      });
      check(`[${vp.name}] 精选卡内无 >48px 无内容竖空`, () => {
        const bad = home.cards.filter(
          (card) =>
            (card.gapSummaryToMeta !== null && card.gapSummaryToMeta > 48) ||
            (card.gapMetaToComments !== null && card.gapMetaToComments > 48)
        );
        assert(bad.length === 0, `这些卡片内部有竖空：${bad.map((card) => `${card.title}(${card.gapSummaryToMeta}/${card.gapMetaToComments})`).join('、')}`);
      });
      check(`[${vp.name}] 精选卡含 Epic / VoiceStudio / 长名称`, () => {
        const titles = home.cards.map((card) => card.title).join('|');
        assert(/Epic/.test(titles), '精选区没有 Epic 条目');
        assert(/VoiceStudio/.test(titles), '精选区没有 VoiceStudio 条目');
        assert(home.cards.some((card) => card.title.length >= 8), '精选区没有长名称条目');
      });
      check(`[${vp.name}] 精选区排在最新列表之前`, () => {
        assert(home.featuredBeforeLatest, '精选区没有排在最新列表之前，手机首屏无法先露出资源');
      });
      if (vp.name === '1440') {
        check('[1440] 普通列表卡高度保持 220–320px', () => {
          assert(home.listCards.length > 0, '最新列表没有卡片');
          assert(
            home.listCards.every((height) => height >= 220 && height <= 320),
            `列表卡高度越界：${home.listCards.join('、')}`
          );
        });
      }
      check(`[${vp.name}] 软件页统计与五平台一致`, () => {
        const sw = vpReport.software;
        assert(
          sw.pageCount.includes(`${expected.software} 个软件条目`),
          `统计文案不匹配：${sw.pageCount}（期望 ${expected.software} 个软件条目）`
        );
        assert(
          sw.pageCount.includes(`覆盖 ${expected.platformCoverage} 个平台`),
          `平台覆盖数不匹配：${sw.pageCount}`
        );
        assert(
          sw.pageCount.includes(`${expected.platformLinkCount} 个平台入口`),
          `平台入口数不匹配：${sw.pageCount}`
        );
        assert(sw.platformOptions.length === 5, `平台筛选项 ${sw.platformOptions.length} 个，应为 5 个`);
        assert(sw.footerPlatformLinks.length === 5, `页脚平台入口 ${sw.footerPlatformLinks.length} 个，应为 5 个`);
      });
    }

    for (const name of ['390', '320']) {
      const home = report.viewports[name].home;
      check(`[${name}] 首屏不滚动即可见第一张资源卡名称`, () => {
        assert(home.firstCard.title.length > 0, '首屏没有资源卡标题');
        assert(home.firstCard.titleInFirstScreen, `第一张卡标题不在首屏内（top=${home.firstCard.titleRect && home.firstCard.titleRect.top}）`);
      });
      check(`[${name}] 首屏可见第一张资源卡至少一行用途`, () => {
        assert(home.firstCard.summaryLinesVisible >= 1, `首屏摘要可见 ${home.firstCard.summaryLinesVisible} 行`);
      });
      check(`[${name}] 手机端分享按钮不与搜索抢主次`, () => {
        assert(home.shareVsSearchHeight !== null && home.shareVsSearchHeight <= 0.9, `分享按钮/搜索按钮高度比 ${home.shareVsSearchHeight}`);
      });
      check(`[${name}] 投稿页名称输入框在首屏且可操作`, () => {
        const submit = report.viewports[name].submit;
        assert(submit.nameFocusable, '名称输入框不可见或不可聚焦');
        assert(submit.nameInFirstScreen, `名称输入框不在首屏（top=${submit.nameTop}）`);
        assert(submit.cardDisplay === 'none', `190×254 邀请卡仍然显示（display=${submit.cardDisplay}）`);
        assert(submit.hintDisplay !== 'none', '手机端没有显示紧凑投稿提示');
      });
    }

    for (const vp of VIEWPORTS) {
      check(`[${vp.name}] 空表单提交给出可见错误提示`, () => {
        const probe = report.viewports[vp.name].submitError;
        assert(probe && probe.hidden === false && probe.text.length > 0, `错误提示未出现：${JSON.stringify(probe)}`);
      assert(probe.height > 0 && probe.inViewport, `错误提示不在视口内或高度为 0：${JSON.stringify(probe)}`);
      });
    }

    check('站点描述已回填为五平台文案', () => {
      const text = report.viewports['1440'].home.descriptionText || '';
      for (const label of ['Windows', 'Android', 'macOS', 'Linux', 'iOS']) {
        assert(text.includes(label), `站点描述缺少 ${label}：${text}`);
      }
    });

    check('[1440] 桌面保留星空与立方网格', () => {
      const home = report.viewports['1440'].home;
      assert(home.stars && home.stars.ready === 'true', '星空层未初始化');
      assert(home.stars.layers.every((layer) => layer.opacity && Number(layer.opacity) > 0), '星空层不可见');
      assert(home.cubes && home.cubes.children > 0, '立方网格没有生成节点');
      assert(!/is-failed/.test(home.cubes.classes), `立方网格 WebGL 初始化失败：${home.cubes.classes}`);
    });

    check('搜索组件与 Uiverse 署名保留', () => {
      const home = report.viewports['1440'].home;
      assert(home.searchPoda === 3, `搜索组件边框层数量 ${home.searchPoda}，应为 3`);
      assert(/linear-gradient/.test(home.neonFrameGradient || ''), '精选卡霓虹渐变边框丢失');
      assert(home.logoPresent, 'Logo 丢失');
      assert(report.interactions.featuredHover, '精选卡 hover 未测量');
      const cssNeon = fs.readFileSync(path.join(ROOT, 'public/assets/sy-neon.css'), 'utf8');
      const cssSearch = fs.readFileSync(path.join(ROOT, 'public/assets/sy-search-input.css'), 'utf8');
      const cssShare = fs.readFileSync(path.join(ROOT, 'public/assets/sy-share.css'), 'utf8');
      assert(/uiverse\.io\/Pravins01\/odd-fly-66/.test(cssNeon), '精选卡 Uiverse 署名丢失');
      assert(/uiverse\.io/i.test(cssSearch), '搜索组件 Uiverse 署名丢失');
      assert(/uiverse\.io\/Mohammad-Rahme-576/.test(cssShare), '分享按钮 Uiverse 署名丢失');
    });

    check('精选卡悬停绘制不越界遮挡区块标题', () => {
      const hover = report.interactions.featuredHover;
      assert(hover && hover.after, '缺少悬停数据');
      const { clipPath, clearance } = hover.after;
      assert(clipPath && clipPath.indexOf('inset') === 0, `卡片未限制绘制范围：${clipPath}`);
      assert(typeof clearance === 'number' && clearance >= 8, `卡片与区块标题间距不足：${clearance}`);
    });

    check('精选卡悬停动效仍生效（非 reduced-motion）', () => {
      const hover = report.interactions.featuredHover;
      assert(hover && hover.reducedMotion === false, `未能切到非 reduced-motion 环境：${JSON.stringify(hover && hover.reducedMotion)}`);
      assert(
        hover.after && hover.after.cardTransform && hover.after.cardTransform !== 'none',
        `悬停没有产生位移：${hover.after && hover.after.cardTransform}`
      );
    });

    check('首页搜索可用', () => {
      const search = report.interactions.homeSearch;
      assert(search && search.titles.length > 0, '首页搜索没有返回结果');
      assert(/共\s*\d+\s*条|找到\s*\d+\s*条/.test(search.countText), `搜索结果计数文案异常：${search.countText}`);
    });
    check('平台筛选可用', () => {
      const filter = report.interactions.platformFilter;
      assert(filter && filter.count > 0, 'macOS 平台筛选没有结果');
      assert(filter.titles.includes('Chatbox') || filter.titles.includes('Ollama'), `macOS 筛选缺少跨平台条目：${filter.titles.join('、')}`);
    });
    check('详情页与留言入口可用', () => {
      const detail = report.interactions.detail;
      assert(/VoiceStudio/.test(detail.title), `详情页标题异常：${detail.title}`);
      assert(detail.hasComments, '详情页缺少留言区');
    });
    check('手机菜单可用', () => {
      const menu = report.interactions.mobileMenu;
      assert(menu.open && menu.expanded === 'true', '手机菜单没有展开');
      assert(menu.linkCount >= 4, `手机菜单链接过少：${menu.linkCount}`);
    });
    check('真实投稿成功（隔离实例）', () => {
      const submission = report.interactions.submission;
      assert(submission && submission.ok, `投稿失败：${JSON.stringify(submission)}`);
      assert(String(submission.code || '').length >= 4, `投稿回执编号异常：${submission.code}`);
    });

    report.passed = report.assertions.every((item) => item.ok);
  } finally {
    if (browser && browser.child) {
      try {
        browser.child.kill();
      } catch {}
      await sleep(500);
      try {
        fs.rmSync(browser.profile, { recursive: true, force: true });
      } catch {}
    }
    if (server && server.child) {
      try {
        server.child.kill();
      } catch {}
      await sleep(300);
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(report, null, 2));
  const failed = report.assertions.filter((item) => !item.ok);
  log(`断言 ${report.assertions.length - failed.length}/${report.assertions.length} 通过`);
  log(`证据目录：${OUT}`);
  if (!report.passed) {
    console.error('B1 证据自检未通过：');
    for (const item of failed) console.error(` - ${item.name}：${item.message}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('[b1] 失败：', err);
  process.exitCode = 1;
});