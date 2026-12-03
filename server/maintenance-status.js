'use strict';
const fs=require('node:fs'),path=require('node:path');
const config=require('./config');
function read(name,maxAge){
 try{const file=path.join(config.dataDir,'maintenance',name+'.json');if(fs.statSync(file).size>2*1024*1024)throw Error('large');const data=JSON.parse(fs.readFileSync(file,'utf8'));const age=Date.now()-Date.parse(data.checkedAt);return {...data,stale:!Number.isFinite(age)||age< -60000||age>maxAge};}
 catch{return {missing:true,stale:true};}
}
function status(){
 const backup=read('backup',30*3600000),drill=read('drill',35*86400000),health=read('health',5*60000),quality=read('quality',8*86400000);
 return {backup,drill,health,quality,notification:'journal-and-admin',checkedAt:new Date().toISOString()};
}
module.exports={status};
