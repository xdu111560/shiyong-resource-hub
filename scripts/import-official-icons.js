#!/usr/bin/env node
'use strict';
/* First-party acquisition; DB changes use the existing verified format=2
 * importer (stable keys, immutable plan, transaction and audit). */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const ROOT=path.resolve(__dirname,'..'),SOURCE=path.join(ROOT,'content/official-icons.json');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function canonical(value){const u=new URL(value);return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/,'')}${u.search}`;}
async function build(outDir,{download=fetchIcon,cacheDir=path.join(ROOT,'var','official-icon-cache'),entries}={}){
 const source=JSON.parse(fs.readFileSync(SOURCE,'utf8'));
 if(fs.existsSync(outDir)&&fs.readdirSync(outDir).length&&!fs.existsSync(path.join(outDir,'manifest.json')))throw Error('拒绝覆盖非图标包目录');
 fs.mkdirSync(path.join(outDir,'files'),{recursive:true,mode:0o700});
 const icons=[],results=[];
 for(const e of entries||source.entries){
  try{
   const icon=new URL(e.iconUrl),site=new URL(e.sourcePage),resource=new URL(e.resourceUrl),host=u=>u.hostname.replace(/^www\./,'');
   if(icon.protocol!=='https:'||icon.username||icon.password||host(icon)!==host(site)||host(site)!==host(resource))throw Error('必须是同一第一方域名的HTTPS图标');
   const cache=path.join(cacheDir,hash(icon.href)),stamp=new Date().toISOString();
   let raw,cachedAt;
   try{raw=await download(icon.href,site.href);}catch(error){
    try{const metadata=JSON.parse(fs.readFileSync(cache+'.json'));raw=fs.readFileSync(cache+'.image');if(metadata.url!==icon.href||metadata.sha256!==hash(raw))throw Error('cache');cachedAt=metadata.checkedAt;}catch{throw error;}
   }
   if(!Buffer.isBuffer(raw)||raw.length>2*1024*1024)throw Error('图片超过2MB');
   const meta=await require('sharp')(raw,{limitInputPixels:4096*4096,animated:true}).metadata();
   if(!['png','webp','jpeg'].includes(meta.format)||(meta.pages||1)>1||Math.min(meta.width||0,meta.height||0)<64)throw Error('需要至少64像素的单帧PNG/JPEG/WebP');
   fs.mkdirSync(cacheDir,{recursive:true,mode:0o700});fs.writeFileSync(cache+'.image',raw,{mode:0o600});fs.writeFileSync(cache+'.json',JSON.stringify({url:icon.href,sha256:hash(raw),checkedAt:cachedAt||stamp}),{mode:0o600});
   const encoded=await require('../server/icons').validateAndEncode(raw),digest=hash(encoded.buffer),file=digest.slice(0,32)+'.webp',url=canonical(e.resourceUrl);
   fs.writeFileSync(path.join(outDir,'files',file),encoded.buffer,{mode:0o600});
   icons.push({stableKey:`website||${url}`,type:'website',name:e.name,platform:'',url,file,mime:encoded.mime,bytes:encoded.bytes,width:encoded.width,height:encoded.height,sha256:digest});
   results.push({name:e.name,sourcePage:e.sourcePage,iconUrl:e.iconUrl,sourceSha256:hash(raw),sha256:digest,width:meta.width,height:meta.height,status:'ready',...(cachedAt?{cachedAt}: {})});
  }catch(error){results.push({name:e.name,status:'blocked',reason:error.message});}
 }
 const manifest={format:2,exportedAt:new Date().toISOString(),keyOrder:['type','platform','url'],counts:{icons:icons.length,skipped:results.filter(r=>r.status==='blocked').length},icons,skipped:[]};
 fs.writeFileSync(path.join(outDir,'manifest.json'),JSON.stringify(manifest,null,2),{mode:0o600});
 const report={generatedAt:manifest.exportedAt,results};fs.writeFileSync(path.join(outDir,'sources.json'),JSON.stringify(report,null,2),{mode:0o600});return report;
}
function fetchIcon(url,referer){
 const proxy=process.env.ICON_PROXY===undefined?(process.platform==='win32'?'http://127.0.0.1:7897':''):process.env.ICON_PROXY;
 const args=['--fail','--silent','--show-error','--http1.1','--compressed','--header','Accept-Language: en-US,en;q=0.9','--max-time','20','--max-filesize','2097152','--proto','=https','--referer',referer,'--user-agent','Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36','--output','-'];
 if(process.platform==='win32')args.push('--ssl-revoke-best-effort');
 if(proxy)args.push('--proxy',proxy);args.push('--',url);
 // Redirects need explicit source review instead of silently changing owner.
 try{return cp.execFileSync(process.platform==='win32'?'curl.exe':'curl',args,{maxBuffer:2098176,windowsHide:true});}
 catch(error){throw Error('第一方图标下载失败（'+(error.status||error.code||'网络错误')+'）');}
}
async function main(){
 const args=process.argv.slice(2),idx=args.indexOf('--dir'),dir=path.resolve(ROOT,idx>=0?args[idx+1]:'var/official-icons');
 if(!args.length||args.includes('--prepare')){const report=await build(dir);console.log(JSON.stringify(report,null,2));if(report.results.some(r=>r.status!=='ready'))process.exitCode=2;return;}
 if(!args.includes('--dry-run')&&!args.includes('--apply'))throw Error('使用 --prepare | --dry-run | --apply，可加 --dir <私有图标包目录>');
 if(args.includes('--apply')){const config=require('../server/config');require('./lib/maintenance').backup(config,process.env.BACKUP_DIR||path.join(ROOT,'backups','scheduled'));}
 const child=cp.spawnSync(process.execPath,['--no-warnings',path.join(__dirname,'icon-assets.js'),'import','--dir',dir,...(args.includes('--apply')?['--plan',path.join(dir,'plan.json')]:['--dry-run']),'--json'],{cwd:ROOT,env:process.env,stdio:'inherit',windowsHide:true});
 if(child.error)throw child.error;process.exitCode=child.status??1;
}
module.exports={build,canonical};
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
