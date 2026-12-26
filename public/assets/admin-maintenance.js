/* Private operational records, shown only after the server validates the administrator session. */
(function(){
 'use strict';const {el}=window.SY;
 const panel=document.getElementById('maintenance-panel'),main=document.getElementById('admin-main');
 main.append(panel);let sequence=0;
 const labels={ok:'正常',broken:'入口失效',restricted:'访问受限',review:'待复核',blocked:'安全限制',unchecked:'尚未联网检查'};
 function when(value){return value?new Date(value).toLocaleString('zh-CN'):'尚无记录';}
 async function load(){
  const ticket=++sequence,message=document.getElementById('maintenance-message'),summary=document.getElementById('maintenance-summary'),list=document.getElementById('maintenance-quality');
  message.textContent='正在读取维护记录…';summary.textContent='';list.textContent='';
  try{
   const response=await fetch('/api/admin/maintenance',{credentials:'same-origin',cache:'no-store'});if(!response.ok)throw Error('请重新登录管理后台后重试');const data=await response.json();if(ticket!==sequence)return;
   for(const [key,label]of [['backup','数据与资产备份'],['drill','恢复演练'],['health','服务检查'],['quality','资源巡检']]){
    const row=data[key];const state=row.missing?'尚无记录':row.stale?'记录已过期，请检查定时任务':key==='quality'?`${row.total} 条资源，${row.issues} 条需复核`:row.ok?'通过':key==='health'&&!row.alert?'检查未通过，正在累计重试':'异常，请检查服务器日志';
    summary.append(el('dt',{text:label}),el('dd',{text:state+(row.checkedAt?' · '+when(row.checkedAt):'')}));
   }
   for(const event of data.health.events||[])summary.append(el('dt',{text:event.type==='incident'?'服务异常':'服务恢复'}),el('dd',{text:when(event.at)}));
   const flagged=(data.quality.items||[]).filter(r=>r.issues.length||r.links.some(l=>!['ok','unchecked'].includes(l.state)));
   if(!flagged.length)list.append(el('p',{text:data.quality.missing?'巡检运行后，这里会显示需要处理的条目':'本次检查没有发现需要复核的条目'}));
   for(const row of flagged){const item=el('article',{class:'maintenance-issue'});item.append(el('h4',{},[el('a',{href:'/resources/'+row.id,target:'_blank',rel:'noopener',text:row.name})]));for(const issue of row.issues)item.append(el('p',{text:issue}));for(const link of row.links.filter(l=>!['ok','unchecked'].includes(l.state)))item.append(el('p',{text:(labels[link.state]||'待复核')+'：'+link.url+(link.status?'（HTTP '+link.status+'）':'')}));list.append(item);}
   const links=(data.quality.items||[]).flatMap(row=>row.links);
   if(links.length) {
     summary.append(el('dt',{text:'官网入口'}),el('dd',{text:Object.entries(labels).map(([key,label])=>label+' '+links.filter(l=>l.state===key).length).join(' · ')}));
   }
   message.textContent='已读取最近一次记录';
   const stats=await fetch('/api/admin/search-misses',{cache:'no-store'}).then(r=>r.ok?r.json():null).catch(()=>null);
   if(stats && sequence===ticket){
     summary.append(el('dt',{text:'全站零结果搜索'}),el('dd',{text:'自 '+when(stats.started)+' 服务启动起，仅统计预设词，重启清零'}));
     for(const [term,n] of stats.rows) summary.append(el('dt',{text:term}),el('dd',{text:n+' 次'}));
   }
  }catch(e){if(ticket===sequence)message.textContent=e.message;}
 }
 document.querySelector('[data-tab="maintenance"]').addEventListener('click',load);document.getElementById('maintenance-refresh').addEventListener('click',load);
})();
