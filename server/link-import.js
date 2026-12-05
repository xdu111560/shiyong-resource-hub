'use strict';

const { Parser } = require('htmlparser2');
const { createReader, safeUrl } = require('./icon-network');
const iconDiscovery = require('./icon-discovery');
const icons = require('./icons');
const { q, transaction } = require('./db');
const resources = require('./resources');
const { httpError } = require('./errors');
const reader = createReader();
const text = (value, max = 200) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';

function urlKey(value) {
  try {
    const u = safeUrl(value);
    u.hostname = u.hostname.replace(/^www\./, '');
    for (const key of [...u.searchParams.keys()]) if (/^utm_/i.test(key) || /^(fbclid|gclid|msclkid)$/i.test(key)) u.searchParams.delete(key);
    u.searchParams.sort();
    const pathname = u.hostname === 'github.com' ? u.pathname.toLowerCase() : u.pathname;
    return u.host + pathname.replace(/\/+$/, '') + u.search;
  } catch { return ''; }
}

function duplicates(urls) {
  const keys = new Set(urls.map(urlKey).filter(Boolean));
  if (!keys.size) return [];
  const matches = [];
  for (const row of q.all('SELECT id,name,type,status,url,official_url,sources FROM resources WHERE deleted_at IS NULL')) {
    let sources = []; try { sources = JSON.parse(row.sources || '[]'); } catch { /* Legacy invalid JSON. */ }
    if(!Array.isArray(sources)) sources=[];
    const addresses = [row.url, row.official_url, ...q.all('SELECT url FROM resource_platforms WHERE resource_id=?', row.id).map(r=>r.url), ...sources.filter(s=>['导入来源','GitHub 项目'].includes(s.label)).map(s=>s.url)];
    if (addresses.some(url=>keys.has(urlKey(url)))) matches.push({id:row.id,name:row.name,type:row.type,status:row.status});
  }
  return matches;
}

function parsePage(html) {
  const meta = new Map(), blocks = []; let title = '', inTitle = false, json = null, scripts = 0;
  const parser = new Parser({
    onopentag(name, a) {
      if (name === 'title') inTitle = true;
      if (name === 'meta') { const key=(a.name||a.property||'').toLowerCase(); if (!meta.has(key)) meta.set(key,text(a.content,1000)); }
      if (name === 'script' && a.type?.toLowerCase() === 'application/ld+json' && scripts++ < 6) json = '';
    },
    ontext(value) { if (inTitle && title.length < 1000) title += value; if (json !== null && json.length < 32768) json += value; },
    onclosetag(name) { if (name === 'title') inTitle=false; if (name === 'script' && json !== null) { if(json.length<=32768)blocks.push(json);json=null; } },
  }, {decodeEntities:true}); parser.end(html);
  let application;
  for (const block of blocks) { try {
    const data=JSON.parse(block), entries=Array.isArray(data)?data:Array.isArray(data?.['@graph'])?data['@graph']:[data];
    application=entries.slice(0,20).find(v=>v&&[v['@type']].flat().some(t=>['SoftwareApplication','MobileApplication','VideoGame'].includes(t)));
    if(application)break;
  } catch { /* JSON-LD is data, never evaluated. */ } }
  const operatingSystem = Array.isArray(application?.operatingSystem) ? application.operatingSystem.join(' ') : text(application?.operatingSystem,500);
  const platformLinks = Object.entries({windows:/\bwindows\b/i,android:/\bandroid\b/i,macos:/\bmac(?:os|\s?os)?\b/i,linux:/\blinux\b/i,ios:/\bios\b/i}).filter(([,pattern])=>pattern.test(operatingSystem)).map(([platform])=>({platform}));
  return {
    name:text(application?.name || meta.get('og:site_name') || meta.get('application-name') || title || meta.get('og:title'),80),
    summary:text(meta.get('description') || meta.get('og:description') || application?.description),
    type:application?'software':'website',
    platformLinks,
  };
}

async function preview(value, {ownerId,signal,read=reader}={}) {
  const initial=safeUrl(value), deadline=Date.now()+20000, warning=[], existing=duplicates([initial.href]);
  if(existing.length) return {inputUrl:initial.href,duplicates:existing,warning:['该链接已经收录，请编辑已有资源'],candidates:[],resource:null};
  const bounded=(url,opts={})=>read(url,{...opts,signal,deadline:Math.min(opts.deadline||deadline,deadline)});
  let sourcePage=initial.href, officialUrl=initial.href, resource, cachedPage;
  const repo=initial.hostname.toLowerCase()==='github.com' && initial.pathname.match(/^\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  try {
    if(repo) {
      sourcePage=`https://github.com/${repo[1]}/${repo[2]}`;
      const result=await bounded(`https://api.github.com/repos/${repo[1]}/${repo[2]}`,{kind:'json',origin:'https://api.github.com'});
      let data;try{data=JSON.parse(result.body.toString('utf8'));}catch{throw httpError(422,'IMPORT_GITHUB','GitHub 返回的数据无法读取，请手动填写');}
      officialUrl=sourcePage;
      if(data.homepage) {try{officialUrl=safeUrl(data.homepage).href;}catch{warning.push('项目声明的官网地址无效，暂时保留仓库链接');}}
      resource={name:text(data.name,80),summary:text(data.description),type:'software',platformLinks:[]};
      warning.push('项目官网由仓库作者声明，请确认；软件平台需要手动选择');
    } else {
      cachedPage=await bounded(initial.href,{kind:'page',siteHost:initial.hostname.replace(/^www\./,'')});
      sourcePage=cachedPage.url;officialUrl=cachedPage.url;
      resource=parsePage(cachedPage.body.toString('utf8'));
    }
  } catch(error) {
    if(signal?.aborted || ['ICON_PRIVATE_ADDRESS','ICON_ADDRESS','ICON_CROSS_ORIGIN','ICON_DOWNGRADE','ICON_URL'].includes(error.code)) throw error;
    // An inaccessible site may still be added manually, without fabricated metadata.
    warning.push(error.message && error.status ? error.message : '暂时无法读取资料，请手动补充名称和简介');
    resource={name:'',summary:'',type:repo?'software':'website',platformLinks:[]};
  }
  const found=duplicates([initial.href,sourcePage,officialUrl]);
  if(found.length)return {inputUrl:initial.href,pageUrl:sourcePage,duplicates:found,warning:['该资源已经收录，请编辑已有资源'],resource:null,candidates:[]};
  const categories=q.all('SELECT id,name,slug FROM categories ORDER BY sort_order,id');
  const categoryText=(resource.name+' '+resource.summary).toLowerCase();
  const rules={development:/开发|编程|代码|developer|programming/,design:/设计|绘图|画板|design|diagram/,productivity:/效率|笔记|待办|productivity|notes/,learning:/学习|教程|课程|learning|tutorial/,media:/视频|音频|剪辑|video|audio/};
  const suggestion=categories.find(c=>rules[c.slug]?.test(categoryText));
  resource={...resource,url:resource.type==='website'?officialUrl:'',officialUrl:resource.type==='software'?officialUrl:'',categoryId:suggestion?.id||null,categorySuggestion:suggestion?.name||'',platformLinks:resource.platformLinks.map(p=>({...p,url:officialUrl})),description:'',status:'draft',verificationState:'pending',sources:[{label:'导入来源',url:initial.href},...(sourcePage!==initial.href?[{label:'资料页面',url:sourcePage}]:[])]};
  if(!resource.summary)warning.push('官网没有提供可用简介，请补充后保存');
  warning.push('资料来自网页，类型与分类仅作建议，发布前请确认');
  let candidates=[];
  if(!(repo&&officialUrl===sourcePage) && Date.now()<deadline) {
    try {
      const result=await iconDiscovery.discover(officialUrl,{ownerId,signal,read:(url,opts)=>cachedPage&&url===cachedPage.url?Promise.resolve(cachedPage):bounded(url,opts)});
      candidates=result.candidates;if(result.warning)warning.push(result.warning);
    } catch(error) {
      if(signal?.aborted)throw error;
      if(repo && ['ICON_PRIVATE_ADDRESS','ICON_ADDRESS','ICON_CROSS_ORIGIN','ICON_DOWNGRADE'].includes(error.code)) {
        resource.officialUrl=sourcePage; warning.push('项目声明的官网未通过安全检查，保留仓库地址');
      }
      warning.push('未能取得官网图标，可稍后手动上传');
    }
  } else warning.push('未提供项目官网图标，可稍后手动上传');
  if(signal?.aborted){for(const c of candidates)icons.discardIconArtifacts(null,c.token);throw httpError(499,'IMPORT_CANCELLED','读取已取消');}
  return {inputUrl:initial.href,pageUrl:sourcePage,duplicates:[],resource,candidates,warning};
}

function save(payload, meta) {
  const source=safeUrl(payload.importSource).href;
  if(payload.status==='published' && payload.importConfirmed!==true)throw httpError(422,'IMPORT_CONFIRM','请先确认资源类型、平台和官网地址，再发布');
  const urls=[source,payload.type==='website'?payload.url:payload.officialUrl,...(Array.isArray(payload.platformLinks)?payload.platformLinks.map(l=>l?.url):[])];
  const clean={...payload,verificationState:'pending',verifiedAt:'',sources:[{label:'导入来源',url:source}]};
  return transaction(()=>{
    const matches=duplicates(urls);if(matches.length)throw httpError(409,'IMPORT_DUPLICATE','该资源已经收录，请编辑已有资源',{duplicates:matches});
    return resources.createResource(clean,typeof meta==='function'?meta():meta);
  });
}

function exportResource(id) {
  const item=resources.getAdminResource(id);
  const {icon,iconSource,iconUrl,fileId,deletedBy,deletedAt,...resource}=item;
  return {format:'shiyong-resource-review-v1',exportedAt:new Date().toISOString(),note:'从当前实例导出的资源资料；同步至content清单前按该清单格式复核合并，不包含图标原件或任何账户数据',resource:{...resource,categorySlug:item.category?.slug||null}};
}

module.exports={preview,save,duplicates,urlKey,parsePage,exportResource};
