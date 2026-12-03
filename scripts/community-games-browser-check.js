'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');


const base = process.env.CHECK_BASE || 'http://127.0.0.1:4173';
let appServer;
let fixtureDir;
const uploadRequests=[];
const uploadResponses=[];
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'evidence/community-games', process.env.CHECK_BASE ? 'online' : 'local');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [], pending = new Map(), writes = [];
let libraryTotal = 0;
let browser, ws, sequence = 0;
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout ${method}`)); }, 60000);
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

async function main(){ fs.mkdirSync(out,{recursive:true});
  const profile = fs.mkdtempSync('D:\\Temp\\sy-stars-check-');
  browser = cp.spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=9401', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let tabs;
  for (let i = 0; i < 200; i++) { try { tabs = await (await fetch('http://127.0.0.1:9401/json/list')).json(); if (tabs.some((t) => t.type === 'page')) break; } catch {} await sleep(100); }
  assert.ok(tabs);
  ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  ws.addEventListener('message', (event) => {
    const r = JSON.parse(event.data), p = pending.get(r.id);
    if(r.method==='Network.requestWillBeSent'&&new URL(r.params.request.url).pathname==='/api/visitor/avatar'){
      const req=r.params.request;uploadRequests.push({contentType:Object.entries(req.headers).find(([key])=>key.toLowerCase()==='content-type')?.[1],postDataLength:req.postData?.length??null});
    }
    if(r.method==='Network.responseReceived'&&new URL(r.params.response.url).pathname==='/api/visitor/avatar') uploadResponses.push(r.params.response.status);

    if (p) { pending.delete(r.id); if (r.error) p.reject(new Error(r.error.message)); else p.resolve(r.result); }
    if (r.method === 'Network.requestWillBeSent' && !['GET', 'HEAD', 'OPTIONS'].includes(r.params.request.method)) writes.push({ method: r.params.request.method, path: new URL(r.params.request.url).pathname });
  });
  await send('Page.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });


const checked=[];
for(const name of ['魔搭社区（ModelScope）','Hugging Face','GitHub','Steam','Epic Games Launcher','Wand（原 WeMod）']){
 const data=await(await fetch(base+'/api/resources?q='+encodeURIComponent(name))).json();const item=data.items.find(x=>x.name===name);assert.ok(item,name);
 await go(base+'/resources/'+item.id);await ev("document.querySelectorAll('*').forEach(n=>{n.style.animationPlayState='paused'})");await until('document.body.innerText.includes('+JSON.stringify(name)+')');
 await until("Array.from(document.images).some(i=>i.src.includes('/media/icons/')&&i.complete&&i.naturalWidth>0)"); await ev('SY.refreshRenderedIcons()'); assert.equal(await ev("document.querySelector('.detail-icon-img').getAttribute('src')"),item.iconUrl);
 for(const width of [1440,390]){await send('Emulation.setDeviceMetricsOverride',{width,height:960,deviceScaleFactor:1,mobile:width<700});assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'));await shot(name.split(' ')[0].toLowerCase()+'-'+width+'.png');}
 checked.push({name,id:item.id,iconRendered:true,widths:[1440,390]});
}
assert.equal(writes.length,0);fs.writeFileSync(path.join(out,'browser-check.json'),JSON.stringify({checked,readOnly:true,writes},null,2));console.log(JSON.stringify(checked));
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{if(ws&&ws.readyState===WebSocket.OPEN){try{await send('Browser.close')}catch{}ws.close()}if(browser)browser.kill()});
