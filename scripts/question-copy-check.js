'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const base = process.argv.includes('--base') ? process.argv[process.argv.indexOf('--base')+1] : process.argv[2] || 'http://127.0.0.1:4173';
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'evidence/question-copy', base.includes('127.0.0.1') ? 'local' : 'prod');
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
  browser = cp.spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=9391', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let tabs;
  for (let i = 0; i < 200; i++) { try { tabs = await (await fetch('http://127.0.0.1:9391/json/list')).json(); if (tabs.some((t) => t.type === 'page')) break; } catch {} await sleep(100); }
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

  const pages=[
    ['/', '想找个好用的工具？', '查找网站与 Android、Windows 软件，了解用途，再前往官网'],
    ['/websites','有什么网站能帮上忙？','按用途浏览，也可以直接搜索名称'],
    ['/software','想找哪一类软件？','选择 Android 或 Windows，再按用途筛选'],
    ['/about','拾用是做什么的？','这里整理网站和软件的用途介绍，并提供官方入口'],
    ['/submit','有好用的网站或软件想推荐？','填上名称、用途和官方地址，审核通过后会收录到站内']
  ];
  await check('Approved question headlines render on all five public pages with readable layouts',async()=>{
    for(const width of [1440,390,320])for(const [route,title,description] of pages){
      await send('Emulation.setDeviceMetricsOverride',{width,height:960,deviceScaleFactor:1,mobile:width<700});
      await go(base+route);await sleep(700);
      assert.equal(await ev(String.raw`document.querySelector('h1').textContent.replace(/\s/g,'')`),title.replace(/\s/g,''));
      assert.ok(await ev(`document.body.innerText.includes(${JSON.stringify(description)})`));
      assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'),route+' overflow '+width);
      const bounds=await ev("(()=>{const r=document.querySelector('h1').getBoundingClientRect();return {left:r.left,right:r.right,width:innerWidth}})()");
      assert.ok(bounds.left>=0 && bounds.right<=bounds.width,route+' headline overflow');
      assert.ok(!await ev("/一眼看清|值得用的资源|软件信息清晰|把值得一用的资源/.test(document.body.innerText)"));
      if(route==='/'){
        assert.equal(await ev("document.querySelector('[data-site-description]').textContent"),description);
        assert.equal(await ev("document.querySelector('meta[name=description]').content"),description);
        assert.equal(await ev("document.querySelector('#home-search label').textContent"),'你想用工具做什么？');
        assert.equal(await ev("document.querySelector('#results-title').textContent"),'这里有哪些工具？');
      }
      await shot((route==='/'?'home':route.slice(1))+'-'+width+'.png');
    }
  });
  await check('SEO, saved defaults and cards use the same wording after reload',async()=>{
    const settings=(await(await fetch(base+'/api/settings')).json()).settings;
    assert.equal(settings.tagline,'网站与软件目录');assert.equal(settings.description,pages[0][2]);
    const html=await(await fetch(base+'/')).text();
    assert.ok(html.includes('<title data-title-home>拾用 · 网站与软件目录</title>'));
    assert.ok(html.includes('property="og:description" content="'+pages[0][2]+'"'));
    await go(base+'/');
    assert.equal(await ev("document.querySelector('.sy-corners-card').textContent"),'少了你常用的工具？');
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
    await ev("document.querySelector('.sy-corners-card').focus()");await sleep(600);
    assert.equal(await ev("getComputedStyle(document.querySelector('.sy-corners-card'),'::after').content"),'"推荐给拾用"');
    await go(base+'/about');assert.equal(await ev("document.querySelector('.sy-brand-bottom-text').textContent"),'这里收录些什么？');
    await go(base+'/submit');assert.equal(await ev("document.querySelector('.sy-cyber-prompt').textContent"),'有工具想推荐？');
    assert.equal(await ev("document.querySelector('.sy-cyber-title').textContent"),'告诉我们');
  });
  await check('Resource conversation uses a specific question and keeps guest restrictions',async()=>{
    const resources=await(await fetch(base+'/api/resources?pageSize=1')).json();
    libraryTotal=resources.total;
    if(resources.items.length){
      await go(base+'/resources/'+resources.items[0].id);await until("!document.querySelector('#comments').hidden");
      assert.equal(await ev("document.querySelector('#comments-title').textContent"),'你用过这个工具吗？');
      assert.equal(await ev("document.querySelector('.comment-form h3').textContent"),'写留言');
      await ev("document.querySelector('#comments').scrollIntoView({block:'start',behavior:'instant'})");
      await shot('resource-comments-320.png');
    }
    assert.deepEqual(writes,[]);
  });
  fs.writeFileSync(path.join(out,'browser-check.json'),JSON.stringify({base,libraryTotal,checks:results,writes,detailVerified:libraryTotal>0},null,2));
  console.log(results.length+' groups passed; zero browser write requests');
}
main().catch(async (err) => {console.error(err);process.exitCode=1;if(ws&&ws.readyState===WebSocket.OPEN){try{await shot('failure.png');}catch{}}}).finally(async()=>{if(ws&&ws.readyState===WebSocket.OPEN){try{await send('Browser.close');}catch{}ws.close();}if(browser)browser.kill();});
