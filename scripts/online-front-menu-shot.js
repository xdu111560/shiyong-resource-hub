'use strict';
/* 生产公开页面真实展开截图：/websites 全部分类（无需登录）。
 * 用法：node scripts/online-front-menu-shot.js --base https://<domain>
 * 生产地址与个人路径都不进仓库：--base 或 SHIYONG_BASE_URL 必须显式提供。 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROME = process.env.SHIYONG_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9344;
const REPO = path.resolve(__dirname, '..');
const baseArg = process.argv.includes('--base') ? process.argv[process.argv.indexOf('--base') + 1] : '';
const BASE = (baseArg || process.env.SHIYONG_BASE_URL || '').replace(/\/+$/, '');
if (!BASE) {
  console.error('缺少线上站点地址：请用 --base <url> 或 SHIYONG_BASE_URL 指定（生产地址不进仓库）');
  process.exit(2);
}
const OUT = path.join(REPO, 'tmp', 'online-shots');

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'prod-shot-'));
  const chrome = cp.spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=1440,900', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
  let ws = null;
  for (let i = 0; i < 60; i += 1) {
    try { const res = await fetch(`http://127.0.0.1:${PORT}/json/version`); if (res.ok) { ws = (await res.json()).webSocketDebuggerUrl; break; } } catch {}
    await sleep(250);
  }
  const sock = new WebSocket(ws);
  await new Promise((r) => sock.addEventListener('open', r, { once: true }));
  let id = 0;
  const pending = new Map();
  sock.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
  });
  const send = (method, params, sessionId) => new Promise((resolve, reject) => {
    const mid = (id += 1); pending.set(mid, { resolve, reject });
    const msg = { id: mid, method, params: params || {} };
    if (sessionId) msg.sessionId = sessionId;
    sock.send(JSON.stringify(msg));
  });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
    return r.result.value;
  };
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('Page.navigate', { url: `${BASE}/websites` }, sessionId);
  await sleep(2500);
  const before = await ev(`(() => {
    const t = document.querySelector('select#category + .select-trigger');
    if (!t) return { enhanced: false };
    t.scrollIntoView({ block: 'center' });
    const r = t.getBoundingClientRect();
    return { enhanced: true, label: t.querySelector('.select-trigger-label').textContent.trim(), x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2), height: Math.round(r.height) };
  })()`);
  if (!before.enhanced) throw new Error('生产 /websites 分类下拉没有被增强');
  await sleep(300);
  const rect = await ev(`(() => { const t = document.querySelector('select#category + .select-trigger'); const r = t.getBoundingClientRect(); return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2) }; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 }, sessionId);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 }, sessionId);
  await sleep(500);
  const menu = await ev(`(() => {
    const panel = document.querySelector('.select-panel:not([hidden])');
    if (!panel) return null;
    const rows = Array.from(panel.querySelectorAll('.select-option'));
    const r = panel.getBoundingClientRect();
    return { count: rows.length, texts: rows.map((x) => x.textContent.trim()), width: Math.round(r.width), radius: getComputedStyle(panel).borderRadius, bg: getComputedStyle(panel).backgroundColor };
  })()`);
  if (!menu) throw new Error('生产页面点击后菜单没有展开');
  const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
  fs.writeFileSync(path.join(OUT, '16-online-websites-category-menu.png'), Buffer.from(shot.data, 'base64'));
  const mobile = async (w) => {
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sessionId);
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
    await sleep(600);
    await send('Page.navigate', { url: `${BASE}/websites` }, sessionId);
    await sleep(2200);
    const r = await ev(`(() => { const t = document.querySelector('select#category + .select-trigger'); t.scrollIntoView({ block: 'center' }); const b = t.getBoundingClientRect(); return { x: Math.round(b.left + b.width/2), y: Math.round(b.top + b.height/2) }; })()`);
    await sleep(400);
    const r2 = await ev(`(() => { const t = document.querySelector('select#category + .select-trigger'); const b = t.getBoundingClientRect(); return { x: Math.round(b.left + b.width/2), y: Math.round(b.top + b.height/2) }; })()`);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r2.x, y: r2.y, button: 'left', clickCount: 1 }, sessionId);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r2.x, y: r2.y, button: 'left', clickCount: 1 }, sessionId);
    await sleep(500);
    const info = await ev(`(() => {
      const panel = document.querySelector('.select-panel:not([hidden])');
      if (!panel) return null;
      const b = panel.getBoundingClientRect();
      return { vw: window.innerWidth, docScroll: document.documentElement.scrollWidth, left: Math.round(b.left), right: Math.round(b.right), rowHeight: Math.round(panel.querySelector('.select-option').getBoundingClientRect().height) };
    })()`);
    const s = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    fs.writeFileSync(path.join(OUT, `17-online-websites-category-menu-${w}.png`), Buffer.from(s.data, 'base64'));
    return info;
  };
  const m390 = await mobile(390);
  const m320 = await mobile(320);
  const result = { url: `${BASE}/websites`, before, menu, m390, m320 };
  fs.writeFileSync(path.join(OUT, 'online-front-menu.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(result, null, 2));
  chrome.kill();
  await sleep(400);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
main().catch((e) => { console.log('FAIL ' + e.message); process.exitCode = 1; });