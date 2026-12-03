'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');


const base = 'http://127.0.0.1:4192';
let appServer;
let fixtureDir;
const uploadRequests=[];
const uploadResponses=[];
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'evidence/friends-directory', 'local');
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
  await new Promise((resolve,reject)=>{const probe=require('node:net').createServer();probe.once('error',reject);probe.listen(4192,'127.0.0.1',()=>probe.close(resolve));});
  fixtureDir=fs.mkdtempSync('D:/Temp/friends-browser-');
  const sharp=require('sharp');
  for(const format of ['png','jpeg','webp']) await sharp({create:{width:40,height:40,channels:3,background:{r:80,g:120,b:180}}}).toFormat(format).toFile(path.join(fixtureDir,'avatar.'+format));
  fs.writeFileSync(path.join(fixtureDir,'invalid.txt'),'not an image');
  fs.writeFileSync(path.join(fixtureDir,'oversize.png'),Buffer.alloc(2*1024*1024+1));
  appServer=cp.spawn(process.execPath,['server/index.js'],{cwd:root,env:{...process.env,PORT:'4192',DATA_DIR:path.join(fixtureDir,'data'),UPLOADS_DIR:path.join(fixtureDir,'uploads'),VISITOR_AVATAR_DIR:path.join(fixtureDir,'avatars')},windowsHide:true,stdio:'ignore'});
  for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok)break;}catch{}await sleep(100);}

  const profile = fs.mkdtempSync('D:\\Temp\\sy-stars-check-');
  browser = cp.spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=9398', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let tabs;
  for (let i = 0; i < 200; i++) { try { tabs = await (await fetch('http://127.0.0.1:9398/json/list')).json(); if (tabs.some((t) => t.type === 'page')) break; } catch {} await sleep(100); }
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

  async function choose(filename){
    const doc=await send('DOM.getDocument');const input=await send('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#avatar-file'});
    await send('DOM.setFileInputFiles',{nodeId:input.nodeId,files:[path.join(fixtureDir,filename)]});
    await until("document.querySelector('.avatar-picker > p.hint').textContent!=='正在处理图片…'");
  }

  async function menu(text){
    await until("Boolean(window.SY && window.SY.visitor) && !window.SY.visitor.state.loading");
    await ev(`document.querySelector('#identity-btn').click();Array.from(document.querySelectorAll('#identity-pop button')).find(b=>b.textContent.includes(${JSON.stringify(text)})).click()`);
  }

  const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(path.join(fixtureDir,'data/shiyong.db'));const now=new Date().toISOString();
  const names=[];const ids=[];
  for(let i=0;i<15;i++){
    const name=i===0?'拾友样本%号':i===1?'拾友样本_号':i===13?'长'.repeat(20):i===14?'不应列出的封禁用户':'拾友样本'+String(i).padStart(2,'0');
    names.push(name);const id=require('node:crypto').randomBytes(16).toString('hex');ids.push(id);
    db.prepare('INSERT INTO visitors(public_id,nickname,nickname_key,bio,avatar_kind,avatar_key,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id,name,name.toLowerCase(),i===13?'完整个人简介'.repeat(20).slice(0,100):i%2?'这是测试简介':'','builtin',['orbit','grid','wave','prism','leaf','spark','ring','stack'][i%8],i===14?'banned':'active',now,now);
  }
  const createdResponse=await fetch(base+'/api/visitor/identities',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({nickname:'当前拾友',bio:'<img src=x onerror=window.friendsXSS=true> 本人简介',avatarKind:'builtin',avatarKey:'prism'})});
  assert.equal(createdResponse.status,201);const own=await createdResponse.json();
  async function restore(){await ev("document.querySelector('#friends-restore').click()");await until("Boolean(document.querySelector('#identity-recovery'))");await ev(`document.querySelector('#identity-recovery').value=${JSON.stringify(own.recovery)};Array.from(document.querySelectorAll('.identity-modal button')).find(b=>b.textContent==='恢复身份').click()`);await until("document.querySelectorAll('.friend-card').length===12");}
  await go(base+'/friends');
  await check('Guest sees login gate; directory and profile APIs require visitor login',async()=>{
    await until("!document.querySelector('#friends-gate').hidden");assert.equal(await ev("document.querySelectorAll('.friend-card').length"),0);
    assert.equal(await ev("fetch('/api/visitors').then(r=>r.status)"),401);
    assert.equal(await ev(`fetch('/api/visitors/${ids[0]}/card').then(r=>r.status)`),401);
    await shot('guest-1440.png');
    await ev("document.querySelector('#friends-create').click()");assert.ok(await ev("Boolean(document.querySelector('#identity-nickname'))"));await ev("document.querySelector('.identity-modal .modal-close').click()");await until("!document.querySelector('.identity-modal')");
  });
  await restore();
  await check('Logged-in member sees all active members, self marker, avatars and untruncated safe biographies',async()=>{
    assert.ok(await ev("document.querySelector('#friends-status').textContent.includes('15 位拾友')"));
    assert.equal(await ev("document.querySelectorAll('.friend-self').length"),1);
    assert.equal(await ev("document.querySelectorAll('.friend-bio img').length"),0);assert.equal(await ev("Boolean(window.friendsXSS)"),false);
    assert.ok(await ev("document.querySelector('#friends-grid').textContent.includes('还没有填写简介')"));
    assert.ok(!await ev("document.querySelector('#friends-grid').textContent.includes('不应列出的封禁用户')"));
    assert.ok(await ev("Array.from(document.querySelectorAll('.friend-bio')).some(p=>p.textContent.length===100)"));
    for(const width of [1440,1024,768,390,320]){
      await send('Emulation.setDeviceMetricsOverride',{width,height:960,deviceScaleFactor:1,mobile:width<700});await sleep(250);
      assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'),'overflow '+width);
      const bounds=await ev("(()=>{const r=document.querySelector('.nav-side').getBoundingClientRect();const last=document.querySelector('.nav-links a:last-child').getBoundingClientRect();return {right:r.right,left:r.left,linksRight:last.right,linksVisible:getComputedStyle(document.querySelector('.nav-links')).display!=='none'}})()");
      assert.ok(bounds.right<=width,'header controls overflow '+width);
      if(bounds.linksVisible)assert.ok(bounds.linksRight<bounds.left,'navigation overlaps account '+width);
      await shot('members-'+width+'.png');
      if(width<700){await ev("document.querySelector('.nav-toggle').click()");assert.ok(await ev("document.querySelector('#mobile-menu').textContent.includes('拾友')"));await ev("document.querySelector('.nav-toggle').click()");}
    }
  });
  await check('Nickname search, clear, history and keyboard pagination use real server data',async()=>{
    await ev("document.querySelector('#friends-q').value='样本%号';document.querySelector('#friends-search').requestSubmit()");await until("document.querySelectorAll('.friend-card').length===1");assert.ok(await ev("document.querySelector('#friends-grid').textContent.includes('拾友样本%号')"));
    await ev("document.querySelector('#friends-clear').click()");await until("document.querySelectorAll('.friend-card').length===12");
    await ev("document.querySelector('#friends-next').focus()");await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await until("document.querySelectorAll('.friend-card').length===3");
    assert.equal(await ev("document.querySelector('#friends-page').textContent"),'第 2 / 2 页');
    await ev("history.back()");await until("document.querySelectorAll('.friend-card').length===12");
    await ev("document.querySelector('#friends-q').value='没有这个昵称';document.querySelector('#friends-search').requestSubmit()");await until("document.querySelector('#friends-grid').getAttribute('aria-busy')==='false'");assert.equal(await ev("document.querySelectorAll('.friend-card').length"),0);assert.ok(await ev("document.querySelector('#friends-status').textContent.includes('没有找到')"));await shot('empty-320.png');
    await ev("document.querySelector('#friends-clear').click()");await until("document.querySelectorAll('.friend-card').length===12");
  });
    await check('Page jump supports Enter, clamps bounds, rejects invalid values and keeps nickname filters',async()=>{
      await ev("document.querySelector('#friends-page-input').value='2';document.querySelector('#friends-page-input').focus()");
      await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
      await until("document.querySelectorAll('.friend-card').length===3");
      assert.equal(await ev("new URLSearchParams(location.search).get('page')"),'2');
      await ev("document.querySelector('#friends-page-input').value='999';document.querySelector('#friends-jump').requestSubmit()");
      assert.equal(await ev("document.querySelector('#friends-page-input').value"),'2');
      await ev("document.querySelector('#friends-page-input').value='';document.querySelector('#friends-jump').requestSubmit()");
      assert.ok(await ev("document.querySelector('#friends-page-input').validity.customError"));
      await ev("document.querySelector('#friends-page-input').value='1.5';document.querySelector('#friends-jump').requestSubmit()");
      assert.ok(await ev("document.querySelector('#friends-page-input').validity.customError"));
      await ev("document.querySelector('#friends-page-input').value='0';document.querySelector('#friends-jump').requestSubmit()");
      await until("document.querySelectorAll('.friend-card').length===12");
      await ev("document.querySelector('#friends-q').value='样本';document.querySelector('#friends-search').requestSubmit()");
      await until("document.querySelector('#friends-grid').getAttribute('aria-busy')==='false'");
      await ev("document.querySelector('#friends-page-input').value='2';document.querySelector('#friends-jump-button').click()");
      await until("document.querySelectorAll('.friend-card').length===1 && document.querySelector('#friends-grid').getAttribute('aria-busy')==='false'");
      assert.equal(await ev("new URLSearchParams(location.search).get('q')"),'样本');
      assert.ok(await ev("document.documentElement.scrollWidth<=innerWidth"));await ev("document.querySelector('.friends-pager').scrollIntoView({block:'center',behavior:'instant'})");await shot('page-jump-320.png');
      await ev("document.querySelector('#friends-clear').click()");await until("document.querySelectorAll('.friend-card').length===12");
    });
    await check('Retry works after a simulated network error and logout removes all member data',async()=>{
    await ev("window.friendsActualFetch=window.fetch;window.friendsFailOnce=true;window.fetch=function(url,options){if(String(url).startsWith('/api/visitors?')&&window.friendsFailOnce){window.friendsFailOnce=false;return Promise.resolve(new Response(JSON.stringify({error:{message:'暂时不可用'}}),{status:503,headers:{'Content-Type':'application/json'}}))}return window.friendsActualFetch(url,options)};document.querySelector('#friends-search').requestSubmit()");
    await until("!document.querySelector('#friends-retry').hidden");await shot('retry-320.png');await ev("document.querySelector('#friends-retry').click()");await until("document.querySelectorAll('.friend-card').length===12");await ev("window.fetch=window.friendsActualFetch;delete window.friendsActualFetch;delete window.friendsFailOnce");
    await ev("fetch('/api/visitor/logout',{method:'POST',headers:{'Content-Type':'application/json','x-csrf-token':SY.visitor.state.session.csrf},body:'{}'}).then(()=>SY.visitor.refresh())");await until("!document.querySelector('#friends-gate').hidden");assert.equal(await ev("document.querySelectorAll('.friend-card').length"),0);await shot('logged-out-320.png');
  });
  await restore();
  await check('Session expiry returns to the gate; every public navigation exposes the new tab',async()=>{
    db.prepare('UPDATE visitor_sessions SET expires_at=0').run();await ev("document.querySelector('#friends-search').requestSubmit()");await until("!document.querySelector('#friends-gate').hidden");assert.equal(await ev("document.querySelectorAll('.friend-card').length"),0);
    for(const route of ['/','/websites','/software','/about','/submit','/resources/999999','/missing-friends-test']){const html=await(await fetch(base+route)).text();assert.ok(html.includes('href="/friends"'),route+' missing tab');}
    const html=await(await fetch(base+'/friends')).text();assert.ok(html.includes('noindex, nofollow'));assert.ok(!html.includes('当前拾友'));
  });
  db.close();fs.writeFileSync(path.join(out,'browser-check.json'),JSON.stringify({isolatedData:true,checks:results,transientErrorSimulated:true,productionMembersCreated:false},null,2));console.log(results.length+' friends directory groups passed on isolated data');
}
main().catch(async (err) => {console.error(err);process.exitCode=1;if(ws&&ws.readyState===WebSocket.OPEN){try{await shot('failure.png');}catch{}}}).finally(async()=>{if(ws&&ws.readyState===WebSocket.OPEN){try{await send('Browser.close');}catch{}ws.close();}if(browser)browser.kill();if(appServer)appServer.kill();});
