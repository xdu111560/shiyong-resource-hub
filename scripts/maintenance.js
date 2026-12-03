'use strict';
const fs=require('node:fs'),path=require('node:path');
const config=require('../server/config'),ops=require('./lib/maintenance');
async function main(){
 const [action,arg,target]=process.argv.slice(2);
 if(action==='backup')return ops.backup(config,process.env.BACKUP_DIR||path.join(config.root,'backups','scheduled'),14);
 if(action==='verify')return {ok:true,...ops.verify(path.resolve(arg))};
 if(action==='drill')return ops.drill(config,path.resolve(arg),path.resolve(target));
 if(action==='health'){
   const file=path.join(config.dataDir,'maintenance','health.json');let old={};try{old=JSON.parse(fs.readFileSync(file));}catch{}
   // Fixed loopback target: this job does not accept arbitrary URLs or send visitor cookies.
   let ok=false;try{const res=await fetch('http://127.0.0.1:'+config.port+'/api/health',{signal:AbortSignal.timeout(8000),redirect:'error'});const body=await res.json();ok=res.ok&&body.ok===true;}catch{}
   if(ok && process.env.HEALTH_PUBLIC_ORIGIN){try{const origin=new URL(process.env.HEALTH_PUBLIC_ORIGIN);if(origin.protocol!=='https:'||origin.username||origin.password)throw Error('origin');const res=await fetch(origin.origin+'/api/health',{signal:AbortSignal.timeout(8000),redirect:'error'});ok=res.ok&&(await res.json()).ok===true;}catch{ok=false;}}
   const result=ops.healthTransition(old,ok);ops.atomic(file,result);if(result.alert)process.exitCode=1;return result;
 }
 throw Error('用法：maintenance.js backup | verify <快照> | drill <快照> <新目录> | health');
}
main().then(out=>console.log(JSON.stringify(out))).catch(e=>{console.error(e.message);process.exitCode=1;});
