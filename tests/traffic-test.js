'use strict';
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const tmp=fs.mkdtempSync(path.join(require('os').tmpdir(),'sy-stats-'));
process.env.DATA_DIR=tmp;
process.env.UPLOADS_DIR=path.join(tmp,'uploads');
const {initDb,closeDb,q}=require('../server/db');
const app=require('../server/app');
const traffic=require('../server/traffic');
async function test(){
  initDb();
  const srv=app.listen(0,'127.0.0.1');
  await new Promise(ok=>srv.once('listening',ok));
  try{
    const base='http://127.0.0.1:'+srv.address().port;
    const now=new Date().toISOString();
    const id=q.run('INSERT INTO admins(username,password_hash,created_at,updated_at) VALUES (?,?,?,?)','tester','disabled',now,now).lastInsertRowid;
    const admin='sid='+require('../server/security').createSession(id).id;
    const report=days=>fetch(base+'/api/admin/traffic?days='+days,{headers:{cookie:admin}});
    assert.equal((await fetch(base+'/api/admin/traffic')).status,401);
    assert.equal((await report(2)).status,400);
    const event=(body,headers={})=>fetch(base+'/api/traffic',{method:'POST',body:JSON.stringify(body),
      headers:{origin:base,'content-type':'application/json','user-agent':'Android Mobile Chrome/124','x-sy-traffic':'1',...headers}});
    const page={event:'page',channel:'zhihu',width:390};
    assert.equal((await event(page,{origin:'https://other.example'})).status,403);
    for(const h of [{cookie:admin},{dnt:'1'},{'user-agent':'Googlebot'}])await event(page,h);
    const first=await event(page);
    assert.equal(first.status,204);
    const cookie=first.headers.get('set-cookie').split(';')[0];
    await event(page,{cookie});
    await event({...page,channel:'',ref:'www.bing.com'});
    for(const term of ['example@example.com','密码123','笔记','笔记'])await event({event:'search',empty:true,term},{cookie});
    const r=await report(7);
    assert.match(r.headers.get('cache-control'),/no-store/);
    const data=await r.json();
    assert.deepEqual([data.today.uv,data.today.pv,data.active,data.trend.length],[2,3,2,7]);
    assert.equal(data.ranks.source.length,2);
    assert.equal(data.ranks.device[0].label,'手机');
    assert.deepEqual(data.ranks.miss,[{label:'笔记',n:2}]);
    assert.equal(q.get("SELECT COUNT(*) n FROM traffic_counts WHERE kind='query'").n,1);
    assert(!JSON.stringify(data).includes(cookie.split('=')[1]));
    const t=Date.parse('2030-01-01T15:59:00Z');
    traffic.record('test',page,'Chrome',t);
    traffic.record('test',page,'Chrome',t+120000);
    assert.equal(traffic.report(1,t+120000).trend[0].uv,1);
    assert.equal(traffic.report(1,t+600000).active,0);
    traffic.purge(t+92*86400000);
    assert.equal(q.get('SELECT COUNT(*) n FROM traffic_seen').n,0);
    assert.equal(q.get('SELECT COUNT(*) n FROM traffic_counts').n,0);
    console.log('PASS analytics permissions, bot filtering, unique visitors, sources, searches, midnight, expiry');
  }finally{srv.close();closeDb();fs.rmSync(tmp,{recursive:true,force:true});}
}
test().catch(e=>{console.error(e);process.exitCode=1});
