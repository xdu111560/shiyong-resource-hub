'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const base = process.argv[2] || 'http://127.0.0.1:4173';
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'evidence/home-search-input', process.argv[3] || 'local');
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
  browser = cp.spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=9393', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let tabs;
  for (let i = 0; i < 200; i++) { try { tabs = await (await fetch('http://127.0.0.1:9393/json/list')).json(); if (tabs.some((t) => t.type === 'page')) break; } catch {} await sleep(100); }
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

  await go(base+'/'); await until("Boolean(document.querySelector('.sy-search-filter-icon .select-trigger'))");
  await check('Source field keeps dark surface, six decorative layers and live hover/focus transitions',async()=>{
    assert.equal(await ev("getComputedStyle(document.querySelector('#home-q')).backgroundColor"),'rgb(1, 2, 1)');
    assert.equal(await ev("getComputedStyle(document.querySelector('#home-q')).color"),'rgb(255, 255, 255)');
    assert.equal(await ev("document.querySelectorAll('.sy-search-poda > div[aria-hidden]').length"),6);
    await shot('default-1440.png');
    const point=await ev("(()=>{const r=document.querySelector('.sy-search-poda').getBoundingClientRect();return {x:r.x+30,y:r.y+20}})()");
    const before=await ev("getComputedStyle(document.querySelector('.sy-search-border'),'::before').transform");
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});await sleep(2200);
    assert.notEqual(await ev("getComputedStyle(document.querySelector('.sy-search-border'),'::before').transform"),before);
    await shot('hover-1440.png');
    await ev("document.querySelector('#home-q').focus()");await sleep(500);
    assert.equal(await ev("getComputedStyle(document.querySelector('.sy-search-input-mask')).display"),'none');
    assert.equal(await ev("getComputedStyle(document.querySelector('.sy-search-poda')).outlineWidth"),'2px');
    await shot('focus-1440.png');
  });
  await check('New submit button keeps the source diagonal wipe and text movement',async()=>{
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:0,y:0});await ev("document.activeElement.blur()");await sleep(300);
    await shot('button-default-1440.png');
    const p=await ev("(()=>{const r=document.querySelector('.sy-search-submit').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',...p});await sleep(350);
    assert.equal(await ev("getComputedStyle(document.querySelector('.sy-search-submit'),'::before').getPropertyValue('--progress').trim()"),'100%');
    assert.equal(await ev("getComputedStyle(document.querySelector('.sy-search-submit-text')).animationName"),'sy-search-move-up-alternate');
    assert.equal(await ev("getComputedStyle(document.querySelector('.sy-search-submit-container')).mixBlendMode"),'difference');
    await shot('button-hover-1440.png');
  });
  await check('Typing, Enter, type menu, search button, URL back and clear retain real results',async()=>{
    const expected=await(await fetch(base+'/api/resources?q=Excalidraw&pageSize=6')).json();
    await ev("document.querySelector('#home-q').focus()");await send('Input.insertText',{text:'Excalidraw'});
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    await until("location.search.includes('q=Excalidraw') && document.querySelector('#latest-list').getAttribute('aria-busy')!=='true'");
    assert.equal(await ev("document.querySelectorAll('#latest-list .res').length"),expected.items.length);
    await ev("scrollTo({top:0,behavior:'instant'});document.querySelector('.sy-search-filter-icon .select-trigger').click()");
    await until("document.querySelector('.sy-search-filter-icon .select-trigger').getAttribute('aria-expanded')==='true'");
    await shot('type-menu-1440.png');
    await ev("document.querySelector('#filter-select-panel-home-type [data-value=software]').click()");
    await until("location.search.includes('type=software') && document.querySelector('#latest-list').getAttribute('aria-busy')!=='true'");
    assert.equal(await ev("document.querySelector('#home-type').value"),'software');
    assert.equal(await ev("document.querySelectorAll('#latest-list .res').length"),0);
    await ev("history.back()");await until("!location.search.includes('type=') && document.querySelector('#home-type').value===''");
    await ev("document.querySelector('#home-q').value='LocalSend';document.querySelector('#home-search button[type=submit]').click()");
    await until("location.search.includes('q=LocalSend') && document.querySelector('#latest-list').getAttribute('aria-busy')!=='true'");
    const sendExpected=await(await fetch(base+'/api/resources?q=LocalSend&pageSize=6')).json();
    assert.equal(await ev("document.querySelectorAll('#latest-list .res').length"),sendExpected.items.length);
    await ev("document.querySelector('#home-q').value='';document.querySelector('#home-search').requestSubmit()");await until("location.search===''");
  });
  await check('Responsive sizes, touch selector, focus and reduced motion remain accessible',async()=>{
    for(const width of [1440,768,390,320]){
      await send('Emulation.setDeviceMetricsOverride',{width,height:960,deviceScaleFactor:1,mobile:width<700});
      await send('Emulation.setTouchEmulationEnabled',{enabled:width<700,maxTouchPoints:1});
      await go(base+'/');await sleep(300);
      assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'),'overflow '+width);
      const rect=await ev("(()=>{const r=document.querySelector('#home-search').getBoundingClientRect();return {width:r.width}})()");assert.ok(rect.width<=680);
      assert.equal(await ev("getComputedStyle(document.querySelector('#home-q')).height"),'56px');
      assert.ok(await ev("(()=>{const a=document.querySelector('.sy-search-poda').getBoundingClientRect(),b=document.querySelector('.sy-search-submit').getBoundingClientRect(),c=document.querySelector('.sy-search-filter-icon').getBoundingClientRect();return b.left>=a.left&&b.right<=a.right&&b.top>=a.top&&b.bottom<=a.bottom&&c.right<=b.left})()"));
      if(width<700){
        const pt=await ev("(()=>{const r=document.querySelector('.sy-search-filter-icon .select-trigger').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
        await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...pt,radiusX:1,radiusY:1}]});await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        await until("document.querySelector('.sy-search-filter-icon .select-trigger').getAttribute('aria-expanded')==='true'");await shot('menu-'+width+'.png');
        await ev("document.querySelector('.sy-search-filter-icon .select-trigger').click()");
      }
      await shot('home-'+width+'.png');
    }
    await ev("document.querySelector('.sy-search-filter-icon .select-trigger').focus()");
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40});
    assert.equal(await ev("document.querySelector('.sy-search-filter-icon .select-trigger').getAttribute('aria-expanded')"),'true');
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    assert.equal(await ev("document.querySelector('.sy-search-filter-icon .select-trigger').getAttribute('aria-expanded')"),'false');
    await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    assert.equal(await ev("getComputedStyle(document.querySelector('.sy-search-filterBorder'),'::before').animationName"),'none');
    assert.equal(await ev("getComputedStyle(document.querySelector('.sy-search-submit-text')).animationName"),'none');
    await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
    await send('Emulation.setScriptExecutionDisabled',{value:true});await send('Page.navigate',{url:base+'/'});await sleep(1600);await send('Emulation.setScriptExecutionDisabled',{value:false});
    assert.ok(await ev("document.querySelector('#home-type').getBoundingClientRect().width>40"));
    assert.equal(await ev("document.querySelector('#home-search').method"),'get');await shot('no-js-320.png');
    const other=await(await fetch(base+'/websites')).text();assert.ok(!other.includes('sy-search-input.css'));
    assert.deepEqual(writes,[]);
  });
  fs.writeFileSync(path.join(out,'browser-check.json'),JSON.stringify({base,checks:results,writes},null,2));console.log(results.length+' groups passed, zero server write requests');
}
main().catch(async (err) => {console.error(err);process.exitCode=1;if(ws&&ws.readyState===WebSocket.OPEN){try{await shot('failure.png');}catch{}}}).finally(async()=>{if(ws&&ws.readyState===WebSocket.OPEN){try{await send('Browser.close');}catch{}ws.close();}if(browser)browser.kill();});
