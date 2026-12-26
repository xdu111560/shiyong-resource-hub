'use strict';
const dns = require('node:dns/promises');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const blocked = new net.BlockList();
for (const [address, bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.168.0.0',16],['192.0.0.0',24],['192.0.2.0',24],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]]) blocked.addSubnet(address,bits);
const publicIPv4 = address => net.isIPv4(address) && !blocked.check(address);
function canonical(value) { try { const u = new URL(value); u.hash=''; u.hostname=u.hostname.replace(/^www\./,''); return u.toString().replace(/\/$/,''); } catch { return ''; } }
async function probe(value, options = {}) {
  const timeout = options.timeout || 8000;
  try {
    let url = new URL(value);
    const deadline = Date.now() + timeout;
    for (let i=0;i<5;i++) {
      if (!['http:','https:'].includes(url.protocol) || url.username || url.password || (url.port && !['80','443'].includes(url.port))) return {state:'blocked',reason:'非公开HTTP入口'};
      // Resolve each redirect, reject private/reserved targets, and pin DNS for the actual connection.
      let timer;
      const addresses = await Promise.race([dns.lookup(url.hostname,{all:true,family:4}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('DNS_TIMEOUT')),Math.max(1,deadline-Date.now()));})]).finally(()=>clearTimeout(timer));
      if (!addresses.length || addresses.some(a=>!publicIPv4(a.address))) return {state:'blocked',reason:'内网或保留地址，未请求'};
      const result = await new Promise((resolve,reject)=>{
        const req = (url.protocol==='https:'?https:http).request(url,{method:'GET',headers:{'User-Agent':'Shiyong-LinkCheck/1.0','Range':'bytes=0-1023'},lookup:(_host,opts,cb)=>opts.all?cb(null,[addresses[0]]):cb(null,addresses[0].address,4)},res=>{resolve({status:res.statusCode,location:res.headers.location});res.destroy();});
        const hard = setTimeout(()=>req.destroy(Error('REQUEST_TIMEOUT')),Math.max(1,deadline-Date.now()));
        req.on('close',()=>clearTimeout(hard));req.on('error',reject);req.end();
      });
      if ([301,302,303,307,308].includes(result.status) && result.location) { url=new URL(result.location,url);continue; }
      return {state:result.status>=200&&result.status<300?'ok':[401,403,429].includes(result.status)?'restricted':[404,410].includes(result.status)?'broken':'review',status:result.status};
    }
    return {state:'review',reason:'重定向过多'};
  } catch { return {state:'review',reason:'连接失败或超时，需人工复核'}; }
}
async function audit(items,{checkLink=probe,hasIcon=()=>false,network=true}={}) {
  const seen = new Map(), results=[];
  const cache=new Map();
  for (const item of items) {
    const issues=[], primary=item.type==='website'?item.url:item.officialUrl, key=canonical(primary);
    if (!key) issues.push('缺少有效官网');
    if (key && seen.has(key)) issues.push('官网与资源 #'+seen.get(key)+' 重复，请核对是否同一产品');
    if (key) seen.set(key,item.id);
    if (!hasIcon(item)) issues.push('缺少可用真实图标');
    if (!item.summary?.trim()) issues.push('缺少简介');
    if ('description' in item) {
      if (!item.description?.trim() || item.description.trim()===item.summary?.trim()) issues.push('建议补充独立使用说明');
      if (!item.recommendation?.trim()) issues.push('缺少推荐理由');
      if (!Date.parse(item.verifiedAt) || Date.now()-Date.parse(item.verifiedAt)>90*86400000) issues.push('缺少核验日期或超过 90 天未复核');
    }
    if (item.type==='software' && !item.platformLinks?.length) issues.push('缺少平台信息');
    const entries=[primary,...(item.platformLinks||[]).map(l=>l.url)].filter(Boolean);
    results.push({id:item.id,name:item.name,issues,links:[...new Set(entries)].map(url=>({url}))});
  }
  if(network){
    const queue=[...new Set(results.flatMap(r=>r.links.map(l=>l.url)))];
    let next=0;
    await Promise.all(Array.from({length:4},async()=>{while(next<queue.length){const url=queue[next++];cache.set(url,await checkLink(url));}}));
  }
  for(const row of results)for(const link of row.links)Object.assign(link,cache.get(link.url)||{state:'unchecked'});
  const counts={};for(const row of results)for(const l of row.links)counts[l.state]=(counts[l.state]||0)+1;
  return {checkedAt:new Date().toISOString(),network,total:items.length,issues:results.filter(r=>r.issues.length||r.links.some(l=>!['ok','unchecked'].includes(l.state))).length,counts,items:results};
}
module.exports={audit,probe,publicIPv4,canonical};
