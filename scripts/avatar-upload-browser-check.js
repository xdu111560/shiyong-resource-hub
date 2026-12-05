'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const reproduce = process.argv.includes('--reproduce');
const productionPreview=process.argv.includes('--production-preview');
// 生产环境地址不写进仓库：--production-preview 时必须显式提供 SHIYONG_BASE_URL。
if (productionPreview && !process.env.SHIYONG_BASE_URL) {
  console.error('缺少 SHIYONG_BASE_URL：--production-preview 需要显式指定生产域名，例如 https://<your-domain>');
  process.exit(2);
}
const base = process.env.SHIYONG_BASE_URL || 'http://127.0.0.1:4188';
let appServer;
let fixtureDir;
const uploadRequests=[];
const uploadResponses=[];
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'tmp/avatar-upload-fix', productionPreview ? 'production' : reproduce ? 'reproduce' : 'fixed');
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
  fixtureDir=fs.mkdtempSync('D:/Temp/avatar-browser-');
  const sharp=require('sharp');
  for(const format of ['png','jpeg','webp']) await sharp({create:{width:40,height:40,channels:3,background:{r:80,g:120,b:180}}}).toFormat(format).toFile(path.join(fixtureDir,'avatar.'+format));
  fs.writeFileSync(path.join(fixtureDir,'invalid.txt'),'not an image');
  fs.writeFileSync(path.join(fixtureDir,'oversize.png'),Buffer.alloc(2*1024*1024+1));
  if(productionPreview) await sharp(require('node:crypto').randomBytes(512*512*3),{raw:{width:512,height:512,channels:3}}).png().toFile(path.join(fixtureDir,'large.png'));
  if(!productionPreview) appServer=cp.spawn(process.execPath,['server/index.js'],{cwd:root,env:{...process.env,PORT:'4188',DATA_DIR:path.join(fixtureDir,'data'),UPLOADS_DIR:path.join(fixtureDir,'uploads'),VISITOR_AVATAR_DIR:path.join(fixtureDir,'avatars')},windowsHide:true,stdio:'ignore'});
  for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok)break;}catch{}await sleep(100);}

  const profile = fs.mkdtempSync('D:\\Temp\\sy-stars-check-');
  browser = cp.spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=9395', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let tabs;
  for (let i = 0; i < 200; i++) { try { tabs = await (await fetch('http://127.0.0.1:9395/json/list')).json(); if (tabs.some((t) => t.type === 'page')) break; } catch {} await sleep(100); }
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
  await go(base+'/');
  await ev("document.querySelector('#identity-btn').click();Array.from(document.querySelectorAll('#identity-pop button')).find(b=>b.textContent.includes('创建我的身份')).click()");
  await choose(productionPreview?'large.png':'avatar.png');
  if(productionPreview){
    assert.equal(uploadRequests.at(-1).contentType,'image/png');assert.equal(uploadResponses.at(-1),201);
    await until("document.querySelector('.avatar-preview img').complete&&document.querySelector('.avatar-preview img').naturalWidth>0");
    assert.ok(fs.statSync(path.join(fixtureDir,'large.png')).size>512*1024);
    assert.ok(writes.every(r=>r.path==='/api/visitor/avatar-ticket'||r.path==='/api/visitor/avatar'));
    await shot('preview-only.png');
    fs.writeFileSync(path.join(out,'preview-check.json'),JSON.stringify({previewOnly:true,inputBytes:fs.statSync(path.join(fixtureDir,'large.png')).size,uploadRequests,uploadResponses,identityCreated:false,writePaths:writes.map(r=>r.path)},null,2));
    console.log('PASS production preview above 512KB; no identity created');return;
  }
  if(reproduce){
    assert.equal(uploadRequests[0].contentType,'application/json');
    assert.ok(uploadResponses[0]>=400);
    await shot('failure.png');
    fs.writeFileSync(path.join(out,'reproduction.json'),JSON.stringify({uploadRequests,uploadResponses,statusText:await ev("document.querySelector('.avatar-picker > p.hint').textContent")},null,2));
    console.log('REPRODUCED binary image was converted into JSON; response '+uploadResponses[0]);return;
  }
  await check('Guest PNG, JPEG and WebP remain binary and preview successfully',async()=>{
    for(const format of ['png','jpeg','webp']){
      if(format!=='png')await choose('avatar.'+format);
      assert.equal(uploadRequests.at(-1).contentType,'image/'+format);
      assert.equal(uploadResponses.at(-1),201);
      assert.equal(await ev("document.querySelector('.avatar-picker > p.hint').textContent"),'已就绪，保存后生效。');
      await until("document.querySelector('.avatar-preview img').complete&&document.querySelector('.avatar-preview img').naturalWidth>0");
    }
    await shot('upload-preview.png');
  });
  await check('Unsupported type and files above 2MB are rejected before upload',async()=>{
    const count=uploadRequests.length;
    await choose('invalid.txt');assert.ok((await ev("document.querySelector('.avatar-picker > p.hint').textContent")).includes('只支持'));
    await choose('oversize.png');assert.ok((await ev("document.querySelector('.avatar-picker > p.hint').textContent")).includes('不能超过'));
    assert.equal(uploadRequests.length,count);
    await choose('avatar.png');
  });
  await check('Create identity binds uploaded avatar and keeps it after reload',async()=>{
    await ev("document.querySelector('#identity-nickname').value='头像回归测试';Array.from(document.querySelectorAll('.identity-modal button')).find(b=>b.textContent==='创建身份').click()");
    await until("document.querySelector('#identity-btn img')?.getAttribute('src').startsWith('/media/visitors/')");
    await go(base+'/');
    await until("document.querySelector('#identity-btn img')?.getAttribute('src').startsWith('/media/visitors/')");
    await until("document.querySelector('#identity-btn img').complete&&document.querySelector('#identity-btn img').naturalWidth>0");
    await shot('created-avatar.png');
  });
  await check('Existing identity can upload and save a replacement avatar with CSRF',async()=>{
    await ev("document.querySelector('#identity-btn').click();Array.from(document.querySelectorAll('#identity-pop button')).find(b=>b.textContent.includes('编辑资料与头像')).click()");
    await choose('avatar.webp');assert.equal(uploadResponses.at(-1),201);
    await ev("Array.from(document.querySelectorAll('.identity-modal button')).find(b=>b.textContent==='保存资料').click()");
    await until("!document.querySelector('#avatar-file')");await go(base+'/');
    await until("Boolean(document.querySelector('#identity-btn img'))&&document.querySelector('#identity-btn img').naturalWidth>0");
    await shot('updated-avatar.png');
  });
  fs.writeFileSync(path.join(out,'browser-check.json'),JSON.stringify({isolatedData:true,checks:results,uploadRequests,uploadResponses},null,2));console.log(results.length+' groups passed on isolated database');
}
main().catch(async (err) => {console.error(err);process.exitCode=1;if(ws&&ws.readyState===WebSocket.OPEN){try{await shot('failure.png');}catch{}}}).finally(async()=>{if(ws&&ws.readyState===WebSocket.OPEN){try{await send('Browser.close');}catch{}ws.close();}if(browser)browser.kill();if(appServer)appServer.kill();});
