'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const base = process.argv[2] || 'http://127.0.0.1:4173';
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'evidence/shared-star-background', process.argv[3] || 'local');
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
async function go(url) { await send('Page.navigate', { url }); await until("document.readyState==='complete' && Boolean(document.querySelector('#identity-btn'))"); }
const layer = "getComputedStyle(document.querySelector('.sy-home-stars__near'))";
async function main() {
  fs.mkdirSync(out, { recursive: true });
  const profile = fs.mkdtempSync('D:\\Temp\\sy-stars-check-');
  browser = cp.spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=9379', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let tabs;
  for (let i = 0; i < 200; i++) { try { tabs = await (await fetch('http://127.0.0.1:9379/json/list')).json(); if (tabs.some((t) => t.type === 'page')) break; } catch {} await sleep(100); }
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
  await go(base + '/');
  libraryTotal = (await (await fetch(base + '/api/resources?pageSize=1')).json()).total;
  await until("document.querySelector('#home-stars')?.dataset.ready==='true'");
  await check('Original cube host and effect entry remain; real three-layer stars are decorative', async () => {
    assert.equal(await ev("document.querySelectorAll('[data-cubes-grid]').length"), 1);
    assert.equal(await ev("Boolean(document.querySelector('script[src=\"/assets/effects/island.js\"]'))"), true);
    assert.equal(await ev("document.querySelector('#home-stars').getAttribute('aria-hidden')"), 'true');
    assert.equal(await ev("getComputedStyle(document.querySelector('#home-stars')).pointerEvents"), 'none');
    assert.deepEqual(await ev("Array.from(document.querySelector('#home-stars').children,n=>({w:getComputedStyle(n).width,d:getComputedStyle(n).animationDuration}))"), [{w:'1px',d:'50s'},{w:'2px',d:'100s'},{w:'3px',d:'150s'}]);
  });
  await check('Stars animate without manual control; old preference is retired', async () => {
    assert.equal(await ev("document.querySelector('#home-stars-motion')"), null);
    const a = await ev(`${layer}.transform`); await sleep(400); assert.notEqual(await ev(`${layer}.transform`), a);
    await ev("localStorage.setItem('sy.homeStars.paused','1')");
    await send('Page.reload', { ignoreCache:true }); await until("document.querySelector('#home-stars')?.dataset.ready==='true'");
    assert.equal(await ev("localStorage.getItem('sy.homeStars.paused')"), null);
    assert.equal(await ev(`${layer}.animationPlayState`), 'running');
    assert.equal(await ev("getComputedStyle(document.querySelector('[data-cubes-grid]')).maskComposite.split(',')[0]"), 'intersect');
    assert.ok((await ev("getComputedStyle(document.querySelector('[data-cubes-grid]')).maskImage")).includes('linear-gradient'));
  });
  await check('Welcome and page-visibility events pause and restore the stars', async () => {
    await ev("document.dispatchEvent(new CustomEvent('sy-welcome-toggle',{detail:{open:true}}))"); assert.equal(await ev(`${layer}.animationPlayState`), 'paused');
    await ev("document.dispatchEvent(new CustomEvent('sy-welcome-toggle',{detail:{open:false}}))"); assert.equal(await ev(`${layer}.animationPlayState`), 'running');
    await ev("Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'))"); assert.equal(await ev(`${layer}.animationPlayState`), 'paused');
    await ev("delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))"); assert.equal(await ev(`${layer}.animationPlayState`), 'running');
  });
  await check('Home title and controls stay readable with cube/star layers present', async () => {
    assert.equal(await ev("getComputedStyle(document.querySelector('.hero-title')).color"), 'rgb(244, 247, 252)');
    assert.equal(await ev("getComputedStyle(document.querySelector('#home-q')).color"), 'rgb(255, 255, 255)');
    if (libraryTotal > 0) await until("document.querySelectorAll('.sy-neon-card').length>0");
    else await until("Boolean(document.querySelector('#latest-list .empty'))");
    await sleep(900); await shot('home-1440.png');
    await ev("(document.querySelector('#featured').hidden?document.querySelector('#latest'):document.querySelector('#featured')).scrollIntoView({block:'start',behavior:'instant'})"); await sleep(250); await shot('resources-1440.png');
    await ev("scrollTo({top:0,behavior:'instant'})");
  });
  await check('Original search still works on the homepage', async () => {
    const expected = await (await fetch(base + '/api/resources?q=Excalidraw&pageSize=6')).json();
    await ev("document.querySelector('#home-q').value='Excalidraw';document.querySelector('#home-search').requestSubmit()");
    await until("location.search.includes('q=Excalidraw') && document.querySelector('#latest-list').getAttribute('aria-busy')!=='true'");
    if (expected.total > 0) await until("document.querySelectorAll('#latest-list .res').length>0");
    else await until("Boolean(document.querySelector('#latest-list .empty'))");
    assert.equal(await ev("document.querySelectorAll('#latest-list .res').length"), expected.items.length);
    assert.equal(await ev("Boolean(document.querySelector('[data-cubes-grid]'))"), true);
    await go(base + '/'); await until("document.querySelector('#home-stars')?.dataset.ready==='true'");
  });
  await check('Share and identity dialogs retain their own readable surfaces', async () => {
    await until("Boolean(document.querySelector('.sy-share-btn'))"); await ev("document.querySelector('.sy-share-btn').click()");
    assert.equal(await ev("document.querySelector('.sy-share-btn').getAttribute('aria-expanded')"), 'true');
    await ev("document.querySelector('.sy-share-btn').click();document.querySelector('#identity-btn').click();Array.from(document.querySelectorAll('#identity-pop button')).find(b=>b.textContent.includes('创建我的身份')).click()");
    assert.equal(await ev("getComputedStyle(document.querySelector('.identity-modal .modal-head')).backgroundColor"), 'rgb(255, 255, 255)');
    assert.equal(await ev("getComputedStyle(document.querySelector('.identity-modal .modal-close')).borderRadius"), '50%');
    await ev("document.querySelector('.identity-modal .modal-close').click()");
  });
  await check('Reduced motion is static and mobile has no horizontal overflow', async () => {
    await send('Emulation.setEmulatedMedia', { features: [{name:'prefers-reduced-motion',value:'reduce'}] });
    assert.equal(await ev(`${layer}.animationName`), 'none');
    await until("document.querySelector('#home-stars').dataset.paused==='true'");
    await send('Emulation.setEmulatedMedia', { features: [{name:'prefers-reduced-motion',value:'no-preference'}] });
    await until("document.querySelector('#home-stars').dataset.paused==='false'");
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    for (const width of [390,320]) {
      await send('Emulation.setDeviceMetricsOverride', {width,height:844,deviceScaleFactor:1,mobile:true}); await sleep(150);
      assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'));
      assert.equal(await ev("Boolean(document.querySelector('[data-cubes-grid]'))"), true);
      await shot(`home-${width}.png`);
    }
  });
  await check('With JavaScript disabled, background and original grid fallback remain', async () => {
    await send('Emulation.setScriptExecutionDisabled', {value:true}); await send('Page.navigate', {url:base+'/'}); await sleep(1400);
    await send('Emulation.setScriptExecutionDisabled', {value:false});
    assert.equal(await ev("Boolean(document.querySelector('#home-stars'))"), true);
    assert.equal(await ev("document.querySelector('#home-stars-motion')"), null);
    assert.equal(await ev("Boolean(document.querySelector('[data-cubes-grid]'))"), true);
  });
  await check('All public pages share stars, readable headings and mobile navigation', async () => {
    const data = await (await fetch(base + '/api/resources?pageSize=1')).json();
    const routes=['/websites','/software','/about','/submit'];
    if(data.items.length) routes.push('/resources/'+data.items[0].id);
    for(const route of routes){
      await send('Emulation.setDeviceMetricsOverride',{width:1440,height:960,deviceScaleFactor:1,mobile:false});
      await go(base+route); await until("document.querySelector('#home-stars')?.dataset.ready==='true'");
      if(route.startsWith('/resources/')) await until("Boolean(document.querySelector('.detail-main'))");
      assert.equal(await ev("document.querySelector('#home-stars').children.length"),3);
      assert.equal(await ev("document.querySelector('#home-stars-motion')"),null);
      assert.equal(await ev("getComputedStyle(document.querySelector('h1')).color"),'rgb(244, 247, 252)');
      assert.equal(await ev("getComputedStyle(document.querySelector('main'),'::before').display"),'none');
      if(route==='/websites'||route==='/software') {
        const expected=await (await fetch(base+'/api/resources?type='+(route==='/websites'?'website':'software')+'&q=Excalidraw&pageSize=12')).json();
        await ev("document.querySelector('input[name=q]').value='Excalidraw';document.querySelector('input[name=q]').form.requestSubmit()");
        await until("location.search.includes('q=Excalidraw') && !document.querySelector('#list-status').textContent.includes('正在')");
        await until("document.querySelector('#results').textContent.includes('Excalidraw')||Boolean(document.querySelector('#results .empty'))");
        assert.equal(await ev("document.querySelectorAll('#results .res').length"),expected.items.length);
        await go(base+route);await until("document.querySelector('#home-stars')?.dataset.ready==='true'");
      }
      await sleep(450); await shot(route.replaceAll('/','-')+'-1440.png');
      if(route==='/about') assert.equal(await ev("getComputedStyle(document.querySelector('.article p')).color"),'rgb(208, 219, 234)');
      if(route==='/submit') assert.equal(await ev("getComputedStyle(document.querySelector('.submit-form label')).color"),'rgb(11, 29, 58)');
      for(const width of [390,320]){
        await send('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:true});await sleep(150);
        assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'),route+' overflow at '+width);
        await ev("document.querySelector('.nav-toggle').click()");
        assert.equal(await ev("document.querySelector('.nav-toggle').getAttribute('aria-expanded')"),'true');
        await ev("document.querySelector('.nav-toggle').click()");
        await shot(route.replaceAll('/','-')+'-'+width+'.png');
      }
    }
    if(data.items.length){
      await send('Emulation.setScriptExecutionDisabled',{value:true});
      await send('Page.navigate',{url:base+'/resources/'+data.items[0].id});await sleep(1800);
      await send('Emulation.setScriptExecutionDisabled',{value:false});
      assert.equal(await ev("getComputedStyle(document.querySelector('.detail-static > h1')).color"),'rgb(244, 247, 252)');
      assert.equal(await ev("getComputedStyle(document.querySelector('.detail-static > .prose')).color"),'rgb(208, 219, 234)');
      await shot('detail-no-js-320.png');
    }
    const admin=await (await fetch(base+'/admin/')).text();
    assert.ok(!admin.includes('home-stars.css')&&!admin.includes('id="home-stars"'));
    assert.deepEqual(writes,[]);
  });
  fs.writeFileSync(path.join(out,'browser-check.json'), JSON.stringify({base,libraryTotal,checks:results,writes,visibilityEventSimulated:true},null,2));
  console.log(`${results.length} checks passed, original cube preserved, zero write requests`);
}
main().catch(async (err) => {console.error(err);process.exitCode=1;if(ws&&ws.readyState===WebSocket.OPEN){try{await shot('failure.png');}catch{}}}).finally(async()=>{if(ws&&ws.readyState===WebSocket.OPEN){try{await send('Browser.close');}catch{}ws.close();}if(browser)browser.kill();});
