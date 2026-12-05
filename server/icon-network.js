'use strict';
const dns=require('node:dns/promises'),http=require('node:http'),https=require('node:https'),zlib=require('node:zlib');
const {publicIPv4}=require('../scripts/lib/quality');
const {httpError}=require('./errors');
const fail=(code,message,status=422)=>httpError(status,code,message);
function safeUrl(value){
 let u;try{if(typeof value!=='string'||value.length>2048)throw Error();u=new URL(value);}catch{throw fail('ICON_URL','请填写完整的公开网站或软件官网地址');}
 const hostname=u.hostname.toLowerCase().replace(/^\[|\]$/g,'');
 if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.port||hostname.includes(':')||/^(localhost|.*\.(local|localhost|internal|invalid))$/.test(hostname))throw fail('ICON_ADDRESS','仅支持标准端口的公开HTTP/HTTPS网站');
 u.hash='';return u;
}
function timeout(promise,ms,signal){return new Promise((resolve,reject)=>{
 const end=()=>reject(fail('ICON_CANCELLED','抓取已取消',499));if(signal?.aborted)return end();
 const timer=setTimeout(()=>reject(fail('ICON_TIMEOUT','官网响应超时，请稍后重试')),Math.max(1,ms));
 signal?.addEventListener('abort',end,{once:true});
 Promise.resolve(promise).then(resolve,reject).finally(()=>{clearTimeout(timer);signal?.removeEventListener('abort',end);});
 });}
function createReader({lookup=dns.lookup,request}={}){
 return async function read(value,{kind='image',deadline=Date.now()+12000,signal,origin,siteHost}={}){
  let url=safeUrl(value);
  for(let hop=0;hop<4;hop++){
   if(signal?.aborted)throw fail('ICON_CANCELLED','抓取已取消',499);
   if(Date.now()>=deadline)throw fail('ICON_TIMEOUT','官网响应超时，请稍后重试');
   if(origin&&url.origin!==origin)throw fail('ICON_CROSS_ORIGIN','图标位于独立域名，首版请手动上传');
   if(siteHost&&url.hostname.replace(/^www\./,'')!==siteHost)throw fail('ICON_CROSS_ORIGIN','官网跳转到了其他域名，请先核对官网地址');
   const ips=await timeout(lookup(url.hostname,{all:true,family:4}),Math.min(4000,deadline-Date.now()),signal).catch(e=>{if(e.status)throw e;throw fail('ICON_DNS','无法解析官网地址，请检查网址');});
   if(!ips.length||ips.some(i=>!publicIPv4(i.address)))throw fail('ICON_PRIVATE_ADDRESS','不能访问服务器本机、内网或保留地址');
   const limit=kind==='page'?256*1024:['manifest','json'].includes(kind)?64*1024:2*1024*1024;
   const result=await new Promise((resolve,reject)=>{
    let settled=false,wire=0,total=0;const chunks=[];let response,decoded;
    const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);if(error){response?.destroy();decoded?.destroy();req.destroy();reject(error);}else resolve(value);};
    const factory=request||(url.protocol==='https:'?https.request:http.request);
    const req=factory(url,{method:'GET',headers:{'User-Agent':'Shiyong-IconDiscovery/1.0','Accept':kind==='page'?'text/html,application/xhtml+xml':['manifest','json'].includes(kind)?'application/manifest+json,application/json':'image/png,image/webp,image/jpeg,image/x-icon,*/*;q=0.2','Accept-Encoding':'identity'},lookup:(_hostname,options,cb)=>options.all?cb(null,[ips[0]]):cb(null,ips[0].address,4)},res=>{
     response=res;const status=res.statusCode;
     if([301,302,303,307,308].includes(status)&&res.headers.location){finish(null,{redirect:res.headers.location});res.destroy();return;}
     if(status<200||status>=300){finish(fail([401,403,429].includes(status)?'ICON_RESTRICTED':'ICON_HTTP',[401,403,429].includes(status)?'官网限制了自动访问，请手动上传图标':'官网页面或图标暂时不可访问'));return;}
     if(Number(res.headers['content-length']||0)>limit){finish(fail('ICON_TOO_LARGE','官网返回内容超过抓取大小限制'));return;}
     const type=String(res.headers['content-type']||'').split(';')[0].trim().toLowerCase();
     if(kind==='page'&&type&&!['text/html','application/xhtml+xml'].includes(type)){finish(fail('ICON_NOT_HTML','该地址不是网页，请填写项目官网或网站首页'));return;}
     const encoding=String(res.headers['content-encoding']||'identity').toLowerCase();
     const decode=encoding==='gzip'?zlib.createGunzip():encoding==='deflate'?zlib.createInflate():encoding==='br'?zlib.createBrotliDecompress():null;
     if(!decode&&encoding!=='identity'){finish(fail('ICON_ENCODING','官网使用了不支持的内容编码'));return;}
     res.on('data',b=>{wire+=b.length;if(wire>limit)finish(fail('ICON_TOO_LARGE','官网返回内容超过抓取大小限制'));});
     decoded=decode||res;if(decode)res.pipe(decode);
     decoded.on('data',b=>{total+=b.length;if(total>limit)finish(fail('ICON_TOO_LARGE','官网内容解压后超过大小限制'));else chunks.push(b);});
     decoded.on('end',()=>finish(null,{url:url.href,type,body:Buffer.concat(chunks)}));
     decoded.on('error',()=>finish(fail('ICON_DOWNLOAD','无法读取官网内容，请稍后重试')));
     if(decoded!==res)res.on('error',()=>finish(fail('ICON_DOWNLOAD','官网连接中断，请稍后重试')));
     res.on('aborted',()=>finish(fail('ICON_DOWNLOAD','官网中断了连接，请稍后重试')));
    });
    const abort=()=>finish(fail('ICON_CANCELLED','抓取已取消',499));
    const timer=setTimeout(()=>finish(fail('ICON_TIMEOUT','官网响应超时，请稍后重试')),Math.min(5000,Math.max(1,deadline-Date.now())));
    signal?.addEventListener('abort',abort,{once:true});
    req.on('error',()=>finish(fail('ICON_DOWNLOAD','官网连接失败，请稍后重试')));req.end();
   });
   if(!result.redirect)return result;
   const next=safeUrl(new URL(result.redirect,url).href);
   if(url.protocol==='https:'&&next.protocol!=='https:')throw fail('ICON_DOWNGRADE','官网跳转降低了连接安全级别，已停止抓取');
   url=next;
  }
  throw fail('ICON_REDIRECTS','官网跳转次数过多，请直接填写最终官网地址');
 };
}
module.exports={safeUrl,createReader};
