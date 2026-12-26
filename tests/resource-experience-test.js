'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const temp=fs.mkdtempSync(path.join(__dirname,'.tmp-experience-'));
process.env.DATA_DIR=temp;process.env.UPLOADS_DIR=path.join(temp,'uploads');process.env.VISITOR_CREATE_RATE_MAX='100';
const {initDb,q,closeDb}=require('../server/db');const {hashPassword}=require('../server/security');
const {createResource,updateResource,listResources}=require('../server/resources');
initDb();const now=new Date().toISOString();q.run('INSERT INTO admins(username,password_hash,created_at,updated_at) VALUES(?,?,?,?)','test-admin',hashPassword('Experience-Admin-2026'),now,now);
const resource=createResource({type:'software',name:'跨平台样本',summary:'测试条目',officialUrl:'https://example.com/',status:'published',platformLinks:[{platform:'android',url:'https://example.com/android'},{platform:'windows',url:'https://example.com/windows'},{platform:'macos',url:'https://example.com/mac'},{platform:'linux',url:'https://example.com/linux'},{platform:'ios',url:'https://example.com/ios'}]});
const app=require('../server/app'),server=app.listen(0,'127.0.0.1');let base;const jar=new Map();
async function request(url,method='GET',body,who={}){const response=await fetch(base+url,{method,headers:{'Content-Type':'application/json',...(who.cookie?{cookie:who.cookie}:{}),...(who.csrf?{'x-csrf-token':who.csrf}:{}),...(who.origin?{origin:who.origin}:{})},body:body===undefined?undefined:JSON.stringify(body)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data={text};}return {status:response.status,data,headers:response.headers};}
async function visitor(nickname){const res=await request('/api/visitor/identities','POST',{nickname,avatarKind:'builtin',avatarKey:'orbit'});assert.equal(res.status,201);return {cookie:res.headers.getSetCookie().map(x=>x.split(';')[0]).join('; '),csrf:res.data.csrf,id:res.data.visitor.publicId};}
async function check(name,fn){await fn();console.log('PASS '+name);}
(async()=>{
 await new Promise(r=>server.listening?r():server.once('listening',r));base='http://127.0.0.1:'+server.address().port;
 const a=await visitor('体验甲'),b=await visitor('体验乙');
 const boot=await request('/api/admin/session');boot.headers.getSetCookie().forEach(raw=>{const p=raw.split(';')[0],i=p.indexOf('=');jar.set(p.slice(0,i),p.slice(i+1));});
 const cookie=()=>[...jar].map(([k,v])=>k+'='+v).join('; ');
 const login=await request('/api/admin/login','POST',{username:'test-admin',password:'Experience-Admin-2026'},{cookie:cookie(),csrf:jar.get('csrf')});assert.equal(login.status,200);login.headers.getSetCookie().forEach(raw=>{const p=raw.split(';')[0],i=p.indexOf('=');jar.set(p.slice(0,i),p.slice(i+1));});const admin={cookie:cookie(),csrf:login.data.csrfToken};
 await check('multi-platform filters return one shared resource and reject invalid links',async()=>{
   for(const platform of ['windows','android','macos','linux','ios'])assert.equal(listResources({platform}).items.filter(x=>x.id===resource.id).length,1);
   assert.throws(()=>updateResource(resource.id,{platformLinks:[{platform:'invalid',url:'https://example.com/'}]}));assert.throws(()=>updateResource(resource.id,{platformLinks:[{platform:'linux',url:'javascript:alert(1)'}]}));
   assert.throws(()=>updateResource(resource.id,{platformLinks:[{platform:['windows'],url:'https://example.com/'}]}));assert.equal((await request('/api/resources?platform[]=windows')).status,400);
   assert.throws(()=>updateResource(resource.id,{platformLinks:[{platform:'linux',url:'https://a.test'},{platform:'linux',url:'https://b.test'}]}));
   const mac=createResource({type:'software',name:'Mac only',summary:'测试',status:'published',officialUrl:'https://example.com/',platformLinks:[{platform:'macos',url:'https://example.com/mac'}]});assert.ok(!listResources({platform:'windows'}).items.some(x=>x.id===mac.id));assert.ok(listResources({platform:'macos'}).items.some(x=>x.id===mac.id));
 });
 await check('favorites enforce visitor session CSRF origin privacy and idempotency',async()=>{
   assert.equal((await request('/api/visitor/favorites')).status,401);assert.equal((await request('/api/visitor/favorites','GET',undefined,admin)).status,401);
   assert.equal((await request('/api/resources/'+resource.id+'/favorite','POST',{}, {cookie:a.cookie})).status,403);
   assert.equal((await request('/api/resources/'+resource.id+'/favorite','POST',{}, {...a,origin:'https://evil.test'})).status,403);
   for(let i=0;i<2;i++)assert.equal((await request('/api/resources/'+resource.id+'/favorite','POST',{},a)).status,200);
   const mine=await request('/api/visitor/favorites?visitorId=999','GET',undefined,a);assert.equal(mine.data.total,1);assert.match(mine.headers.get('cache-control'),/no-store/);assert.equal((await request('/api/visitor/favorites','GET',undefined,b)).data.total,0);
   assert.equal((await request('/api/visitor/favorite-ids')).status,401);
   const aIds=await request('/api/visitor/favorite-ids','GET',undefined,a);assert.equal(aIds.status,200);assert.match(aIds.headers.get('cache-control'),/no-store/);assert.deepEqual(aIds.data.ids,[resource.id]);
   const bIds=await request('/api/visitor/favorite-ids','GET',undefined,b);assert.equal(bIds.status,200);assert.deepEqual(bIds.data.ids,[]);
 });
 await check('private reports validate deduplicate rate-limit and restrict ownership',async()=>{
   assert.equal((await request('/api/resources/'+resource.id+'/reports','POST',{kind:'link',body:'无法打开官方网站'},{})).status,401);
   assert.equal((await request('/api/resources/'+resource.id+'/reports','POST',{kind:'bad',body:'错误类型测试'},a)).status,400);
   assert.equal((await request('/api/resources/'+resource.id+'/reports','POST',{kind:['link'],body:'非字符串类型测试'},a)).status,400);
   assert.equal((await request('/api/resources/'+resource.id+'/reports','POST',{kind:'link',body:'短'},a)).status,400);
   assert.equal((await request('/api/resources/'+resource.id+'/reports','POST',{kind:'link',body:'<img src=x onerror=alert(1)>打不开'},a)).status,201);
   assert.equal((await request('/api/resources/'+resource.id+'/reports','POST',{kind:'link',body:'再次发送同一个问题'},a)).status,409);
   assert.equal((await request('/api/visitor/reports?visitorId=1','GET',undefined,b)).data.total,0);
   for(let i=0;i<4;i++){const r=createResource({type:'website',name:'反馈'+i,summary:'测试',status:'published',url:'https://example.com/'+i});assert.equal((await request('/api/resources/'+r.id+'/reports','POST',{kind:'other',body:'至少五个字的问题说明'},a)).status,201);}
   const r=createResource({type:'website',name:'限速',summary:'测试',status:'published',url:'https://example.com/rate'});assert.equal((await request('/api/resources/'+r.id+'/reports','POST',{kind:'other',body:'超过每小时限制测试'},a)).status,429);
 });
 await check('admin report resolution is authorized audited and visible only to owner',async()=>{
   assert.equal((await request('/api/admin/reports')).status,401);const reports=await request('/api/admin/reports?status=pending','GET',undefined,admin);assert.equal(reports.status,200);const report=reports.data.items.find(x=>x.resourceId===resource.id);
   assert.equal((await request('/api/admin/reports/'+report.id,'PATCH',{status:'resolved',version:report.version,reply:''},admin)).status,400);
   assert.equal((await request('/api/admin/reports/'+report.id,'PATCH',{status:'resolved',version:report.version,reply:'已修正链接，感谢反馈'},admin)).status,200);
   assert.equal((await request('/api/admin/reports/'+report.id,'PATCH',{status:'working',version:report.version},admin)).status,409);
   assert.equal((await request('/api/visitor/reports','GET',undefined,a)).data.items.find(x=>x.id===report.id).reply,'已修正链接，感谢反馈');assert.equal(q.get("SELECT COUNT(*) n FROM audit_logs WHERE action='report.review'").n,1);
 });
 await check('unavailable favorites reveal no draft content and can still be removed',async()=>{
   updateResource(resource.id,{status:'draft',name:'私有草稿标题',summary:'不可公开信息'});const saved=(await request('/api/visitor/favorites','GET',undefined,a)).data.items[0];assert.equal(saved.available,false);assert.equal(saved.name,'跨平台样本');assert.equal(saved.summary,undefined);
   assert.equal((await request('/api/resources/'+resource.id+'/favorite','DELETE',{},a)).status,200);assert.equal((await request('/api/visitor/favorites','GET',undefined,a)).data.total,0);
 });
 await check('banned and expired visitors cannot read or mutate collections',async()=>{
   q.run("UPDATE visitors SET status='banned' WHERE public_id=?",b.id);assert.equal((await request('/api/visitor/favorites','GET',undefined,b)).status,403);q.run('UPDATE visitor_sessions SET expires_at=0');assert.equal((await request('/api/visitor/reports','GET',undefined,a)).status,401);
 });
 console.log('6 resource experience groups passed');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{await new Promise(r=>server.close(r));closeDb();fs.rmSync(temp,{recursive:true,force:true});});
