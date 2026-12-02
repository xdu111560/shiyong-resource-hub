'use strict';

// Behavioral CDP checks: real clipboard, safe URLs, native-share failure modes and responsive portal.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const base = process.argv[2] || 'http://127.0.0.1:4173';
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'evidence', 'share-widget');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checks = [];
const pending = new Map();
let browser, ws, id = 0, touchMode = false;

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const key = ++id;
    const timer = setTimeout(() => { pending.delete(key); reject(new Error(`Timeout: ${method}`)); }, 15000);
    pending.set(key, { resolve: (r) => { clearTimeout(timer); resolve(r); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    ws.send(JSON.stringify({ id: key, method, params }));
  });
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result.value;
}
async function waitFor(expression) {
  for (let n = 0; n < 100; n++) {
    if (await evaluate(expression)) return;
    await delay(100);
  }
  throw new Error(`Condition timeout: ${expression}`);
}
async function click(selector) {
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center',behavior:'instant'})`);
  await delay(120);
  const rect = await evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  if (touchMode) {
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...rect, radiusX: 1, radiusY: 1 }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...rect });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...rect });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...rect });
  }
  await delay(200);
}
async function check(name, fn) {
  await fn(); checks.push({ name, passed: true }); console.log(`PASS ${name}`);
}
async function open() {
  await evaluate("document.querySelector('.sy-share-btn').scrollIntoView({block:'center',behavior:'instant'})");
  await delay(180);
  if (!(await evaluate("document.querySelector('.sy-share-btn').getAttribute('aria-expanded')==='true'"))) await click('.sy-share-btn');
  await waitFor("document.querySelector('.sy-share-btn').getAttribute('aria-expanded')==='true'");
  await delay(550);
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(out, name), Buffer.from(r.data, 'base64'));
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const profile = fs.mkdtempSync('D:\\Temp\\sy-share-check-');
  browser = cp.spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=9359', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let tabs;
  for (let n = 0; n < 100; n++) {
    try { tabs = await (await fetch('http://127.0.0.1:9359/json/list')).json(); if (tabs.some((t) => t.type === 'page')) break; } catch {}
    await delay(100);
  }
  const target = tabs && tabs.find((t) => t.type === 'page');
  assert.ok(target);
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  ws.addEventListener('message', (event) => {
    const r = JSON.parse(event.data); const p = pending.get(r.id);
    if (!p) return;
    pending.delete(r.id); if (r.error) p.reject(new Error(r.error.message)); else p.resolve(r.result);
  });
  await send('Page.enable');
  await send('Network.enable');
  // Isolate this widget from the separately owned Three.js/React work in progress.
  await send('Network.setBlockedURLs', { urls: ['*/assets/effects/island.js'] });
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: "window.__nativeCalls=[];window.__nativeMode='success';Object.defineProperty(navigator,'share',{configurable:true,value:async data=>{window.__nativeCalls.push(data);if(window.__nativeMode==='cancel')throw new DOMException('cancelled','AbortError');if(window.__nativeMode==='error')throw new Error('unavailable');}});" });
  await send('Browser.grantPermissions', { origin: new URL(base).origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  await send('Page.navigate', { url: `${base}/?recovery=test-only#private-fragment` });
  await waitFor("Boolean(document.querySelector('.sy-share-btn'))");
  await check('Home share removes private query/hash and opens a real dialog', async () => {
    await open();
    assert.equal(await evaluate("document.querySelector('.sy-share-url').value"), new URL('/', base).href);
    assert.equal(await evaluate("document.querySelector('.sy-share-panel').getAttribute('role')"), 'dialog');
    assert.equal(await evaluate("document.querySelector('.sy-share-panel').parentElement===document.body"), true);
  });
  await check('Social links encode the public URL and isolate new windows', async () => {
    const links = await evaluate("Array.from(document.querySelectorAll('.sy-share-social[data-network]'),a=>({href:a.href,rel:a.rel,name:a.getAttribute('aria-label')}))");
    assert.equal(links.length, 3);
    for (const link of links) {
      const u = new URL(link.href);
      assert.equal(u.protocol, 'https:');
      assert.ok(link.rel.includes('noopener') && link.rel.includes('noreferrer'));
      assert.equal(u.searchParams.get('url') || u.searchParams.get('u'), new URL('/', base).href);
      assert.ok(link.name);
      assert.ok(!link.href.includes('recovery') && !link.href.includes('private-fragment'));
    }
  });
  await check('Copy writes the actual browser clipboard', async () => {
    await click('.sy-share-copy');
    await waitFor("document.querySelector('.sy-share-status').textContent==='已复制'");
    assert.equal(await evaluate('navigator.clipboard.readText()'), new URL('/', base).href);
  });
  await check('Clipboard denial reveals a selected manual-copy fallback', async () => {
    await evaluate("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:()=>Promise.reject(new Error('denied'))}});document.execCommand=()=>false;");
    await click('.sy-share-copy');
    await waitFor("document.querySelector('.sy-share-status').textContent.includes('手动复制')");
    assert.equal(await evaluate("document.activeElement.className"), 'sy-share-url');
    assert.equal(await evaluate("document.activeElement.selectionEnd-document.activeElement.selectionStart"), new URL('/', base).href.length);
    await evaluate("navigator.clipboard.writeText=()=>{throw new Error('synchronous denial')}");
    await click('.sy-share-copy');
    await waitFor("document.querySelector('.sy-share-status').textContent.includes('手动复制')");
  });
  await check('Native share success, cancellation and failure have distinct feedback', async () => {
    await click('.sy-share-native');
    await waitFor("document.querySelector('.sy-share-status').textContent==='分享已交给系统'");
    await evaluate("window.__nativeMode='cancel';document.querySelector('.sy-share-status').textContent=''");
    await click('.sy-share-native');
    assert.equal(await evaluate("document.querySelector('.sy-share-status').textContent"), '');
    await evaluate("window.__nativeMode='error'"); await click('.sy-share-native');
    await waitFor("document.querySelector('.sy-share-status').textContent.includes('系统分享未完成')");
    const calls = await evaluate('window.__nativeCalls');
    assert.equal(calls.length, 3);
    assert.ok(calls.every((x) => x.url === new URL('/', base).href));
  });
  await check('Escape restores focus; hidden panel is inert; keyboard reopens it', async () => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await waitFor("document.querySelector('.sy-share-btn').getAttribute('aria-expanded')==='false'");
    assert.equal(await evaluate("document.activeElement.className"), 'sy-share-btn');
    assert.equal(await evaluate("document.querySelector('.sy-share-panel').inert"), true);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
    await waitFor("document.activeElement.matches('.sy-share-social')");
    await evaluate("document.querySelector('header .brand').focus()"); await delay(120);
    assert.equal(await evaluate("document.querySelector('.sy-share-btn').getAttribute('aria-expanded')"), 'false');
  });
  await check('Hover remains open while moving from button into floating panel', async () => {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await evaluate("document.querySelector('.sy-share-btn').scrollIntoView({block:'center',behavior:'instant'})");
    const r = await evaluate("(()=>{const r=document.querySelector('.sy-share-btn').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...r }); await delay(750);
    const p = await evaluate("(()=>{const r=document.querySelector('.sy-share-panel').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+25}})()");
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p }); await delay(400);
    assert.equal(await evaluate("document.querySelector('.sy-share-btn').getAttribute('aria-expanded')"), 'true');
    await shot('share-home-open-1440.png');
    await click('header .brand'); await waitFor("Boolean(document.querySelector('.sy-share-btn'))");
  });
  const data = await (await fetch(`${base}/api/resources?pageSize=1`)).json();
  const resource = data.items[0]; assert.ok(resource);
  await send('Page.navigate', { url: `${base}/resources/${resource.id}?token=test-only#comments` });
  await waitFor("Boolean(document.querySelector('.sy-share-btn'))");
  await check('Resource sharing uses its own canonical URL and database title', async () => {
    await open();
    assert.equal(await evaluate("document.querySelector('.sy-share-url').value"), `${new URL(base).origin}/resources/${resource.id}`);
    assert.equal(await evaluate("new URL(document.querySelector('[data-network=x]').href).searchParams.get('text')"), resource.name);
    await shot('share-resource-open-1440.png');
  });
  await check('Touch layouts at 390/320 keep the portal within viewport', async () => {
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    touchMode = true;
    for (const width of [390, 320]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true });
      await delay(180); await open();
      const bounds = await evaluate("(()=>{const r=document.querySelector('.sy-share-panel').getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight,scroll:document.documentElement.scrollWidth}})()");
      assert.ok(bounds.left >= 0 && bounds.right <= width + 1 && bounds.top >= 0 && bounds.bottom <= bounds.height + 1, JSON.stringify(bounds));
      assert.ok(bounds.scroll <= width);
      await shot(`share-resource-open-${width}.png`);
      await evaluate("document.querySelector('.sy-share-btn').click()"); await delay(250);
    }
  });
  await check('Reduced motion and print suppress all ornamental animation', async () => {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await open();
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.sy-share-btn')).animationName"), 'none');
    assert.ok(await evaluate("getComputedStyle(document.querySelector('.sy-share-panel')).transitionDuration.split(',').every(t=>parseFloat(t)<=0.001)"));
    await send('Emulation.setEmulatedMedia', { media: 'print' });
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.sy-share')).display"), 'none');
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.sy-share-panel')).display"), 'none');
  });
  await check('No sharing UI is mounted on admin even when a slot is injected', async () => {
    await send('Emulation.setEmulatedMedia', { media: '' });
    await send('Page.navigate', { url: `${base}/admin` });
    await waitFor("document.readyState==='complete'");
    await evaluate("(()=>{const slot=document.createElement('div');slot.setAttribute('data-sy-share','site');document.body.append(slot);const s=document.createElement('script');s.src='/assets/share-ui.js';document.head.append(s)})()");
    await delay(300);
    assert.equal(await evaluate("document.querySelectorAll('.sy-share-btn').length"), 0);
  });
  fs.writeFileSync(path.join(out, 'browser-check.json'), JSON.stringify({ base, checks, blockedUnrelatedIsland: true, nativeShareMocked: true, realClipboardVerified: true }, null, 2));
  console.log(`${checks.length} share behavior checks passed`);
}
main().catch(async (e) => { console.error(e); process.exitCode = 1; if (ws && ws.readyState === WebSocket.OPEN) { try { await shot('failure.png'); } catch {} } }).finally(async () => {
  if (ws && ws.readyState === WebSocket.OPEN) { try { await send('Browser.close'); } catch {} ws.close(); }
  if (browser) browser.kill();
});
