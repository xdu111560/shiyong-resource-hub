(function(){
  'use strict';
  const SY=window.SY,{el}=SY,lib=SY.library;
  const root=document.getElementById('saved-items'),status=document.getElementById('saved-status'),gate=document.getElementById('saved-gate'),area=document.getElementById('saved-member');
  let page=1,mode=new URLSearchParams(location.search).get('tab')==='reports'?'reports':'favorites',sequence=0,owner='';
  const prev=document.getElementById('saved-prev'),next=document.getElementById('saved-next'),retry=document.getElementById('saved-retry');

  // R12: Low-brightness gradient identity card with real-only stats and zero recovery exposure.
  let profileBox = document.getElementById('saved-identity-card');
  if (!profileBox && area) {
    profileBox = el('section', { class: 'saved-identity-card', id: 'saved-identity-card', 'aria-label': '个人身份' });
    area.prepend(profileBox);
  }

  let statsGen = 0;
  function renderProfileCard(visitor) {
    if (!profileBox) return;
    profileBox.textContent = '';
    if (!visitor) { profileBox.hidden = true; return; }
    profileBox.hidden = false;
    const statsRow = el('div', { class: 'saved-stats', hidden: true });
    const btn = (label, icon, onClick) => el('button', { type: 'button', class: 'btn-line sm saved-id-btn', onclick: onClick }, [
      SY.svgIcon ? SY.svgIcon(icon, 15, 'btn-ic') : null,
      el('span', { text: label }),
    ]);
    const head = el('div', { class: 'saved-id-head' }, [
      SY.visitor.avatarNode(visitor, 'lg'),
      el('div', { class: 'saved-id-meta' }, [
        el('h2', { text: visitor.nickname }),
        el('p', { class: 'saved-id-bio' + (visitor.bio ? '' : ' is-empty'), text: visitor.bio || '还没有填写简介' }),
        statsRow,
      ]),
    ]);
    const actions = el('div', { class: 'saved-id-actions' }, [
      btn('账号绑定', 'user', () => SY.visitor.openBindings && SY.visitor.openBindings()),
      btn('编辑资料', 'edit', () => SY.visitor.openProfile && SY.visitor.openProfile()),
      btn('我的留言', 'message', () => SY.visitor.openMyComments && SY.visitor.openMyComments()),
      btn('备份凭证', 'key', () => SY.visitor.openBackup && SY.visitor.openBackup()),
      btn('切换游客', 'logout', () => SY.visitor.logout && SY.visitor.logout()),
    ]);
    const boundList = (SY.visitor.state.authMethods && SY.visitor.state.authMethods.bound) || [];
    const boundRow = boundList.length
      ? el(
          'div',
          { class: 'saved-bound-row' },
          boundList.map((b) =>
            el('span', {
              class: 'auth-pill',
              text: b.provider === 'github' ? `GitHub ${b.label}` : `邮箱 ${b.label}`,
            })
          )
        )
      : null;
    profileBox.append(head, boundRow || '', actions);

    // Fetch real counts only; hide any stat with 0 or unavailable data.
    const key = visitor.publicId;
    const ticket = ++statsGen;
    Promise.allSettled([
      lib.call('/visitor/favorites?page=1'),
      lib.call('/visitor/reports?page=1'),
      fetch('/api/visitor/comments?page=1', { credentials: 'same-origin', cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)),
    ]).then(([favRes, repRes, comRes]) => {
      if (ticket !== statsGen || key !== (SY.visitor.current()?.publicId || '') || !statsRow.isConnected) return;
      const pills = [];
      if (favRes.status === 'fulfilled' && favRes.value && favRes.value.total > 0) pills.push(['收藏', favRes.value.total]);
      if (comRes.status === 'fulfilled' && comRes.value && comRes.value.total > 0) pills.push(['留言', comRes.value.total]);
      if (repRes.status === 'fulfilled' && repRes.value && repRes.value.total > 0) pills.push(['反馈', repRes.value.total]);
      if (!pills.length) { statsRow.hidden = true; return; }
      statsRow.textContent = '';
      for (const [label, count] of pills) {
        statsRow.append(el('span', { class: 'saved-stat-pill' }, [
          el('strong', { text: String(count) }),
          el('span', { text: label }),
        ]));
      }
      statsRow.hidden = false;
    }).catch(() => {});
  }

  async function load(){
    const ticket=++sequence;
    const visitor = SY.visitor.current();
    owner=visitor?.publicId || '';const key=owner;
    root.textContent='';gate.hidden=Boolean(key);area.hidden=!key;retry.hidden=true;prev.disabled=true;next.disabled=true;
    renderProfileCard(visitor);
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
  const savedCreateBtn = document.getElementById('saved-create');
  if (savedCreateBtn && savedCreateBtn.parentElement && !document.getElementById('saved-auth-login')) {
    const authBtn = el('button', {
      type: 'button',
      id: 'saved-auth-login',
      class: 'btn-solid',
      text: 'GitHub / 邮箱登录',
      onclick: () => SY.visitor.openAuth && SY.visitor.openAuth(),
    });
    savedCreateBtn.parentElement.prepend(authBtn);
  }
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
