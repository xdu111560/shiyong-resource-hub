'use strict';

// Behavioral browser checks for the header logo; uses the project's existing Chrome/CDP convention.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const base = process.argv[2] || 'http://127.0.0.1:4173';
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'evidence', 'logo-interaction');
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const port = 9349;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
let browser;
let ws;
let count = 0;
const pending = new Map();

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++count;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
    pending.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); }, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result.value;
}

async function waitFor(expression) {
  for (let i = 0; i < 80; i++) {
    if (await evaluate(expression)) return;
    await sleep(100);
  }
  throw new Error(`Browser condition timed out: ${expression}`);
}

async function check(name, run) {
  await run();
  results.push({ name, passed: true });
  console.log(`PASS ${name}`);
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const profile = fs.mkdtempSync(path.join('D:\\Temp\\', 'sy-logo-check-'));
  browser = cp.spawn(chromePath, ['--headless=new', '--no-first-run', '--no-default-browser-check', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  browser.on('error', (err) => console.error(err.message));
  let tabs;
  for (let i = 0; i < 80; i++) {
    try { tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (tabs.some((x) => x.type === 'page')) break; } catch {}
    await sleep(100);
  }
  const target = tabs && tabs.find((x) => x.type === 'page');
  assert.ok(target, 'Chrome debugging page exists');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const handler = pending.get(message.id);
    if (!handler) return;
    pending.delete(message.id);
    if (message.error) handler.reject(new Error(message.error.message));
    else handler.resolve(message.result);
  });
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${base}/websites` });
  await waitFor("Boolean(document.querySelector('.sy-logo-visual') && getComputedStyle(document.querySelector('.sy-logo-visual')).isolation === 'isolate')");

  const rect = await evaluate("(()=>{const r=document.querySelector('header .brand').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()");
  const imageHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'public/assets/logo.svg'))).digest('hex');
  const originalName = await evaluate("document.querySelector('header .brand').textContent.trim()");
  const visualStyle = "getComputedStyle(document.querySelector('.sy-logo-visual')).transform";
  let firstTransform;
  await check('Pointer changes tilt while the header hit area stays fixed', async () => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x + 3, y: rect.y + 3 });
    await sleep(220);
    firstTransform = await evaluate(visualStyle);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x + rect.width - 3, y: rect.y + rect.height - 3 });
    await sleep(220);
    assert.notEqual(await evaluate(visualStyle), firstTransform);
    const current = await evaluate("(()=>{const r=document.querySelector('header .brand').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()");
    assert.deepEqual(current, rect);
    assert.equal(await evaluate("document.querySelector('header .brand').hasAttribute('data-logo-active')"), true);
    const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1440, height: 125, scale: 1 } });
    fs.writeFileSync(path.join(out, 'header-hover-1440.png'), Buffer.from(shot.data, 'base64'));
  });
  await check('Pointer leave clears state and transform variables', async () => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 700, y: 240 });
    await sleep(450);
    assert.equal(await evaluate("document.querySelector('header .brand').hasAttribute('data-logo-active')"), false);
    assert.equal(await evaluate("document.querySelector('.sy-logo-visual').style.getPropertyValue('--sy-logo-rx')"), '');
    assert.equal(await evaluate("document.querySelector('.sy-logo-visual').style.getPropertyValue('--sy-logo-x')"), '');
  });
  await check('Reduced motion is static even when preference changes during hover', async () => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x + 4, y: rect.y + 4 });
    await sleep(150);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await sleep(150);
    assert.equal(await evaluate(visualStyle), 'none');
    assert.equal(await evaluate("document.querySelector('header .brand').hasAttribute('data-logo-active')"), false);
  });
  await check('Keyboard activation still navigates home; identity controls remain separate', async () => {
    await evaluate("document.querySelector('header .brand').focus()");
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await waitFor("location.pathname==='/' && Boolean(document.querySelector('.sy-logo-visual'))");
    assert.equal(await evaluate("document.querySelectorAll('header .sy-logo-visual').length"), 1);
    assert.equal(await evaluate("document.querySelector('header .brand').textContent.trim()"), originalName);
  });
  await check('Touch viewport has static logo and no horizontal overflow', async () => {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await sleep(250);
    assert.equal(await evaluate(visualStyle), 'none');
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
    const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 390, height: 140, scale: 1 } });
    fs.writeFileSync(path.join(out, 'header-touch-390.png'), Buffer.from(shot.data, 'base64'));
  });
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'public/assets/logo.svg'))).digest('hex'), imageHash);
  fs.writeFileSync(path.join(out, 'browser-check.json'), JSON.stringify({ base, checks: results, logoSha256: imageHash }, null, 2));
  console.log(`${results.length} browser checks passed; logo SHA-256 ${imageHash}`);
}

main().catch((err) => { console.error(err); process.exitCode = 1; }).finally(async () => {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try { await send('Browser.close'); } catch {}
    ws.close();
  }
  if (browser) browser.kill();
});
