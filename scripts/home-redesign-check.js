#!/usr/bin/env node
'use strict';

/**
 * 首页两幕（#statement / #split）浏览器回归检查。
 *
 * 用法（先启动站点，例如 npm run dev）：
 *   node scripts/home-redesign-check.js --base http://127.0.0.1:4173
 *
 * 依赖本机 Chrome 或 Edge 的无头模式，不需要额外 npm 包。
 * 只读页面与公开 API，不写数据库；截图写入 evidence/home-redesign/。
 */

const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const EVIDENCE = path.join(ROOT, 'evidence', 'home-redesign');
const args = process.argv.slice(2);
const baseIndex = args.indexOf('--base');
const BASE = (baseIndex >= 0 ? args[baseIndex + 1] : 'http://127.0.0.1:4173').replace(/\/$/, '');
const WIDTHS = [320, 390, 768, 1024, 1440];

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      → ${detail}`}`);
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

  once(method, timeout = 15000) {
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
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shiyong-home-'));
  const child = spawn(browser, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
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
  fs.mkdirSync(EVIDENCE, { recursive: true });
  try {
    const response = await fetch(`${BASE}/`);
    assert(response.ok, `站点不可达：${BASE}`);
  } catch (error) {
    throw new Error(`无法访问 ${BASE}，请先启动站点（npm run dev）。${error.message}`);
  }

  const apiResponse = await fetch(`${BASE}/api/resources?pageSize=3&sort=updated`);
  assert(apiResponse.ok, '公开资源 API 不可用');
  const apiData = await apiResponse.json();
  const apiItems = apiData.items || [];
  assert(apiItems.length >= 3, '公开资源库不足 3 条，无法核对真实卡片');

  const browser = await openBrowser();
  const { cdp } = browser;

  const evaluate = async (expression) => {
    const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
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
      await sleep(120);
    }
    return false;
  };

  const navigate = async (url, width, height = 900) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width <= 480,
    });
    const loaded = cdp.once('Page.loadEventFired');
    await cdp.send('Page.navigate', { url });
    await loaded;
    await sleep(250);
  };

  const shotSection = async (selector, file, width) => {
    await evaluate(`(() => {
      const node = document.querySelector('${selector}');
      if (!node) return false;
      window.scrollTo({ top: Math.round(node.getBoundingClientRect().top + scrollY - 80), behavior: 'instant' });
      return true;
    })()`);
    await sleep(1000);
    const box = await evaluate(`(() => {
      const node = document.querySelector('${selector}');
      if (!node) return null;
      const rect = node.getBoundingClientRect();
      return { top: Math.round(rect.top + scrollY), height: Math.round(rect.height), width: Math.round(rect.width) };
    })()`);
    assert(box, `找不到区块 ${selector}`);
    await evaluate("document.querySelector('[data-nav]').style.visibility = 'hidden'; true");
    const data = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: true,
      clip: { x: 0, y: box.top, width: Math.min(width, box.width), height: Math.min(box.height, 1800), scale: 1 },
    });
    fs.writeFileSync(path.join(EVIDENCE, file), Buffer.from(data.data, 'base64'));
    await evaluate("document.querySelector('[data-nav]').style.visibility = ''; true");
    return box;
  };

  try {
    /* ---------- D1 / D2 / D3 / D4：桌面主检查 ---------- */
    await navigate(`${BASE}/`, 1440);
    const sceneReady = await waitFor("document.querySelectorAll('#scene-list .scene-row').length === 3");
    assert(sceneReady, '首页右侧索引未在 8 秒内渲染 3 条资源');

    const state = await evaluate(`(() => {
      const stmt = document.querySelector('#statement');
      const main = document.querySelector('.stmt-main');
      const aside = document.querySelector('.stmt-aside');
      const h2 = document.querySelector('#stmt');
      const split = document.querySelector('#split');
      const splitH2 = document.querySelector('#split-h2');
      const cta = document.querySelector('.stmt-cta');
      const nav = document.querySelector('[data-nav]');
      const rows = [...document.querySelectorAll('#scene-list .scene-row')].map((row) => ({
        id: Number(row.dataset.resId),
        title: (row.querySelector('.scene-title') || {}).textContent || '',
        href: row.getAttribute('href'),
        bg: getComputedStyle(row).backgroundColor,
      }));
      const rect = (node) => {
        const r = node.getBoundingClientRect();
        return { top: Math.round(r.top + scrollY), bottom: Math.round(r.bottom + scrollY), left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) };
      };
      const unionTop = Math.min(rect(main).top, rect(aside).top);
      const unionBottom = Math.max(rect(main).bottom, rect(aside).bottom);
      return {
        viewport: { width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth },
        stmt: {
          text: stmt.innerText.replace(/\\s+/g, ' ').trim(),
          h2: h2.textContent.trim(),
          lede: (document.querySelector('.stmt-lede') || {}).innerText || '',
          rect: rect(stmt),
          contentRatio: (unionBottom - unionTop) / rect(stmt).height,
          font: getComputedStyle(h2).fontFamily,
          fontSize: getComputedStyle(h2).fontSize,
          bg: getComputedStyle(stmt).backgroundImage,
          cta: cta ? { href: cta.getAttribute('href'), text: cta.textContent.trim() } : null,
          pin: Boolean(stmt.querySelector('.pin')),
        },
        split: {
          rect: rect(split),
          cols: getComputedStyle(split).gridTemplateColumns.split(' ').length,
          bg: getComputedStyle(split).backgroundImage,
          h2Font: splitH2 ? getComputedStyle(splitH2).fontFamily : '',
          h2Text: splitH2 ? splitH2.textContent.trim() : '',
        },
        rows,
        count: (document.querySelector('#scene-count') || {}).textContent || '',
        latestCount: document.querySelectorAll('#latest-list .res, #latest-list .card').length,
        latestLinks: [...document.querySelectorAll('#latest-list a[href^="/resources/"]')].map((a) => a.getAttribute('href')),
        fakeArt: Boolean(document.querySelector('.split-art')) || /hero-scene\\.svg/.test(document.documentElement.innerHTML),
        nav: rect(nav),
        fontLoaded: document.fonts.check('16px "Maoken Zhuyuan"'),
        fontEntries: [...document.fonts].map((f) => ({ family: f.family, status: f.status })),
        fontResource: performance.getEntriesByType('resource')
          .filter((entry) => /maoken-zhuyuan-subset\\.woff2/.test(entry.name))
          .map((entry) => ({ name: entry.name, size: entry.decodedBodySize })),
        bodyFont: getComputedStyle(document.body).fontFamily,
        mailto: (document.querySelector('.foot-disclaimer a[href^="mailto:"]') || {}).getAttribute('href') || '',
        bodyText: document.body.innerText,
      };
    })()`);

    check(
      'D1 声明幕文案为定稿短句、无句号，CTA 指向真实最新收录',
      /少一点寻找/.test(state.stmt.h2) &&
        /多一点使用/.test(state.stmt.h2) &&
        !state.stmt.text.includes('。') &&
        state.stmt.cta &&
        state.stmt.cta.href === '#latest' &&
        state.latestCount === 3,
      JSON.stringify({ h2: state.stmt.h2, lede: state.stmt.lede, cta: state.stmt.cta, latest: state.latestCount, fullStop: state.stmt.text.includes('。') })
    );
    check(
      'D1 声明幕不再使用 306vh 钉住结构，桌面内容高度充足',
      state.stmt.pin === false && state.stmt.rect.height <= state.viewport.height * 1.6 && state.stmt.contentRatio >= 0.42,
      JSON.stringify({ height: state.stmt.rect.height, viewport: state.viewport.height, contentRatio: Number(state.stmt.contentRatio.toFixed(3)) })
    );

    const ids = state.rows.map((row) => row.id);
    const apiIds = apiItems.map((item) => item.id);
    check(
      'D2 右侧索引与公开 API 的前三条资源逐项一致',
      JSON.stringify(ids) === JSON.stringify(apiIds) &&
        state.rows.every((row, i) => row.title === apiItems[i].name && row.href === `/resources/${apiItems[i].id}`),
      JSON.stringify({ dom: state.rows, api: apiIds })
    );
    check(
      'D2 首页不再出现 hero-scene 假界面，计数来自 API 总数，且不暴露接口路径',
      state.fakeArt === false &&
        state.count.includes(`3 / ${apiData.total} 条`) &&
        !/\/api\//i.test(state.bodyText),
      JSON.stringify({ fakeArt: state.fakeArt, count: state.count, apiPath: /\/api\//i.test(state.bodyText) })
    );

    check(
      'D3 两幕构图/材质不同（网格纸 vs 深蓝光点），声明幕双列',
      state.stmt.bg !== 'none' &&
        state.split.bg !== 'none' &&
        state.stmt.bg !== state.split.bg &&
        state.split.cols === 2,
      JSON.stringify({ statementBg: state.stmt.bg.slice(0, 90), splitBg: state.split.bg.slice(0, 90), cols: state.split.cols })
    );

    check(
      'D4 猫啃珠圆体仅用于短标题，woff2 实际加载且正文为系统字体',
      state.stmt.font.includes('Maoken Zhuyuan') &&
        state.fontLoaded &&
        state.fontEntries.some((f) => f.family.includes('Maoken') && f.status === 'loaded') &&
        state.fontResource.some((f) => f.size > 0) &&
        !state.bodyFont.includes('Maoken'),
      JSON.stringify({ font: state.stmt.font, fonts: state.fontEntries, resource: state.fontResource, body: state.bodyFont })
    );

    /* 空状态：拦截公开 API，确认资源为空时有完整说明和出口 */
    const emptyScript = await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        const original = window.fetch;
        window.fetch = function (input, init) {
          if (String(input).includes('/api/resources')) {
            return Promise.resolve(new Response(JSON.stringify({ items: [], total: 0, page: 1, pageSize: 3, totalPages: 0, sort: 'updated' }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }));
          }
          return original.call(this, input, init);
        };
      })();`,
    });
    await navigate(`${BASE}/`, 1440);
    const emptyReady = await waitFor("Boolean(document.querySelector('.scene-empty'))");
    const empty = await evaluate(`(() => {
      const box = document.querySelector('.scene-empty');
      return box ? {
        text: box.innerText.replace(/\\s+/g, ' ').trim(),
        links: [...box.querySelectorAll('a')].map((a) => a.getAttribute('href')),
        latestEmpty: Boolean(document.querySelector('#latest-list .empty')),
      } : null;
    })()`);
    await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: emptyScript.identifier });
    check(
      'D2 资源为空时显示完整空状态与收录标准/推荐入口',
      Boolean(empty) &&
        /还没有公开资源/.test(empty.text) &&
        /新条目经核对后会出现在这里/.test(empty.text) &&
        empty.links.includes('/about#standards') &&
        empty.links.includes('/submit') &&
        empty.latestEmpty,
      JSON.stringify(empty)
    );

    /* 鼠标悬停、按下与真实点击 */
    await navigate(`${BASE}/`, 1440);
    await waitFor("document.querySelectorAll('#scene-list .scene-row').length === 3");
    await evaluate("window.scrollTo({ top: document.querySelector('#split').offsetTop - 90, behavior: 'instant' }); true");
    await sleep(500);
    const rowRect = await evaluate(`(() => {
      const row = document.querySelector('#scene-list .scene-row');
      const rect = row.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width, height: rect.height, bg: getComputedStyle(row).backgroundColor, href: row.getAttribute('href') };
    })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rowRect.x, y: rowRect.y, button: 'none' });
    await sleep(320);
    const hoverBg = await evaluate("getComputedStyle(document.querySelector('#scene-list .scene-row')).backgroundColor");
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rowRect.x, y: rowRect.y, button: 'left', clickCount: 1 });
    await sleep(120);
    const activeBg = await evaluate("getComputedStyle(document.querySelector('#scene-list .scene-row')).backgroundColor");
    const clicked = cdp.once('Page.loadEventFired');
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rowRect.x, y: rowRect.y, button: 'left', clickCount: 1 });
    check(
      'D3 资源行 hover/press 有可见材质变化，点击目标为详情页',
      hoverBg !== rowRect.bg && activeBg !== hoverBg && /^\/resources\/\d+$/.test(rowRect.href) && rowRect.height >= 44,
      JSON.stringify({ base: rowRect.bg, hover: hoverBg, active: activeBg, href: rowRect.href, height: rowRect.height })
    );
    await clicked;
    const detailAfterClick = await evaluate("location.pathname");
    check(
      'D2 鼠标点击首条资源可到对应详情页',
      detailAfterClick === rowRect.href,
      `点击后 ${detailAfterClick}，期望 ${rowRect.href}`
    );

    /* 键盘 Tab 到资源行，Enter 打开详情 */
    await navigate(`${BASE}/`, 1440);
    await waitFor("document.querySelectorAll('#scene-list .scene-row').length === 3");
    await evaluate("window.scrollTo(0, 0); document.body.focus(); true");
    const headingA11y = await evaluate(`(() => ['hero-title', 'stmt', 'split-h2'].map((id) => {
      const node = document.getElementById(id);
      return { id, label: node ? (node.getAttribute('aria-label') || '').trim() : '', text: node ? node.textContent.replace(/\\s+/g, '').trim() : '' };
    }))()`);
    check(
      'D6 三个逐字动画标题保留完整可访问名称',
      headingA11y.length === 3 && headingA11y.every((item) => item.label.length >= 6 && item.label.replace(/\s+/g, '') === item.text),
      JSON.stringify(headingA11y)
    );
    let keyboard = null;
    for (let i = 0; i < 46; i += 1) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
      const info = await evaluate(`(() => {
        const active = document.activeElement;
        if (!active || !active.classList.contains('scene-row')) return null;
        const style = getComputedStyle(active);
        return { href: active.getAttribute('href'), focusVisible: active.matches(':focus-visible'), outline: style.outlineStyle + ' ' + style.outlineWidth };
      })()`);
      if (info) {
        keyboard = info;
        break;
      }
    }
    if (keyboard) {
      const loadedByKey = cdp.once('Page.loadEventFired');
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      await loadedByKey;
    }
    const keyboardPath = await evaluate('location.pathname');
    check(
      'D6 键盘 Tab 可聚焦资源行、焦点轮廓可见、Enter 打开详情',
      Boolean(keyboard && keyboard.focusVisible && keyboard.outline.includes('solid') && keyboardPath === keyboard.href),
      JSON.stringify({ keyboard, keyboardPath })
    );

    /* CTA 真实滚动到 #latest，并确认最新收录卡可点 */
    await navigate(`${BASE}/`, 1440);
    await waitFor("document.querySelectorAll('#scene-list .scene-row').length === 3");
    await evaluate("document.querySelector('.stmt-cta').click(); true");
    const settled = await waitFor("Math.abs(document.querySelector('#latest').getBoundingClientRect().top - 96) < 14", 3500);
    const cta = await evaluate(`(() => ({
      hash: location.hash,
      latestTop: Math.round(document.querySelector('#latest').getBoundingClientRect().top),
      cards: document.querySelectorAll('#latest-list .res').length,
      links: [...document.querySelectorAll('#latest-list a[href^="/resources/"]')].map((a) => a.getAttribute('href')),
    }))()`);
    check(
      'D5 CTA 滚动到真实最新收录，三张资源卡链接到详情',
      settled && cta.hash === '#latest' && cta.latestTop > 40 && cta.latestTop < 220 && cta.cards === 3 && cta.links.length >= 3,
      JSON.stringify(cta)
    );
    check(
      'D5 公开 API 与站内数据未被改动（31 条、仅官网链接）',
      apiData.total === 31 &&
        state.latestLinks.length >= 3 &&
        state.latestLinks.every((href) => /^\/resources\/\d+$/.test(href)) &&
        state.mailto === 'mailto:mse320769@gmail.com',
      JSON.stringify({ total: apiData.total, latestLinks: state.latestLinks, mailto: state.mailto })
    );

    /* 字体与授权文件 */
    const css = await (await fetch(`${BASE}/assets/app.css`)).text();
    const ofl = await fetch(`${BASE}/assets/fonts/OFL-MaokenZhuyuanTi.txt`);
    const oflText = ofl.ok ? await ofl.text() : '';
    const fontBytes = fs.statSync(path.join(ROOT, 'public', 'assets', 'fonts', 'maoken-zhuyuan-subset.woff2')).size;
    check(
      'D4 字体自托管、font-display:swap、子集化且保留 OFL 授权文本',
      /@font-face[\s\S]{0,320}Maoken Zhuyuan[\s\S]{0,320}maoken-zhuyuan-subset\.woff2/.test(css) &&
        /font-display:\s*swap/.test(css) &&
        fontBytes > 0 &&
        fontBytes < 200 * 1024 &&
        ofl.ok &&
        /SIL OPEN FONT LICENSE/i.test(oflText),
      JSON.stringify({ fontBytes, oflStatus: ofl.status, cssHit: /font-display:\s*swap/.test(css) })
    );

    /* ---------- 减少动效 ---------- */
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await navigate(`${BASE}/`, 1440);
    await sleep(1200);
    const reduced = await evaluate(`(() => {
      const h2 = document.querySelector('#stmt');
      const split = document.querySelector('#split-h2');
      return {
        stmtChars: h2 ? h2.querySelectorAll('.ch').length : -1,
        splitChars: split ? split.querySelectorAll('.ch').length : -1,
        stmtText: h2 ? h2.textContent.replace(/\\s+/g, '') : '',
        opacity: h2 ? getComputedStyle(h2).opacity : null,
        splitVisible: split ? getComputedStyle(split).opacity !== '0' : false,
      };
    })()`);
    check(
      'D3/D6 减少动效时不拆字，两幕标题直接可见',
      reduced.stmtChars === 0 && reduced.splitChars === 0 && reduced.opacity === '1' && reduced.splitVisible,
      JSON.stringify(reduced)
    );
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

    /* ---------- D6 五档截图与布局 ---------- */
    const layoutReport = [];
    for (const width of WIDTHS) {
      await navigate(`${BASE}/`, width, width <= 480 ? 780 : 900);
      const ready = await waitFor("document.querySelectorAll('#scene-list .scene-row').length === 3");
      await sleep(900);
      const layout = await evaluate(`(() => {
        const stmt = document.querySelector('#statement');
        const split = document.querySelector('#split');
        const h2 = document.querySelector('#stmt');
        const nav = document.querySelector('[data-nav]');
        const main = document.querySelector('.stmt-main');
        const aside = document.querySelector('.stmt-aside');
        const rows = [...document.querySelectorAll('#scene-list .scene-row')];
        const rect = (node) => {
          const r = node.getBoundingClientRect();
          return { top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), left: Math.round(r.left), width: Math.round(r.width) };
        };
        return {
          width: innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          stmtGrid: getComputedStyle(document.querySelector('.stmt-grid')).gridTemplateColumns.split(' ').length,
          splitCols: getComputedStyle(split).gridTemplateColumns.split(' ').length,
          mainBeforeAside: Boolean(main && aside && (main.compareDocumentPosition(aside) & Node.DOCUMENT_POSITION_FOLLOWING)),
          titleBelowNavAtTop: Math.round(h2.getBoundingClientRect().top) > Math.round(nav.getBoundingClientRect().bottom),
          titleRight: Math.round(h2.getBoundingClientRect().right),
          stmtRight: Math.round(stmt.getBoundingClientRect().right),
          rowRight: rows.length ? Math.round(rows[0].getBoundingClientRect().right) : 0,
          rowHeight: rows.length ? Math.round(rows[0].getBoundingClientRect().height) : 0,
          minRowHeight: rows.length ? Math.min(...rows.map((row) => row.getBoundingClientRect().height)) : 0,
          stmtHeight: Math.round(stmt.getBoundingClientRect().height),
          fontSize: getComputedStyle(h2).fontSize,
          navHeight: Math.round(nav.getBoundingClientRect().height),
        };
      })()`);
      layoutReport.push({ width, ready, ...layout });
      await shotSection('#statement', `statement-${String(width).padStart(4, '0')}.png`, width);
      await shotSection('#split', `split-${String(width).padStart(4, '0')}.png`, width);
      if (width === 1440) {
        await evaluate("location.hash = ''; location.hash = '#split'; true");
        await waitFor("Math.abs(document.querySelector('#split').getBoundingClientRect().top) < 220", 3500);
        await sleep(250);
        const deepLink = await evaluate(`(() => {
          const section = document.querySelector('#split').getBoundingClientRect();
          const nav = document.querySelector('[data-nav]').getBoundingClientRect();
          return { sectionTop: Math.round(section.top), navBottom: Math.round(nav.bottom) };
        })()`);
        try {
          assert(deepLink.sectionTop >= deepLink.navBottom + 8 && deepLink.sectionTop < deepLink.navBottom + 140, `深链标题被导航遮挡：${JSON.stringify(deepLink)}`);
        } catch (error) {
          check(`D6 ${width}px 两幕无横向溢出、双/单列与触控尺寸正常`, false, error.message);
          continue;
        }
      }
      try {
        assert(ready, '右侧资源索引未渲染');
        assert(layout.scrollWidth <= width + 1, `页面横向溢出：scrollWidth=${layout.scrollWidth}`);
        assert(layout.titleRight <= width + 1, `标题超出视口：${layout.titleRight}`);
        assert(layout.stmtRight <= width + 1, `声明幕超出视口：${layout.stmtRight}`);
        assert(layout.rowRight <= width + 1, `资源行超出视口：${layout.rowRight}`);
        assert(layout.titleBelowNavAtTop, '页面顶部标题被导航覆盖');
        assert(layout.mainBeforeAside, '移动端阅读顺序异常（侧栏在正文前）');
        assert(layout.minRowHeight >= 44, `资源行触控高度不足：${layout.minRowHeight}`);
        if (width > 860) assert(layout.stmtGrid === 2 && layout.splitCols === 2, `桌面两幕应为双列：${layout.stmtGrid}/${layout.splitCols}`);
        if (width <= 860) assert(layout.stmtGrid === 1 && layout.splitCols === 1, `窄屏两幕应为单列：${layout.stmtGrid}/${layout.splitCols}`);
        check(`D6 ${width}px 两幕无横向溢出、双/单列与触控尺寸正常`, true);
      } catch (error) {
        check(`D6 ${width}px 两幕无横向溢出、双/单列与触控尺寸正常`, false, error.message);
      }
    }

    check(
      'D6 五档宽度均完成截图取证',
      layoutReport.length === 5 &&
        WIDTHS.every((width) => fs.existsSync(path.join(EVIDENCE, `statement-${String(width).padStart(4, '0')}.png`)) && fs.existsSync(path.join(EVIDENCE, `split-${String(width).padStart(4, '0')}.png`))),
      JSON.stringify(layoutReport.map((item) => item.width))
    );

    fs.writeFileSync(path.join(EVIDENCE, 'layout-report.json'), JSON.stringify({ base: BASE, apiTotal: apiData.total, state, layoutReport }, null, 2));
  } finally {
    await browser.close();
  }

  const failed = results.filter((item) => !item.ok);
  fs.writeFileSync(path.join(EVIDENCE, 'check-results.json'), JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
  console.log(`\n== 结果：${results.length - failed.length}/${results.length} 通过，${failed.length} 失败 ==`);
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`\n自检无法继续：${error.message}`);
  process.exitCode = 1;
});
