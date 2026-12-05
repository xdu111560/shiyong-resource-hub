'use strict';
// Real API/SQLite and Chrome against an isolated fixture; never writes production.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),cp=require('node:child_process'),sharp=require('sharp');
const tmp=fs.mkdtempSync(path.join(__dirname,'.tmp-link-import-'));
process.env.DATA_DIR=path.join(tmp,'data');process.env.UPLOADS_DIR=path.join(tmp,'uploads');
const db=require('../server/db'),icons=require('../server/icons'),importer=require('../server/link-import'),{httpError}=require('../server/errors');
const output=path.resolve(__dirname,'../evidence/link-import/local');
let server,passed=0,image;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function check(name,fn){await fn();passed++;console.log('PASS '+name);}
function release(result){for(const c of result.candidates||[])icons.discardIconArtifacts(null,c.token);}
async function fixture(url,{signal,deadline,kind}={}){
 assert.ok(deadline>Date.now());if(signal?.aborted)throw httpError(499,'ICON_CANCELLED','已取消');
 const u=new URL(url);
 if(u.hostname==='private.example')throw httpError(422,'ICON_PRIVATE_ADDRESS','内网不可访问');
 if(u.hostname==='restricted.example')throw httpError(422,'ICON_RESTRICTED','官网限制了自动访问，请手动填写');
 if(u.hostname==='api.github.com'){
  assert.equal(kind,'json');const homepage=u.pathname.endsWith('/no-home')?'':u.pathname.endsWith('/bad-home')?'http://private.example/':'https://project.example/';
  return {url,body:Buffer.from(JSON.stringify({name:'Fixture Tool',description:'Local tools for developers',homepage}))};
 }
 if(u.pathname==='/icon.png')return {url,body:image};
 if(u.pathname==='/favicon.ico')throw httpError(422,'ICON_HTTP','no fallback');
 const software=u.pathname.includes('application');
 const description=u.pathname.includes('malicious')?'&lt;img src=x onerror=window.importXss=1&gt;':'Useful &amp; simple tools for daily work';
 const body=`<html><head><title>Fixture &amp; Tools</title><meta name="description" content="${description}"><link rel="icon" href="/icon.png">${software?'<script type="application/ld+json">{"@type":"SoftwareApplication","name":"Fixture App","operatingSystem":["Windows","Linux"]}</script>':''}</head></html>`;
 return {url:u.pathname==='/redirect'?'https://alpha.example/final':url,body:Buffer.from(body)};
}
async function main(){
 fs.mkdirSync(output,{recursive:true});image=await sharp({create:{width:128,height:128,channels:4,background:'#4272eb'}}).png().toBuffer();db.initDb();
 const security=require('../server/security'),now=new Date().toISOString();for(const username of ['import-admin','browser-admin','rate-admin','race-admin'])db.q.run('INSERT INTO admins(username,password_hash,created_at,updated_at) VALUES(?,?,?,?)',username,security.hashPassword('Fixture-Import-2026'),now,now);
 await check('canonical duplicate keys remove tracking but preserve meaningful queries and paths',async()=>{
  assert.equal(importer.urlKey('https://www.example.com/a/?utm_source=x#top'),importer.urlKey('http://example.com/a'));
  assert.notEqual(importer.urlKey('https://example.com/?id=1'),importer.urlKey('https://example.com/?id=2'));
  assert.equal(importer.urlKey('https://github.com/Owner/Repo'),importer.urlKey('https://github.com/owner/repo/'));
 });
 await check('extract only real text/structured platforms, decode entities, do not invent description',async()=>{
  const parsed=importer.parsePage('<title>A &amp; B</title><meta name="description" content="&lt;img src=x onerror=alert(1)&gt;"><script type="application/ld+json">{"@graph":[{"@type":"SoftwareApplication","name":"Real App","operatingSystem":"Windows Android macOS Linux iOS"}]}</script>');
  assert.equal(parsed.name,'Real App');assert.equal(parsed.summary,'<img src=x onerror=alert(1)>');assert.equal(parsed.platformLinks.length,5);assert.equal(importer.parsePage('<title>No description</title>').summary,'');
 });
 await check('website and software preview have real metadata/candidates and create no resources',async()=>{
  for(const url of ['https://alpha.example/','https://alpha.example/application']){const result=await importer.preview(url,{ownerId:1,read:fixture});assert.ok(result.resource.name);assert.equal(result.resource.summary,'Useful & simple tools for daily work');assert.equal(result.candidates.length,1);assert.equal(result.resource.verificationState,'pending');assert.equal(result.resource.status,'draft');if(url.includes('application'))assert.deepEqual(result.resource.platformLinks.map(p=>p.platform),['windows','linux']);release(result);}
  assert.equal(db.q.get('SELECT COUNT(*) n FROM resources').n,0);
 });
 await check('GitHub uses fixed API, homepage and description; never uses author avatar',async()=>{
  const calls=[];const read=(url,options)=>{calls.push(url);return fixture(url,options);};
  const result=await importer.preview('https://github.com/demo/tool',{ownerId:1,read});assert.equal(result.resource.type,'software');assert.equal(result.resource.officialUrl,'https://project.example/');assert.ok(calls.includes('https://api.github.com/repos/demo/tool'));assert.ok(!calls.some(v=>v.includes('avatar')));release(result);
  const missing=await importer.preview('https://github.com/demo/no-home',{ownerId:1,read:fixture});assert.equal(missing.resource.officialUrl,'https://github.com/demo/no-home');assert.equal(missing.candidates.length,0);assert.deepEqual(missing.resource.platformLinks,[]);
  const bad=await importer.preview('https://github.com/demo/bad-home',{ownerId:1,read:fixture});assert.equal(bad.resource.officialUrl,'https://github.com/demo/bad-home');
 });
 await check('restricted sites keep manual path; unsafe links reject; icon failure preserves metadata',async()=>{
  const result=await importer.preview('https://restricted.example/',{read:fixture});assert.equal(result.resource.name,'');assert.equal(result.resource.summary,'');assert.ok(result.warning.length);release(result);
  await assert.rejects(importer.preview('https://private.example/',{read:fixture}),e=>e.code==='ICON_PRIVATE_ADDRESS');
  await assert.rejects(importer.preview('http://localhost/',{read:fixture}));
  const noImage=await importer.preview('https://alpha.example/',{read:async(url,opts)=>{if(opts.kind==='image')throw Error('no image');return fixture(url,opts);}});assert.equal(noImage.resource.name,'Fixture & Tools');assert.equal(noImage.candidates.length,0);
 });
 const original=importer.preview;importer.preview=(url,opts)=>original(url,{...opts,read:fixture});
 server=require('../server/app').listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;
 async function login(username){const r=await fetch(base+'/api/admin/session'),cookies=r.headers.getSetCookie().map(v=>v.split(';')[0]);const csrf=cookies.find(v=>v.startsWith('csrf=')).slice(5);const response=await fetch(base+'/api/admin/login',{method:'POST',headers:{cookie:cookies.join('; '),'x-csrf-token':csrf,'content-type':'application/json',origin:base},body:JSON.stringify({username,password:'Fixture-Import-2026'})});assert.equal(response.status,200);const data=await response.json();return {cookie:response.headers.getSetCookie().map(v=>v.split(';')[0]).join('; '),'x-csrf-token':data.csrfToken,'content-type':'application/json',origin:base};}
 const auth=await login('import-admin');
 async function post(url,body,headers=auth){const r=await fetch(base+'/api/admin'+url,{method:'POST',headers,body:JSON.stringify(body)});return {status:r.status,json:await r.json()};}
 let first,payload;
 await check('preview/save/export are admin-only and writes require CSRF and same origin',async()=>{
  assert.equal((await post('/resources/import-preview',{url:'https://alpha.example/'},{})).status,401);
  const noToken={...auth};delete noToken['x-csrf-token'];assert.equal((await post('/resources/import-preview',{url:'https://alpha.example/'},noToken)).status,403);
  assert.equal((await post('/resources/import',{},noToken)).status,403);assert.equal((await post('/resources/import-preview',{url:'https://alpha.example/'},{...auth,origin:'https://evil.example'})).status,403);
 });
 await check('save requires real fields and explicit publish confirmation; no automatic verification',async()=>{
  const preview=await post('/resources/import-preview',{url:'https://alpha.example/'});assert.equal(preview.status,200);first=preview.json;
  payload={...first.resource,importSource:first.inputUrl,status:'published',iconToken:first.candidates[0].token};
  assert.equal((await post('/resources/import',payload)).status,422);assert.equal((await post('/resources/import',{...payload,importConfirmed:true,summary:''})).status,400);
  const saved=await post('/resources/import',{...payload,importConfirmed:true,verificationState:'verified',verifiedAt:'2026-12-05'});assert.equal(saved.status,201);assert.equal(saved.json.resource.verificationState,'pending');assert.equal(saved.json.resource.sources[0].url,first.inputUrl);assert.ok(saved.json.resource.icon.available);
 });
 await check('duplicate preview and concurrent save cannot create or overwrite repeated resources',async()=>{
  const duplicate=await post('/resources/import-preview',{url:'http://www.alpha.example/?utm_campaign=test'});assert.equal(duplicate.status,200);assert.equal(duplicate.json.duplicates.length,1);assert.equal(duplicate.json.resource,null);
  assert.equal((await post('/resources/import',{...payload,importConfirmed:true,iconToken:undefined})).status,409);
  assert.equal((await post('/resources/import',{...payload,importConfirmed:true})).status,409);
  const body={type:'website',name:'Concurrent import',summary:'A real description',url:'https://concurrent.example/',importSource:'https://concurrent.example/',status:'draft'};
  const replies=await Promise.all([post('/resources/import',body),post('/resources/import',body)]);assert.deepEqual(replies.map(r=>r.status).sort(),[201,409]);assert.equal(db.q.get("SELECT COUNT(*) n FROM resources WHERE url='https://concurrent.example/'").n,1);
 });
 await check('redirect aliases, source URLs and platform URLs participate in duplicate checks',async()=>{
  const resources=require('../server/resources');resources.createResource({type:'website',name:'Final',summary:'Redirect target',url:'https://alpha.example/final',status:'draft'});
  const redirect=await importer.preview('https://alpha.example/redirect',{read:fixture});assert.equal(redirect.duplicates.length,1);
  const software=await post('/resources/import',{type:'software',name:'Shared app',summary:'Cross-platform application',officialUrl:'https://software.example/',platformLinks:[{platform:'windows',url:'https://downloads.example/windows'}],status:'draft',importSource:'https://github.com/shared/app'});assert.equal(software.status,201);
  assert.equal(importer.duplicates(['https://downloads.example/windows']).length,1);assert.equal(importer.duplicates(['https://github.com/shared/app']).length,1);
 });
 await check('audited import rolls back cleanly and keeps original database unchanged on failure',async()=>{
  const before=db.q.get('SELECT COUNT(*) n FROM resources').n;
  db.q.exec("CREATE TRIGGER import_audit_failure BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT,'audit failure fixture'); END");
  assert.throws(()=>importer.save({type:'website',name:'Rollback',summary:'A real summary',url:'https://rollback.example/',importSource:'https://rollback.example/',status:'draft'},{actor:'import-admin',source:'admin'}));
  db.q.exec('DROP TRIGGER import_audit_failure');assert.equal(db.q.get('SELECT COUNT(*) n FROM resources').n,before);
 });
 await check('single-resource JSON export is private and contains no accounts, tokens or original image data',async()=>{
  const id=db.q.get("SELECT id FROM resources WHERE url='https://alpha.example/'").id;
  const denied=await fetch(base+'/api/admin/resources/'+id+'/export');assert.equal(denied.status,401);
  const r=await fetch(base+'/api/admin/resources/'+id+'/export',{headers:auth});assert.equal(r.status,200);assert.ok(r.headers.get('content-disposition').includes('.json'));const data=await r.json();assert.equal(data.format,'shiyong-resource-review-v1');assert.equal(data.resource.name,'Fixture & Tools');assert.ok(!data.resource.icon&&!data.resource.iconToken);assert.ok(!JSON.stringify(data).includes('password_hash'));
 });
 await check('preview shares discovery rate limit and cannot bypass it through icon endpoint',async()=>{
  const rateAuth=await login('rate-admin');for(let i=0;i<5;i++)assert.equal((await post('/resources/import-preview',{url:'https://alpha.example/'},rateAuth)).status,200);
  assert.equal((await post('/resources/import-preview',{url:'https://alpha.example/'},rateAuth)).status,429);assert.equal((await post('/icons/discover',{url:'https://alpha.example/'},rateAuth)).status,429);
 });
 if(process.argv.includes('--browser'))await browserCheck(base,await login('browser-admin'),await login('race-admin'));
 console.log(JSON.stringify({passed,failed:0}));
}

async function browserCheck(base,auth,raceAuth){
 const browser=cp.spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--no-first-run','--remote-debugging-port=9418','--user-data-dir='+path.join(tmp,'chrome'),'about:blank'],{windowsHide:true,stdio:'ignore'});let ws;
 try{
  let tabs;for(let i=0;i<100;i++){try{tabs=await(await fetch('http://127.0.0.1:9418/json/list')).json();if(tabs.some(t=>t.type==='page'))break;}catch{}await sleep(100);}
  ws=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});let seq=0;const pending=new Map(),errors=[];
  ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);};
  const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},15000);pending.set(id,{resolve:r=>{clearTimeout(timer);resolve(r);},reject:e=>{clearTimeout(timer);reject(e);}});ws.send(JSON.stringify({id,method,params}));});
  const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
  const until=async expression=>{for(let i=0;i<150;i++){if(await ev(expression))return;await sleep(100);}throw Error('Browser timeout '+expression);};
  await send('Page.enable');await send('Runtime.enable');await send('Network.enable');
  for(const cookie of auth.cookie.split('; ')){const index=cookie.indexOf('=');await send('Network.setCookie',{url:base,name:cookie.slice(0,index),value:cookie.slice(index+1)});}
  await send('Page.navigate',{url:base+'/admin'});await until("document.querySelector('#admin-view')&&!document.querySelector('#admin-view').hidden");
  await ev("document.querySelector('[data-tab=resources]').click()");
  for(const width of [1440,768,390,320]){
   await send('Emulation.setDeviceMetricsOverride',{width,height:960,deviceScaleFactor:1,mobile:width<600});
   await ev("document.querySelector('#btn-link-import').click()");
   await ev(`document.querySelector('#import-url').value='https://alpha.example/browser${width}';document.querySelector('#import-read').click()`);
   await until("!document.querySelector('#import-preview').hidden&&!document.querySelector('#import-draft').disabled");
   assert.equal(await ev("document.querySelector('#import-name').value"),'Fixture & Tools');
   assert.equal(await ev("document.querySelector('#import-publish').disabled"),true);
   assert.equal(await ev("document.querySelector('#link-import-modal').scrollWidth<=document.querySelector('#link-import-modal').clientWidth+2"),true);
   assert.equal(await ev("document.documentElement.scrollWidth<=innerWidth+2"),true);
   const shot=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(output,'import-'+width+'.png'),Buffer.from(shot.data,'base64'));
   if(width===1440){
    await ev("document.querySelector('#import-more').open=true;document.querySelector('#import-description').value='<img src=x onerror=alert(1)>';document.querySelector('#import-draft').click()");
    await until("!document.querySelector('#import-success').hidden");assert.ok((await ev("document.querySelector('#import-success-text').textContent")).includes('草稿'));
    assert.ok(await ev("fetch(document.querySelector('#import-export').href).then(r=>r.json()).then(d=>d.resource.description.includes('<img'))"));
    await ev("document.querySelector('#import-read').click()");await until("!document.querySelector('#import-duplicates').hidden");
    assert.equal(await ev("document.querySelector('#import-success').hidden"),true);
   } else if(width===768){
    await ev("document.querySelector('#import-confirmed').click();document.querySelector('#import-publish').click()");await until("!document.querySelector('#import-success').hidden");assert.ok((await ev("document.querySelector('#import-success-text').textContent")).includes('已发布'));
   } else if(width===390){
    const doc=await send('DOM.getDocument'),node=await send('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#import-icon-file'});const file=path.join(tmp,'manual.png');fs.writeFileSync(file,image);await send('DOM.setFileInputFiles',{nodeId:node.nodeId,files:[file]});await until("document.querySelector('#import-icons').textContent.includes('手动上传')");
   }
   await ev("document.querySelector('#link-import-modal').close()");await sleep(100);
  }
  for(const cookie of raceAuth.cookie.split('; ')){const index=cookie.indexOf('=');await send('Network.setCookie',{url:base,name:cookie.slice(0,index),value:cookie.slice(index+1)});}
  // GitHub without homepage: platforms must be explicit, no silent Windows default.
  await ev("document.querySelector('#btn-link-import').click();document.querySelector('#import-url').value='https://github.com/demo/no-home';document.querySelector('#import-read').click()");
  await until("!document.querySelector('#import-preview').hidden&&!document.querySelector('#import-draft').disabled");
  assert.equal(await ev("document.querySelector('#import-type').value"),'software');assert.equal(await ev("document.querySelectorAll('.sy-import-platforms input:checked').length"),0);
  await ev("document.querySelector('#import-draft').click()");assert.ok((await ev("document.querySelector('#import-error').textContent")).includes('至少选择'));
  await ev("document.querySelector('.sy-import-platforms input[value=windows]').click();document.querySelector('#import-draft').click()");await until("!document.querySelector('#import-success').hidden");
  await ev("document.querySelector('#link-import-modal').close();document.querySelector('#btn-new-resource').click()");await until("document.querySelector('#resource-modal').open");await ev("document.querySelector('#resource-modal').close()");
  for(const cookie of raceAuth.cookie.split('; ')){const index=cookie.indexOf('=');await send('Network.setCookie',{url:base,name:cookie.slice(0,index),value:cookie.slice(index+1)});}
  const originalPreview=importer.preview;let started=false;
  importer.preview=async(url,options)=>{const result=await originalPreview(url,options);started=true;await sleep(250);return result;};
  const stagedBefore=fs.readdirSync(icons.stagingDir).filter(f=>f.endsWith('.webp')).length;
  await ev("document.querySelector('#btn-link-import').click();document.querySelector('#import-url').value='https://alpha.example/stale';document.querySelector('#import-read').click()");
  for(let i=0;i<100&&!started;i++)await sleep(10);assert.equal(started,true);
  await ev("document.querySelector('#link-import-modal').close()");await sleep(50);await ev("document.querySelector('#btn-link-import').click()");await sleep(400);
  assert.equal(await ev("document.querySelector('#import-preview').hidden"),true);assert.equal(await ev("document.querySelector('#import-name').value"),'');
  assert.ok(fs.readdirSync(icons.stagingDir).filter(f=>f.endsWith('.webp')).length<=stagedBefore);
  importer.preview=originalPreview;
  await ev("document.querySelector('#import-url').value='https://alpha.example/malicious';document.querySelector('#import-url').focus()");
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await until("!document.querySelector('#import-preview').hidden&&!document.querySelector('#import-draft').disabled");
  assert.ok((await ev("document.querySelector('#import-summary').value")).includes('<img'));assert.equal(await ev("typeof window.importXss"),'undefined');
  await ev("document.querySelector('#import-name').value='保留的手动名称';document.querySelector('#import-url').value='https://restricted.example/';document.querySelector('#import-url').dispatchEvent(new Event('input'));document.querySelector('#import-read').click()");
  await until("!document.querySelector('#import-preview').hidden&&!document.querySelector('#import-draft').disabled");assert.equal(await ev("document.querySelector('#import-name').value"),'保留的手动名称');
  await ev("document.querySelector('#import-url').value='https://alpha.example/';document.querySelector('#import-url').dispatchEvent(new Event('input'));document.querySelector('#import-read').click()");
  await until("!document.querySelector('#import-duplicates').hidden");await ev("document.querySelector('#import-duplicates button').click()");await until("document.querySelector('#resource-modal').open");
  assert.equal(await ev("document.querySelector('#res-name').value"),'Fixture & Tools');await ev("document.querySelector('#resource-modal').close()");
  assert.deepEqual(errors,[]);console.log('PASS Chrome four viewports, website draft/publish/export, manual icon, software platform confirmation, manual creation preserved, no runtime exceptions');
  console.log('PASS Chrome cancelled staging cleanup, new-dialog isolation, Enter to read, untrusted text stays inert, failed metadata retains edits, duplicate opens existing resource');
 }finally{ws?.close();browser.kill();}
}

main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{server?.close();db.closeDb();});
