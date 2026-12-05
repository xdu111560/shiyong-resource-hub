'use strict';
const {Parser}=require('htmlparser2'),sharp=require('sharp'),crypto=require('node:crypto');
const {safeUrl,createReader}=require('./icon-network'),{iconBytes}=require('./icon-image');
const icons=require('./icons'),{httpError}=require('./errors');
const reader=createReader();
function sameOrigin(value,base){try{const u=safeUrl(new URL(value,base).href);return u.origin===new URL(base).origin?u.href:null;}catch{return null;}}
function pageIcons(html,page){
 const links=[],manifests=[];let base=page,baseFound=false;
 const parser=new Parser({onopentag(name,a){
  if(name==='base'&&!baseFound&&a.href){baseFound=true;base=sameOrigin(a.href,page)||page;}
  if(name!=='link'||!a.href)return;
  const rel=String(a.rel||'').toLowerCase().split(/\s+/);
  if(rel.includes('manifest')&&manifests.length<1)manifests.push(a.href);
  if(links.length<16&&(rel.includes('icon')||rel.includes('apple-touch-icon')||rel.includes('apple-touch-icon-precomposed'))){
   const size=Math.max(0,...String(a.sizes||'').split(/\s+/).map(v=>Math.min(512,Number.parseInt(v,10)||0)));
   links.push({href:a.href,label:rel.some(r=>r.startsWith('apple-touch'))?'官网应用图标':'官网网站图标',priority:rel.some(r=>r.startsWith('apple-touch'))?600:300+size});
  }
 }},{decodeEntities:true});parser.end(html);
 const candidates=links.map(l=>({...l,url:sameOrigin(l.href,base)})).filter(l=>l.url);
 return {candidates,manifest:manifests.map(h=>sameOrigin(h,base)).find(Boolean)||null,crossOrigin:links.some(l=>!sameOrigin(l.href,base))||manifests.some(h=>!sameOrigin(h,base))};
}
async function discover(value,{ownerId,signal,read=reader,stage=icons.stageUpload}={}){
 const url=safeUrl(value),deadline=Date.now()+20000,siteHost=url.hostname.replace(/^www\./,'');
 if(siteHost==='github.com'&&url.pathname.split('/').filter(Boolean).length>=2)throw httpError(422,'ICON_REPOSITORY','当前地址是代码仓库，请填写项目官网后抓取，或手动上传项目图标');
 let page,warning='';
 try{page=await read(url.href,{kind:'page',deadline,signal,siteHost});}
 catch(error){
  if(url.pathname==='/'||signal?.aborted||['ICON_PRIVATE_ADDRESS','ICON_ADDRESS','ICON_CROSS_ORIGIN','ICON_DOWNGRADE'].includes(error.code))throw error;
  page=await read(url.origin+'/',{kind:'page',deadline,signal,siteHost});warning='当前路径未能读取，以下候选来自网站首页';
 }
 const found=pageIcons(page.body.toString('utf8'),page.url),origin=new URL(page.url).origin;
 if(found.crossOrigin)warning=[warning,'部分图标来自独立域名，首版仅处理同源图片'].filter(Boolean).join('；');
 const candidates=[...found.candidates];
 if(found.manifest){try{
  const manifest=await read(found.manifest,{kind:'manifest',deadline,signal,origin}),data=JSON.parse(manifest.body.toString('utf8'));
  if(Array.isArray(data.icons))for(const i of data.icons.slice(0,12)){const target=typeof i?.src==='string'&&sameOrigin(i.src,manifest.url);if(target)candidates.push({url:target,label:'官网应用清单图标',priority:450});}
 }catch(error){if(signal?.aborted)throw error;warning=[warning,'应用图标清单未能读取'].filter(Boolean).join('；');}}
 candidates.push({url:origin+'/favicon.ico',label:'网站默认图标',priority:0});
 candidates.sort((a,b)=>b.priority-a.priority);
 const seen=new Set(),digests=new Set(),staged=[];let lastError;
 try{
  for(const candidate of candidates.filter(c=>{if(seen.has(c.url))return false;seen.add(c.url);return true;}).slice(0,6)){
   if(staged.length>=3||Date.now()>=deadline)break;
   try{
    const image=await read(candidate.url,{kind:'image',deadline,signal,origin});
    const bytes=await iconBytes(image.body),meta=await sharp(bytes,{limitInputPixels:4096*4096,animated:true}).metadata();
    if(!['png','jpeg','webp'].includes(meta.format)||(meta.pages||1)>1)throw Error('不支持的图片格式');
    const digest=crypto.createHash('sha256').update(bytes).digest('hex');if(digests.has(digest))continue;digests.add(digest);
    const out=await stage(bytes,{ownerId,origin:{url:image.url,page:page.url,fetchedAt:new Date().toISOString()}});
    staged.push({token:out.token,previewUrl:`/api/admin/icons/stage/${out.token}/preview`,width:out.width,height:out.height,bytes:out.bytes,sha256:out.sha256,sourceUrl:image.url,label:candidate.label,lowResolution:Math.min(out.width,out.height)<64});
    if(signal?.aborted)throw httpError(499,'ICON_CANCELLED','抓取已取消');
   }catch(error){lastError=error;if(signal?.aborted||error.status===429)throw error;}
  }
  if(!staged.length)throw lastError?.status?lastError:httpError(422,'ICON_NOT_FOUND','未找到可用的同源图标，请选择图片手动上传');
  staged.sort((a,b)=>{
   const score=i=>Math.min(i.width,i.height)*Math.min(i.width,i.height)/Math.max(i.width,i.height);
   return score(b)-score(a);
  });staged[0].recommended=true;
  return {pageUrl:page.url,candidates:staged,warning};
 }catch(error){for(const item of staged)icons.discardIconArtifacts(null,item.token);throw error;}
}
module.exports={discover,pageIcons,sameOrigin};
