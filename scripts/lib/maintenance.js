'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const TABLES=['resources','admins','visitors','comments','submissions','visitor_credentials','visitor_favorites','resource_reports','resource_platforms'];
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function atomic(file,value){fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file+'.tmp',JSON.stringify(value,null,2),{mode:0o600});fs.renameSync(file+'.tmp',file);}
function inside(root,target){const rel=path.relative(path.resolve(root),path.resolve(target));return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));}
function regularTree(root,fn,rel=''){
 if(!fs.existsSync(root))return;
 for(const name of fs.readdirSync(path.join(root,rel))){const next=path.join(rel,name),file=path.join(root,next),st=fs.lstatSync(file);if(st.isSymbolicLink())throw Error('备份拒绝符号链接');if(st.isDirectory())regularTree(root,fn,next);else if(st.isFile())fn(file,next);else throw Error('备份拒绝特殊文件');}
}
function counts(db){const out={};for(const table of TABLES){if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))out[table]=db.prepare('SELECT COUNT(*) n FROM '+table).get().n;}return out;}
function inspect(file){const db=new DatabaseSync(file,{readOnly:true});try{if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').all().length)throw Error('数据库完整性检查失败');return {schema:db.prepare('PRAGMA user_version').get().user_version,counts:counts(db)};}finally{db.close();}}
function sources(config){return [['resource-icons',path.join(config.dataDir,'resource-icons')],['private-icons',config.privateIconsDir],['visitor-avatars',config.visitorAvatarDir],['private-submissions',config.privateUploadsDir],['uploads',config.uploadsDir]];}
function assertReferences(file,dir){
 const db=new DatabaseSync(file,{readOnly:true});try{
   const refs=[];
   const has=t=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
   if(has('resource_icons'))for(const row of db.prepare('SELECT file_name FROM resource_icons').all())refs.push(['resource-icons',row.file_name]);
   if(has('resource_icon_originals'))for(const row of db.prepare('SELECT file_name FROM resource_icon_originals').all())refs.push(['resource-icons',row.file_name]);
   if(has('visitors'))for(const row of db.prepare("SELECT avatar_file FROM visitors WHERE avatar_kind='upload'").all())refs.push(['visitor-avatars',row.avatar_file]);
   if(has('files'))for(const row of db.prepare('SELECT id,ext FROM files').all())refs.push(['uploads',row.id+row.ext]);
   if(has('submissions'))for(const row of db.prepare("SELECT file_path FROM submissions WHERE file_path<>'' AND file_id IS NULL").all())refs.push(['private-submissions',row.file_path]);
   for(const [kind,name] of refs){const file=path.join(dir,'assets',kind,name||'');if(!name||!inside(path.join(dir,'assets',kind),file)||!fs.statSync(file).isFile())throw Error('快照引用的用户资产缺失');}
 }finally{db.close();}
}
function backup(config,backupDir,keep=14){
 if(!Number.isInteger(keep)||keep<1||keep>90)throw Error('保留数量应为1–90');
 const roots=[config.dataDir,config.uploadsDir,config.privateIconsDir,config.visitorAvatarDir,config.privateUploadsDir];
 if(roots.some(root=>inside(root,backupDir)||inside(backupDir,root)))throw Error('备份目录必须与运行数据目录分离');
 fs.mkdirSync(backupDir,{recursive:true,mode:0o700});
 if(fs.lstatSync(backupDir).isSymbolicLink())throw Error('备份目录不能是符号链接');
 const lock=path.join(backupDir,'.backup-lock');const fd=fs.openSync(lock,'wx',0o600);
 const name='snapshot-'+new Date().toISOString().replace(/[-:.]/g,'')+'-'+crypto.randomBytes(3).toString('hex'),dir=path.join(backupDir,name);
 try{
  fs.mkdirSync(dir,{mode:0o700});
  // Copy assets around the DB snapshot; reject inconsistent references instead of declaring a broken backup healthy.
  const copy=()=>{for(const [kind,root]of sources(config)){if(fs.existsSync(root)&&fs.lstatSync(root).isSymbolicLink())throw Error('资产根目录不能是符号链接');regularTree(root,(file,rel)=>{const dest=path.join(dir,'assets',kind,rel);fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});fs.copyFileSync(file,dest);fs.chmodSync(dest,0o600);});}};
  copy();const file=path.join(dir,'shiyong.db'),db=new DatabaseSync(config.dbPath,{readOnly:true});
  try{db.exec('PRAGMA busy_timeout=10000');db.exec("VACUUM INTO '"+file.replace(/'/g,"''")+"'");}finally{db.close();}
  fs.chmodSync(file,0o600);copy();const state=inspect(file);assertReferences(file,dir);
  const files=[];regularTree(dir,(file,rel)=>files.push({path:rel.split(path.sep).join('/'),sha256:hash(file),bytes:fs.statSync(file).size}));
  const manifest={version:1,createdAt:new Date().toISOString(),...state,files};atomic(path.join(dir,'manifest.json'),manifest);
  // Only complete verified snapshots participate in rotation. Interrupted partial snapshots remain visible for operator inspection.
  const old=fs.readdirSync(backupDir).filter(n=>/^snapshot-[0-9TZ]+-[a-f0-9]{6}$/.test(n)&&fs.existsSync(path.join(backupDir,n,'manifest.json'))).sort().reverse();
  for(const n of old.slice(keep)){const target=path.join(backupDir,n);if(!inside(backupDir,target)||fs.lstatSync(target).isSymbolicLink())throw Error('备份轮换路径无效');fs.rmSync(target,{recursive:true});}
  const result={ok:true,checkedAt:manifest.createdAt,snapshot:name,schema:state.schema,counts:state.counts,files:files.length};atomic(path.join(config.dataDir,'maintenance','backup.json'),result);return {...result,dir};
 }catch(e){atomic(path.join(config.dataDir,'maintenance','backup.json'),{ok:false,checkedAt:new Date().toISOString(),reason:'备份未完成，请查看任务日志'});throw e;}
 finally{fs.closeSync(fd);fs.unlinkSync(lock);}
}
function verify(dir){
 if(fs.lstatSync(dir).isSymbolicLink())throw Error('拒绝符号链接快照');
 const manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));
 if(manifest.version!==1||!Array.isArray(manifest.files)||manifest.files.length>50000)throw Error('无效快照清单');
 const actual=[];regularTree(dir,(_file,rel)=>{const p=rel.split(path.sep).join('/');if(p!=='manifest.json')actual.push(p);});
 if(JSON.stringify(actual.sort())!==JSON.stringify(manifest.files.map(f=>f.path).sort()))throw Error('文件清单不匹配');
 for(const f of manifest.files){if(typeof f.path!=='string'||!inside(dir,path.join(dir,f.path))||hash(path.join(dir,f.path))!==f.sha256||fs.statSync(path.join(dir,f.path)).size!==f.bytes)throw Error('备份哈希校验失败');}
 const state=inspect(path.join(dir,'shiyong.db'));if(JSON.stringify(state.counts)!==JSON.stringify(manifest.counts)||state.schema!==manifest.schema)throw Error('业务计数或数据库版本不符');assertReferences(path.join(dir,'shiyong.db'),dir);return manifest;
}
function drill(config,dir,target){
 const manifest=verify(dir);
 if([config.dataDir,config.uploadsDir,dir].some(root=>inside(root,target)||inside(target,root)))throw Error('演练目录必须与运行数据及备份目录分离');
 fs.mkdirSync(target,{mode:0o700}); // Exclusive: an existing directory is never overwritten.
 regularTree(dir,(file,rel)=>{const dest=path.join(target,rel);fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});fs.copyFileSync(file,dest);fs.chmodSync(dest,0o600);});
 verify(target);const result={ok:true,checkedAt:new Date().toISOString(),snapshot:path.basename(dir),counts:manifest.counts,files:manifest.files.length};atomic(path.join(config.dataDir,'maintenance','drill.json'),result);return result;
}
function healthTransition(previous,ok,now=new Date().toISOString()){
 const failures=ok?0:(previous.failures||0)+1,alert=!ok&&failures>=3;
 const changed=Boolean(previous.alert)!==alert;
 const events=[...(previous.events||[])];if(changed)events.push({at:now,type:alert?'incident':'recovered'});
 return {checkedAt:now,ok,failures,alert,events:events.slice(-20),...(ok?{lastSuccessAt:now}:previous.lastSuccessAt?{lastSuccessAt:previous.lastSuccessAt}:{})};
}
module.exports={atomic,inside,regularTree,backup,verify,drill,inspect,healthTransition};
