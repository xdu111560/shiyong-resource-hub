(function(){
  'use strict';
  const SY=window.SY,{el}=SY,lib=SY.library;
  const root=document.getElementById('saved-items'),status=document.getElementById('saved-status'),gate=document.getElementById('saved-gate'),area=document.getElementById('saved-member');
  let page=1,mode=new URLSearchParams(location.search).get('tab')==='reports'?'reports':'favorites',sequence=0,owner='';
  const prev=document.getElementById('saved-prev'),next=document.getElementById('saved-next'),retry=document.getElementById('saved-retry');
  async function load(){
    const ticket=++sequence;owner=SY.visitor.current()?.publicId || '';const key=owner;
    root.textContent='';gate.hidden=Boolean(key);area.hidden=!key;retry.hidden=true;prev.disabled=true;next.disabled=true;
    if(!key){status.textContent='创建或恢复身份后，可查看自己的收藏和反馈';return;}
    status.textContent='正在读取…';
    document.querySelectorAll('[data-saved-tab]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.savedTab===mode)));
    try{
      const data=await lib.call('/visitor/'+mode+'?page='+page);
      if(ticket!==sequence||key!==(SY.visitor.current()?.publicId || ''))return;
      page=data.page;status.textContent=data.total?'共 '+data.total+' 条':'favorites'===mode?'还没有收藏，去资源详情页收藏喜欢的条目':'还没有反馈，资源详情页可以提交问题';
      for(const item of data.items){
        const row=el('article',{class:'saved-row'});
        if(mode==='favorites'){
          if(item.available)row.append(SY.resourceCard(item));else row.append(el('h2',{text:item.name}),el('p',{text:'资源已下架或暂不可用，收藏记录仍然保留'}));
          const remove=el('button',{class:'btn-line sm',type:'button',text:'取消收藏'});
          remove.addEventListener('click',async()=>{remove.disabled=true;try{await lib.call('/resources/'+item.id+'/favorite',{method:'DELETE'});if(key===(SY.visitor.current()?.publicId || ''))load();}catch(e){if(key===(SY.visitor.current()?.publicId || ''))status.textContent=e.message;remove.disabled=false;}});row.append(remove);
        }else{
          row.append(el('h2',{text:item.name}),el('p',{class:'saved-state',text:(lib.kinds[item.kind] || '反馈')+' · '+lib.states[item.status]}),el('p',{text:item.body}),el('p',{text:item.reply?'处理说明：'+item.reply:'尚无处理说明'}));
          if(item.resourceId)row.append(el('a',{href:'/resources/'+item.resourceId,text:'查看资源'}));
        }
        root.append(row);
      }
      prev.disabled=page<=1;next.disabled=page>=data.totalPages;document.getElementById('saved-page').textContent='第 '+page+' / '+data.totalPages+' 页';
    }catch(e){if(ticket===sequence&&key===(SY.visitor.current()?.publicId || '')){status.textContent=e.message;retry.hidden=false;}}
  }
  document.querySelectorAll('[data-saved-tab]').forEach(b=>b.addEventListener('click',()=>{mode=b.dataset.savedTab;page=1;history.replaceState(null,'','/saved'+(mode==='reports'?'?tab=reports':''));load();}));
  prev.addEventListener('click',()=>{page=Math.max(1,page-1);load();});next.addEventListener('click',()=>{page++;load();});retry.addEventListener('click',load);
  document.getElementById('saved-create').addEventListener('click',()=>SY.visitor.openCreate());document.getElementById('saved-restore').addEventListener('click',()=>SY.visitor.openRestore());
  SY.visitor.onChange(()=>{page=1;load();});if(!SY.visitor.state.loading)load();
})();

(function(){
  const box=document.getElementById('recent');
  const list=SY.el('div',{class:'topic-links'});
  function show(){
    list.replaceChildren();
    try {
      const seen=JSON.parse(sessionStorage.getItem('sy:recent')||'[]');
      for(const item of seen) if(Number.isSafeInteger(item.id)) list.append(SY.el('a',{href:'/resources/'+item.id,text:item.name}));
    } catch {}
    if(!list.childElementCount) list.textContent='当前标签页还没有浏览记录';
    else list.append(SY.el('button',{type:'button',class:'btn-line',text:'清空记录',onclick:()=>{sessionStorage.removeItem('sy:recent');show();}}));
  }
  box.append(list);
  if(location.hash==='#recent') box.open=true;
  window.addEventListener('pageshow',show);
  box.addEventListener('toggle',show);
  show();
})();
