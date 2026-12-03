'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');


const base = 'http://127.0.0.1:4189';
let appServer;
let fixtureDir;
const uploadRequests=[];
const uploadResponses=[];
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'evidence/profile-my-comments', 'local');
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
  await new Promise((resolve,reject)=>{const probe=require('node:net').createServer();probe.once('error',reject);probe.listen(4189,'127.0.0.1',()=>probe.close(resolve));});
  fixtureDir=fs.mkdtempSync('D:/Temp/profile-history-browser-');
  const sharp=require('sharp');
  for(const format of ['png','jpeg','webp']) await sharp({create:{width:40,height:40,channels:3,background:{r:80,g:120,b:180}}}).toFormat(format).toFile(path.join(fixtureDir,'avatar.'+format));
  fs.writeFileSync(path.join(fixtureDir,'invalid.txt'),'not an image');
  fs.writeFileSync(path.join(fixtureDir,'oversize.png'),Buffer.alloc(2*1024*1024+1));
  appServer=cp.spawn(process.execPath,['server/index.js'],{cwd:root,env:{...process.env,PORT:'4189',DATA_DIR:path.join(fixtureDir,'data'),UPLOADS_DIR:path.join(fixtureDir,'uploads'),VISITOR_AVATAR_DIR:path.join(fixtureDir,'avatars')},windowsHide:true,stdio:'ignore'});
  for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok)break;}catch{}await sleep(100);}

  const profile = fs.mkdtempSync('D:\\Temp\\sy-stars-check-');
  browser = cp.spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=9397', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let tabs;
  for (let i = 0; i < 200; i++) { try { tabs = await (await fetch('http://127.0.0.1:9397/json/list')).json(); if (tabs.some((t) => t.type === 'page')) break; } catch {} await sleep(100); }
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
  await go(base+'/');await menu('创建我的身份');
  await choose('avatar.png');
  await ev("document.querySelector('#identity-nickname').value='资料留言测试';document.querySelector('#identity-bio').value='喜欢折腾工具🙂';Array.from(document.querySelectorAll('.identity-modal button')).find(b=>b.textContent==='创建身份').click()");
  await until("document.querySelector('#identity-btn img')?.getAttribute('src').startsWith('/media/visitors/')");
  await go(base+'/');
  const originalAvatar=await ev("document.querySelector('#identity-btn img').getAttribute('src')");
  await check('Stored bio repopulates the textarea and saving unchanged preserves the uploaded avatar',async()=>{
    await menu('编辑资料与头像');
    assert.equal(await ev("document.querySelector('#profile-bio').value"),'喜欢折腾工具🙂');
    assert.equal(await ev("document.querySelector('.field-count').textContent"),'7 / 100');
    await shot('profile-bio-1440.png');
    await ev("Array.from(document.querySelectorAll('.identity-modal button')).find(b=>b.textContent==='保存资料').click()");await until("!document.querySelector('#profile-bio')");
    await go(base+'/');await menu('编辑资料与头像');
    assert.equal(await ev("document.querySelector('#profile-bio').value"),'喜欢折腾工具🙂');
    assert.equal(await ev("document.querySelector('.avatar-preview img').getAttribute('src')"),originalAvatar);
    await ev("document.querySelector('#profile-bio').value='更新后的简介🙂';document.querySelector('#profile-bio').dispatchEvent(new Event('input'));Array.from(document.querySelectorAll('.identity-modal button')).find(b=>b.textContent==='保存资料').click()");await until("!document.querySelector('#profile-bio')");
    await menu('编辑资料与头像');assert.equal(await ev("document.querySelector('#profile-bio').value"),'更新后的简介🙂');
    assert.equal(await ev("document.querySelector('.avatar-preview img').getAttribute('src')"),originalAvatar);
    await ev("document.querySelector('.identity-modal .modal-close').click()");
  });
  await check('My comments opens from the avatar menu and shows a readable empty state',async()=>{
    await menu('我的留言');await until("!document.querySelector('.my-comment-list').getAttribute('aria-busy')||document.querySelector('.my-comment-list').getAttribute('aria-busy')==='false'");
    assert.ok(await ev("document.querySelector('.my-comments-modal').textContent.includes('你还没有发过留言')"));await shot('empty-history.png');
    await ev("document.querySelector('.my-comments-modal .modal-close').click()");
  });
  const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(path.join(fixtureDir,'data/shiyong.db'));
  const owner=db.prepare('SELECT id FROM visitors WHERE nickname=?').get('资料留言测试').id;
  const now=new Date().toISOString();
  const resource=Number(db.prepare("INSERT INTO resources(type,name,summary,description,url,status,created_at,updated_at) VALUES('website','测试资源','摘要','说明','https://example.com','published',?,?)").run(now,now).lastInsertRowid);
  const draft=Number(db.prepare("INSERT INTO resources(type,name,summary,description,url,status,created_at,updated_at) VALUES('website','不公开资源名','摘要','说明','https://example.com','draft',?,?)").run(now,now).lastInsertRowid);
  const statuses=['pending','approved','rejected','hidden','trashed'];
  for(let i=0;i<12;i++) db.prepare('INSERT INTO comments(resource_id,nickname,body,status,visitor_id,reply_body,reply_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run(i===11?draft:resource,'资料留言测试',i===11?'<img src=x onerror=window.historyXSS=true> 第12条留言':'我的留言'+(i+1),statuses[i%5],owner,i===10?'这是管理员回复':'',i===10?now:null,now,now);
  db.prepare('INSERT INTO comments(resource_id,nickname,body,status,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(resource,'资料留言测试','旧匿名留言不归属','approved',now,now);db.close();
  await check('History includes five states, replies, safe text and pagination without exposing unpublished resources',async()=>{
    await menu('我的留言');await until("document.querySelectorAll('.my-comment-item').length===10");
    assert.ok(await ev("document.querySelector('.my-comments-modal').textContent.includes('共 12 条留言')"));
    assert.ok(await ev("document.querySelector('.my-comments-modal').textContent.includes('资源暂不可用')"));
    assert.ok(!await ev("document.querySelector('.my-comments-modal').textContent.includes('不公开资源名')"));
    assert.ok(await ev("document.querySelector('.my-comments-modal').textContent.includes('管理员回复')"));
    assert.equal(await ev("document.querySelectorAll('.my-comment-body img').length"),0);assert.equal(await ev("Boolean(window.historyXSS)"),false);
    assert.equal(await ev("new Set(Array.from(document.querySelectorAll('.my-comment-status'),n=>n.textContent)).size"),5);
    assert.ok(!await ev("document.querySelector('.my-comments-modal').textContent.includes('旧匿名留言不归属')"));
    await shot('history-1440.png');
    await ev("Array.from(document.querySelectorAll('.my-comments-modal button')).find(b=>b.textContent==='下一页').click()");await until("document.querySelectorAll('.my-comment-item').length===2");
    assert.equal(await ev("document.querySelector('.my-comment-page').textContent"),'第 2 / 2 页');
    await ev("Array.from(document.querySelectorAll('.my-comments-modal button')).find(b=>b.textContent==='上一页').click()");await until("document.querySelectorAll('.my-comment-item').length===10");
    for(const width of [390,320]){await send('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:true});await sleep(200);assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'));const r=await ev("(()=>{const b=document.querySelector('.my-comments-modal').getBoundingClientRect();return {left:b.left,right:b.right,top:b.top,bottom:b.bottom}})()");assert.ok(r.left>=0&&r.right<=width&&r.top>=0&&r.bottom<=844);await shot('history-'+width+'.png');}
    await ev("Array.from(document.querySelectorAll('.my-comments-modal button')).find(b=>b.textContent==='下一页').focus()");
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    await until("document.querySelectorAll('.my-comment-item').length===2");
    await ev("Array.from(document.querySelectorAll('.my-comments-modal button')).find(b=>b.textContent==='上一页').focus()");
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    await until("document.querySelectorAll('.my-comment-item').length===10");
    await ev("document.querySelector('.my-comment-head a').click()");await until("location.pathname==='/resources/'+"+resource+" && document.readyState==='complete' && document.querySelector('h1')?.textContent==='测试资源'");
    assert.equal(await ev("document.querySelector('h1').textContent"),'测试资源');
  });
  await check('Temporary loading failure offers retry and recovers without stale content',async()=>{
    await ev("window.profileActualFetch=window.fetch;window.profileFailOnce=true;window.fetch=function(url,options){if(String(url).startsWith('/api/visitor/comments')&&window.profileFailOnce){window.profileFailOnce=false;return Promise.resolve(new Response(JSON.stringify({error:{message:'临时测试故障'}}),{status:503,headers:{'content-type':'application/json'}}))}return window.profileActualFetch(url,options)}");
    await menu('我的留言');await until("document.querySelector('.my-comments-modal').textContent.includes('临时测试故障')");
    assert.equal(await ev("document.querySelectorAll('.my-comment-item').length"),0);await shot('history-retry-error.png');
    await ev("Array.from(document.querySelectorAll('.my-comments-modal button')).find(b=>b.textContent==='重新加载').click()");await until("document.querySelectorAll('.my-comment-item').length===10");
    await ev("window.fetch=window.profileActualFetch;delete window.profileActualFetch;delete window.profileFailOnce");
  });
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await until("!document.querySelector('.my-comments-modal')");
  await check('Session logout closes private history and guests cannot reload it',async()=>{
    await menu('我的留言');await until("document.querySelectorAll('.my-comment-item').length===10");
    await ev("fetch('/api/visitor/logout',{method:'POST',headers:{'Content-Type':'application/json','x-csrf-token':SY.visitor.state.session.csrf},body:'{}'}).then(()=>SY.visitor.refresh())");
    await until("!document.querySelector('.my-comments-modal')");
    assert.equal(await ev("fetch('/api/visitor/comments').then(r=>r.status)"),401);
  });
  fs.writeFileSync(path.join(out,'browser-check.json'),JSON.stringify({isolatedData:true,checks:results,transientFailureSimulated:true},null,2));console.log(results.length+' profile/history groups passed on isolated database');
}
main().catch(async (err) => {console.error(err);process.exitCode=1;if(ws&&ws.readyState===WebSocket.OPEN){try{await shot('failure.png');}catch{}}}).finally(async()=>{if(ws&&ws.readyState===WebSocket.OPEN){try{await send('Browser.close');}catch{}ws.close();}if(browser)browser.kill();if(appServer)appServer.kill();});
