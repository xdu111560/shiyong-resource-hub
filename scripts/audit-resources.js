'use strict';
const fs=require('node:fs'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const config=require('../server/config');
const {audit}=require('./lib/quality');
const {loadPrivateIcons}=require('../server/private-icons');
async function run(){
 const db=new DatabaseSync(config.dbPath,{readOnly:true});
 const rows=db.prepare("SELECT * FROM resources WHERE status='published' AND deleted_at IS NULL ORDER BY id").all();
 const platforms=db.prepare('SELECT resource_id,platform,url FROM resource_platforms ORDER BY position').all();
 const icons=db.prepare('SELECT resource_id,file_name FROM resource_icons').all();db.close();
 const legacy=loadPrivateIcons(config.privateIconsDir);
 const items=rows.map(r=>({id:r.id,name:r.name,type:r.type,summary:r.summary,description:r.description,verifiedAt:r.verified_at,recommendation:r.recommendation,url:r.url,officialUrl:r.official_url,platformLinks:platforms.filter(p=>p.resource_id===r.id).map(({platform,url})=>({platform,url}))}));
 // Legacy single-platform rows remain valid; explicitly configured platforms take precedence.
 items.forEach((item,i)=>{if(!item.platformLinks.length&&rows[i].platform)item.platformLinks=[{platform:rows[i].platform,url:item.officialUrl}];});
 const report=await audit(items,{network:!process.argv.includes('--offline'),hasIcon:item=>{
   const icon=icons.find(i=>i.resource_id===item.id);
   return Boolean(icon&&/^[a-f0-9]{32}\.(webp|png|jpe?g)$/i.test(icon.file_name)&&fs.existsSync(path.join(config.dataDir,'resource-icons',icon.file_name)))||Boolean(legacy.icons[item.name]);
 }});
 const dir=path.join(config.dataDir,'maintenance');fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const target=path.join(dir,'quality.json');fs.writeFileSync(target+'.tmp',JSON.stringify(report,null,2),{mode:0o600});fs.renameSync(target+'.tmp',target);
 console.log(JSON.stringify({checkedAt:report.checkedAt,total:report.total,issues:report.issues,counts:report.counts}));
}
run().catch(()=>{console.error('资源检查未完成，请检查数据库路径、权限或运行日志');process.exitCode=1;});
