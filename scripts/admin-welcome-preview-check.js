'use strict';

/*
 * P1–P4：后台「预览欢迎动画」入口的真实浏览器验收（无头 Chrome + CDP）。
 *
 * 用法：
 *   node scripts/admin-welcome-preview-check.js http://127.0.0.1:4184 <DATA_DIR>
 *
 * 只对**隔离实例**运行：会真实登录后台（隔离管理员）并读隔离数据库计数。
 * 为防止默认测试口令被发到任意地址，BASE 必须是本机回环地址；截图与 report.json
 * 写入 tmp/admin-welcome-preview/（不再写 evidence/）。
 *
 * 覆盖：登录页无按钮、登录后页头按钮、真实欢迎层 + 三组件、预览不发 claim/写请求、
 * 连续三次开关、DB 不变、初始不预载 chunk、焦点/滚动/未保存草稿保留、
 * 390/320 布局、reduced-motion 静态、组件加载失败回退。
 */

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');

const BASE = process.argv[2] || 'http://127.0.0.1:4184';
const baseHost = new URL(BASE).hostname;
if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(baseHost)) {
  console.error('FAILED: 该脚本只允许连接本机隔离实例（127.0.0.1/localhost）；测试口令不得发送到远程地址。');
  process.exit(2);
}
const DATA_DIR = process.argv[3] || path.join(__dirname, '..', 'tmp', 'admin-preview-e2e', 'data');
const ADMIN_USER = process.env.PREVIEW_ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.PREVIEW_ADMIN_PASSWORD || 'Preview-E2E-2026';
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'tmp', 'admin-welcome-preview');
const SHOTS = path.join(OUT, 'shots');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9363;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const checks = [];
const pending = new Map();
let browser;
let ws;
let nextId = 0;
/** @type {{url: string, method: string}[]} */
let requests = [];
let failIsland = false;

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const key = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(key);
      reject(new Error(`Timeout: ${method}`));
    }, 25000);
    pending.set(key, {
      resolve: (r) => {
        clearTimeout(timer);
        resolve(r);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    ws.send(JSON.stringify({ id: key, method, params }));
  });
}

async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'evaluate failed');
  return r.result.value;
}

async function waitFor(expression, label, timeoutMs = 15000) {
  const rounds = Math.max(1, Math.round(timeoutMs / 100));
  for (let n = 0; n < rounds; n += 1) {
    if (await evaluate(expression)) return;
    await delay(100);
  }
  throw new Error(`等待超时：${label || expression}`);
}

async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(SHOTS, name), Buffer.from(r.data, 'base64'));
}

async function nav(url) {
  requests = [];
  await send('Page.navigate', { url });
  await waitFor('document.readyState === "complete"', url);
  await delay(300);
}

async function setViewport(width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await delay(120);
}

async function click(selector) {
  const ok = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
  assert.ok(ok, `找不到可点击元素：${selector}`);
  await delay(220);
}

/** 真实鼠标点击：会移动焦点（app 内的 el.click() 不会，焦点归还就测不出来）。 */
async function realClick(selector) {
  const box = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  assert.ok(box, `找不到可点击元素：${selector}`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', {
      type,
      x: box.x,
      y: box.y,
      button: 'left',
      clickCount: 1,
    });
  }
  await delay(220);
}

async function fill(selector, value) {
  const out = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.focus();
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.blur();
    return el.value;
  })()`);
  assert.equal(out, value, `写入失败：${selector}`);
}

async function check(name, fn) {
  try {
    await fn();
    checks.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (error) {
    checks.push({ name, ok: false, error: error.message });
    console.log(`FAIL  ${name} — ${error.message}`);
  }
}

const WELCOME_OPEN = 'Boolean(document.querySelector("dialog#sy-welcome[open]"))';
const welcomeRequests = () =>
  requests.filter((r) => r.url.includes('/assets/welcome.js') || r.url.includes('/assets/effects/welcome.js') || r.url.includes('/assets/effects/chunk-'));
const writeRequests = () =>
  requests.filter((r) => r.method !== 'GET' && r.method !== 'HEAD' && r.method !== 'OPTIONS');
const claimRequests = () => requests.filter((r) => r.url.includes('/api/visitor/welcome/claim'));

/** 只读快照：欢迎标记、访客、会话、留言计数。 */
function dbSnapshot() {
  const { DatabaseSync } = require('node:sqlite');
  const file = path.join(DATA_DIR, 'shiyong.db');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const one = (sql) => Object.values(db.prepare(sql).get() || {})[0];
    return {
      userVersion: one('PRAGMA user_version'),
      visitors: one('SELECT COUNT(*) FROM visitors'),
      pending: one('SELECT COALESCE(SUM(welcome_pending), 0) FROM visitors'),
      claimed: one('SELECT COUNT(*) FROM visitors WHERE welcome_claimed_at IS NOT NULL'),
      sessions: one('SELECT COUNT(*) FROM visitor_sessions'),
      comments: one('SELECT COUNT(*) FROM comments'),
    };
  } finally {
    db.close();
  }
}

async function login() {
  await nav(`${BASE}/admin`);
  await waitFor('Boolean(document.querySelector("#login-username"))', '后台登录表单');
  await fill('#login-username', ADMIN_USER);
  await fill('#login-password', ADMIN_PASSWORD);
  await click('#login-submit');
  await waitFor('Boolean(document.querySelector("#admin-view")) && !document.querySelector("#admin-view").hidden', '后台视图');
}

async function openPreview() {
  await realClick('#btn-preview-welcome');
  await waitFor(WELCOME_OPEN, '预览欢迎层');
  await delay(150);
}

async function closePreview(how) {
  if (how === 'escape') {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  } else if (how === 'skip') {
    await click('.sy-welcome-skip');
  } else {
    await click('.sy-welcome-cta');
  }
  await waitFor('!document.querySelector("#sy-welcome")', `关闭预览(${how})`);
  await delay(150);
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const profile = fs.mkdtempSync('D:\\Temp\\sy-admin-preview-');
  browser = cp.spawn(
    CHROME,
    ['--headless=new', '--no-first-run', '--no-default-browser-check', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, 'about:blank'],
    { windowsHide: true, stdio: 'ignore' },
  );
  let tabs;
  for (let n = 0; n < 150; n += 1) {
    try {
      tabs = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      if (tabs.some((t) => t.type === 'page')) break;
    } catch {
      /* Chrome 还没起来 */
    }
    await delay(100);
  }
  const target = tabs && tabs.find((t) => t.type === 'page');
  assert.ok(target, '无法连接无头 Chrome');

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.method === 'Network.requestWillBeSent') {
      requests.push({ url: msg.params.request.url, method: msg.params.request.method });
      return;
    }
    if (msg.method === 'Fetch.requestPaused') {
      const url = msg.params.request.url;
      if (failIsland && url.includes('/assets/effects/welcome.js')) {
        send('Fetch.failRequest', { requestId: msg.params.requestId, errorReason: 'Failed' }).catch(() => {});
        return;
      }
      send('Fetch.continueRequest', { requestId: msg.params.requestId }).catch(() => {});
      return;
    }
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message));
    else p.resolve(msg.result);
  });

  await send('Page.enable');
  await send('Network.enable');
  await send('Runtime.enable');
  await setViewport(1440, 900);

  /* -------------------------------------------------- P1 未登录无按钮 */
  await nav(`${BASE}/admin`);
  await waitFor('Boolean(document.querySelector("#login-username"))', '登录表单');

  await check('P1 未登录页没有预览按钮（不可见且不可点）', async () => {
    const state = await evaluate(`(() => {
      const btn = document.querySelector('#btn-preview-welcome');
      const view = document.querySelector('#admin-view');
      const visible = Boolean(btn) && btn.offsetParent !== null;
      return { exists: Boolean(btn), visible, adminHidden: Boolean(view && view.hidden) };
    })()`);
    assert.equal(state.visible, false, '未登录时按钮不应可见');
    assert.equal(state.adminHidden, true, '未登录时后台视图应隐藏');
  });

  await login();
  await delay(400);

  let baseline;
  await check('P1 已登录后台页头出现「预览欢迎动画」，1440 布局正常', async () => {
    const state = await evaluate(`(() => {
      const btn = document.querySelector('#btn-preview-welcome');
      if (!btn) return { found: false };
      const r = btn.getBoundingClientRect();
      return { found: true, text: btn.textContent.trim(), visible: btn.offsetParent !== null, w: Math.round(r.width), h: Math.round(r.height), overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 };
    })()`);
    assert.equal(state.found, true, '缺少预览按钮');
    assert.equal(state.visible, true, '按钮应可见');
    assert.ok(state.text.includes('预览欢迎动画'), `按钮文案不符：${state.text}`);
    assert.equal(state.overflow, false, '1440 不应横向溢出');
    await shot('p1-admin-header-1440.png');
    baseline = dbSnapshot();
  });

  /* --------------------------------------------- P3 初始不预载 chunk */
  await check('P3 后台初始不请求欢迎脚本/React 岛（按需加载）', async () => {
    const hits = welcomeRequests();
    assert.equal(hits.length, 0, `初始不应请求：${hits.map((r) => r.url).join(', ')}`);
    const hasScript = await evaluate(`Boolean(document.querySelector('script[src*="welcome"]'))`);
    assert.equal(hasScript, false, '不应有 welcome 脚本标签');
  });

  /* --------------------------------------- 未保存草稿 / 滚动 前置准备 */
  await click('[data-tab="settings"]');
  await waitFor('Boolean(document.querySelector("#set-siteName"))', '站点设置表单');
  await fill('#set-siteName', '预览草稿未保存-请勿提交');
  const scrollY = await evaluate('window.scrollY');

  /* --------------------------------------------------- P1/P2 真实预览 */
  requests = [];
  await openPreview();

  await check('P1 预览展示真实欢迎层（同一套三组件 + 提示条）', async () => {
    await waitFor('Boolean(document.querySelector("#sy-welcome-card[data-ready=\\"1\\"]"))', '真实 3D 卡', 8000);
    const state = await evaluate(`(() => {
      const dlg = document.querySelector('dialog#sy-welcome');
      const img = dlg.querySelector('.sy-welcome-avatar img');
      return {
        preview: dlg.dataset.preview,
        aria: dlg.getAttribute('aria-label'),
        note: (dlg.querySelector('[data-preview-note="1"]') || {}).textContent || '',
        name: (dlg.querySelector('.sy-welcome-name') || {}).textContent || '',
        avatar: img ? img.getAttribute('src') : '',
        enhanced: dlg.dataset.enhanced,
      };
    })()`);
    assert.equal(state.preview, '1', '应标记预览态');
    assert.ok(state.note.includes('动画预览，不影响用户记录'), `提示条不符：${state.note}`);
    assert.equal(state.name, '预览用户', `虚拟昵称不符：${state.name}`);
    assert.ok(state.avatar.startsWith('data:image/svg+xml'), '应使用默认安全头像');
    assert.equal(state.enhanced, '1', '应加载真实 React 卡');
    await shot('p1-preview-1440.png');
  });

  await check('P2 预览期间没有 claim、没有写请求、没有任何 API 调用', async () => {
    const claims = claimRequests();
    assert.equal(claims.length, 0, `不应请求 claim：${claims.map((r) => r.url).join(', ')}`);
    const writes = writeRequests();
    assert.equal(writes.length, 0, `不应有写请求：${writes.map((r) => `${r.method} ${r.url}`).join(', ')}`);
    const apis = requests.filter((r) => r.url.includes('/api/'));
    assert.equal(apis.length, 0, `预览不应调用接口：${apis.map((r) => r.url).join(', ')}`);
    assert.ok(welcomeRequests().some((r) => r.url.includes('/assets/effects/welcome.js')), '预览应按需加载 React 岛');
  });

  await closePreview('escape');

  await check('P2 关闭预览后数据库零变化（欢迎标记/访客/会话/留言）', async () => {
    await delay(300);
    const after = dbSnapshot();
    assert.deepEqual(after, baseline, `DB 变化：${JSON.stringify(baseline)} -> ${JSON.stringify(after)}`);
  });

  await check('P1 关闭后焦点回到预览按钮、滚动与未保存草稿保留', async () => {
    const state = await evaluate(`(() => ({
      active: document.activeElement ? document.activeElement.id : '',
      scrollDelta: Math.abs(window.scrollY - ${scrollY}),
      draft: (document.querySelector('#set-siteName') || {}).value || '',
      overflow: document.documentElement.style.overflow,
    }))()`);
    assert.equal(state.active, 'btn-preview-welcome', `焦点应回到预览按钮，实际：${state.active}`);
    assert.ok(state.scrollDelta <= 8, `滚动位置变化过大：${state.scrollDelta}`);
    assert.equal(state.draft, '预览草稿未保存-请勿提交', '未保存草稿不应被清空');
    assert.equal(state.overflow, '', '关闭后应恢复滚动锁');
  });

  /* ------------------------------------------------------- 连续三次 */
  await check('P3 连续三次开关预览（Escape / 跳过 / 开始探索）', async () => {
    for (const how of ['escape', 'skip', 'cta']) {
      await openPreview();
      const opened = await evaluate(WELCOME_OPEN);
      assert.equal(opened, true, `第 ${how} 次预览未打开`);
      await closePreview(how);
    }
  });

  /* ---------------------------------------------------------- 手机宽 */
  for (const [w, h] of [[390, 844], [320, 780]]) {
    await check(`P3 后台 ${w} 宽：按钮可见、预览不溢出`, async () => {
      await setViewport(w, h);
      await delay(250);
      const header = await evaluate(`(() => {
        const btn = document.querySelector('#btn-preview-welcome');
        return { visible: Boolean(btn) && btn.offsetParent !== null, overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 };
      })()`);
      assert.equal(header.visible, true, '窄屏也应看到按钮');
      assert.equal(header.overflow, false, '窄屏不应横向溢出');
      await openPreview();
      const body = await evaluate(`(() => {
        const dlg = document.querySelector('#sy-welcome');
        const r = dlg.getBoundingClientRect();
        return { overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1, w: Math.round(r.width) };
      })()`);
      assert.equal(body.overflow, false, '预览层不应造成横向溢出');
      await shot(`p3-preview-${w}.png`);
      await closePreview('skip');
      await shot(`p3-admin-${w}.png`);
    });
  }
  await setViewport(1440, 900);

  /* ------------------------------------------------------ 低动效 */
  await check('P3 prefers-reduced-motion：静态展示且可立即关闭', async () => {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await openPreview();
    const state = await evaluate(`(() => {
      const dlg = document.querySelector('#sy-welcome');
      return { reduced: dlg.dataset.reduced, phase: dlg.dataset.phase };
    })()`);
    assert.equal(state.reduced, '1', '应进入静态形态');
    assert.equal(state.phase, '2', '静态形态应直接到最终帧');
    await shot('p3-preview-reduced-motion.png');
    await closePreview('skip');
    await send('Emulation.setEmulatedMedia', { features: [] });
  });

  /* ------------------------------------------------ 组件加载失败回退 */
  await check('P3 React 岛加载失败：静态回退卡仍可关闭，后台可用', async () => {
    await nav(`${BASE}/admin`);
    await waitFor('Boolean(document.querySelector("#admin-view")) && !document.querySelector("#admin-view").hidden', '后台视图');
    await send('Fetch.enable', { patterns: [{ urlPattern: '*effects/welcome*' }] });
    failIsland = true;
    await openPreview();
    const state = await evaluate(`(() => {
      const dlg = document.querySelector('#sy-welcome');
      return {
        static: Boolean(dlg.querySelector('.sy-welcome-card-static')),
        note: Boolean(dlg.querySelector('[data-preview-note="1"]')),
        cta: Boolean(dlg.querySelector('.sy-welcome-cta')),
      };
    })()`);
    assert.equal(state.static, true, '应保留静态回退卡');
    assert.equal(state.note, true, '预览提示条不应丢失');
    await shot('p3-preview-fallback.png');
    await closePreview('cta');
    failIsland = false;
    await send('Fetch.disable').catch(() => {});
    const usable = await evaluate(`(() => ({ admin: !document.querySelector('#admin-view').hidden, btn: document.querySelector('#btn-preview-welcome').disabled }))()`);
    assert.equal(usable.admin, true, '关闭后后台应仍可用');
    assert.equal(usable.btn, false, '按钮应恢复可点');
  });

  await check('P5 预览入口只存在于后台，前台页面没有该按钮', async () => {
    await nav(`${BASE}/`);
    const count = await evaluate(`document.querySelectorAll('#btn-preview-welcome').length`);
    assert.equal(count, 0, '前台不应出现预览入口');
  });

  const passed = checks.filter((c) => c.ok).length;
  fs.writeFileSync(
    path.join(OUT, 'report.json'),
    JSON.stringify({ base: BASE, checks, passed, total: checks.length, at: new Date().toISOString() }, null, 2) + '\n',
  );
  console.log(`== 后台欢迎预览验收：${passed}/${checks.length} 通过 ==`);
  await send('Browser.close').catch(() => {});
  if (passed !== checks.length) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error('后台预览验收脚本失败', error);
    process.exitCode = 1;
  })
  .finally(() => {
    if (browser) {
      try {
        browser.kill();
      } catch {
        /* 已退出 */
      }
    }
  });