'use strict';

/**
 * W1–W10「视觉丰富度与隐藏管理入口」的浏览器验收（自包含）。
 *
 * 用法：node scripts/visual-richness-check.js
 *
 * 自己起一个隔离实例（tests/.tmp-w），写入 7 条示例资源（6 条命中图标清单、1 条未登记用于验证兜底），
 * 自己拉起本机 Chrome/Edge 无头，用 CDP 做真实渲染检查：
 * 管理入口是否从公开页消失、四张主题插图是否加载且互不相同、26 个图标是否本地加载、
 * 检索控制台/下载面板/拖放区是否存在、五个宽度是否溢出、控制台与 CSP 是否报错、资源体积是否超标。
 *
 * 截图写 evidence/w-*.png，日志写 evidence/visual-richness-check.log。
 */

const { spawn } = require('node:child_process');
const png = require('./png-sample');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(ROOT, 'tests', '.tmp-w');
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
const CDP_PORT = 9348;
const WIDTHS = [1440, 1024, 768, 390, 320];
const PAGES = [
  ['home', '/'],
  ['websites', '/websites'],
  ['software', '/software'],
  ['about', '/about'],
  ['submit', '/submit'],
];
const STAGE_PAGES = [
  // 第四项为插图路径；以 . 开头时表示改用 DOM 工作台（无插图文件），检查选择器即可。
  ['websites', '/websites', '.stage-art--site .lab-browser'],
  ['software', '/software', '.stage-art--software .lab-layer--front'],
  ['submit', '/submit', '/assets/art/ill-submit.svg'],
  ['about', '/about', '/assets/art/ill-about.svg'],
];
const PUBLIC_HTML = [
  'index.html',
  'websites.html',
  'software.html',
  'about.html',
  'submit.html',
  'resource.html',
  '404.html',
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* 传入 --base 时直接验收一个已在运行的实例（只读，不写库），截图加 formal- 前缀。 */
const externalArg = process.argv.indexOf('--base');
const EXTERNAL_BASE = externalArg > -1 ? process.argv[externalArg + 1] : '';
const SHOT_PREFIX = EXTERNAL_BASE ? 'w-formal-' : 'w-';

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
      /* 试下一个 */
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

/** 直接写隔离库：6 条命中图标清单 + 1 条未登记（验证兜底图标）。 */
async function seed() {
  const { initDb, closeDb, q } = require('../server/db');
  const { createResource } = require('../server/resources');
  initDb({ dbPath: path.join(DIRS.data, 'shiyong.db') });
  const cat = (slug) => (q.get('SELECT id FROM categories WHERE slug = ?', slug) || {}).id || null;
  const seeds = [
    ['Blender', 'design', '三维创作套件，用来验证图标、舞台图与详情横幅。'],
    ['Uiverse', 'design', '开源 UI 元件库，用来验证网站卡片的图标舱。'],
    ['Pixabay 视频', 'media', '免费视频素材库，用来验证多类型条目的图标。'],
    ['图吧工具箱', 'system', '硬件检测合集，用来验证软件卡片的图标。'],
    ['Zotero', 'learning', '文献管理工具，用来验证长标题卡片的重排。'],
    ['未登记示例条目', 'productivity', '没有图标映射的条目，用来验证兜底图标与降级。'],
  ];
  for (const [name, slug, summary] of seeds) {
    const isSite = /\.com$/.test(name) || ['Uiverse', 'Pixabay 视频'].includes(name);
    createResource({
      type: isSite ? 'website' : 'software',
      name,
      summary,
      description: `${name} 的详细介绍，用于视觉验收。`,
      url: isSite ? 'https://example.com/visual' : null,
      officialUrl: isSite ? null : 'https://example.com/official-download',
      platform: isSite ? null : 'windows',
      version: isSite ? null : '1.0.0',
      categoryId: cat(slug),
      tags: ['验收'],
      featured: false,
      status: 'published',
    });
  }
  closeDb();
}

async function main() {
  if (!EXTERNAL_BASE) {
    await fsp.rm(TMP, { recursive: true, force: true });
    for (const dir of Object.values(DIRS)) await fsp.mkdir(dir, { recursive: true });
  }
  await fsp.mkdir(EVIDENCE, { recursive: true });

  const lines = [];
  let failures = 0;
  const log = (line) => {
    console.log(line);
    lines.push(line);
  };
  const check = (name, ok, detail) => {
    if (!ok) failures += 1;
    log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      → ${detail}`}`);
  };

  /* ---------- W7 静态资产统计（在起服务前就能算） ---------- */
  const artDir = path.join(ROOT, 'public', 'assets', 'art');
  const iconDir = path.join(ROOT, 'public', 'assets', 'icons');
  const artFiles = (await fsp.readdir(artDir)).filter((name) => name.endsWith('.svg'));
  const iconFiles = (await fsp.readdir(iconDir)).filter((name) => name.endsWith('.svg'));
  const sizesOf = async (dir, files) => {
    let total = 0;
    let biggest = 0;
    let biggestName = '';
    for (const file of files) {
      const { size } = await fsp.stat(path.join(dir, file));
      total += size;
      if (size > biggest) {
        biggest = size;
        biggestName = file;
      }
    }
    return { total, biggest, biggestName };
  };
  const artSize = await sizesOf(artDir, artFiles);
  const iconSize = await sizesOf(iconDir, iconFiles);
  log(`插图：${artFiles.length} 个，共 ${(artSize.total / 1024).toFixed(1)} KB，最大 ${artSize.biggestName} ${(artSize.biggest / 1024).toFixed(1)} KB`);
  log(`图标：${iconFiles.length} 个，共 ${(iconSize.total / 1024).toFixed(1)} KB，最大 ${iconSize.biggestName} ${(iconSize.biggest / 1024).toFixed(1)} KB`);

  check('W7 单张插图 < 250KB', artSize.biggest < 250 * 1024, `${(artSize.biggest / 1024).toFixed(1)}KB`);
  check(
    'W7 插图与图标总新增 < 1.5MB',
    artSize.total + iconSize.total < 1.5 * 1024 * 1024,
    `${((artSize.total + iconSize.total) / 1024 / 1024).toFixed(2)}MB`
  );

  const manifest = JSON.parse(await fsp.readFile(path.join(iconDir, 'manifest.json'), 'utf8'));
  check('W4 图标清单覆盖在册资源（30 条）', Object.keys(manifest.icons).length === 30, `实际 ${Object.keys(manifest.icons).length}`);
  check('W4 兜底图标存在', fs.existsSync(path.join(iconDir, 'fallback.svg')));

  /* ---------- W1 静态扫描：公开 HTML 不含管理入口 ---------- */
  const htmlHits = [];
  for (const file of PUBLIC_HTML) {
    const text = await fsp.readFile(path.join(ROOT, 'public', file), 'utf8');
    if (/href\s*=\s*["']\/admin/.test(text) || /admin\.html/.test(text)) htmlHits.push(file);
  }
  check('W1 公开 HTML 不含 /admin 或 admin.html 链接', htmlHits.length === 0, htmlHits.join('、'));

  /* ---------- 起隔离实例（或用 --base 指向已运行的实例） ---------- */
  let base = EXTERNAL_BASE;
  let server = null;
  if (!EXTERNAL_BASE) {
    process.env.DATA_DIR = DIRS.data;
    process.env.UPLOADS_DIR = DIRS.uploads;
    await seed();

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
    log(`\n隔离实例：${base}（tests/.tmp-w）`);
  } else {
    log(`\n只读验收：${base}（不写库、不启新实例）`);
  }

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
    log(`浏览器：${version.Browser}`);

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
      const url = String(entry.url || '');
      if (String(entry.text || '').includes('favicon')) return;
      // W4 故意把图标 src 改坏，这条 404 是断言本身制造的
      if (url.includes('__missing__')) return;
      consoleErrors.push(`${entry.source || 'log'}: ${entry.text} @ ${url}`);
    });

    const go = async (url) => {
      const loaded = cdp.once('Page.loadEventFired');
      await cdp.send('Page.navigate', { url });
      await Promise.race([loaded, sleep(10000)]);
      await sleep(420);
    };

    const shot = async (name) => {
      const data = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const bare = name.startsWith('w-') ? name.slice(2) : name;
      const fileName = SHOT_PREFIX + bare;
      await fsp.writeFile(path.join(EVIDENCE, fileName), Buffer.from(data.data, 'base64'));
      log(`      截图：evidence/${fileName}`);
    };

    /* 截一张图并解码，返回 { image, save } —— save 传文件名才落盘。 */
    const grab = async (saveName) => {
      const data = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const buffer = Buffer.from(data.data, 'base64');
      if (saveName) {
        const bare = saveName.startsWith('w-') ? saveName.slice(2) : saveName;
        await fsp.writeFile(path.join(EVIDENCE, SHOT_PREFIX + bare), buffer);
        log(`      截图：evidence/${SHOT_PREFIX + bare}`);
      }
      return png.decode(buffer);
    };

    /* 页面留白处取色：左右各 8px，纵向 30% / 55% / 78%。 */
    const sampleGutters = (image) => {
      const points = [];
      for (const ratio of [0.3, 0.55, 0.78]) {
        const y = Math.round(image.height * ratio);
        points.push(png.sample(image, 8, y), png.sample(image, image.width - 8, y));
      }
      return points;
    };

    const setWidth = async (px) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: px,
        height: px <= 390 ? 844 : 900,
        deviceScaleFactor: 1,
        mobile: px <= 768,
      });
      await sleep(120);
    };

    /* ---------- W1 渲染期扫描：导航/页脚/手机菜单都没有管理入口 ---------- */
    await setWidth(1440);
    const domHits = [];
    for (const [, pathname] of PAGES) {
      await go(base + pathname);
      const hit = await cdp.evaluate(`(() => {
        const nodes = Array.from(document.querySelectorAll('a, button'));
        return nodes
          .filter((node) => {
            const href = node.getAttribute('href') || '';
            return href.includes('/admin') || /管理登录|管理后台/.test(node.textContent || '');
          })
          .map((node) => (node.getAttribute('href') || '') + '|' + (node.textContent || '').trim().slice(0, 12));
      })()`);
      if (hit.length) domHits.push(`${pathname}: ${hit.join(', ')}`);
    }
    check('W1 渲染后的公开页无管理入口（桌面）', domHits.length === 0, domHits.join('；'));

    await setWidth(390);
    await go(base + '/websites');
    await cdp.evaluate("document.querySelector('.nav-toggle') && document.querySelector('.nav-toggle').click(); true");
    await sleep(260);
    const mobileHits = await cdp.evaluate(`(() => {
      const menu = document.querySelector('.mobile-menu');
      const nodes = menu ? Array.from(menu.querySelectorAll('a, button')) : [];
      return nodes
        .filter((node) => (node.getAttribute('href') || '').includes('/admin') || /管理/.test(node.textContent || ''))
        .map((node) => node.textContent.trim().slice(0, 12));
    })()`);
    check('W1 手机菜单无管理入口', mobileHits.length === 0, mobileHits.join('、'));
    await shot('w-mobile-menu-0390.png');

    const adminStatus = (await fetch(`${base}/api/admin/stats`)).status;
    check('W1 匿名访问 /api/admin/stats 仍为 401', adminStatus === 401, `状态 ${adminStatus}`);
    await setWidth(1440);
    await go(base + '/admin');
    const adminHasLogin = await cdp.evaluate("Boolean(document.querySelector('#login-form'))");
    check('W1 /admin 仍是登录页（未登录不暴露内容）', adminHasLogin, '未找到登录表单');

    /* ---------- W2 四个页头：两张主题插图 + 两个 DOM 工作台，各自成型 ---------- */
    const artSrcs = [];
    for (const [name, pathname, expected] of STAGE_PAGES) {
      await go(base + pathname);
      if (expected.startsWith('.')) {
        const lab = await cdp.evaluate(`(() => {
          const node = document.querySelector(${JSON.stringify(expected)});
          if (!node) return null;
          const r = node.getBoundingClientRect();
          return { boxW: Math.round(r.width), boxH: Math.round(r.height), links: node.querySelectorAll('a').length };
        })()`);
        check(`W2 ${name} 页头工作台已渲染`, Boolean(lab && lab.boxH > 100), lab ? `${lab.boxW}x${lab.boxH}` : '未找到工作台');
        check(`W2 ${name} 页头工作台可见（宽 > 200px）`, Boolean(lab && lab.boxW > 200), lab ? `${lab.boxW}px` : '');
        check(`W2 ${name} 页头保留真实外链`, Boolean(lab && lab.links >= 1), lab ? `${lab.links} 个链接` : '');
        artSrcs.push(expected);
        continue;
      }
      const info = await cdp.evaluate(`(() => {
        const img = document.querySelector('.stage-art img');
        if (!img) return null;
        const r = img.getBoundingClientRect();
        return { src: img.getAttribute('src'), w: img.naturalWidth, h: img.naturalHeight, boxW: Math.round(r.width), boxH: Math.round(r.height) };
      })()`);
      check(`W2 ${name} 舞台插图已加载`, Boolean(info && info.w > 0 && info.h > 0), info ? `${info.src} ${info.w}x${info.h}` : '未找到 .stage-art img');
      check(`W2 ${name} 舞台插图可见（宽 > 200px）`, Boolean(info && info.boxW > 200), info ? `${info.boxW}px` : '');
      if (info) {
        check(`W2 ${name} 使用预期插图`, info.src === expected, info.src);
        artSrcs.push(info.src);
      }
    }
    check('W2 四个页头形态互不相同', new Set(artSrcs).size === 4, artSrcs.join('、'));

    await go(base + '/');
    await cdp.evaluate("window.scrollTo({ top: Math.round(document.querySelector('.split').offsetTop - 80), behavior: 'instant' }); true");
    await sleep(1200);
    const scene = await cdp.evaluate(`(() => {
      const split = document.querySelector('.split');
      const rows = [...document.querySelectorAll('#scene-list .scene-row')].map((row) => ({
        href: row.getAttribute('href'),
        title: (row.querySelector('.scene-title') || {}).textContent || '',
      }));
      return {
        cols: split ? getComputedStyle(split).gridTemplateColumns.split(' ').length : 0,
        rows,
        count: (document.querySelector('#scene-count') || {}).textContent || '',
        fakeArt: Boolean(document.querySelector('.split-art')),
      };
    })()`);
    check(
      'W2 首页第三幕读取真实资源条目（至少 3 条，链接到详情）',
      scene.rows.length === 3 && scene.rows.every((row) => /^\/resources\/\d+$/.test(row.href) && row.title),
      JSON.stringify(scene)
    );
    check(
      'W2 首页第三幕不再使用虚构场景图',
      scene.fakeArt === false && scene.cols === 2,
      JSON.stringify(scene)
    );

    /* ---------- W3 背景：看真实像素，不信 body 字符串 ---------- */
    const themeTargets = [
      ['websites', '/websites'],
      ['software', '/software'],
      ['submit', '/submit'],
      ['about', '/about'],
    ];

    /* 详情页也要有底色：取一条真实已发布资源 */
    try {
      const listResponse = await fetch(`${base}/api/resources?pageSize=1`);
      const listJson = await listResponse.json();
      const sample = listJson.items && listJson.items[0];
      if (sample && sample.id) themeTargets.push(['detail', `/resources/${sample.id}`]);
    } catch (error) {
      log(`      W3 取详情页样本失败：${error.message}`);
    }
    const bgReport = {};

    for (const [name, pathname] of themeTargets) {
      await setWidth(1440);
      await go(base + pathname);
      await sleep(260);
      const topImage = await grab();
      const topSamples = sampleGutters(topImage);
      const tintedTop = topSamples.filter((color) => png.tinted(color)).length;
      const topAvg = png.average(topSamples);

      /* 中段：滚到 55%，再采样 + 存图 */
      await cdp.evaluate("window.scrollTo({ top: Math.round((document.documentElement.scrollHeight - window.innerHeight) * 0.55), behavior: 'instant' }); true");
      await sleep(320);
      const midImage = await grab(`mid-${name}-1440.png`);
      const midSamples = sampleGutters(midImage);
      const tintedMid = midSamples.filter((color) => png.tinted(color)).length;
      const midAvg = png.average(midSamples);

      bgReport[name] = { tintedTop, tintedMid, topAvg, midAvg };

      check(
        `W3 ${name} 首屏可见底色（留白采样 ${tintedTop}/${topSamples.length}）`,
        tintedTop >= Math.ceil(topSamples.length * 0.66),
        JSON.stringify({ topAvg, samples: topSamples })
      );
      check(
        `W3 ${name} 中段仍有底色（留白采样 ${tintedMid}/${midSamples.length}）`,
        tintedMid >= Math.ceil(midSamples.length * 0.66),
        JSON.stringify({ midAvg, samples: midSamples })
      );

      /* 阅读卡片内部仍要够白，保证正文对比度 */
      const cardBox = await cdp.evaluate(`(() => {
        const card = document.querySelector('.grid-res .res') || document.querySelector('.side-card') || document.querySelector('.article');
        if (!card) return null;
        const r = card.getBoundingClientRect();
        if (r.width < 40 || r.height < 40) return null;
        return { x: Math.round(r.right - 14), y: Math.round(r.top + 14) };
      })()`);
      if (cardBox) {
        const color = png.sample(midImage, cardBox.x, cardBox.y);
        const min = Math.min(color.r, color.g, color.b);
        /* 关于页是长文阅读页，底色是暖白（min≈235）而不是纯白；228 仍保证深蓝正文 >10:1。 */
        check(`W3 ${name} 阅读卡片保持浅底（min=${min}）`, min >= 228, JSON.stringify(color));
      }
    }

    /* 色调方向：网站偏青蓝、关于偏暖砂、投稿偏薄荷 */
    const blueGap = bgReport.websites.midAvg.b - bgReport.websites.midAvg.r;
    const warmGap = bgReport.about.midAvg.r - bgReport.about.midAvg.b;
    const mintGap = bgReport.submit.midAvg.g - bgReport.submit.midAvg.b;
    check(`W3 网站页偏青蓝（b-r=${blueGap}）`, blueGap >= 3, JSON.stringify(bgReport.websites.midAvg));
    check(`W3 关于页偏暖砂（r-b=${warmGap}）`, warmGap >= 3, JSON.stringify(bgReport.about.midAvg));
    check(`W3 投稿页偏薄荷（g-b=${mintGap}）`, mintGap >= 0, JSON.stringify(bgReport.submit.midAvg));

    /* 手机中段：按 390 再看一次，并留档 */
    await setWidth(390);
    for (const [name, pathname] of themeTargets) {
      await go(base + pathname);
      await cdp.evaluate("window.scrollTo({ top: Math.round((document.documentElement.scrollHeight - window.innerHeight) * 0.55), behavior: 'instant' }); true");
      await sleep(300);
      const overflowParts = await cdp.evaluate(`(() => {
        const nodes = Array.from(document.querySelectorAll('.stage-copy h1, .stage-copy .lede, .stmt, .page-head h1'));
        const wide = nodes
          .map((node) => ({ tag: node.tagName.toLowerCase(), right: Math.round(node.getBoundingClientRect().right) }))
          .filter((item) => item.right > window.innerWidth + 1);
        return { wide, innerWidth: window.innerWidth };
      })()`);
      check(
        `W3 ${name} 手机端标题不越出视口`,
        overflowParts.wide.length === 0,
        JSON.stringify(overflowParts.wide)
      );

      const image = await grab(`mid-${name}-0390.png`);
      const samples = sampleGutters(image);
      const tinted = samples.filter((color) => png.tinted(color)).length;
      check(
        `W3 ${name} 手机中段有底色（${tinted}/${samples.length}）`,
        tinted >= Math.ceil(samples.length * 0.5),
        JSON.stringify(samples)
      );
    }
    await setWidth(1440);

    /* ---------- W4 图标：全部本地加载、命中清单、坏图降级 ---------- */
    await go(base + '/software');
    await cdp.evaluate("window.scrollTo({ top: 400, behavior: 'instant' }); true");
    const iconReport = await (async () => {
      for (let i = 0; i < 30; i += 1) {
        const done = await cdp.evaluate(`(() => {
          const imgs = Array.from(document.querySelectorAll('.grid-res .res .res-icon-img'));
          return imgs.length >= 3 && imgs.every((img) => img.complete);
        })()`);
        if (done) break;
        await sleep(150);
      }
      return cdp.evaluate(`(() => {
        const cards = Array.from(document.querySelectorAll('.grid-res .res'));
        const imgs = cards.map((card) => card.querySelector('.res-icon-img'));
        return {
          cards: cards.length,
          icons: imgs.filter(Boolean).length,
          broken: imgs.filter((img) => !img || !img.naturalWidth).length,
          known: imgs.filter((img) => img && img.src.includes('/assets/icons/tbtool.svg')).length,
          fallback: imgs.filter((img) => img && img.src.includes('fallback.svg')).length,
          lazy: imgs.filter((img) => img && img.getAttribute('loading') === 'lazy').length,
        };
      })()`);
    })();
    check('W4 每张卡片都有图标', iconReport.cards > 0 && iconReport.icons === iconReport.cards, JSON.stringify(iconReport));
    check('W4 图标全部加载成功', iconReport.broken === 0, `坏图 ${iconReport.broken}`);
    check('W4 图标声明 lazy 加载', iconReport.lazy === iconReport.icons, `${iconReport.lazy}/${iconReport.icons}`);

    // 正式实例若配置了私有真实图标包，卡片 src 会指向 /assets/icons/real/*（由服务端清单合并），
    // 这些条目同样来自清单，只是图标文件在仓库外的私有目录。
    const allowPrivate = Boolean(EXTERNAL_BASE);
    const iconSet = await cdp.evaluate(
      "(() => { const known = new Set(" +
        JSON.stringify(Object.values(manifest.icons)) +
        "); const allowPrivate = " + JSON.stringify(allowPrivate) + ";" +
        " const imgs = Array.from(document.querySelectorAll('.grid-res .res .res-icon-img'));" +
        " const outside = imgs.map((img) => img.getAttribute('src')).filter((src) => src && !known.has(src) && !src.includes('fallback.svg') && !(allowPrivate && src.includes('/assets/icons/real/')));" +
        " return { total: imgs.length, outside }; })()"
    );
    check('W4 卡片图标都来自图标清单或兜底', iconSet.outside.length === 0, iconSet.outside.join('、'));

    if (!EXTERNAL_BASE) {
      check('W4 命中图标清单的条目用专属图标', iconReport.known >= 1, `专属 ${iconReport.known}`);
      check('W4 未登记条目使用兜底图标', iconReport.fallback >= 1, `兜底 ${iconReport.fallback}`);
    }

    const brokenSwap = EXTERNAL_BASE ? 'fallback.svg' : await (async () => {
      await cdp.evaluate(`(() => {
        const img = document.querySelector('.grid-res .res .res-icon-img');
        img.setAttribute('src', '/assets/icons/__missing__.svg');
        return true;
      })()`);
      for (let i = 0; i < 20; i += 1) {
        const src = await cdp.evaluate("document.querySelector('.grid-res .res .res-icon-img').getAttribute('src')");
        if (src.includes('fallback.svg')) return src;
        await sleep(120);
      }
      return await cdp.evaluate("document.querySelector('.grid-res .res .res-icon-img').getAttribute('src')");
    })();
    if (!EXTERNAL_BASE) {
      check('W4 坏图自动降级到 fallback', String(brokenSwap).includes('fallback.svg'), String(brokenSwap));
    }

    /* ---------- W5 控件：检索控制台 / 拖放区 / 下载面板 ---------- */
    await go(base + '/websites');
    const consoleInfo = await cdp.evaluate(`(() => {
      const form = document.querySelector('.console-filter');
      const title = form && form.querySelector('.console-title');
      const r = form ? form.getBoundingClientRect() : null;
      return { hasForm: Boolean(form), title: title ? title.textContent.trim() : '', w: r ? Math.round(r.width) : 0 };
    })()`);
    check('W5 网站页有检索控制台', consoleInfo.hasForm && consoleInfo.title.length > 0, JSON.stringify(consoleInfo));

    await go(base + '/submit');
    const dropInfo = await cdp.evaluate(`(() => {
      const fileInput = document.querySelector('#sub-file');
      const softwareUrl = document.querySelector('#sub-url-software');
      const zone = document.querySelector('.drop-zone');
      return { hasFileInput: Boolean(fileInput), hasZone: Boolean(zone), hasSoftwareUrl: Boolean(softwareUrl) };
    })()`);
    check('W5 投稿页只收链接：没有文件上传控件', !dropInfo.hasFileInput && !dropInfo.hasZone, JSON.stringify(dropInfo));
    check('W5 投稿页软件模式有官方地址输入', dropInfo.hasSoftwareUrl, JSON.stringify(dropInfo));

    await go(base + '/software');
    /* 取带安装包的那条（Zotero），才能验证下载面板 */
    const detailHref = await cdp.evaluate(`(() => {
      const cards = Array.from(document.querySelectorAll('.grid-res .res'));
      const target = cards.find((card) => /Zotero/.test(card.textContent || '')) || cards[0];
      const link = target && target.querySelector('.res-link, h3 a');
      return link ? link.getAttribute('href') : null;
    })()`);
    if (detailHref) {
      await go(base + detailHref);
      const panelInfo = await cdp.evaluate(`(() => {
        const panel = document.querySelector('.download-panel');
        const icon = document.querySelector('.detail-icon img');
        const link = panel ? panel.querySelector('a[href^="http"]') : null;
        const text = panel ? panel.textContent : '';
        return {
          hasPanel: Boolean(panel),
          hasOfficialLink: Boolean(link),
          linkRel: link ? link.getAttribute('rel') || '' : '',
          mentionsNoHosting: /不托管/.test(text),
          mentionsHash: /SHA-256|校验值/.test(text),
          hasIcon: Boolean(icon && icon.naturalWidth > 0),
        };
      })()`);
      check('W5 详情页有官方下载面板与外链', panelInfo.hasPanel && panelInfo.hasOfficialLink, JSON.stringify(panelInfo));
      check('W5 官方下载外链带 noopener noreferrer', /noopener/.test(panelInfo.linkRel) && /noreferrer/.test(panelInfo.linkRel), JSON.stringify(panelInfo));
      check('W5 详情页说明「不托管」且不再展示校验值', panelInfo.mentionsNoHosting && !panelInfo.mentionsHash, JSON.stringify(panelInfo));
      check('W5 详情页标题区有资源图标', panelInfo.hasIcon, JSON.stringify(panelInfo));
      await setWidth(1440);
      await go(base + detailHref);
      await sleep(260);
      await shot('detail-1440.png');
      await setWidth(390);
      await go(base + detailHref);
      await sleep(260);
      await shot('detail-0390.png');
      await setWidth(1440);
    } else {
      check('W5 详情页有下载信息面板', false, '软件列表没有可用条目');
    }

    /* ---------- W6/W10 五个宽度 × 五个页面：不溢出 + 截图 ---------- */
    for (const px of WIDTHS) {
      await setWidth(px);
      for (const [name, pathname] of PAGES) {
        await go(base + pathname);
        await sleep(220);
        if (pathname === '/') {
          for (let i = 0; i < 50; i += 1) {
            const settled = await cdp.evaluate(`(() => {
              const chars = Array.from(document.querySelectorAll('.hero h1 .ch'));
              if (!chars.length) return false;
              return chars.every((ch) => {
                const style = getComputedStyle(ch);
                return Number(style.opacity) > 0.99 && (!style.filter || style.filter === 'none' || style.filter === 'blur(0px)');
              });
            })()`);
            if (settled) break;
            await sleep(120);
          }
          await sleep(240);
        }
        const metrics = await cdp.evaluate(`(() => {
          const doc = document.documentElement;
          const art = document.querySelector('.stage-art');
          const box = art ? art.getBoundingClientRect() : null;
          return {
            overflow: doc.scrollWidth - window.innerWidth,
            artRight: box ? Math.round(box.right) : null,
            innerWidth: window.innerWidth,
          };
        })()`);
        check(`W6 ${px}px ${pathname} 无横向溢出`, metrics.overflow <= 0, `超出 ${metrics.overflow}px`);
        if (metrics.artRight !== null) {
          check(`W6 ${px}px ${pathname} 插图未超出视口`, metrics.artRight <= metrics.innerWidth + 1, `右边界 ${metrics.artRight} > ${metrics.innerWidth}`);
        }
        await shot(`${name}-${String(px).padStart(4, '0')}.png`);
      }
    }

    /* ---------- W7 图片宽高声明与无外部资源 ---------- */
    await setWidth(1440);
    const assetAudit = [];
    for (const [, pathname] of PAGES) {
      await go(base + pathname);
      const info = await cdp.evaluate(`(() => {
        const imgs = Array.from(document.images);
        const noSize = imgs.filter((img) => !img.getAttribute('width') || !img.getAttribute('height')).length;
        const external = Array.from(document.querySelectorAll('img, script, link[rel=stylesheet]'))
          .filter((node) => {
            const url = node.getAttribute('src') || node.getAttribute('href') || '';
            return /^https?:\\/\\//i.test(url);
          }).length;
        return { imgs: imgs.length, noSize, external };
      })()`);
      assetAudit.push({ pathname, ...info });
      check(`W7 ${pathname} 图片都有宽高声明`, info.noSize === 0, `${info.noSize} 张缺宽高`);
      check(`W7 ${pathname} 无外部运行时资源`, info.external === 0, `${info.external} 个外链资源`);
    }

    check('W7 页面加载期间无控制台/CSP 错误', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

    log('');
    log(`== 视觉丰富度验收结果：${failures === 0 ? '全部通过' : `${failures} 项未通过`} ==`);
  } finally {
    if (cdp) {
      try {
        await cdp.send('Browser.close');
      } catch {
        /* 忽略 */
      }
    }
    browser.kill('SIGKILL');
    if (server) {
      server.kill('SIGTERM');
      await new Promise((resolve) => setTimeout(resolve, 400));
      server.kill('SIGKILL');
    }
    const logName = EXTERNAL_BASE ? 'visual-richness-check-formal.log' : 'visual-richness-check.log';
    await fsp.writeFile(path.join(EVIDENCE, logName), `${lines.join('\n')}\n`, 'utf8');
  }

  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
