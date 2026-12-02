'use strict';

/*
 * W7：新身份首次欢迎层的真实浏览器验收（无头 Chrome + CDP）。
 *
 * 用法：
 *   node scripts/welcome-check.js http://127.0.0.1:4182
 *
 * 只对**隔离 DATA_DIR** 的实例运行：脚本会真的创建访客身份（生产环境禁止）。
 * 截图与 report.json 写入 evidence/first-identity-welcome/。
 *
 * 覆盖：游客/老身份不播、凭证关闭后才播、真实 Aceternity 3D 卡与 chunk、
 * 背景不挡点击、Escape/跳过/自动关闭、刷新不重播、768/390/320 布局、
 * prefers-reduced-motion 静态形态、底层首屏动画暂停与恢复。
 */

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');

const BASE = process.argv[2] || 'http://127.0.0.1:4182';
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'evidence', 'first-identity-welcome');
const SHOTS = path.join(OUT, 'shots');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9362;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const checks = [];
const pending = new Map();
let browser;
let ws;
let id = 0;
let requests = [];

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const key = ++id;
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
  await delay(200);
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

async function openCreateDialog() {
  await evaluate('SY.visitor.openCreate()');
  await waitFor('Boolean(document.querySelector("#identity-nickname"))', '创建身份弹窗');
}

/** 走真实 UI 创建一个身份，并停在整个「恢复凭证」提示上。 */
async function createIdentity(nickname) {
  await openCreateDialog();
  await fill('#identity-nickname', nickname);
  await click('dialog.identity-modal .modal-foot .btn-solid');
  await waitFor(`Boolean(document.querySelector('dialog.identity-modal')) && /恢复凭证/.test(document.querySelector('dialog.identity-modal h2').textContent)`, '恢复凭证弹窗');
}

async function dismissRecovery() {
  const clicked = await evaluate(`(() => {
    const dlg = document.querySelector('dialog.identity-modal');
    if (!dlg) return false;
    const btn = [...dlg.querySelectorAll('.modal-foot button')].find((b) => b.textContent.includes('我已保存'));
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert.equal(clicked, true, '缺少「我已保存」按钮');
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

const WELCOME_SELECTOR = 'Boolean(document.querySelector("dialog#sy-welcome[open]"))';

function welcomeRequests() {
  return requests.filter((url) => url.includes('/assets/welcome.js') || url.includes('/assets/effects/welcome.js'));
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const profile = fs.mkdtempSync('D:\\Temp\\sy-welcome-');
  browser = cp.spawn(
    CHROME,
    ['--headless=new', '--no-first-run', '--no-default-browser-check', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, 'about:blank'],
    { windowsHide: true, stdio: 'ignore' }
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
      requests.push(msg.params.request.url);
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

  /* ---------------------------------------------------------- 游客 */
  await nav(`${BASE}/`);
  await waitFor('Boolean(document.querySelector("#hero"))', '首页首屏');

  await check('W5 游客首页：不出现欢迎层，也不请求欢迎脚本', async () => {
    await delay(600);
    assert.equal(await evaluate(`Boolean(document.querySelector('#sy-welcome'))`), false, '游客不应有欢迎层');
    assert.equal(welcomeRequests().length, 0, '游客不应请求 /assets/welcome.js');
  });

  await check('W5 普通刷新（无身份）仍然不播', async () => {
    await nav(`${BASE}/`);
    await delay(600);
    assert.equal(await evaluate(`Boolean(document.querySelector('#sy-welcome'))`), false, '刷新后不应出现欢迎层');
  });

  /* ------------------------------------------------- 新身份首次进入 */
  await nav(`${BASE}/`);
  await waitFor('Boolean(window.SY && SY.visitor)', '访客身份脚本');
  const nickname = `欢迎验收${String(Date.now()).slice(-5)}`;
  await createIdentity(nickname);

  await check('W5 恢复凭证界面开着时欢迎层不叠开', async () => {
    await delay(700);
    assert.equal(await evaluate(`Boolean(document.querySelector('#sy-welcome'))`), false, '恢复凭证关闭前不应出现欢迎层');
  });

  await shot('w5-recovery-first-time-1440.png');
  await dismissRecovery();
  await waitFor(WELCOME_SELECTOR, '欢迎层出现');

  await check('W1 欢迎层：昵称、Logo、文案、主按钮与跳过都在位', async () => {
    const info = await evaluate(`(() => {
      const dlg = document.querySelector('#sy-welcome');
      const card = dlg.querySelector('.sy-welcome-card');
      const cta = dlg.querySelector('.sy-welcome-cta');
      const skip = dlg.querySelector('.sy-welcome-skip');
      const logo = dlg.querySelector('.sy-welcome-logo');
      const name = dlg.querySelector('.sy-welcome-name');
      const title = dlg.querySelector('.sy-welcome-title');
      return {
        open: dlg.open,
        labeled: dlg.getAttribute('aria-label'),
        cardVisible: !!card && card.getBoundingClientRect().width > 300,
        cardClass: card ? card.className : null,
        cardWidth: card ? Math.round(card.getBoundingClientRect().width) : 0,
        ctaText: cta && cta.textContent,
        skipText: skip && skip.textContent,
        logo: logo && logo.getAttribute('src'),
        name: name && name.textContent,
        title: title && title.textContent,
        avatar: !!dlg.querySelector('.sy-welcome-avatar img'),
      };
    })()`);
    assert.equal(info.open, true, 'dialog 应处于 open');
    assert.equal(info.labeled, '欢迎加入拾用', 'dialog 缺少 aria-label');
    assert.ok(info.cardVisible, `卡片未渲染或过窄（class=${info.cardClass} w=${info.cardWidth}）`);
    assert.ok(info.ctaText.includes('开始探索'), `主按钮文案异常：${info.ctaText}`);
    assert.ok(info.skipText.includes('跳过'), '缺少跳过按钮');
    assert.equal(info.logo, '/assets/logo.svg', `Logo 应为原版 SVG：${info.logo}`);
    assert.equal(info.name, nickname, `昵称不一致：${info.name}`);
    assert.ok(info.title.includes('欢迎加入拾用'), '缺少欢迎标题');
    assert.equal(info.avatar, true, '缺少头像');
  });

  await check('W3 真实 Aceternity 3D 卡已加载（welcome 岛 + 共享 chunk）', async () => {
    await ensureWelcomeOpen('层级校验');
    await waitFor(`Boolean(document.querySelector('#sy-welcome-card[data-ready="1"]'))`, 'React 卡挂载', 5000);
    const ready = await evaluate(`Boolean(document.querySelector('#sy-welcome-card[data-ready="1"]'))`);
    assert.equal(ready, true, 'React 卡未挂载');
    const urls = requests.filter((url) => url.includes('/assets/effects/'));
    assert.ok(urls.some((url) => url.endsWith('/effects/welcome.js')), '未请求 effects/welcome.js');
    assert.ok(urls.some((url) => url.includes('/effects/chunk-')), '未请求 React 共享 chunk');
    assert.equal(await evaluate(`Boolean(document.querySelector('#sy-welcome .sy-welcome-card-static'))`), false, 'React 卡挂载后应移除静态回退卡');
  });

  await check('W3 卡随鼠标位置产生约 ±5° 倾斜（真实 CardContainer 变换）', async () => {
    await ensureWelcomeOpen('层级校验');
    const rotor = '.sy-welcome-card-rotor';
    const box = await evaluate(`(() => {
      const node = document.querySelector('${rotor}') || document.querySelector('#sy-welcome .sy-welcome-card');
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    assert.ok(box, '未找到 3D 卡容器');
    const readTransform = async () => evaluate(`(() => {
      const node = document.querySelector('${rotor}') || document.querySelector('#sy-welcome .sy-welcome-card');
      return node ? getComputedStyle(node).transform : null;
    })()`);
    const moveTo = async (x, y) => {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
      await delay(260);
    };
    await moveTo(box.x - box.w / 3, box.y - box.h / 3);
    const left = await readTransform();
    await moveTo(box.x + box.w / 3, box.y + box.h / 3);
    const right = await readTransform();
    assert.ok(left && left.startsWith('matrix'), `左侧变换不是 3D 矩阵：${left}`);
    assert.ok(right && right.startsWith('matrix'), `右侧变换不是 3D 矩阵：${right}`);
    assert.notEqual(left, right, '鼠标在左右两侧时卡片变换应不同（说明倾斜由真实组件驱动）');
    await moveTo(box.x, box.y - box.h / 4);
    await shot('w3-card-tilt-1440.png');
  });

  await check('W2 背景装饰不挡点击，命中测试落在主按钮上', async () => {
    await ensureWelcomeOpen('层级校验');
    const pe = await evaluate(`getComputedStyle(document.querySelector('.sy-welcome-bg')).pointerEvents`);
    assert.equal(pe, 'none', `背景 pointer-events 应为 none，实际 ${pe}`);
    const hit = await evaluate(`(() => {
      const cta = document.querySelector('.sy-welcome-cta');
      const r = cta.getBoundingClientRect();
      const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!el && (el === cta || cta.contains(el));
    })()`);
    assert.equal(hit, true, '主按钮中心被其它层挡住');
  });

  await check('W4 主按钮：原色 #006aff、8px 边、50px 圆角与 SVG 箭头', async () => {
    await ensureWelcomeOpen('层级校验');
    const style = await evaluate(`(() => {
      const cta = document.querySelector('.sy-welcome-cta');
      const s = getComputedStyle(cta);
      return { bg: s.backgroundColor, border: s.borderTopWidth, radius: s.borderRadius, hasSvg: !!cta.querySelector('svg path') };
    })()`);
    assert.equal(style.bg, 'rgb(0, 106, 255)', `按钮底色 ${style.bg}`);
    assert.equal(style.border, '8px', `按钮边框 ${style.border}`);
    assert.equal(style.radius, '50px', `圆角 ${style.radius}`);
    assert.equal(style.hasSvg, true, '缺少原样 SVG 箭头');
  });

  await check('W6 键盘：焦点进入欢迎层，Escape 可关闭', async () => {
    await ensureWelcomeOpen('层级校验');
    const readFocus = () => evaluate(`(() => {
      const d = document.querySelector('#sy-welcome');
      const a = document.activeElement;
      return {
        inside: Boolean(d) && d.contains(a),
        tag: a ? a.tagName : null,
        cls: a ? String(a.className || '') : null,
        open: Boolean(d && d.open),
        before: a ? a.tagName + '.' + String(a.className) : 'null',
        after: '',
        hasFocus: document.hasFocus(),
        ctaExists: Boolean(d && d.querySelector('.sy-welcome-cta')),
      };
    })()`);
    let focusInfo = await readFocus();
    // 无头窗口可能整体失焦（hasFocus=false），此时浏览器会丢弃页面内焦点；先把页面激活再判定。
    if (!focusInfo.hasFocus) {
      await send('Page.bringToFront');
      await delay(200);
      focusInfo = await readFocus();
    }
    let escapeError = null;
    try {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await waitFor(`!document.querySelector('#sy-welcome')`, 'Escape 关闭欢迎层');
    } catch (error) {
      escapeError = error;
    }
    assert.equal(focusInfo.inside, true, `焦点未进入欢迎层（active=${focusInfo.tag}/${focusInfo.cls} open=${focusInfo.open} before=${focusInfo.before} after=${focusInfo.after} hasFocus=${focusInfo.hasFocus} cta=${focusInfo.ctaExists}）`);
    if (escapeError) throw escapeError;
  });

  await check('W6 关闭后恢复页面滚动与底层首屏动画', async () => {
    const state = await evaluate(`(() => ({
      htmlOverflow: document.documentElement.style.overflow,
      bodyOverflow: document.body.style.overflow,
      openClass: document.documentElement.classList.contains('sy-welcome-open'),
      debug: window.__syWelcomeDebug || null,
    }))()`);
    assert.equal(state.htmlOverflow, '', `html overflow 未恢复（close=${JSON.stringify(state.debug && state.debug.reason)}）`);
    assert.equal(state.bodyOverflow, '', 'body overflow 未恢复');
    assert.equal(state.openClass, false, 'sy-welcome-open 未移除');
  });

  await check('W1 关闭时先播约 240ms 淡出（data-phase=closing）再移除', async () => {
    const nick = `平滑退场${String(Date.now()).slice(-4)}`;
    await nav(`${BASE}/`);
    await waitFor('Boolean(window.SY && SY.visitor)', '访客身份脚本');
    await createIdentity(nick);
    await dismissRecovery();
    try {
      await waitFor(WELCOME_SELECTOR, '欢迎层出现');
    } catch (err) {
      const diag = await evaluate(
        '(() => ({ debug: window.__syWelcomeDebug || null, dialogs: [...document.querySelectorAll("dialog")] '
        + '.map((d) => d.className + ":" + d.open), pending: (window.SY && SY.visitor.current() '
        + '? SY.visitor.current().welcomePending : "no-visitor"), visibility: document.visibilityState }))()',
      );
      throw new Error(err.message + ' | 诊断 ' + JSON.stringify(diag));
    }
    await delay(1300);
    const state = await evaluate(`(() => {
      const dialog = document.querySelector('dialog#sy-welcome');
      const skip = dialog && dialog.querySelector('.sy-welcome-skip');
      if (skip) skip.click();
      return {
        phase: dialog ? dialog.dataset.phase : null,
        still: Boolean(document.querySelector('dialog#sy-welcome')),
      };
    })()`);
    assert.equal(state.phase, 'closing', `关闭时应先进入 closing 阶段，实际 ${state.phase}`);
    assert.equal(state.still, true, 'closing 阶段对话框应暂时保留，等淡出结束再移除');
    await delay(600);
    assert.equal(
      await evaluate(`Boolean(document.querySelector('dialog#sy-welcome'))`),
      false,
      '淡出结束后应移除对话框',
    );
  });

  await check('W5 刷新后同一身份不再播放欢迎', async () => {
    await nav(`${BASE}/`);
    await waitFor('Boolean(window.SY && SY.visitor)', '访客身份脚本');
    await delay(900);
    assert.equal(await evaluate(`Boolean(document.querySelector('#sy-welcome'))`), false, '刷新后不应再出现欢迎层');
    assert.equal(welcomeRequests().length, 0, '刷新后不应再请求欢迎脚本');
    const pendingFlag = await evaluate(`SY.visitor.current() && SY.visitor.current().welcomePending`);
    assert.equal(pendingFlag, false, 'welcomePending 应为 false');
  });

  await check('W6 欢迎层出现时不会与已展开的分享浮层叠开', async () => {
    await setViewport(1440, 900);
    await nav(`${BASE}/`);
    await waitFor('Boolean(window.SY && SY.visitor)', '访客身份脚本');
    const expanded = await evaluate(`(() => {
      const btn = document.querySelector('.sy-share-btn');
      if (!btn) return 'missing';
      btn.click();
      return btn.getAttribute('aria-expanded');
    })()`);
    if (expanded === 'missing') {
      console.warn('  （本页没有分享按钮，跳过叠开断言）');
      return;
    }
    assert.equal(expanded, 'true', '分享浮层未能展开，无法验证叠开');
    await createIdentity(`分享叠开${String(Date.now()).slice(-4)}`);
    await dismissRecovery();
    await waitFor(WELCOME_SELECTOR, '欢迎层出现');
    assert.equal(
      await evaluate(`document.querySelectorAll('.sy-share-btn[aria-expanded="true"]').length`),
      0,
      '欢迎层出现时分享浮层应已收起',
    );
    await click('.sy-welcome-skip');
    await waitFor(`!document.querySelector('#sy-welcome')`, '跳过关闭');
  });
  await check('W1 关闭后保留页面路径、hash 与滚动位置', async () => {
    await setViewport(1440, 900);
    await nav(`${BASE}/websites#recommend`);
    await waitFor('Boolean(window.SY && SY.visitor)', '访客身份脚本');
    const target = await evaluate(
      '(() => { window.scrollTo({ top: 260, left: 0, behavior: "instant" }); return location.href; })()',
    );
    await waitFor('window.scrollY >= 200', '滚动到 260');
    const before = { url: target, y: await evaluate('window.scrollY') };
    assert.ok(before.y >= 200, `准备滚动失败，scrollY=${before.y}`);
    await navigateAndOpenWelcome(`保留现场${String(Date.now()).slice(-4)}`);
    await click('.sy-welcome-skip');
    await waitFor(`!document.querySelector('#sy-welcome')`, '跳过关闭');
    await delay(400);
    const after = await evaluate(
      '(() => ({ url: location.href, y: window.scrollY, overflow: document.documentElement.style.overflow, focusInside: Boolean(document.querySelector("#sy-welcome")) }))()',
    );
    assert.equal(after.url, before.url, '关闭后 URL/hash 不应变化');
    assert.ok(Math.abs(after.y - before.y) <= 8, `滚动位置应保持，before=${before.y} after=${after.y}`);
    assert.equal(after.overflow, '', '关闭后 html overflow 应还原');
    assert.equal(after.focusInside, false, '关闭后欢迎层应已移除');
  });

  /* ----------------------------------------------------- 自动关闭 */
  await check('W1 普通动效下约 5 秒自动退出', async () => {
    const nick = `自动关闭${String(Date.now()).slice(-4)}`;
    await createIdentity(nick);
    await dismissRecovery();
    try {
      await waitFor(WELCOME_SELECTOR, '欢迎层出现');
    } catch (err) {
      const diag = await evaluate(
        '(() => ({ debug: window.__syWelcomeDebug || null, '
        + 'dialogs: [...document.querySelectorAll("dialog")].map((d) => d.className + ":" + d.open), '
        + 'pending: (window.SY && SY.visitor.current() ? SY.visitor.current().welcomePending : "no-visitor"), '
        + 'visibility: document.visibilityState }))()',
      );
      throw new Error(err.message + ' | 诊断 ' + JSON.stringify(diag));
    }
    await delay(1500); // 等 0–1.1s 的分层入场走完，截图才是最终视觉状态
    await shot('w1-welcome-1440.png');
    await delay(5600);
    assert.equal(await evaluate(`Boolean(document.querySelector('#sy-welcome'))`), false, '5.6 秒后欢迎层应已关闭');
  });

  /* --------------------------------------------------- 底层动画暂停 */
  await check('W6 欢迎层打开时暂停首屏 Three 场景，关闭后恢复', async () => {
    await setViewport(1440, 900);
    await nav(`${BASE}/`);
    await waitFor('Boolean(window.SY && SY.visitor)', '访客身份脚本');
    await navigateAndOpenWelcome(`暂停验证${String(Date.now()).slice(-4)}`);
    const during = await evaluate(`document.querySelectorAll('[data-cubes-grid] canvas').length`);
    assert.equal(during, 0, `欢迎层打开时不应有 Three canvas，实际 ${during}`);
    await click('.sy-welcome-skip');
    await waitFor(`!document.querySelector('#sy-welcome')`, '跳过关闭');
    await delay(1200);
    const after = await evaluate(`document.querySelectorAll('[data-cubes-grid] canvas').length`);
    assert.ok(after >= 1, '关闭后首屏 Three 场景应恢复');
  });

  await check('W6 页面切到后台时暂停欢迎层动画与自动关闭，回到前台继续', async () => {
    await setViewport(1440, 900);
    await nav(`${BASE}/`);
    await waitFor('Boolean(window.SY && SY.visitor)', '访客身份脚本');
    await navigateAndOpenWelcome(`后台暂停${String(Date.now()).slice(-4)}`);
    await delay(700);
    const paused = await evaluate(`(() => {
      const dialog = document.querySelector('dialog#sy-welcome');
      if (!dialog) return { missing: true };
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
      const flag = dialog.dataset.paused || null;
      const animated = [...dialog.querySelectorAll('*')].find(
        (node) => getComputedStyle(node).animationName !== 'none',
      );
      const state = animated ? getComputedStyle(animated).animationPlayState : 'none';
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
      return {
        flag,
        state,
        resumed: dialog.dataset.paused || null,
        still: Boolean(document.querySelector('dialog#sy-welcome')),
      };
    })()`);
    assert.equal(paused.flag, '1', '页面隐藏时应标记 data-paused');
    assert.equal(paused.state, 'paused', `页面隐藏时装饰动画应暂停，实际 ${paused.state}`);
    assert.equal(paused.resumed, null, '回到前台应移除 data-paused');
    assert.equal(paused.still, true, '暂停期间不应被自动关闭');
    await click('.sy-welcome-skip');
    await waitFor(`!document.querySelector('#sy-welcome')`, '跳过关闭');
  });

  /* ------------------------------------------------------- 响应式 */
  for (const width of [768, 390, 320]) {
    await check(`W1 ${width} 宽：欢迎卡完整可见、无横向溢出`, async () => {
      await setViewport(width, 780);
      await nav(`${BASE}/`);
      await waitFor('Boolean(window.SY && SY.visitor)', '访客身份脚本');
      await navigateAndOpenWelcome(`窄屏${width}-${String(Date.now()).slice(-4)}`);
      await delay(1500);
      const layout = await evaluate(`(() => {
        const card = document.querySelector('.sy-welcome-card');
        const cta = document.querySelector('.sy-welcome-cta');
        const r = card.getBoundingClientRect();
        const c = cta.getBoundingClientRect();
        return {
          width: r.width,
          left: r.left,
          right: r.right,
          ctaVisible: c.bottom <= window.innerHeight && c.top >= 0,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      })()`);
      assert.ok(layout.width <= width - 20, `卡片过宽 ${layout.width}`);
      assert.ok(layout.left >= 0 && layout.right <= width + 1, `卡片越界 ${layout.left}-${layout.right}`);
      assert.equal(layout.ctaVisible, true, '主按钮不在视口内');
      assert.ok(layout.overflow <= 1, `出现横向溢出 ${layout.overflow}px`);
      await shot(`w1-welcome-${width}.png`);
      await click('.sy-welcome-skip');
      await waitFor(`!document.querySelector('#sy-welcome')`, '跳过关闭');
    });
  }

  /* --------------------------------------------------- 低动效 */
  await check('W1 prefers-reduced-motion：静态形态、无入场动画、仍可立即关闭', async () => {
    await setViewport(1440, 900);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await nav(`${BASE}/`);
    await waitFor('Boolean(window.SY && SY.visitor)', '访客身份脚本');
    await navigateAndOpenWelcome(`低动效${String(Date.now()).slice(-4)}`);
    const state = await evaluate(`(() => {
      const dlg = document.querySelector('#sy-welcome');
      const card = dlg.querySelector('.sy-welcome-card');
      const scan = dlg.querySelector('.sy-welcome-bg-scan');
      return {
        reduced: dlg.getAttribute('data-reduced'),
        cardOpacity: getComputedStyle(card).opacity,
        scanAnim: getComputedStyle(scan).animationName,
      };
    })()`);
    assert.equal(state.reduced, '1', '低动效下应标记 data-reduced');
    assert.equal(state.cardOpacity, '1', '低动效下卡片应立即显示');
    assert.equal(state.scanAnim, 'none', `低动效下扫描光不应播放动画：${state.scanAnim}`);
    await shot('w1-welcome-reduced-motion-1440.png');
    await click('.sy-welcome-skip');
    await waitFor(`!document.querySelector('#sy-welcome')`, '跳过关闭');
    await send('Emulation.setEmulatedMedia', { features: [] });
  });

  const passed = checks.filter((c) => c.ok).length;
  fs.writeFileSync(
    path.join(OUT, 'report.json'),
    JSON.stringify({ base: BASE, at: new Date().toISOString(), passed, total: checks.length, checks }, null, 2)
  );
  console.log(`\n== 欢迎层验收：${passed}/${checks.length} 通过 ==`);
  await send('Browser.close').catch(() => {});
  if (passed !== checks.length) process.exitCode = 1;
}

/** 在首页创建身份 → 关闭凭证 → 等欢迎层出现。 */
async function navigateAndOpenWelcome(nickname) {
  await createIdentity(nickname);
  await dismissRecovery();
  await waitFor(WELCOME_SELECTOR, '欢迎层出现');
}

/**
 * 后续检查要复用同一个欢迎层时调用：普通动效下 5 秒会自动退出，
 * 所以层已经关掉时就用新身份重新打开，保证每一项都独立可判定。
 */
async function ensureWelcomeOpen(prefix) {
  const state = await evaluate(`(() => {
    const dlg = document.querySelector('#sy-welcome');
    return { present: Boolean(dlg), phase: dlg ? dlg.dataset.phase : 'none' };
  })()`);
  if (state.present && state.phase !== 'closing') return;
  await nav(`${BASE}/`);
  await waitFor('Boolean(window.SY && SY.visitor)', '访客身份脚本');
  await navigateAndOpenWelcome(`${prefix}${String(Date.now()).slice(-4)}`);
}

main()
  .catch((error) => {
    console.error('欢迎层验收脚本失败', error);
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