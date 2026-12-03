'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');


const base = 'http://127.0.0.1:4194';
let appServer;
let fixtureDir;
const uploadRequests=[];
const uploadResponses=[];
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'evidence/resource-experience', 'local');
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
 appServer=cp.spawn(process.execPath,['server/index.js'],{cwd:root,env:{...process.env,HOST:'127.0.0.1',PORT:'4194'},windowsHide:true,stdio:'ignore'});
 for(let i=0;i<150;i++){try{if((await fetch(base+'/api/health')).ok)break;}catch{}await sleep(100);}
 const created=await(await fetch(base+'/api/visitor/identities',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({nickname:'体验用户',avatarKind:'builtin',avatarKey:'orbit'})})).json();assert.ok(created.recovery);
   const profile = fs.mkdtempSync('D:\\Temp\\sy-stars-check-');
  browser = cp.spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=9403', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let tabs;
  for (let i = 0; i < 200; i++) { try { tabs = await (await fetch('http://127.0.0.1:9403/json/list')).json(); if (tabs.some((t) => t.type === 'page')) break; } catch {} await sleep(100); }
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
 await check('Guest gate and responsive official entry before long information',async()=>{
  await go(base+'/resources/'+item.id);await until("Boolean(document.querySelector('.resource-official'))");
  for(const width of [1440,768,390,320]){await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<700});await ev("document.querySelectorAll('*').forEach(n=>n.style.animationPlayState='paused')");assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'));if(width<700)assert.ok(await ev("document.querySelector('.resource-official').getBoundingClientRect().bottom<innerHeight"));await shot('detail-'+width+'.png');}
  const originalUa=await ev('navigator.userAgent');await send('Network.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36'});await go(base+'/resources/'+item.id);await until("Boolean(document.querySelector('#resource-platform'))");assert.equal(await ev("document.querySelector('#resource-platform').value"),'android');await send('Network.setUserAgentOverride',{userAgent:originalUa});await ev("document.querySelector('#resource-platform').value='android';document.querySelector('#resource-platform').dispatchEvent(new Event('change'))");assert.equal(await ev("document.querySelector('.resource-official').getAttribute('href')"),'https://example.com/android');
  await ev("Array.from(document.querySelectorAll('.resource-personal-controls button')).find(x=>x.textContent==='收藏').click()");await until("Boolean(document.querySelector('.identity-modal'))");await ev("document.querySelector('.identity-modal .modal-close').click()");
 });
 await restore();
 await check('Favorite, user menu, private list and feedback submission work',async()=>{
  await until("!document.querySelector('.identity-modal')");await ev("document.querySelector('.resource-personal-controls button').click()");await until("document.querySelector('.resource-personal-controls button').getAttribute('aria-pressed')==='true'");
  await ev("document.querySelector('#identity-btn').click();Array.from(document.querySelectorAll('#identity-pop button')).find(b=>b.textContent.includes('我的收藏')).click()");await until("document.readyState==='complete'&&document.querySelectorAll('.saved-row').length===1");assert.ok(await ev("document.querySelector('#saved-items').textContent.includes('体验工具')"));await shot('saved-320.png');
  await go(base+'/resources/'+item.id);await until("Boolean(document.querySelector('.resource-official'))");await ev("document.querySelectorAll('.resource-personal-controls button')[1].click();document.querySelector('#report-kind').value='link';document.querySelector('#report-body').value='<img src=x onerror=window.fixtureXss=true> 官方链接打不开';document.querySelector('.resource-report-form').requestSubmit()");await until("document.querySelector('.resource-action-status').textContent.includes('反馈已提交')");
  await go(base+'/saved?tab=reports');await until("document.querySelectorAll('.saved-row').length===1");assert.ok(await ev("document.querySelector('#saved-items').textContent.includes('<img src=x')"));assert.equal(await ev('Boolean(window.fixtureXss)'),false);await shot('feedback-320.png');
 });
 await check('Admin reviews feedback and edits multi-platform links in real forms',async()=>{
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});await send('Page.navigate',{url:base+'/admin'});await until("document.querySelector('#login-view')&&!document.querySelector('#login-view').hidden");
  await ev("document.querySelector('#login-username').value='fixture-admin';document.querySelector('#login-password').value='Fixture-Admin-2026';document.querySelector('#login-form').requestSubmit()");await until("!document.querySelector('#admin-view').hidden");
  await ev("document.querySelector('[data-tab=reports]').click()");await until("document.querySelectorAll('.report-admin-row').length===1");await shot('admin-reports.png');await ev("document.querySelector('.report-admin-row select').value='resolved';document.querySelector('.report-admin-row textarea').value='官网链接已修正，感谢反馈';document.querySelector('.report-admin-row button').click()");await until("document.querySelector('#reports-status').textContent==='暂无反馈'");
  await ev("document.querySelector('[data-tab=resources]').click()");await until("document.querySelector('#resources-body')?.textContent.includes('体验工具')");await ev("Array.from(document.querySelectorAll('#resources-body tr')).find(r=>r.textContent.includes('体验工具')).querySelector('button').click()");await until("document.querySelector('#resource-modal').open");
  await ev("document.querySelector('#platform-editor').scrollIntoView({block:'center',behavior:'instant'})");await shot('admin-platforms.png');assert.equal(await ev("document.querySelectorAll('#platform-editor input[type=checkbox]:checked').length"),2);await ev("document.querySelector('#platform-check-linux').checked=true;document.querySelector('#platform-url-linux').value='https://example.com/linux';document.querySelector('#resource-form').requestSubmit()");await until("!document.querySelector('#resource-modal').open");const data=await(await fetch(base+'/api/resources/'+item.id)).json();assert.equal(data.resource.platformLinks.length,3);
 });
 await check('Owner sees resolution; unavailable favorites and logout do not expose data',async()=>{
  await go(base+'/saved?tab=reports');await until("document.querySelector('#saved-items').textContent.includes('官网链接已修正')");assert.ok(await ev("document.querySelector('#saved-items').textContent.includes('已解决')"));
  resources.updateResource(item.id,{status:'draft',name:'私有草稿标题'});await go(base+'/saved');await until("document.querySelector('#saved-items').textContent.includes('暂不可用')");assert.equal(await ev("document.querySelector('#saved-items').textContent.includes('私有草稿标题')"),false);
  await ev("document.querySelector('#saved-items button').click()");await until("document.querySelector('#saved-status').textContent.includes('还没有收藏')");
  await go(base+'/saved?tab=reports');await until("document.querySelectorAll('.saved-row').length===1");await ev("fetch('/api/visitor/logout',{method:'POST',headers:{'x-csrf-token':SY.visitor.state.session.csrf}}).then(()=>SY.visitor.refresh())");await until("!document.querySelector('#saved-gate').hidden");assert.equal(await ev("document.querySelectorAll('.saved-row').length"),0);await shot('logged-out.png');
 });
 db.closeDb();fs.writeFileSync(path.join(out,'browser-check.json'),JSON.stringify({isolatedData:true,checks:results,productionWrites:false},null,2));console.log(results.length+' browser groups passed');
}
main().catch(async e=>{console.error(e);process.exitCode=1;if(ws&&ws.readyState===WebSocket.OPEN){try{await shot('failure.png')}catch{}}}).finally(async()=>{if(ws&&ws.readyState===WebSocket.OPEN){try{await send('Browser.close')}catch{}ws.close()}if(browser)browser.kill();if(appServer)appServer.kill()});
