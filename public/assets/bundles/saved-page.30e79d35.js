/* resource-experience.js */
(function () {
  'use strict';
  const SY = window.SY, el = SY.el;
  const labels = { windows:'Windows', android:'Android', macos:'macOS', linux:'Linux', ios:'iOS' };
  const states = { pending:'待处理', working:'处理中', resolved:'已解决', declined:'未采纳' };
  const kinds = { link:'链接打不开', content:'介绍有误', platform:'平台或版本有误', other:'其他问题' };
  async function call(path, options = {}) {
    const method = options.method || 'GET';
    const headers = { ...(options.headers || {}) };
    if (method !== 'GET') { headers['x-csrf-token'] = SY.visitor.state.session?.csrf || ''; headers['Content-Type'] = 'application/json'; }
    const response = await fetch('/api' + path, { credentials:'same-origin', cache:'no-store', ...options, headers, body:options.body === undefined ? undefined : JSON.stringify(options.body) });
    const data = await response.json();
    if (!response.ok) {
      if (response.status === 401) await SY.visitor.refresh();
      throw new Error(data.error?.message || '暂时无法完成，请重试');
    }
    return data;
  }
  function links(resource) { return resource.platformLinks?.length ? resource.platformLinks : resource.platform ? [{ platform:resource.platform, url:resource.officialUrl }] : []; }
  function platformText(resource) { return links(resource).map(x => labels[x.platform] || x.platform).join(' / '); }
  // Batch-loaded favorite state keyed by visitor publicId — avoids per-card requests.
  const favStore = {
    owner: '',
    ids: new Set(),
    loading: false,
    loadedOwner: '',
    gen: 0,
    listeners: new Set(),
  };

  function currentVisitorKey() {
    return (SY.visitor && SY.visitor.current && SY.visitor.current()?.publicId) || '';
  }

  function notifyFavorites() {
    for (const fn of Array.from(favStore.listeners)) {
      try { fn(favStore.ids, favStore.owner); } catch {}
    }
    document.querySelectorAll('button.quick-save[data-fav-id]').forEach((btn) => {
      const id = Number(btn.dataset.favId);
      const name = btn.dataset.favName || '';
      paintFavoriteButton(btn, favStore.ids.has(id), name, false);
    });
  }

  function paintFavoriteButton(btn, isSaved, name, animate) {
    btn.setAttribute('aria-pressed', String(Boolean(isSaved)));
    btn.setAttribute('aria-label', (isSaved ? '取消收藏 ' : '收藏 ') + (name || '资源'));
    btn.classList.toggle('is-saved', Boolean(isSaved));
    btn.textContent = '';
    if (SY.svgIcon) {
      btn.appendChild(SY.svgIcon(isSaved ? 'heartFill' : 'heart', 18, 'quick-save-heart'));
    } else {
      btn.textContent = isSaved ? '♥' : '♡';
    }
    if (animate && !SY.isReducedMotion()) {
      btn.classList.remove('is-pop');
      void btn.offsetWidth;
      btn.classList.add('is-pop');
    }
  }

  async function refreshFavoriteIds() {
    const key = currentVisitorKey();
    const ticket = ++favStore.gen;
    if (!key) {
      favStore.owner = '';
      favStore.loadedOwner = '';
      favStore.ids = new Set();
      favStore.loading = false;
      notifyFavorites();
      return;
    }
    if (favStore.owner !== key) {
      favStore.owner = key;
      favStore.ids = new Set();
      favStore.loadedOwner = '';
      notifyFavorites();
    }
    if (favStore.loadedOwner === key || favStore.loading) return;
    favStore.loading = true;
    try {
      const data = await call('/visitor/favorite-ids');
      if (ticket !== favStore.gen || key !== currentVisitorKey()) return;
      favStore.owner = key;
      favStore.loadedOwner = key;
      favStore.ids = new Set(Array.isArray(data.ids) ? data.ids.map(Number) : []);
      notifyFavorites();
    } catch {
      /* Keep empty until next explicit user action or refresh */
    } finally {
      if (ticket === favStore.gen) favStore.loading = false;
    }
  }

  function setLocalFavorite(resourceId, saved) {
    const id = Number(resourceId);
    if (saved) favStore.ids.add(id);
    else favStore.ids.delete(id);
    notifyFavorites();
  }

  function bindFavoriteButton(btn, resourceId, resourceName) {
    const id = Number(resourceId);
    btn.dataset.favId = String(id);
    btn.dataset.favName = resourceName || '';
    paintFavoriteButton(btn, favStore.ids.has(id), resourceName, false);
    if (btn.dataset.favBound) return btn;
    btn.dataset.favBound = '1';
    btn.addEventListener('click', async (event) => {
      event.stopPropagation();
      if (!SY.visitor || !SY.visitor.requireIdentity('创建或恢复身份后即可收藏工具')) return;
      if (btn.disabled) return;
      const key = currentVisitorKey();
      const currentlySaved = favStore.ids.has(id);
      btn.disabled = true;
      btn.classList.add('is-pending');
      try {
        const data = await call('/resources/' + id + '/favorite', { method: currentlySaved ? 'DELETE' : 'POST' });
        if (key !== currentVisitorKey()) return;
        const nextSaved = Boolean(data.favorite);
        if (nextSaved) favStore.ids.add(id);
        else favStore.ids.delete(id);
        notifyFavorites();
        paintFavoriteButton(btn, nextSaved, resourceName, true);
        if (SY.toast) SY.toast(nextSaved ? '已收藏，可在个人菜单中查看' : '已取消收藏');
      } catch (e) {
        if (key === currentVisitorKey() && SY.toast) SY.toast((e && e.message) || '操作失败，请重试', 'error');
      } finally {
        btn.disabled = false;
        btn.classList.remove('is-pending');
      }
    });
    return btn;
  }

  if (SY.visitor && typeof SY.visitor.onChange === 'function') {
    SY.visitor.onChange(() => { refreshFavoriteIds(); });
    if (!SY.visitor.state || !SY.visitor.state.loading) refreshFavoriteIds();
  }

  function mount(resource) {
    const box = el('section', { class:'resource-actions', 'aria-label':'官方入口与个人操作' });
    const entries = links(resource);
    // B3-R1：平台入口与通用项目主页分开命名，主按钮只指向当前所选平台的官方入口。
    const destination = el('a', { class:'btn-solid resource-official', href:resource.type === 'website' ? resource.url : resource.officialUrl, target:'_blank', rel:'noopener noreferrer' }, [
      el('span', { class:'resource-official-text', text:resource.type === 'website' ? '访问网站' : '访问官网' }),
      SY.svgIcon ? SY.svgIcon('external', 15, 'btn-ic') : null,
    ]);
    if (entries.length > 1) {
      const select = el('select', { class:'select sr-only', id:'resource-platform', 'aria-label':'选择使用平台', tabindex:'-1' }, entries.map(x => el('option',{value:x.platform,text:labels[x.platform]})));
      const ua=navigator.userAgent,detected=/Android/i.test(ua)?'android':/iPhone|iPad|iPod/i.test(ua)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1)?'ios':/Macintosh|Mac OS X/i.test(ua)?'macos':/Linux/i.test(ua)?'linux':'windows';
      if(entries.some(x=>x.platform===detected))select.value=detected;
      const pillGroup = el('div', { class:'platform-pills', role:'radiogroup', 'aria-label':'切换使用平台' });
      const pillButtons = entries.map((entry) => {
        const btn = el('button', {
          type:'button',
          class:'platform-pill',
          role:'radio',
          'aria-checked':'false',
          dataset:{ platform: entry.platform },
          text: labels[entry.platform] || entry.platform,
        });
        btn.addEventListener('click', () => {
          if (select.value === entry.platform) return;
          select.value = entry.platform;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        pillGroup.append(btn);
        return btn;
      });
      const choose=()=>{
        const match = entries.find(x=>x.platform===select.value) || entries[0];
        destination.href=match.url;
        const labelNode = destination.querySelector('.resource-official-text');
        if (labelNode) labelNode.textContent='访问 '+labels[match.platform]+' 官方入口';
        else destination.textContent='访问 '+labels[match.platform]+' 官方入口';
        pillButtons.forEach((btn) => {
          const active = btn.dataset.platform === match.platform;
          btn.classList.toggle('is-active', active);
          btn.setAttribute('aria-checked', String(active));
        });
      };
      select.addEventListener('change',choose);box.append(pillGroup, select);choose();
    } else if (entries.length) {
      destination.href=entries[0].url;
      const labelNode = destination.querySelector('.resource-official-text');
      if (labelNode) labelNode.textContent='访问 '+labels[entries[0].platform]+' 官方入口';
    }
    box.append(destination);
    const controls = el('div',{class:'resource-personal-controls'});
    const favorite = el('button',{type:'button',class:'btn-line sm resource-fav-btn','aria-pressed':'false'});
    const report = el('button',{type:'button',class:'btn-line sm resource-report-btn','aria-expanded':'false'}, [
      SY.svgIcon ? SY.svgIcon('flag', 15, 'btn-ic') : null,
      el('span', { text:'反馈问题' }),
    ]);
    const hint = el('p',{class:'resource-action-status',role:'status','aria-live':'polite'});
    controls.append(favorite,report);box.append(controls,hint);
    const form = el('form',{class:'resource-report-form',hidden:true});
    const kind = el('select',{id:'report-kind',required:true},[el('option',{value:'',text:'请选择问题类型'}),...Object.entries(kinds).map(([value,text])=>el('option',{value,text}))]);
    const body = el('textarea',{id:'report-body',rows:3,required:true,minlength:5,maxlength:1000,placeholder:'哪里打不开，或哪段内容需要修改？请至少填写5个字，请勿填写密码等敏感信息'});
    const submit = el('button',{type:'submit',class:'btn-solid sm',text:'提交反馈'});
    const cancel = el('button',{type:'button',class:'btn-line sm',text:'取消'});
    form.append(el('label',{for:'report-kind',text:'问题类型 '},[el('span',{class:'req-star',text:'*','aria-hidden':'true'})]),kind,el('label',{for:'report-body',text:'说明 '},[el('span',{class:'req-star',text:'*','aria-hidden':'true'})]),body,el('div',{class:'cta-row'},[submit,cancel]));

    /* ---------- R2.3: 1-5 star interactive rating widget ---------- */
    const ratingBox = el('div', { class: 'resource-rating', 'aria-label': '用户评分' });
    const ratingSummaryEl = el('div', { class: 'rating-summary' }, [
      el('span', { class: 'rating-score-text', text: '评分加载中…' }),
    ]);
    const starGroup = el('div', { class: 'rating-stars', role: 'radiogroup', 'aria-label': '给这个工具打分（1 到 5 星）' });
    const starBtns = [];
    for (let s = 1; s <= 5; s += 1) {
      const btn = el('button', {
        type: 'button',
        class: 'rating-star',
        role: 'radio',
        'aria-checked': 'false',
        'aria-label': `${s} 星`,
        dataset: { score: String(s) },
        text: '★',
      });
      starBtns.push(btn);
      starGroup.append(btn);
    }
    const ratingMineEl = el('span', { class: 'rating-mine' });
    const ratingRevokeBtn = el('button', { type: 'button', class: 'link-btn rating-revoke', text: '撤销评分', hidden: true });
    const ratingControls = el('div', { class: 'rating-controls' }, [starGroup, ratingMineEl, ratingRevokeBtn]);
    ratingBox.append(ratingSummaryEl, ratingControls);

    box.append(ratingBox, form);
    let saved=false,busy=false,ratingBusy=false,generation=0;
    let ratingState = { count: 0, minCount: 3, sufficient: false, average: null, myScore: null };
    const viewerKey=()=>SY.visitor.current()?.publicId || '';

    function paintStars(activeScore) {
      const val = Number(activeScore) || 0;
      starBtns.forEach((btn, idx) => {
        const s = idx + 1;
        btn.classList.toggle('is-filled', s <= val);
        btn.setAttribute('aria-checked', String(ratingState.myScore === s));
      });
    }

    function paintRating(data) {
      if (!data) return;
      ratingState = {
        count: Number(data.count) || 0,
        minCount: Number(data.minCount) || 3,
        sufficient: Boolean(data.sufficient),
        average: data.average === null || data.average === undefined ? null : Number(data.average),
        myScore: data.myScore ? Number(data.myScore) : null,
      };
      ratingSummaryEl.textContent = '';
      if (ratingState.sufficient && ratingState.average !== null) {
        ratingSummaryEl.append(
          el('strong', { class: 'rating-avg-pill', text: `★ ${ratingState.average.toFixed(1)}` }),
          el('span', { class: 'rating-count-text', text: `${ratingState.count} 人有效评分` })
        );
      } else {
        const detail = ratingState.count > 0
          ? `评价较少（${ratingState.count} 人评分，满 ${ratingState.minCount} 人公开均分）`
          : `评价较少（暂无评分，满 ${ratingState.minCount} 人公开均分）`;
        ratingSummaryEl.append(el('span', { class: 'rating-count-text is-low', text: detail }));
      }
      paintStars(ratingState.myScore || 0);
      if (ratingState.myScore) {
        ratingMineEl.textContent = `你的评分：${ratingState.myScore} 星`;
        ratingRevokeBtn.hidden = false;
      } else {
        ratingMineEl.textContent = viewerKey() ? '点击星星评分' : '登录后可评分';
        ratingRevokeBtn.hidden = true;
      }
    }

    async function submitScore(score) {
      if (!SY.visitor.requireIdentity('创建或恢复身份后即可给工具评分')) return;
      if (ratingBusy) return;
      const key = viewerKey();
      ratingBusy = true;
      starBtns.forEach((b) => { b.disabled = true; });
      ratingRevokeBtn.disabled = true;
      try {
        const data = await call('/resources/' + resource.id + '/rating', { method: 'PUT', body: { score } });
        if (key === viewerKey()) {
          paintRating(data);
          hint.textContent = `已评分 ${score} 星，可随时修改或撤销`;
        }
      } catch (error) {
        if (key === viewerKey()) hint.textContent = error.message;
      } finally {
        ratingBusy = false;
        starBtns.forEach((b) => { b.disabled = false; });
        ratingRevokeBtn.disabled = false;
      }
    }

    starBtns.forEach((btn, idx) => {
      const score = idx + 1;
      btn.addEventListener('pointerenter', () => { if (!ratingBusy) paintStars(score); });
      btn.addEventListener('click', () => submitScore(score));
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
          e.preventDefault();
          starBtns[(idx + 1) % 5].focus();
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
          e.preventDefault();
          starBtns[(idx + 4) % 5].focus();
        }
      });
    });
    starGroup.addEventListener('pointerleave', () => { paintStars(ratingState.myScore || 0); });

    ratingRevokeBtn.addEventListener('click', async () => {
      if (!SY.visitor.requireIdentity('创建或恢复身份后即可管理评分')) return;
      if (ratingBusy) return;
      const key = viewerKey();
      ratingBusy = true;
      starBtns.forEach((b) => { b.disabled = true; });
      ratingRevokeBtn.disabled = true;
      try {
        const data = await call('/resources/' + resource.id + '/rating', { method: 'DELETE' });
        if (key === viewerKey()) {
          paintRating(data);
          hint.textContent = '已撤销你的评分';
        }
      } catch (error) {
        if (key === viewerKey()) hint.textContent = error.message;
      } finally {
        ratingBusy = false;
        starBtns.forEach((b) => { b.disabled = false; });
        ratingRevokeBtn.disabled = false;
      }
    });

    function showSaved(value) {
      saved=Boolean(value);
      favorite.textContent='';
      if (SY.svgIcon) favorite.append(SY.svgIcon(saved ? 'heartFill' : 'heart', 15, 'btn-ic'));
      favorite.append(el('span', { text: saved ? '已收藏 · 取消' : '收藏' }));
      favorite.classList.toggle('is-saved', saved);
      favorite.setAttribute('aria-pressed',String(saved));
    }
    showSaved(false);
    async function refresh() {
      const ticket=++generation,key=viewerKey();
      showSaved(false);
      hint.textContent='';
      form.hidden=true;
      form.reset();
      report.setAttribute('aria-expanded','false');
      if(!key) {
        ratingState.myScore = null;
        try {
          const r = await call('/resources/' + resource.id + '/rating');
          if (ticket === generation && key === viewerKey()) paintRating(r);
        } catch {
          if (ticket === generation && key === viewerKey()) paintRating({ count: 0, minCount: 3, sufficient: false, average: null, myScore: null });
        }
        return;
      }
      try {
        const data=await call('/resources/'+resource.id+'/personal');
        if(ticket===generation&&key===viewerKey()){
          showSaved(data.favorite);
          setLocalFavorite(resource.id, data.favorite);
          if (data.rating) paintRating(data.rating);
        }
      } catch(error) {
        if(ticket===generation&&key===viewerKey())hint.textContent=error.message;
      }
    }
    favorite.addEventListener('click',async()=>{
      if(!SY.visitor.requireIdentity('创建或恢复身份后，可以收藏资源，下次回来继续使用'))return;
      if(busy)return;busy=true;favorite.disabled=true;const key=viewerKey();
      try { const data=await call('/resources/'+resource.id+'/favorite',{method:saved?'DELETE':'POST'});if(key===viewerKey()){showSaved(data.favorite);setLocalFavorite(resource.id, data.favorite);hint.textContent=data.favorite?'已加入“我的收藏”':'已取消收藏';} }
      catch(error){if(key===viewerKey())hint.textContent=error.message;}finally{busy=false;favorite.disabled=false;}
    });
    report.addEventListener('click',()=>{if(!SY.visitor.requireIdentity('创建或恢复身份后，可以提交资源问题并跟进处理结果'))return;form.hidden=!form.hidden;report.setAttribute('aria-expanded',String(!form.hidden));if(!form.hidden)kind.focus();});
    cancel.addEventListener('click',()=>{form.hidden=true;report.setAttribute('aria-expanded','false');report.focus();});
    form.addEventListener('submit',async event=>{
      event.preventDefault();if(!form.reportValidity()||submit.disabled)return;
      const key=viewerKey();submit.disabled=true;
      try { await call('/resources/'+resource.id+'/reports',{method:'POST',body:{kind:kind.value,body:body.value.trim()}});if(key===viewerKey()){form.reset();form.hidden=true;report.setAttribute('aria-expanded','false');hint.textContent='反馈已提交，可在右上角“我的反馈”查看进度';} }
      catch(error){if(key===viewerKey())hint.textContent=error.message;}finally{submit.disabled=false;}
    });
    SY.visitor.onChange(refresh);refresh();return box;
  }
  SY.library={call,links,platformText,labels,states,kinds,mount,bindFavoriteButton,refreshFavoriteIds,isFavorite:(id)=>favStore.ids.has(Number(id))};
})();
;
/* saved.js */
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
    if(!key){status.textContent='登录后可查看自己的收藏和反馈';return;}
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
  if (savedCreateBtn) {
    savedCreateBtn.textContent = '登录拾用';
    savedCreateBtn.addEventListener('click', () => (SY.visitor.openAuth ? SY.visitor.openAuth('登录后即可同步查看收藏和反馈') : SY.visitor.openCreate()));
  }
  const savedRestoreBtn = document.getElementById('saved-restore');
  if (savedRestoreBtn) {
    savedRestoreBtn.textContent = '使用恢复凭证';
    savedRestoreBtn.addEventListener('click', () => SY.visitor.openRestore());
  }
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
