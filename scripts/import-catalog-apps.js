'use strict';
// Only import new software. Run from repository root with explicit DATA_DIR.
const fs=require('fs');
if (!process.env.DATA_DIR || !['--apply','--dry-run'].includes(process.argv[2]) ||
    !fs.existsSync(require('path').join(process.env.DATA_DIR,'shiyong.db'))) throw Error('Set DATA_DIR to existing database and specify --dry-run or --apply');
const {initDb,q,closeDb,transaction}=require('../server/db');
const {createResource,validateResourcePayload}=require('../server/resources');
const icons=require('../server/icons');
const apps=require('../content/catalog-apps.json');
const now=new Date().toISOString();
initDb();icons.ensureIconDirs();
const cats=new Map(q.all('SELECT slug,id FROM categories').map(x=>[x.slug,x.id]));
const entries=[];
for(const a of apps){
  const android=a.os[0]==='android';
  entries.push({file:'content/catalog-icons/'+a.slug+'.webp',payload:{
    name:a.name,summary:a.summary,description:a.description,categoryId:cats.get(a.cat),type:'software',url:'',officialUrl:a.url,
    platformLinks:a.os.map(platform=>({platform,url:android?a.link:a.url})),versionSource:'版本以项目发布页为准',status:'published',tags:[a.sub,'开源',...(android?['Android']:[])],
    pricingType:'free',pricingNote:a.free,verificationState:'partial',verifiedAt:now.slice(0,10),sources:[{label:'项目主页',url:a.url},{label:android?'F-Droid':'Flathub',url:a.link}]
  }});
}
(async()=>{
let bad=0;
for(const e of entries)try{validateResourcePayload(e.payload);fs.accessSync(e.file)}catch(err){console.log(e.payload.name,err.message);bad++}
if(bad)throw Error('validation '+bad);

const existing=()=>q.all('SELECT id,name,official_url,url FROM resources');
const before=existing();
const keys=new Set();
const norm=v=>v.trim().toLowerCase().replace(/\/$/,'');
for(const row of before) for(const v of [row.name,row.official_url,row.url]) if(v)keys.add(norm(v));
const batch=[];
for(const e of entries){
 const p=e.payload;
 const matches=before.filter(r=>r.official_url&&norm(r.official_url)===norm(p.officialUrl)&&r.name===p.name);
 if(matches.length===1)continue;
 for(const v of [p.name,p.officialUrl]){
  if(keys.has(norm(v)))throw Error('Conflict: '+p.name);
  keys.add(norm(v));
 }
 batch.push(e);
}
console.log({existing:before.length,add:batch.length,skip:entries.length-batch.length,update:0,remove:0});
if(process.argv[2]==='--dry-run')return;
if(Number(process.argv[3])!==batch.length)throw Error('Specify exact expected addition count');
for(const e of batch)e.icon=await icons.stageUpload(fs.readFileSync(e.file));
transaction(()=>{
 if(JSON.stringify(existing())!==JSON.stringify(before))throw Error('Resources changed');
 for(const {payload,icon} of batch)createResource(payload,{iconToken:icon.token,actor:'catalog-import',actorType:'system',source:'cli'});
 if(existing().length!==before.length+batch.length)throw Error('Import mismatch');
});
console.log('Imported',batch.length);
})().catch(e=>{console.error(e);process.exitCode=1}).finally(closeDb);
