'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const base = process.argv[2] || 'http://127.0.0.1:4173';
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'evidence/editorial-ui-cards', process.argv[3] || 'local');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [], pending = new Map(), writes = [];
let libraryTotal = 0;
let browser, ws, sequence = 0;
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout ${method}`)); }, 15000);
    pending.set(id, { resolve: (r) => { clearTimeout(timer); resolve(r); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function ev(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result.value;
}
async function until(expression) { for (let i = 0; i < 150; i++) { if (await ev(expression)) return; await sleep(100); } throw new Error(`Timeout: ${expression}`); }
async function check(name, fn) { await fn(); results.push({ name, passed: true }); console.log(`PASS ${name}`); }
async function shot(name) { const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); fs.writeFileSync(path.join(out, name), Buffer.from(r.data, 'base64')); }
async function go(url) { await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:0,y:0}); await send('Page.navigate', { url }); await until("document.readyState==='complete' && Boolean(document.querySelector('#identity-btn'))"); await sleep(1100); }
const layer = "getComputedStyle(document.querySelector('.sy-home-stars__near'))";
async function main() {
  fs.mkdirSync(out, { recursive: true });
  const profile = fs.mkdtempSync('D:\\Temp\\sy-stars-check-');
  browser = cp.spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=9383', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let tabs;
  for (let i = 0; i < 200; i++) { try { tabs = await (await fetch('http://127.0.0.1:9383/json/list')).json(); if (tabs.some((t) => t.type === 'page')) break; } catch {} await sleep(100); }
  assert.ok(tabs);
  ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  ws.addEventListener('message', (event) => {
    const r = JSON.parse(event.data), p = pending.get(r.id);
    if (p) { pending.delete(r.id); if (r.error) p.reject(new Error(r.error.message)); else p.resolve(r.result); }
    if (r.method === 'Network.requestWillBeSent' && !['GET', 'HEAD', 'OPTIONS'].includes(r.params.request.method)) writes.push({ method: r.params.request.method, path: new URL(r.params.request.url).pathname });
  });
  await send('Page.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });

  const points={};
  async function hover(selector){
    await ev(`document.querySelector('${selector}').scrollIntoView({block:'center',behavior:'instant'})`);
    const p=await ev(`(()=>{const r=document.querySelector('${selector}').getBoundingClientRect();return {x:r.x+r.width*.25,y:r.y+r.height*.25}})()`);
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',...p});await sleep(1300);
  }
  await check('Submission cyber card replaces illustration and all 25 tracker zones exist',async()=>{
    await go(base+'/submit');
    assert.equal(await ev("document.querySelectorAll('.sy-cyber-tracker').length"),25);
    assert.equal(await ev("document.querySelector('img[src*=ill-submit]')"),null);
    await shot('submit-default-1440.png');
    await hover('.sy-cyber-container');
    assert.ok(Number(await ev("getComputedStyle(document.querySelector('.sy-cyber-title')).opacity"))>.9);
    assert.notEqual(await ev("getComputedStyle(document.querySelector('.sy-cyber-card')).transform"),'none');
    await shot('submit-hover-1440.png');
    const transforms=[];
    for(const [rx,ry] of [[.1,.1],[.9,.1],[.1,.9],[.9,.9]]){
      const pos=await ev(`(()=>{const r=document.querySelector('.sy-cyber-container').getBoundingClientRect();return {x:r.x+r.width*${rx},y:r.y+r.height*${ry}}})()`);
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',...pos});await sleep(350);
      assert.ok(await ev(`document.elementFromPoint(${pos.x},${pos.y}).classList.contains('sy-cyber-tracker')`));
      transforms.push(await ev("getComputedStyle(document.querySelector('.sy-cyber-card')).transform"));
    }
    assert.equal(new Set(transforms).size,4);
    await ev("document.querySelector('.sy-cyber-container').click()");
    assert.equal(await ev('document.activeElement.id'),'sub-name');
    await ev("document.querySelector('input[name=type][value=software]').click()");
    assert.equal(await ev("document.querySelector('#sub-version').closest('[data-when]').hidden"),false);
    await ev("document.querySelector('#submit-form').requestSubmit()");await sleep(200);
    assert.ok(await ev("!document.querySelector('#submit-error').hidden"));
    await shot('submit-validation-1440.png');
  });
  await check('Brand card uses unchanged original logo and expands with gold border',async()=>{
    await go(base+'/about');
    assert.equal(await ev("document.querySelector('img[src*=ill-about]')"),null);
    assert.equal(await ev("document.querySelector('.sy-brand-mark').getAttribute('src')"),'/assets/logo.svg');
    await shot('about-default-1440.png');
    await hover('.sy-brand-card');
    assert.equal(await ev("getComputedStyle(document.querySelector('.sy-brand-border')).opacity"),'1');
    assert.equal(await ev("getComputedStyle(document.querySelector('.sy-brand-logo')).width"),'110px');
    await shot('about-hover-1440.png');
    await ev("document.querySelector('.sy-brand-card').click()");await sleep(250);
    assert.equal(await ev('location.hash'),'#standards');
  });
  await check('Corner card reveals overlay; original home stars and cubes remain',async()=>{
    await go(base+'/');await until("Boolean(document.querySelector('.sy-corners-card'))");
    assert.ok(await ev("Boolean(document.querySelector('[data-cubes-grid]'))&&Boolean(document.querySelector('#home-stars'))"));
    await ev("document.querySelector('.sy-corners-card').scrollIntoView({block:'center',behavior:'instant'})");await sleep(250);await shot('corners-default-1440.png');
    await hover('.sy-corners-card');
    assert.equal(await ev("getComputedStyle(document.querySelector('.sy-corners-card'),'::after').content"),'"分享你的发现"');
    assert.equal(await ev("document.querySelector('.sy-corners-card').getAttribute('href')"),'/submit');
    await shot('corners-hover-1440.png');
  });
  await check('Keyboard focus, reduced motion and visibility pause work',async()=>{
    for(const [route,selector] of [['/submit','.sy-cyber-container'],['/about','.sy-brand-card'],['/','.sy-corners-card']]){
      await go(base+route);await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:0,y:0});
      await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
      await ev(`document.querySelector('${selector}').focus()`);
      assert.ok(await ev(`document.querySelector('${selector}').matches(':focus-visible')`));
      assert.equal(await ev(`getComputedStyle(document.querySelector('${selector}')).outlineWidth`),'3px');
    }
    await go(base+'/submit');await hover('.sy-cyber-container');
    await ev("Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'))");
    assert.equal(await ev("getComputedStyle(document.querySelector('.sy-cyber-scan-line')).animationPlayState"),'paused');
    await ev("delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))");
    await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    assert.equal(await ev("getComputedStyle(document.querySelector('.sy-cyber-scan-line')).animationName"),'none');
    await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
  });
  await check('320px and 390px mobile pages keep cards, navigation and forms usable',async()=>{
    await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
    for(const width of [390,320])for(const route of ['/submit','/about','/']){
      await send('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:true});
      await go(base+route);await sleep(250);
      assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'),route+' '+width);
      await ev("document.querySelector('.nav-toggle').click()");
      assert.equal(await ev("document.querySelector('.nav-toggle').getAttribute('aria-expanded')"),'true');
      await ev("document.querySelector('.nav-toggle').click()");
      const selector=route==='/submit'?'.sy-cyber-container':route==='/about'?'.sy-brand-card':'.sy-corners-card';
      await ev(`document.querySelector('${selector}').scrollIntoView({block:'center',behavior:'instant'})`);await sleep(250);
      await shot((route==='/'?'home':route.slice(1))+'-'+width+'.png');
      const point=await ev(`(()=>{const r=document.querySelector('${selector}').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
      await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...point,radiusX:1,radiusY:1}]});
      await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await sleep(250);
      if(route==='/submit') assert.equal(await ev('document.activeElement.id'),'sub-name');
      else if(route==='/about') assert.equal(await ev('location.hash'),'#standards');
      else await until("location.pathname==='/submit'");
    }
    assert.deepEqual(writes,[]);
  });
  fs.writeFileSync(path.join(out,'browser-check.json'),JSON.stringify({base,checks:results,writes,visibilityEventSimulated:true},null,2));
  console.log(results.length+' groups passed, zero server write requests');
}
main().catch(async (err) => {console.error(err);process.exitCode=1;if(ws&&ws.readyState===WebSocket.OPEN){try{await shot('failure.png');}catch{}}}).finally(async()=>{if(ws&&ws.readyState===WebSocket.OPEN){try{await send('Browser.close');}catch{}ws.close();}if(browser)browser.kill();});
