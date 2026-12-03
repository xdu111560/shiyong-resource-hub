'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const root=path.resolve(__dirname,'..'),temp=fs.mkdtempSync(path.join(__dirname,'.tmp-platform-sync-'));
process.env.DATA_DIR=temp;process.env.UPLOADS_DIR=path.join(temp,'uploads');
const {initDb,closeDb}=require('../server/db'),{createResource}=require('../server/resources');
const source=require('../content/platform-links.json');initDb();
for(const item of source.items)createResource({type:'software',name:item.name,summary:item.previousSummary || '原有摘要',platform:item.name==='Phira'?'android':'windows',status:'published',officialUrl:item.officialUrl});closeDb();
const query=fn=>{const db=new DatabaseSync(path.join(temp,'shiyong.db'));try{return fn(db)}finally{db.close()}};
const run=mode=>cp.spawnSync(process.execPath,['scripts/sync-platform-links.js',mode],{cwd:root,env:process.env,encoding:'utf8'});
const okay=r=>{assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout)};
try{
 assert.equal(okay(run('--dry-run')).items.filter(x=>x.action==='update').length,source.items.length);
 query(db=>db.exec("UPDATE resources SET summary='管理员自定义摘要' WHERE name='Phira'"));
 const stale=run('--apply');assert.notEqual(stale.status,0);assert.match(stale.stderr,/Plan changed/);query(db=>assert.equal(db.prepare('SELECT COUNT(*) n FROM resource_platforms').get().n,0));
 console.log('PASS stale platform plan rejects changed database without partial writes');
 okay(run('--dry-run'));const applied=okay(run('--apply'));assert.equal(applied.resourcesBefore,applied.resourcesAfter);
 query(db=>{assert.equal(db.prepare("SELECT summary FROM resources WHERE name='Phira'").get().summary,'管理员自定义摘要');assert.equal(db.prepare("SELECT platform FROM resources WHERE name='Phira'").get().platform,'android');assert.equal(db.prepare('SELECT COUNT(*) n FROM resource_platforms').get().n,source.items.reduce((n,x)=>n+x.platformLinks.length,0));});
 console.log('PASS platform import preserves administrator edits legacy identity and resource count');
 assert.ok(okay(run('--dry-run')).items.every(x=>x.action==='unchanged'));okay(run('--apply'));
 console.log('PASS repeated synchronization is idempotent');
 query(db=>{db.exec('DELETE FROM resource_platforms');db.exec("CREATE TRIGGER reject_platform_audit BEFORE INSERT ON audit_logs WHEN NEW.actor='platform-sync' BEGIN SELECT RAISE(ABORT,'simulated platform audit failure'); END");});
 const before=query(db=>JSON.stringify(db.prepare('SELECT * FROM resources ORDER BY id').all()));okay(run('--dry-run'));assert.notEqual(run('--apply').status,0);
 query(db=>{assert.equal(JSON.stringify(db.prepare('SELECT * FROM resources ORDER BY id').all()),before);assert.equal(db.prepare('SELECT COUNT(*) n FROM resource_platforms').get().n,0);});
 console.log('PASS audit failure rolls back all links and resource metadata');
}finally{fs.rmSync(temp,{recursive:true,force:true});}
