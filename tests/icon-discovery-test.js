'use strict';
// Isolated database + injected HTTP transport; never permits local targets in production.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {PassThrough}=require('node:stream'),{EventEmitter}=require('node:events'),zlib=require('node:zlib'),sharp=require('sharp');
const tmp=fs.mkdtempSync(path.join(__dirname,'.tmp-discovery-'));
process.env.DATA_DIR=path.join(tmp,'data');process.env.UPLOADS_DIR=path.join(tmp,'uploads');
const db=require('../server/db'),icons=require('../server/icons'),discovery=require('../server/icon-discovery');
const {safeUrl,createReader}=require('../server/icon-network'),{iconBytes}=require('../server/icon-image');
let passed=0,server;
async function check(name,fn){await fn();console.log('PASS '+name);passed++;}
function transport(routes,seen=[]){return (url,options,callback)=>{
 const req=new EventEmitter();let res;req.destroy=()=>res?.destroy();
 req.end=()=>process.nextTick(()=>{
  seen.push({url:url.href,options}); const record=routes[url.href];
  if(!record){req.emit('error',Error('missing fixture'));return;}
  options.lookup(url.hostname,{all:true},(error,ip)=>{assert.ifError(error);assert.equal(ip[0].address,'93.184.216.34');});
  res=new PassThrough();res.statusCode=record.status||200;res.headers=record.headers||{};
  callback(res);if(!res.destroyed){if(record.hang)return;res.end(record.body||'');}
 });return req;
};}
const publicLookup=async()=>[{address:'93.184.216.34',family:4}];
const png=async(size,color='#4376ee')=>sharp({create:{width:size,height:size,channels:4,background:color}}).png().toBuffer();
const fixture='https://icons.example/';let images;
async function readFixture(url,{signal}={}){
 if(signal?.aborted)throw Error('cancelled');
 if(url.includes('failure'))throw require('../server/errors').httpError(422,'ICON_HTTP','fixture failure');
 const body= url===fixture ? Buffer.from('<base href="/assets/"><link rel="apple-touch-icon" href="large.png"><link rel="icon" href="small.png"><link rel="icon" href="large.png"><link rel="manifest" href="/app.webmanifest"><meta property="og:image" content="/cover.png">')
 :url.endsWith('.webmanifest')?Buffer.from(JSON.stringify({icons:[{src:'assets/third.png'}]}))
 :url.endsWith('large.png')?images[0]:url.endsWith('small.png')?images[1]:url.endsWith('third.png')?images[2]:null;
 if(!body)throw Error('fixture 404');return {url,body,type:url.endsWith('.png')?'image/png':'text/html'};
}
function ico(frame,w,h){const header=Buffer.alloc(22);header.writeUInt16LE(1,2);header.writeUInt16LE(1,4);header[6]=w===256?0:w;header[7]=h===256?0:h;header.writeUInt32LE(frame.length,14);header.writeUInt32LE(22,18);return Buffer.concat([header,frame]);}
async function main(){
 images=await Promise.all([png(128),png(32,'#ee7744'),png(64,'#55bb88')]);
 await check('reject credentials, schemes, IPv6, local names and nonstandard ports',async()=>{
  for(const url of ['file:///tmp/a','http://user:pass@example.com','http://[::1]','https://example.com:8443','http://localhost','http://x.local','http://example.com:443'])assert.throws(()=>safeUrl(url));
 });
 await check('deny all private, loopback, metadata and ambiguous DNS answers before HTTP',async()=>{
  for(const ip of ['127.0.0.1','10.1.1.1','169.254.169.254','172.16.1.1','192.168.1.1','100.64.0.1','0.0.0.0','198.18.0.1','224.0.0.1']){
   const read=createReader({lookup:async()=>[{address:ip,family:4}],request:()=>{throw Error('must not connect');}});
   await assert.rejects(read('http://example.com'),e=>e.code==='ICON_PRIVATE_ADDRESS');
  }
  const read=createReader({lookup:async()=>[...await publicLookup(),{address:'127.0.0.1',family:4}]});
  await assert.rejects(read('http://example.com'),e=>e.code==='ICON_PRIVATE_ADDRESS');
 });
 await check('pin resolved public IP and send no cookie, authorization or referer',async()=>{
  const seen=[],read=createReader({lookup:publicLookup,request:transport({[fixture]:{body:'ok'}},seen)});
  assert.equal((await read(fixture)).body.toString(),'ok');assert.equal(seen.length,1);
  for(const key of ['cookie','authorization','referer'])assert.ok(!Object.keys(seen[0].options.headers).some(k=>k.toLowerCase()===key));
 });
 await check('reject cross-origin, private redirect and HTTPS downgrade',async()=>{
  for(const target of ['https://other.example/i.png','http://icons.example/i.png']){
   const read=createReader({lookup:publicLookup,request:transport({[fixture]:{status:302,headers:{location:target}}})});
   await assert.rejects(read(fixture,{origin:fixture.slice(0,-1)}),e=>['ICON_CROSS_ORIGIN','ICON_DOWNGRADE'].includes(e.code));
  }
  const read=createReader({lookup:async host=>host==='127.0.0.1'?[{address:host,family:4}]:publicLookup(),request:transport({[fixture]:{status:302,headers:{location:'https://127.0.0.1/'}}})});
  await assert.rejects(read(fixture),e=>e.code==='ICON_PRIVATE_ADDRESS');
 });
 await check('bound wire bytes, decompressed bytes, page type, cancellation and timeout',async()=>{
  const bomb=zlib.gzipSync(Buffer.alloc(300*1024,65));
  for(const record of [{headers:{'content-length':'300000'},body:''},{body:Buffer.alloc(300*1024)},{headers:{'content-encoding':'gzip'},body:bomb}]){
   const read=createReader({lookup:publicLookup,request:transport({[fixture]:record})});
   await assert.rejects(read(fixture,{kind:'page'}),e=>e.code==='ICON_TOO_LARGE');
  }
  const read=createReader({lookup:publicLookup,request:transport({[fixture]:{headers:{'content-type':'application/octet-stream'}}})});
  await assert.rejects(read(fixture,{kind:'page'}),e=>e.code==='ICON_NOT_HTML');
  const slow=createReader({lookup:publicLookup,request:transport({[fixture]:{hang:true}})});
  await assert.rejects(slow(fixture,{deadline:Date.now()+40}),e=>e.code==='ICON_TIMEOUT');
  const controller=new AbortController();const pending=slow(fixture,{signal:controller.signal});setTimeout(()=>controller.abort(),10);
  await assert.rejects(pending,e=>e.code==='ICON_CANCELLED');
 });
 await check('parse base, HTML entities, rel tokens and exclude external icons and sharing images',async()=>{
  const parsed=discovery.pageIcons('<base href="/a/"><link rel="shortcut icon" href="i.png?a=1&amp;b=2"><link rel="icon" href="https://other.example/a"><meta property="og:image" content="cover.png">',fixture);
  assert.equal(parsed.candidates.length,1);assert.equal(parsed.candidates[0].url,fixture+'a/i.png?a=1&b=2');assert.equal(parsed.crossOrigin,true);
 });
 await check('decode PNG-in-ICO and standard 24/32-bit DIB, reject malformed ICO',async()=>{
  assert.equal((await sharp(await iconBytes(ico(images[0],128,128))).metadata()).width,128);
  for(const bits of [24,32]){const dib=Buffer.alloc(40+8+8);dib.writeUInt32LE(40);dib.writeInt32LE(1,4);dib.writeInt32LE(4,8);dib.writeUInt16LE(1,12);dib.writeUInt16LE(bits,14);dib[42]=255;dib[43]=255;dib[46]=255;dib[47]=255;assert.equal((await sharp(await iconBytes(ico(dib,1,2))).metadata()).height,2);}
  await assert.rejects(iconBytes(Buffer.from([0,0,1,0,64,0])));
 });
 db.initDb();const {hashPassword}=require('../server/security'),resources=require('../server/resources'),now=new Date().toISOString();
 for(const username of ['fixture-admin','other-admin'])db.q.run('INSERT INTO admins(username,password_hash,created_at,updated_at) VALUES(?,?,?,?)',username,hashPassword('Fixture-Admin-2026'),now,now);
 const item=resources.createResource({type:'website',name:'Fixture website',summary:'Official icon fixture',status:'published',url:fixture});
 await check('schema 14 keeps existing bindings and supports provenance columns',async()=>{assert.equal(db.q.get('PRAGMA user_version').user_version,14);assert.ok(db.q.all('PRAGMA table_info(resource_icons)').some(c=>c.name==='source_url'));});
 const originalDiscover=discovery.discover;
 await check('three unique candidates, actual dimensions, manifest, ranking and no binding before save',async()=>{
  const result=await originalDiscover(fixture,{ownerId:1,read:readFixture});assert.equal(result.candidates.length,3);assert.equal(result.candidates[0].width,128);assert.equal(result.candidates[0].recommended,true);assert.ok(result.candidates.some(c=>c.width===32&&c.lowResolution));assert.equal(db.q.get('SELECT COUNT(*) n FROM resource_icons').n,0);
  for(const c of result.candidates)icons.discardIconArtifacts(null,c.token);
  await assert.rejects(originalDiscover('https://github.com/owner/project',{read:readFixture}),e=>e.code==='ICON_REPOSITORY');
 });
 await check('cancel after encoding removes staged files; expired staging is swept',async()=>{
  const controller=new AbortController();let token;
  await assert.rejects(originalDiscover(fixture,{read:readFixture,signal:controller.signal,stage:async(bytes,meta)=>{const out=await icons.stageUpload(bytes,meta);token=out.token;controller.abort();return out;}}));
  assert.throws(()=>icons.readStaged(token));
  const out=await icons.stageUpload(images[0]);
  const old=new Date(Date.now()-icons.STAGE_TTL_MS-60000);
  for(const ext of ['webp','json'])fs.utimesSync(path.join(icons.stagingDir,out.token+'.'+ext),old,old);
  icons.sweepStaging();assert.throws(()=>icons.readStaged(out.token));
 });
 await check('reject SVG, animated/HTML fake image and huge dimensions without staging',async()=>{
  for(const body of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"></svg>'),Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64'),Buffer.from('<html>fake image</html>'),await png(4097)]){
   const read=async url=>({url,body:url===fixture?Buffer.from('<link rel="icon" href="/i.png">'):body});
   await assert.rejects(originalDiscover(fixture,{read}));
  }
 });
 discovery.discover=(url,options)=>originalDiscover(url,{...options,read:readFixture});
 server=require('../server/app').listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;
 const anonymous=await fetch(base+'/api/admin/icons/discover',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({url:fixture})});assert.equal(anonymous.status,401);
 async function login(username){const session=await fetch(base+'/api/admin/session');const cookies=session.headers.getSetCookie().map(v=>v.split(';')[0]);const csrf=cookies.find(v=>v.startsWith('csrf=')).slice(5);
  const result=await fetch(base+'/api/admin/login',{method:'POST',headers:{cookie:cookies.join('; '),'x-csrf-token':csrf,'content-type':'application/json',origin:base},body:JSON.stringify({username,password:'Fixture-Admin-2026'})});assert.equal(result.status,200);const json=await result.json();return {cookie:result.headers.getSetCookie().map(v=>v.split(';')[0]).join('; '),'x-csrf-token':json.csrfToken,'content-type':'application/json',origin:base};}
 const headers=await login('fixture-admin'),other=await login('other-admin');
 async function post(url,body,custom=headers,method='POST'){const r=await fetch(base+'/api/admin'+url,{method,headers:custom,body:JSON.stringify(body)});return {status:r.status,json:await r.json()};}
 let candidate;
 await check('authenticated discovery requires CSRF and same origin; anonymous 401',async()=>{
  const missing={...headers};delete missing['x-csrf-token'];assert.equal((await post('/icons/discover',{url:fixture},missing)).status,403);
  assert.equal((await post('/icons/discover',{url:fixture},{...headers,origin:'https://evil.example'})).status,403);
 });
 await check('preview/staging owned by admin; save only binds and records source, time, hash and audit',async()=>{
  const result=await post('/icons/discover',{url:fixture});assert.equal(result.status,200);candidate=result.json.candidates[0];
  assert.equal(db.q.get('SELECT COUNT(*) n FROM resource_icons').n,0);
  const preview=await fetch(base+candidate.previewUrl,{headers:other});assert.equal(preview.status,403);
  assert.equal((await post('/resources/'+item.id,{...item,iconToken:candidate.token},other,'PUT')).status,403);
  assert.equal((await post('/resources/'+item.id,{...item,iconToken:candidate.token},headers,'PUT')).status,200);
  const icon=db.q.get('SELECT * FROM resource_icons WHERE resource_id=?',item.id);assert.equal(icon.source_url,fixture+'assets/large.png');assert.equal(icon.source_page,fixture);assert.ok(icon.fetched_at);assert.equal(icon.sha256,candidate.sha256);
  const audit=db.q.all('SELECT * FROM audit_logs').map(r=>JSON.stringify(r)).join('');assert.ok(audit.includes('large.png'));
 });
 await check('v13 icon table migrates additively and retains stored image hash',async()=>{
  db.q.exec("ALTER TABLE resource_icons DROP COLUMN source_url; ALTER TABLE resource_icons DROP COLUMN source_page; ALTER TABLE resource_icons DROP COLUMN fetched_at; PRAGMA user_version=13;");
  db.closeDb();db.initDb();assert.equal(db.q.get('PRAGMA user_version').user_version,14);
  const row=db.q.get('SELECT * FROM resource_icons WHERE resource_id=?',item.id);assert.equal(row.sha256,candidate.sha256);assert.equal(row.source_url,'');
 });
 await check('discard cannot delete another admin candidate or bound file; failures preserve old binding',async()=>{
  const result=await post('/icons/discover',{url:fixture}),tokens=result.json.candidates.map(c=>c.token);
  await post('/icons/discard',{tokens},other);assert.ok(icons.readStaged(tokens[0]));
  await post('/icons/discard',{tokens});assert.throws(()=>icons.readStaged(tokens[0]));
  await post('/icons/discard',{tokens:[candidate.token]});assert.ok(fs.existsSync(icons.iconPath(candidate.token+'.webp')));
  assert.equal((await post('/icons/discover',{url:'https://failure.example/'})).status,422);
  assert.equal(db.q.get('SELECT sha256 FROM resource_icons WHERE resource_id=?',item.id).sha256,candidate.sha256);
 });
 await check('rate limit allows five authenticated attempts per minute, then 429',async()=>{
  for(let i=0;i<2;i++){const r=await post('/icons/discover',{url:fixture});assert.equal(r.status,200);await post('/icons/discard',{tokens:r.json.candidates.map(c=>c.token)});}
  assert.equal((await post('/icons/discover',{url:fixture})).status,429);
 });
 if(process.argv.includes('--browser'))await browserCheck(base,other,item.id);
 await check('global discovery concurrency is limited to two, with staged results cleaned',async()=>{
  const original=discovery.discover;let release;const gate=new Promise(r=>release=r);let started=0;
  const account='concurrency-admin';db.q.run('INSERT INTO admins(username,password_hash,created_at,updated_at) VALUES(?,?,?,?)',account,hashPassword('Fixture-Admin-2026'),now,now);
  const auth=await login(account);
  discovery.discover=async(url,opts)=>{started++;await gate;return original(url,opts);};
  const first=post('/icons/discover',{url:fixture},auth),second=post('/icons/discover',{url:fixture},auth);
  try{for(let i=0;i<100&&started<2;i++)await new Promise(r=>setTimeout(r,10));assert.equal(started,2);assert.equal((await post('/icons/discover',{url:fixture},auth)).status,429);}
  finally{release();}
  for(const result of await Promise.all([first,second])){assert.equal(result.status,200);await post('/icons/discard',{tokens:result.json.candidates.map(c=>c.token)},auth);}
  discovery.discover=original;
 });
 console.log(JSON.stringify({passed,failed:0}));
}
async function browserCheck(base,headers,itemId){
 const cp=require('node:child_process');const profile=path.join(tmp,'chrome');
 const browser=cp.spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--no-first-run','--remote-debugging-port=9417','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'});
 let ws;const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 try{
  let tabs;for(let i=0;i<100;i++){try{tabs=await(await fetch('http://127.0.0.1:9417/json/list')).json();if(tabs.some(t=>t.type==='page'))break;}catch{}await sleep(100);}
  ws=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});let id=0;const pending=new Map();
  ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}};
  const send=(method,params={})=>new Promise((resolve,reject)=>{const key=++id;const timer=setTimeout(()=>{pending.delete(key);reject(Error('CDP timeout '+method));},15000);pending.set(key,{resolve:r=>{clearTimeout(timer);resolve(r);},reject:e=>{clearTimeout(timer);reject(e);}});ws.send(JSON.stringify({id:key,method,params}));});
  const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
  const until=async expression=>{for(let i=0;i<100;i++){if(await ev(expression))return;await sleep(100);}throw Error('Browser timeout '+expression);};
  await send('Page.enable');await send('Network.enable');
  for(const cookie of headers.cookie.split('; ')){const i=cookie.indexOf('=');await send('Network.setCookie',{url:base,name:cookie.slice(0,i),value:cookie.slice(i+1)});}
  await send('Page.navigate',{url:base+'/admin'});await until("document.querySelector('#admin-view') && !document.querySelector('#admin-view').hidden");
  await ev("document.querySelector('[data-tab=resources]').click()");await until("document.querySelector('#resources-body button')");
  discovery.discover=async(url,options)=>{await sleep(250);return browserDiscover(url,options);};
  async function browserDiscover(url,options){return savedDiscover(url,{...options,read:readFixture});}
  for(const width of [1440,768,390,320]){
   await send('Emulation.setDeviceMetricsOverride',{width,height:960,deviceScaleFactor:1,mobile:width<600});
   await ev("document.querySelector('#btn-new-resource').click()");await until("document.querySelector('#resource-modal').open");
   await ev("document.querySelector('#res-type').value='website';document.querySelector('#res-type').dispatchEvent(new Event('change'));document.querySelector('#res-url').value='https://icons.example/';document.querySelector('#res-icon-discover').click()");
   await until("document.querySelectorAll('.icon-candidate').length===3");
   assert.equal(await ev("document.querySelector('#resource-modal').scrollWidth<=document.querySelector('#resource-modal').clientWidth+2"),true);
   if(width===1440){await ev("document.querySelector('.icon-candidate').focus()");await send('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',windowsVirtualKeyCode:32});await send('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});}
   else await ev("document.querySelector('.icon-candidate').click()");
   assert.equal(await ev("document.querySelector('.icon-candidate').getAttribute('aria-pressed')"),'true');
   const out=path.resolve(__dirname,'../evidence/admin-icon-discovery/local');fs.mkdirSync(out,{recursive:true});const screenshot=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(out,'admin-'+width+'.png'),Buffer.from(screenshot.data,'base64'));
   if(width===1440){
    await ev("document.querySelector('#res-url').value='https://changed.example/';document.querySelector('#res-url').dispatchEvent(new Event('input'))");
    assert.equal(await ev("document.querySelectorAll('.icon-candidate').length"),0);
    assert.equal(await ev("document.querySelector('#res-icon-preview').hidden"),true);
   }
   await ev("document.querySelector('#resource-modal').close()");await sleep(100);
  }
  // Editing an existing bound resource does not erase its icon when URL validation fails.
  await ev("Array.from(document.querySelectorAll('#resources-body button')).find(b=>b.textContent==='编辑').click()");
  await until("document.querySelector('#resource-modal').open");
  const previous=await ev("document.querySelector('#res-icon-preview').getAttribute('src')");
  await ev("document.querySelector('#res-url').value='';document.querySelector('#res-icon-discover').click()");
  assert.equal(await ev("document.querySelector('#res-icon-error').hidden"),false);
  assert.equal(await ev("document.querySelector('#res-icon-preview').getAttribute('src')"),previous);
  const upload=path.join(tmp,'manual.png');fs.writeFileSync(upload,images[2]);
  const document=await send('DOM.getDocument');const input=await send('DOM.querySelector',{nodeId:document.root.nodeId,selector:'#res-icon-file'});
  await send('DOM.setFileInputFiles',{nodeId:input.nodeId,files:[upload]});
  await until("document.querySelector('#res-icon-status').textContent.includes('已就绪')");
  assert.notEqual(await ev("document.querySelector('#res-icon-preview').getAttribute('src')"),previous);
  await ev("document.querySelector('#resource-modal').close()");
  await ev("document.querySelector('#btn-new-resource').click()");await until("document.querySelector('#resource-modal').open");
  await ev("document.querySelector('#res-type').value='website';document.querySelector('#res-type').dispatchEvent(new Event('change'));document.querySelector('#res-url').value='https://icons.example/';document.querySelector('#res-icon-discover').click();document.querySelector('#resource-modal').close()");
  await sleep(100);await ev("document.querySelector('#btn-new-resource').click()");await until("document.querySelector('#resource-modal').open");await sleep(500);
  assert.equal(await ev("document.querySelectorAll('.icon-candidate').length"),0);
  assert.equal(await ev("document.querySelector('#res-icon-preview').hidden"),true);
  await ev("document.querySelector('#resource-modal').close()");
  console.log('PASS browser candidates, keyboard, manual upload, URL invalidation, stale-response isolation and layout at 1440/768/390/320');
 }finally{ws?.close();browser.kill();}
}
const savedDiscover=discovery.discover;
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{server?.close();db.closeDb();});
