'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');


const base = 'http://127.0.0.1:4196';
let appServer;
let fixtureDir;
const uploadRequests=[];
const uploadResponses=[];
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'evidence/reliability-rounds', 'local');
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

async function main(){
 fs.mkdirSync(out,{recursive:true});fixtureDir=fs.mkdtempSync('D:/Temp/resource-experience-');process.env.DATA_DIR=path.join(fixtureDir,'data');process.env.UPLOADS_DIR=path.join(fixtureDir,'uploads');
 const db=require('../server/db'),resources=require('../server/resources'),security=require('../server/security');db.initDb();const now=new Date().toISOString();db.q.run('INSERT INTO admins(username,password_hash,created_at,updated_at) VALUES(?,?,?,?)','fixture-admin',security.hashPassword('Fixture-Admin-2026'),now,now);
 const item=resources.createResource({type:'software',name:'体验工具',summary:'一个用于验证收藏、反馈和跨平台入口的工具',status:'published',officialUrl:'https://example.com/',platformLinks:[{platform:'windows',url:'https://example.com/windows'},{platform:'android',url:'https://example.com/android'}]});
 appServer=cp.spawn(process.execPath,['server/index.js'],{cwd:root,env:{...process.env,HOST:'127.0.0.1',PORT:'4196'},windowsHide:true,stdio:'ignore'});
 for(let i=0;i<150;i++){try{if((await fetch(base+'/api/health')).ok)break;}catch{}await sleep(100);}
 const created=await(await fetch(base+'/api/visitor/identities',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({nickname:'体验用户',avatarKind:'builtin',avatarKey:'orbit'})})).json();assert.ok(created.recovery);
   const profile = fs.mkdtempSync('D:\\Temp\\sy-stars-check-');
  browser = cp.spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=9406', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let tabs;
  for (let i = 0; i < 200; i++) { try { tabs = await (await fetch('http://127.0.0.1:9406/json/list')).json(); if (tabs.some((t) => t.type === 'page')) break; } catch {} await sleep(100); }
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


 async function restore(){await ev('SY.visitor.openRestore()');await ev('document.querySelector("#identity-recovery").value='+JSON.stringify(created.recovery));await ev("Array.from(document.querySelectorAll('.identity-modal button')).find(b=>b.textContent==='恢复身份').click()");await until("SY.visitor.current()?.nickname==='体验用户'");}

 await check('Restore file import is private, validates malformed files and fits mobile',async()=>{
  await go(base+'/');await ev('SY.visitor.openRestore()');
  for(const width of [1440,390,320]){await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<700});assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'));await shot('restore-'+width+'.png');}
  await ev("(()=>{const d=new DataTransfer();d.items.add(new File(['bad file'],'bad.txt',{type:'text/plain'}));const f=document.querySelector('#identity-recovery-file');f.files=d.files;f.dispatchEvent(new Event('change'));})()");
  await until("document.querySelector('.identity-modal .form-error').textContent.includes('未找到')");
  assert.equal(writes.filter(r=>r.path==='/api/visitor/restore').length,0);
  await ev('(()=>{const d=new DataTransfer();d.items.add(new File(['+JSON.stringify('拾用\n'+created.recovery)+'],"shiyong-recovery.txt",{type:"text/plain"}));const f=document.querySelector("#identity-recovery-file");f.files=d.files;f.dispatchEvent(new Event("change"));})()');
  await until('document.querySelector("#identity-recovery").value.length>60');
  await ev("Array.from(document.querySelectorAll('.identity-modal button')).find(b=>b.textContent==='恢复身份').click()");await until("SY.visitor.current()?.nickname==='体验用户'");
  assert.equal(await ev("Object.keys(localStorage).some(k=>/recovery/i.test(k))"),false);
 });
 await check('Backup copy and real text-file download include lost-key guidance',async()=>{
  await ev("document.querySelector('#identity-btn').click();Array.from(document.querySelectorAll('#identity-pop button')).find(b=>b.textContent.includes('备份 / 恢复')).click()");
  await ev("Array.from(document.querySelectorAll('.identity-modal button')).find(b=>b.textContent==='生成新的恢复凭证').click()");
  await ev("Array.from(document.querySelectorAll('.identity-modal button')).find(b=>b.textContent==='生成新凭证').click()");await until("Boolean(document.querySelector('.recovery-box:not([hidden]) textarea'))");
  const downloads=path.join(fixtureDir,'downloads');fs.mkdirSync(downloads);await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:downloads});
  await ev("Array.from(document.querySelectorAll('.identity-modal button')).find(b=>b.textContent==='下载 .txt').click()");
  for(let i=0;i<60&&!fs.existsSync(path.join(downloads,'shiyong-recovery.txt'));i++)await sleep(100);
  const exported=fs.readFileSync(path.join(downloads,'shiyong-recovery.txt'),'utf8');assert.ok(exported.includes('收藏'));assert.ok(exported.includes('无法找回身份'));assert.equal(require('../public/assets/recovery-file').parse(exported).length,71);await ev("document.querySelector('.recovery-box textarea').value='隔离测试凭证已隐藏'");await shot('backup-320.png');
  await ev("document.querySelector('.identity-modal .modal-close').click()");
 });
 await check('Administrator maintenance panel loads private report, statuses and escaped resource content',async()=>{
  const ops=require('./lib/maintenance');ops.atomic(path.join(process.env.DATA_DIR,'maintenance','quality.json'),{checkedAt:new Date().toISOString(),total:1,issues:1,items:[{id:item.id,name:'<img src=x onerror=alert(1)>',issues:['缺少真实图标'],links:[{url:'https://example.com/blocked',state:'restricted',status:403}]}]});
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});await send('Page.navigate',{url:base+'/admin'});await until("document.querySelector('#login-view')&&!document.querySelector('#login-view').hidden");
  await ev("document.querySelector('#login-username').value='fixture-admin';document.querySelector('#login-password').value='Fixture-Admin-2026';document.querySelector('#login-form').requestSubmit()");await until("!document.querySelector('#admin-view').hidden");
  await ev("document.querySelector('[data-tab=maintenance]').click()");await until("document.querySelector('#maintenance-message').textContent.includes('已读取')");assert.ok(await ev("document.querySelector('#maintenance-quality').textContent.includes('HTTP 403')"));assert.equal(await ev("document.querySelectorAll('#maintenance-quality img').length"),0);await shot('maintenance-1440.png');
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:900,deviceScaleFactor:1,mobile:true});assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'));await shot('maintenance-390.png');
 });
 db.closeDb();fs.writeFileSync(path.join(out,'browser-check.json'),JSON.stringify({isolatedData:true,checks:results,productionWrites:false},null,2));console.log(results.length+' reliability browser groups passed');
}
main().catch(async e=>{console.error(e);process.exitCode=1;if(ws&&ws.readyState===WebSocket.OPEN){try{await shot('failure.png')}catch{}}}).finally(async()=>{if(ws&&ws.readyState===WebSocket.OPEN){try{await send('Browser.close')}catch{}ws.close()}if(browser)browser.kill();if(appServer)appServer.kill()});
