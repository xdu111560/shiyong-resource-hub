'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const config=require('../server/config');const {initDb,closeDb,handle,q,transaction}=require('../server/db');
const {updateResource}=require('../server/resources');const {normalizeLinks}=require('../server/platforms');
const sourcePath=path.join(__dirname,'../content/platform-links.json'),planPath=path.join(config.dataDir,'platform-sync-plan.json');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const fingerprint=()=>hash(JSON.stringify([q.all('SELECT * FROM resources ORDER BY id'),q.all('SELECT * FROM resource_platforms ORDER BY resource_id,position')]));
initDb();try{
 const bytes=fs.readFileSync(sourcePath),source=JSON.parse(bytes);
 const items=source.items.map(item=>{
   const links=normalizeLinks(item.platformLinks);
   const rows=q.all("SELECT id,name,summary,deleted_at FROM resources WHERE type='software' AND official_url=?",item.officialUrl);
   if(rows.length>1)throw Error('Ambiguous resource: '+item.name);
   const row=rows[0];if(row&&row.name!==item.name)throw Error('Name conflict: '+item.name);
   const current=row?q.all('SELECT platform,url FROM resource_platforms WHERE resource_id=? ORDER BY position',row.id):[];
   const summary = item.summary && row?.summary === item.previousSummary ? item.summary : null;
   return {name:item.name,id:row?.id || null,links,summary,action:!row?'missing':row.deleted_at?'skip-trashed':JSON.stringify(current)===JSON.stringify(links)&&!summary?'unchanged':'update'};
 });
 if(process.argv[2]==='--dry-run'){fs.writeFileSync(planPath,JSON.stringify({hash:hash(bytes),baseline:fingerprint(),items},null,2));console.log(JSON.stringify({mode:'dry-run',items},null,2));}
 else if(process.argv[2]==='--apply'){
   const plan=JSON.parse(fs.readFileSync(planPath));if(plan.hash!==hash(bytes)||plan.baseline!==fingerprint()||JSON.stringify(items)!==JSON.stringify(plan.items))throw Error('Plan changed; rerun --dry-run');
   const backupPath=path.join(config.dataDir,'platform-backup-'+Date.now()+'.db');handle().exec("VACUUM INTO '"+backupPath.replace(/'/g,"''")+"'");
   const count=q.get('SELECT COUNT(*) n FROM resources').n;
   transaction(()=>{if(plan.baseline!==fingerprint())throw Error('Database changed');for(const item of items)if(item.action==='update')updateResource(item.id,{platformLinks:item.links,...(item.summary?{summary:item.summary}:{})},{actor:'platform-sync',actorType:'system',source:'cli'});});
   console.log(JSON.stringify({mode:'apply',backupPath,resourcesBefore:count,resourcesAfter:q.get('SELECT COUNT(*) n FROM resources').n,items:items.map(({name,action})=>({name,action}))},null,2));
 }else throw Error('Use --dry-run or --apply');
}finally{closeDb();}
