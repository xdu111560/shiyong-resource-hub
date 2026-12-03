'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=fs.mkdtempSync(path.join(__dirname,'.tmp-reliability-'));
process.env.DATA_DIR=path.join(root,'data');process.env.UPLOADS_DIR=path.join(root,'uploads');process.env.VISITOR_CREATE_RATE_MAX='50';process.env.VISITOR_RESTORE_RATE_MAX='50';
const config=require('../server/config'),db=require('../server/db'),ops=require('../scripts/lib/maintenance'),{audit,publicIPv4,probe}=require('../scripts/lib/quality');
const parser=require('../public/assets/recovery-file'),{createResource}=require('../server/resources');db.initDb();
const app=require('../server/app'),server=app.listen(0,'127.0.0.1');let base;
async function api(route,method='GET',body,identity={}){const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json',cookie:identity.cookie||'','x-csrf-token':identity.csrf||''},body:body===undefined?undefined:JSON.stringify(body)});return {status:response.status,body:await response.json(),cookie:response.headers.getSetCookie().map(v=>v.split(';')[0]).join('; '),headers:response.headers};}
async function check(name,fn){await fn();console.log('PASS '+name);}
(async()=>{
 await new Promise(resolve=>server.listening?resolve():server.once('listening',resolve));base='http://127.0.0.1:'+server.address().port;
 const item=createResource({type:'website',name:'恢复测试网站',summary:'保存记录',url:'https://example.com',status:'published'});
 let owner,code;
 await check('recovery file parser accepts exported/legacy text and rejects ambiguous or oversized files',async()=>{
  const raw='a1'.repeat(32),formatted=raw.match(/.{8}/g).join('-');assert.equal(parser.parse('拾用\n'+formatted+'\n请保管'),formatted.toUpperCase());assert.equal(parser.parse(raw),formatted.toUpperCase());assert.throws(()=>parser.parse(raw+'\n'+'b2'.repeat(32)));assert.throws(()=>parser.parse('a'.repeat(16385)));assert.throws(()=>parser.parse('a'.repeat(32)));
 });
 await check('new-device recovery preserves private records and credential rotation rejects old keys',async()=>{
  const created=await api('/api/visitor/identities','POST',{nickname:'恢复测试者',bio:'简介保持完整',avatarKind:'builtin',avatarKey:'orbit'});assert.equal(created.status,201);code=created.body.recovery;owner={cookie:created.cookie,csrf:created.body.csrf};
  assert.equal((await api('/api/resources/'+item.id+'/favorite','POST',{},owner)).status,200);
  assert.equal((await api('/api/resources/'+item.id+'/reports','POST',{kind:'content',body:'请核对这条网站简介'},owner)).status,201);
  const restored=await api('/api/visitor/restore','POST',{recovery:parser.parse('拾用备份\n'+code)});assert.equal(restored.status,201);assert.equal(restored.body.visitor.publicId,created.body.visitor.publicId);assert.equal(restored.body.visitor.bio,'简介保持完整');const device={cookie:restored.cookie,csrf:restored.body.csrf};
  assert.equal((await api('/api/visitor/favorites','GET',undefined,device)).body.total,1);assert.equal((await api('/api/visitor/reports','GET',undefined,device)).body.total,1);
  const rotated=await api('/api/visitor/recovery','POST',{},device);assert.equal(rotated.status,200);assert.equal((await api('/api/visitor/restore','POST',{recovery:code})).status,401);assert.equal((await api('/api/visitor/restore','POST',{recovery:rotated.body.recovery})).status,201);assert.equal((await api('/api/visitor/favorites','GET',undefined,owner)).status,200);
  assert.equal((await api('/api/visitor/restore','POST',{recovery:'f'.repeat(32)})).status,401);
  assert.equal((await api('/api/admin/maintenance')).status,401);
 });
 await check('quality report separates broken, restricted and uncertain links without changing resources',async()=>{
  const items=[{id:1,name:'A',type:'software',summary:'简介',officialUrl:'https://example.com/a',platformLinks:[]},{id:2,name:'B',type:'website',summary:'',url:'https://www.example.com/a',platformLinks:[]}];
  const out=await audit(items,{checkLink:async url=>({state:url.includes('www.')?'restricted':'broken',status:url.includes('www.')?403:404}),hasIcon:i=>i.id===1});assert.equal(out.total,2);assert.ok(out.items[1].issues.some(i=>i.includes('重复')));assert.ok(out.items[1].issues.includes('缺少可用真实图标'));assert.equal(out.counts.restricted,1);assert.equal(out.counts.broken,1);
  for(const ip of ['127.0.0.1','10.0.0.2','169.254.169.254','100.64.0.1','224.0.0.1','::1'])assert.equal(publicIPv4(ip),false);assert.equal(publicIPv4('8.8.8.8'),true);assert.equal((await probe('http://127.0.0.1/')).state,'blocked');assert.equal((await probe('file:///etc/passwd')).state,'blocked');
 });
 let snap;
 await check('snapshot includes assets and restores counts privately without touching live data',async()=>{
  fs.mkdirSync(config.visitorAvatarDir,{recursive:true});fs.writeFileSync(path.join(config.visitorAvatarDir,'fixture.txt'),'private bytes');
  snap=ops.backup(config,path.join(root,'backups'),2);assert.equal(snap.ok,true);const before=ops.inspect(config.dbPath);const manifest=ops.verify(snap.dir);assert.ok(manifest.files.some(f=>f.path.includes('fixture.txt')));
  const restored=ops.drill(config,snap.dir,path.join(root,'restore-copy'));assert.deepEqual(restored.counts,before.counts);assert.deepEqual(ops.inspect(config.dbPath),before);assert.throws(()=>ops.drill(config,snap.dir,config.dataDir));assert.throws(()=>ops.drill(config,snap.dir,path.join(root,'restore-copy')));
 });
 await check('tampering, unsafe backup roots, concurrent locks and stale records are detected',async()=>{
  const asset=path.join(snap.dir,'assets','visitor-avatars','fixture.txt');fs.appendFileSync(asset,'tampered');assert.throws(()=>ops.verify(snap.dir));assert.throws(()=>ops.backup(config,path.join(config.dataDir,'backup')));
  fs.writeFileSync(path.join(root,'backups','.backup-lock'),'');assert.throws(()=>ops.backup(config,path.join(root,'backups')));fs.unlinkSync(path.join(root,'backups','.backup-lock'));
  ops.atomic(path.join(config.dataDir,'maintenance','health.json'),{ok:true,checkedAt:'2000-01-01T00:00:00Z'});assert.equal(require('../server/maintenance-status').status().health.stale,true);
  const target=path.join(config.visitorAvatarDir,'external-link');try{fs.symlinkSync(path.join(root,'backups'),target,process.platform==='win32'?'junction':'dir');assert.throws(()=>ops.backup(config,path.join(root,'backups')));}catch(e){if(!['EPERM','EACCES'].includes(e.code))throw e;}finally{if(fs.existsSync(target))fs.unlinkSync(target);}
 });
 await check('health alerts after three failures and records a single recovery transition',async()=>{
  let state={};state=ops.healthTransition(state,false);assert.equal(state.alert,false);state=ops.healthTransition(state,false);state=ops.healthTransition(state,false);assert.equal(state.alert,true);assert.equal(state.events.length,1);state=ops.healthTransition(state,false);assert.equal(state.events.length,1);state=ops.healthTransition(state,true);assert.equal(state.failures,0);assert.equal(state.events[1].type,'recovered');
 });
 console.log('6 reliability groups passed');
})().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>{server.close();db.closeDb();});
