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
/* detail.js */
/* 资源详情：字段展示、外链安全属性与来源说明。 */
(function () {
  'use strict';
  const { api, el, formatDate, formatBytes, toast } = window.SY;
  const resource404 = document.body.dataset.page === 'notfound' && /^\/resources\/[1-9][0-9]*\/?$/.test(location.pathname);
  const root = document.getElementById('detail-root') || (resource404 ? document.querySelector('main .wrap') : null);
  if (!root) return;
  const crumbList = document.getElementById('crumb-list');
  const crumbCurrent = document.getElementById('crumb-current');
  let requestSequence = 0;

  function resourceId() {
    const parts = window.location.pathname.split('/').filter(Boolean);
    return parts[parts.length - 1] || '';
  }

  function kv(label, value, extraClass) {
    return el('div', { class: 'kv' }, [
      el('span', { class: 'k', text: label }),
      el('span', { class: extraClass ? `v ${extraClass}` : 'v', text: value }),
    ]);
  }

  // B3-R4：只接受本站目录页作为返回目标，参数白名单化，绝不接受外部 returnUrl。
  const LIST_PARAMS = ['q', 'category', 'sort', 'platform', 'page', 'topic', 'type'];

  function sanitizeListHref(candidate) {
    if (!candidate) return null;
    let url;
    try {
      url = new URL(candidate, window.location.origin);
    } catch {
      return null;
    }
    if (url.origin !== window.location.origin) return null;
    if (url.pathname !== '/' && url.pathname !== '/websites' && url.pathname !== '/software') return null;
    const params = new URLSearchParams();
    for (const [key, value] of url.searchParams) {
      if (LIST_PARAMS.includes(key) && value.length <= 80) params.append(key, value);
    }
    const query = params.toString();
    return url.pathname + (query ? '?' + query : '');
  }

  function backHref() {
    try {
      const saved = JSON.parse(sessionStorage.getItem('sy:resourceReturn') || 'null');
      if (saved && saved.id === resourceId()) return sanitizeListHref(saved.href) || (saved.type === 'software' ? '/software' : '/websites');
    } catch { /* Public navigation works without storage. */ }
    const fromReferrer = document.referrer ? sanitizeListHref(document.referrer) : null;
    if (fromReferrer) return fromReferrer;
    try {
      const stored = sanitizeListHref(window.sessionStorage.getItem('sy:lastList') || '');
      if (stored) return stored;
    } catch {
      /* 隐私模式下忽略 */
    }
    return null;
  }

  function retryButton() {
    const retry = el('button', { class: 'btn sm', type: 'button' }, [
      el('span', { text: '重试' }),
      el('span', { class: 'knob' }, [el('span', { class: 'dot' })]),
    ]);
    retry.addEventListener('click', () => init());
    return retry;
  }

  function fail(options) {
    const opts = options || {};
    const kind = opts.kind || 'notfound';
    const copy = {
      network: {
        eyebrow: '网络问题',
        big: '暂时无法连接',
        detail: '未能载入资源信息，请检查网络后重试。',
        retry: true,
      },
      server: {
        eyebrow: '服务暂不可用',
        big: '服务器暂时无法响应',
        detail: '可以稍后重试，或先回目录继续浏览。',
        retry: true,
      },
      notfound: {
        eyebrow: '条目不可用',
        big: '这个条目不存在或已下架',
        detail: '链接可能写错了，或条目已被移除。回目录可以继续按原条件筛选。',
        retry: false,
      },
    }[kind];
    const back = backHref();
    if (back && crumbList) {
      crumbList.href = back;
      crumbList.textContent = back.startsWith('/software') ? '软件' : '网站';
    }
    if (crumbCurrent) crumbCurrent.textContent = '资源暂不可用';
    window.SY.detailUnavailable = true;
    const comments = document.getElementById('comments');
    if (comments) comments.hidden = true;
    root.textContent = '';
    root.removeAttribute('aria-busy');
    const box = el('div', { class: 'empty' }, [
      el('span', { class: 'eyebrow', text: copy.eyebrow }),
      el('h1', { class: 'big', text: copy.big }),
      el('p', { text: copy.detail }),
    ]);
    const actions = el('div', { class: 'cta-row' });
    if (back) {
      const label = back.indexOf('/software') === 0 ? '返回软件目录' : '返回网站目录';
      actions.appendChild(
        el('a', { class: 'btn sm', href: back }, [
          el('span', { text: label }),
          el('span', { class: 'knob' }, [el('span', { class: 'dot' })]),
        ])
      );
    } else {
      for (const [href, label] of [['/websites', '返回网站目录'], ['/software', '返回软件目录']]) {
        actions.appendChild(
          el('a', { class: 'btn sm', href }, [
            el('span', { text: label }),
            el('span', { class: 'knob' }, [el('span', { class: 'dot' })]),
          ])
        );
      }
    }
    if (copy.retry) actions.appendChild(retryButton());
    box.appendChild(actions);
    root.appendChild(box);
    document.body.setAttribute('data-title-locked', '');
    document.title = `${copy.big} · 拾用`;
  }

  function externalLink(href, label, cls) {
    if (!/^https?:\/\//i.test(href || '')) return null;
    return el('a', { class: cls || 'btn-solid', href, target: '_blank', rel: 'noopener noreferrer' }, [
      el('span', { text: label }),
      el('span', { class: 'knob' }, [el('span', { class: 'dot' })]),
    ]);
  }

  function sideCard(resource) {
    const side = el('aside', { class: 'side-card', 'aria-label': '条目信息' });
    side.appendChild(kv('类型', resource.type === 'website' ? '网站' : '软件'));
    if (resource.category) side.appendChild(kv('分类', resource.category.name));
    if (resource.platform) side.appendChild(kv('平台', window.SY.library.platformText(resource)));
    if (resource.version) {
      side.appendChild(kv('版本', resource.version));
      if (resource.versionSource) side.appendChild(kv('版本来源', resource.versionSource, 'small'));
    }

    if (resource.tutorial && resource.tutorial.url) {
      const isDemo = (resource.tutorial.kind || 'tutorial') === 'demo';
      const tutorial = externalLink(resource.tutorial.url, isDemo ? '看演示视频' : '看 B 站教程', 'btn-line');
      if (tutorial) {
        const box = el('div', { class: 'tutorial-card' }, [
          el('div', { class: 'tutorial-head' }, [
            el('span', { class: 'eyebrow', text: '视频资料' }),
            el('span', { class: `badge tutorial-kind${isDemo ? ' demo' : ''}`, text: isDemo ? '演示 / 介绍' : '操作教程' }),
          ]),
          el('p', { class: 'tutorial-title', text: resource.tutorial.title || 'B 站视频' }),
        ]);
        if (resource.tutorial.author) {
          box.appendChild(el('p', { class: 'small muted', text: `UP 主：${resource.tutorial.author}` }));
        }
        if (resource.tutorial.likes !== null && resource.tutorial.likes !== undefined) {
          const checked = resource.tutorial.checkedAt ? ` · 核查于 ${resource.tutorial.checkedAt}` : '';
          box.appendChild(el('p', { class: 'small muted', text: `点赞 ${resource.tutorial.likes.toLocaleString('zh-CN')}${checked}` }));
        } else if (resource.tutorial.checkedAt) {
          box.appendChild(el('p', { class: 'small muted', text: `核查于 ${resource.tutorial.checkedAt}` }));
        }
        box.appendChild(el('div', { class: 'cta-row' }, [tutorial]));
        side.appendChild(box);
      }
    }

    if (resource.type === 'website') {
      const source = resource.url || resource.officialUrl || '';
      const safe = /^https?:\/\//i.test(source) ? source : null;
      const actions = el('div', { class: 'cta-row' });
      if (safe) {
        // The primary visit action is already displayed after the summary.
        side.appendChild(kv('地址', safe, 'mono'));
        side.appendChild(el('p', { class: 'notice small', text: '即将前往第三方网站，请留意其内容与隐私说明' }));
      } else if (!source) {
        side.appendChild(el('p', { class: 'notice warn small', text: '官方链接待补充' }));
      } else {
        side.appendChild(el('p', { class: 'notice warn small', text: '该条目的链接协议不被允许，已隐藏跳转。' }));
      }
    }

    if (resource.type === 'software') {
      const official = /^https?:\/\//i.test(resource.officialUrl || '') ? resource.officialUrl : '';
      const platformEntries = window.SY.library.links(resource);
      const hasEntries = platformEntries.length > 0;
      // B3-R1：侧栏只放通用项目主页，避免和上方「平台入口」主按钮争同一下载语义。
      const panel = el('div', { class: 'download-panel' }, [
        el('div', { class: 'dl-title', text: hasEntries ? '项目主页' : '官方页面' }),
        el('p', {
          class: 'small muted',
          text: hasEntries
            ? '通用项目页：介绍、文档与多平台入口汇总，不等同于某个平台的安装包'
            : '安装与更新请通过软件官网或官方仓库完成｜本站不托管安装包，只提供介绍和跳转入口',
        }),
      ]);
      if (official) {
        panel.appendChild(
          el('div', { class: 'dl-file' }, [
            window.SY.iconImage(resource, '', 26),
            el('span', { class: 'mono', text: official.replace(/^https?:\/\//, '').replace(/\/$/, '') }),
          ])
        );
        panel.appendChild(
          el('div', { class: 'cta-row' }, [
            el('a', { class: 'btn-line', href: official, 'data-official-id':resource.id, target: '_blank', rel: 'noopener noreferrer' }, [
              el('span', { text: hasEntries ? '访问项目主页' : '访问官网' }),
              el('span', { class: 'knob' }, [el('span', { class: 'dot' })]),
            ]),
          ])
        );
      } else {
        panel.appendChild(el('p', { class: 'notice warn small', text: '官方链接待补充' }));
      }
      side.appendChild(panel);
      if (official) {
        side.appendChild(el('p', { class: 'notice small', text: '即将前往第三方网站，请留意其内容与隐私说明' }));
      }
      side.appendChild(
        el('p', {
          class: 'notice small',
          text: '下载前确认地址与发布者，按官方说明核对文件',
        })
      );
    }
    // A5：分享资源（Uiverse hard-starfish-64）挂载点，脚本自动增强为分享按钮
    side.appendChild(kv('收录时间', formatDate(resource.createdAt)));
    side.appendChild(kv('最近更新', formatDate(resource.updatedAt)));
    side.appendChild(
      el('div', { class: 'sy-share-slot', dataset: { syShare: 'resource', syTitle: resource.name } })
    );
    return side;
  }

  async function render(resource) {
    window.SY.detailUnavailable = false;
    const comments = document.getElementById('comments');
    if (comments) comments.hidden = false;
    const isWebsite = resource.type === 'website';
    const listHref = isWebsite ? '/websites' : '/software';
    crumbList.href = listHref;
    crumbList.textContent = isWebsite ? '网站' : '软件';
    crumbCurrent.textContent = resource.name;
    document.getElementById(isWebsite ? 'nav-websites' : 'nav-software').setAttribute('aria-current', 'page');

    root.textContent = '';
    const main = el('div', { class: 'detail-main' });
    const icon = window.SY.iconImage(resource, 'detail-icon-img', 52);
    const headerCard = el('section', { class: 'detail-header-card', 'aria-label': '工具概览' });
    headerCard.appendChild(
      el('div', { class: 'detail-hero' }, [
        el('span', { class: 'detail-icon' }, [icon]),
        el('div', { class: 'detail-head' }, [
          el('span', { class: isWebsite ? 'badge' : 'badge platform', text: isWebsite ? '网站' : resource.platformLinks?.length > 1 ? '多平台软件' : window.SY.library.platformText(resource)+' 软件' }),
          el('h1', { text: resource.name }),
        ]),
      ])
    );
    headerCard.appendChild(el('p', { class: 'summary', text: resource.summary || '详细介绍正在补充，可先查看用途与来源' }));
    headerCard.appendChild(window.SY.library.mount(resource));

    // R3.2: Detail page "找替代品" entry alongside existing "问问拾用 AI"
    const altBtn = el('button', {
      type: 'button',
      class: 'btn-line sm detail-alt-btn',
      id: 'btn-find-alternatives',
      'aria-expanded': 'false',
      'aria-controls': 'alternatives-panel',
      text: '⇄ 找替代品',
    });
    const aiRow = el('div', { class: 'detail-ai-row' }, [
      el('a', { class: 'ai-ask', href: '/ai?resource=' + resource.id, text: '✦ 问问拾用 AI' }),
      altBtn,
    ]);
    const altPanel = el('section', { class: 'alt-panel', id: 'alternatives-panel', 'aria-label': '站内替代工具对比', hidden: true });
    let altLoaded = false;
    let altSeq = 0;

    async function loadAlternatives(platformVal, freeVal) {
      const mySeq = ++altSeq;
      const body = altPanel.querySelector('.alt-results');
      if (body) {
        body.textContent = '';
        body.append(el('p', { class: 'alt-note', text: '正在从已核验目录中筛选替代方案…' }));
      }
      try {
        const qs = new URLSearchParams();
        if (platformVal) qs.set('platform', platformVal);
        if (freeVal) qs.set('freeOnly', '1');
        const data = await api(`/api/resources/${resource.id}/alternatives` + (qs.toString() ? '?' + qs.toString() : ''));
        if (mySeq !== altSeq || !body) return;
        body.textContent = '';
        if (data.shortfallNote) {
          body.append(el('p', { class: 'alt-shortfall', text: data.shortfallNote }));
        }
        if (!data.items || !data.items.length) return;
        const grid = el('div', { class: 'alt-grid' });
        for (const cand of data.items) {
          const officialNode = /^https?:\/\//i.test(cand.officialUrl || '')
            ? el('a', { class: 'btn-line sm', href: cand.officialUrl, 'data-official-id':cand.id, target: '_blank', rel: 'noopener noreferrer', text: '官方入口 ↗' })
            : null;
          grid.append(
            el('article', { class: 'alt-card' }, [
              el('div', { class: 'alt-card-head' }, [
                window.SY.iconImage(cand, 'alt-card-icon', 32),
                el('div', { class: 'alt-card-title-wrap' }, [
                  el('a', { class: 'alt-card-name', href: '/resources/' + cand.id, text: cand.name }),
                  el('span', { class: 'alt-card-cat', text: cand.category ? cand.category.name : (cand.type === 'website' ? '网站' : '软件') }),
                ]),
              ]),
              el('dl', { class: 'alt-diff-list' }, [
                el('dt', { text: '适用场景' }), el('dd', { text: cand.comparison.fitFor }),
                el('dt', { text: '平台支持' }), el('dd', { text: cand.comparison.platformDiff }),
                el('dt', { text: '费用对比' }), el('dd', { text: cand.comparison.pricingDiff }),
                el('dt', { text: '主要差异' }), el('dd', { text: cand.comparison.keyDiff }),
              ]),
              el('div', { class: 'alt-card-actions' }, [
                el('a', { class: 'btn-solid sm', href: '/resources/' + cand.id, text: '查看详情' }),
                officialNode,
              ]),
            ])
          );
        }
        body.append(grid);
        const askAi = el('button', { type: 'button', class: 'btn-line sm alt-ask-ai', text: '让拾用 AI 深入对比这几款' });
        askAi.addEventListener('click', () => {
          const names = data.items.map((x) => x.name).join('、');
          const qText = `请对比 ${resource.name} 与 ${names}，说明各自适用场景、平台、费用和主要差异。`;
          try { sessionStorage.setItem('sy-lab-question', JSON.stringify({ question: qText, id: resource.id })); } catch {}
          location.assign('/ai?resource=' + resource.id);
        });
        body.append(askAi);
      } catch {
        if (mySeq === altSeq && body) {
          body.textContent = '';
          body.append(el('p', { class: 'alt-note', text: '替代方案暂时无法读取，请稍后重试。' }));
        }
      }
    }

    altBtn.addEventListener('click', () => {
      const opening = altPanel.hidden;
      altPanel.hidden = !opening;
      altBtn.setAttribute('aria-expanded', String(opening));
      if (opening && !altLoaded) {
        altLoaded = true;
        const osSel = el('select', { class: 'alt-select', 'aria-label': '按平台筛选替代品' }, [
          el('option', { value: '', text: '不限平台' }),
          el('option', { value: 'windows', text: 'Windows' }),
          el('option', { value: 'macos', text: 'macOS' }),
          el('option', { value: 'linux', text: 'Linux' }),
          el('option', { value: 'android', text: 'Android' }),
          el('option', { value: 'ios', text: 'iOS' }),
        ]);
        const freeChk = el('input', { type: 'checkbox', id: 'alt-free-only' });
        const reload = () => loadAlternatives(osSel.value, freeChk.checked);
        osSel.addEventListener('change', reload);
        freeChk.addEventListener('change', reload);
        altPanel.append(
          el('div', { class: 'alt-head' }, [
            el('strong', { text: `与 ${resource.name} 可替代的站内已核验工具` }),
            el('div', { class: 'alt-filters' }, [
              osSel,
              el('label', { class: 'alt-free-label', for: 'alt-free-only' }, [freeChk, el('span', { text: '仅看免费' })]),
            ]),
          ]),
          el('div', { class: 'alt-results', 'aria-live': 'polite' })
        );
        reload();
      }
    });

    headerCard.appendChild(aiRow);
    headerCard.appendChild(altPanel);
    if (resource.tags && resource.tags.length) {
      const tags = el('div', { class: 'tags' }, resource.tags.map((tag) => el('span', { class: 'tag-pill', text: tag })));
      headerCard.appendChild(tags);
    }
    if (window.SY.applyBrandTint) window.SY.applyBrandTint(headerCard, icon);
    main.appendChild(headerCard);

    const facts = el('section', { class: 'detail-facts', id: 'sec-facts', 'aria-label': '适用人群、推荐理由与费用核验' });
    if (resource.audience && resource.audience.length) {
      facts.appendChild(el('h2', { text: '适合谁' }));
      facts.appendChild(
        el('div', { class: 'fact-chips' }, resource.audience.map((who) => el('span', { class: 'fact-chip', text: who })))
      );
    }
    if (resource.recommendation) {
      facts.appendChild(el('h2', { text: '推荐理由' }));
      facts.appendChild(el('p', { class: 'fact-editorial', text: resource.recommendation }));
      facts.appendChild(el('p', { class: 'fact-note', text: '以上为本站编辑判断，事实与费用以下方核验信息为准。' }));
    }
    const pricing = resource.pricing || { type: 'unknown', note: '' };
    const pricingLabels = { free: '免费', freemium: '基础免费（含付费项）', paid: '付费', unknown: '费用待核验' };
    const stateLabels = { verified: '已核验', partial: '部分核验', pending: '待核验' };
    const state = resource.verificationState || 'pending';
    facts.appendChild(el('h2', { text: '费用与核验' }));
    facts.appendChild(
      el('p', { class: 'fact-line' }, [
        el('strong', { text: pricingLabels[pricing.type] || pricingLabels.unknown }),
        pricing.note ? el('span', { text: ` · ${pricing.note}` }) : null,
      ])
    );
    if (resource.limitations) {
      facts.appendChild(
        el('p', { class: 'fact-line' }, [el('strong', { text: '主要限制：' }), el('span', { text: resource.limitations })])
      );
    }
    facts.appendChild(
      el('p', { class: `fact-verify is-${state}` }, [
        el('strong', { text: stateLabels[state] || stateLabels.pending }),
        resource.verifiedAt ? el('span', { text: ` · ${resource.verifiedAt} 核对` }) : null,
      ])
    );
    if (resource.sources && resource.sources.length) {
      const sourceLine = el('p', { class: 'fact-sources' }, [el('span', { text: '第一方来源：' })]);
      resource.sources.forEach((source, index) => {
        sourceLine.appendChild(
          el('a', { href: source.url, target: '_blank', rel: 'noopener noreferrer', text: source.label || `来源 ${index + 1}` })
        );
      });
      facts.appendChild(sourceLine);
    }
    if (resource.catalog) {
      const f=resource.catalog;
      const names=[f.sub,f.open&&'开源',f.guest&&'免注册',f.zh&&'支持中文'].filter(Boolean);
      facts.appendChild(el('div',{class:'catalog-facts'},names.map(text=>el('span',{text}))));
    }
    if (facts.childElementCount) main.appendChild(facts);

    const bodyText = resource.description && resource.description.trim() ? resource.description.trim() : '';
    const bodyEl = el('section', { class: 'detail-body', id: 'sec-body', 'aria-label': '详细介绍' }, [
      el('h2', { class: 'detail-subhead', text: '详细介绍' }),
      el('p', { class: 'detail-body-text', text: bodyText || '详细介绍正在补充，可先查看用途与来源' }),
    ]);
    main.appendChild(bodyEl);
    const factsExtra=resource.catalog;
    if (factsExtra?.image) {
      const label = resource.name + ' 使用截图';
      const imagePath='/assets/previews/'+factsExtra.image+'.webp';
      const preview=el('a',{class:'catalog-shot',href:imagePath,target:'_blank',rel:'noopener noreferrer','aria-label':label+'，新标签页查看大图'},[
        el('img',{src:imagePath,alt:label,loading:'lazy',decoding:'async'}),
        el('span',{text:'查看大图 ↗'})
      ]);
      main.appendChild(el('section',{id:'sec-screen',class:'catalog-preview'},[
        el('h2',{class:'detail-subhead',text:'使用截图'}),preview,
        el('a',{href:factsExtra.source,target:'_blank',rel:'noopener noreferrer',text:factsExtra.caption+' ↗'})
      ]));
    }


    const grid = el('div', { class: 'detail-grid' }, [main, sideCard(resource)]);
    root.appendChild(grid);

    // R11: Section navigation only when content is substantial, never empty tabs.
    const tocItems = [];
    if (facts.childElementCount) tocItems.push({ href: '#sec-facts', label: '费用与核验' });
    if (factsExtra?.image) tocItems.push({href:'#sec-screen',label:'使用截图'});
    if (bodyText.length >= 60) tocItems.push({ href: '#sec-body', label: '详细介绍' });
    if (comments && !comments.hidden) tocItems.push({ href: '#comments', label: '用户留言' });
    let tocNav = null;
    const isLongPage = bodyText.length >= 220 || main.scrollHeight > 780;
    if (isLongPage && tocItems.length >= 2) {
      tocNav = el(
        'nav',
        { class: 'detail-toc', 'aria-label': '页面分区导航' },
        tocItems.map((it) => el('a', { href: it.href, text: it.label }))
      );
      headerCard.after(tocNav);
    }

    // Tab-local, capped history. No tokens, outbound URLs or user profiles.
    try {
      const seen=JSON.parse(sessionStorage.getItem('sy:recent')||'[]');
      sessionStorage.setItem('sy:recent',JSON.stringify([{id:resource.id,name:resource.name},...seen.filter(x=>x.id!==resource.id)].slice(0,12)));
    } catch {}
    {
      api('/api/resources/'+resource.id+'/similar').then(({items:matches})=>{
        if (!matches.length || !grid.isConnected) return;
        const related=el('section',{class:'related-tools',id:'sec-related'},[el('h2',{text:'同类工具'}),el('div',{class:'grid-res'},matches.map(item=>el('div',{class:'catalog-match'},[el('small',{text:'同样适合 · '+item.reason}),window.SY.resourceCard(item)])))]);
        grid.after(related);
        if (window.SYEffect) window.SYEffect.refresh(related);
        if (tocNav && tocNav.isConnected && !tocNav.querySelector('a[href="#sec-related"]')) {
          tocNav.appendChild(el('a', { href: '#sec-related', text: '同类工具' }));
        }
      }).catch(()=>{});
    }
    const site = await window.SY.settings();
    document.body.setAttribute('data-title-locked', '');
    const siteName = (site && site.siteName) || '拾用';
    document.title = `${resource.name} · ${siteName}`;
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', resource.summary || `${resource.name} · ${siteName}`);
  }

  async function init() {
    const ticket = ++requestSequence;
    const id = resourceId();
    if (!id) {
      fail({ kind: 'notfound' });
      return;
    }
    root.setAttribute('aria-busy', 'true');
    try {
      const data = await api(`/api/resources/${encodeURIComponent(id)}`);
      if (ticket !== requestSequence) return;
      root.removeAttribute('aria-busy');
      render(data.resource);
    } catch (error) {
      if (ticket !== requestSequence) return;
      if (error && error.name === 'AbortError') return;
      const status = error && typeof error.status === 'number' ? error.status : 0;
      if (status === 404) fail({ kind: 'notfound' });
      else if (status === 0 || status >= 500) fail({ kind: status ? 'server' : 'network' });
      else fail({ kind: 'server' });
    }
  }

  if (resource404) fail({ kind: 'notfound' });
  else init();
})();
;
/* comments.js */
'use strict';

/**
 * 资源详情页的留言区（C1/C2 + V5）。
 *
 * - 只渲染已通过审核的留言；字段由服务端白名单决定，这里一律用 textContent。
 * - 留言身份完全由服务端会话决定：游客只能看到提示，创建身份后表单才可用。
 * - 提交前先取一次性凭证（与资源绑定），成功后只显示「已提交待审核」。
 * - 不做链接自动识别、不插入 HTML：留言永远是纯文本。
 */
(function () {
  const SY = (window.SY = window.SY || {});
  const { el, formatDate } = SY;
  if (!el) return;

  const section = document.getElementById('comments');
  if (!section) return;

  const list = document.getElementById('comment-list');
  const empty = document.getElementById('comments-empty');
  const countText = document.getElementById('comments-count');
  const pager = document.getElementById('comments-pager');
  const pageText = document.getElementById('comments-page');
  const prev = document.getElementById('comments-prev');
  const next = document.getElementById('comments-next');
  const form = document.getElementById('comment-form');
  const bodyInput = document.getElementById('comment-body');
  const errorText = document.getElementById('comment-error');
  const receipt = document.getElementById('comment-receipt');
  const submit = document.getElementById('comment-submit');
  const identityText = document.getElementById('comment-identity-text');
  const enterBtn = document.getElementById('comment-enter');

  const match = /^\/resources\/(\d+)/.exec(window.location.pathname);
  if (!match) return;
  const resourceId = Number(match[1]);

  let page = 1;
  let totalPages = 1;
  let token = '';

  function codeLength(text) {
    return Array.from(text).length;
  }

  function showError(message) {
    errorText.textContent = message;
    errorText.hidden = !message;
  }

  // 有身份的头像可点开小资料卡；历史访客没有公开 ID，保持纯展示
  function visitorAvatar(comment) {
    const visitor = comment.visitor;
    const inner = visitor && visitor.avatarUrl
      ? el('img', { class: 'comment-avatar', src: visitor.avatarUrl, alt: '', loading: 'lazy' })
      : el('span', { class: 'comment-avatar is-fallback', text: comment.historical ? '史' : '游', 'aria-hidden': 'true' });
    if (!visitor || !visitor.publicId) return inner;
    return el(
      'button',
      {
        type: 'button',
        class: 'comment-avatar-btn',
        'data-public-id': visitor.publicId,
        'aria-label': `查看 ${comment.nickname || '访客'} 的资料`,
        'aria-haspopup': 'dialog',
      },
      [inner]
    );
  }

  function renderItem(item) {
    const name = item.nickname || '访客';
    const nick = el('span', { class: 'comment-nick', text: name });
    const badge = item.historical ? el('span', { class: 'comment-tag', text: '历史访客' }) : null;
    const meta = el('div', { class: 'comment-meta' }, [
      nick,
      badge,
      el('time', { class: 'small muted', datetime: item.createdAt, text: formatDate(item.createdAt) }),
    ]);
    const body = el('p', { class: 'comment-body', text: item.body });
    const reply = item.reply
      ? el('div', { class: 'comment-reply' }, [
          el('span', { class: 'comment-reply-tag', text: '拾用回复' }),
          el('p', { class: 'comment-body', text: item.reply.body }),
        ])
      : null;
    const bio = item.visitor && item.visitor.bio ? el('p', { class: 'comment-bio', text: item.visitor.bio }) : null;
    return el('li', { class: 'comment-item' }, [
      el('div', { class: 'comment-line' }, [visitorAvatar(item), el('div', { class: 'comment-main' }, [meta, bio, body, reply])]),
    ]);
  }

  let commentLoadSequence = 0;
  async function loadComments() {
    const sequence = ++commentLoadSequence;
    const response = await fetch(`/api/resources/${resourceId}/comments?page=${page}`, {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error('留言暂时无法读取');
    const data = await response.json();
    if (sequence !== commentLoadSequence) return;
    const profile = data.visitor || data;
    totalPages = data.totalPages || 1;
    list.textContent = '';
    for (const item of data.items) list.append(renderItem(item));
    empty.hidden = data.total > 0;
    countText.textContent = data.total ? `共 ${data.total} 条留言` : '';
    pager.hidden = totalPages <= 1;
    pageText.textContent = `第 ${data.page} / ${totalPages} 页`;
    prev.disabled = data.page <= 1;
    next.disabled = data.page >= totalPages;
  }

  list.addEventListener("click", (event) => {
    const trigger = event.target.closest && event.target.closest(".comment-avatar-btn");
    if (!trigger) return;
    openProfileCard(trigger).catch(() => {});
  });

  // ---------------------------------------------------------------------
  // 留言者小资料卡：只展示公开信息（昵称/简介/头像/加入时间）
  // ---------------------------------------------------------------------
  let profileCard = null;
  let profileAnchor = null;

  function closeProfileCard() {
    if (!profileCard) return;
    profileCard.remove();
    profileCard = null;
    if (profileAnchor && profileAnchor.isConnected) profileAnchor.focus();
    profileAnchor = null;
  }

  async function openProfileCard(button) {
    const viewer = SY.visitor && SY.visitor.current();
    if (!viewer) {
      if (SY.visitor) SY.visitor.requireIdentity('创建或恢复身份后，就可以查看其他拾友的资料。');
      return;
    }
    const publicId = button.getAttribute("data-public-id");
    if (!publicId) return;
    closeProfileCard();
    profileAnchor = button;
    const response = await fetch(`/api/visitors/${encodeURIComponent(publicId)}/card`, {
      headers: { accept: "application/json" },
      cache: 'no-store',
    });
    if (response.status === 401) {
      await SY.visitor.refresh();
      SY.visitor.requireIdentity('请先恢复身份，再查看拾友资料。');
      return;
    }
    if (!response.ok) return;
    const data = await response.json();
    if (!SY.visitor.current() || SY.visitor.current().publicId !== viewer.publicId) return;
    const profile = data.visitor || data;
    const card = el("div", {
      class: "profile-card",
      role: "dialog",
      "aria-label": `${profile.nickname || "访客"} 的资料`,
      tabindex: "-1",
    });
    const head = el("div", { class: "profile-head" }, [
      profile.avatarUrl
        ? el("img", { class: "profile-avatar", src: profile.avatarUrl, alt: "", loading: "lazy" })
        : el("span", { class: "profile-avatar is-fallback", text: (profile.nickname || "访").slice(0, 1), "aria-hidden": "true" }),
      el("div", { class: "profile-meta" }, [
        el("strong", { class: "profile-nick", text: profile.nickname || "访客" }),
        el("span", {
          class: "small muted",
          text: profile.createdAt ? `${formatDate(profile.createdAt)} 加入` : "拾用访客",
        }),
      ]),
    ]);
    const bio = el("p", { class: "profile-bio", text: profile.bio || "这个人很安静，还没有写简介。" });
    const close = el("button", {
      type: "button",
      class: "profile-close",
      "aria-label": "关闭资料卡",
      text: "×",
      onclick: () => closeProfileCard(),
    });
    card.append(head, bio, close);
    const rect = button.getBoundingClientRect();
    card.style.left = `${Math.max(12, Math.min(window.innerWidth - 300, rect.left))}px`;
    card.style.top = `${Math.min(window.innerHeight - 40, rect.bottom + 8)}px`;
    document.body.append(card);
    profileCard = card;
    card.focus();
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && profileCard) {
      event.preventDefault();
      closeProfileCard();
    }
  });
  document.addEventListener("click", (event) => {
    if (!profileCard) return;
    if (profileCard.contains(event.target)) return;
    const trigger = event.target.closest && event.target.closest(".comment-avatar-btn");
    if (trigger) return;
    closeProfileCard();
  });

  async function ensureToken(force) {
    if (token && !force) return token;
    const response = await fetch(`/api/resources/${resourceId}/comments/token`, {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error('无法准备留言表单，请刷新页面重试');
    const data = await response.json();
    token = data.token;
    return token;
  }

  /* 身份状态变化时同步表单：游客只能看，创建身份后才能提交。 */
  function syncIdentity(visitor) {
    if (!visitor) {
      identityText.textContent = '登录后即可发表留言';
      enterBtn.textContent = '登录拾用';
      enterBtn.hidden = false;
      bodyInput.disabled = true;
      submit.disabled = true;
      submit.setAttribute('aria-disabled', 'true');
      receipt.hidden = true;
      return;
    }
    identityText.textContent = `以「${visitor.nickname}」的身份留言`;
    enterBtn.hidden = true;
    bodyInput.disabled = false;
    submit.disabled = false;
    submit.removeAttribute('aria-disabled');
  }

  enterBtn.addEventListener('click', () => {
    if (SY.visitor && SY.visitor.openAuth) SY.visitor.openAuth('登录后即可发表留言');
    else if (SY.visitor && SY.visitor.openCreate) SY.visitor.openCreate();
  });

  if (SY.visitor) {
    SY.visitor.onChange((visitor) => {
      closeProfileCard();
      list.querySelectorAll('.comment-bio').forEach((node) => node.remove());
      syncIdentity(visitor);
      loadComments().catch((error) => showError(error.message));
    });
    syncIdentity(SY.visitor.current());
  }

  prev.addEventListener('click', () => {
    if (page > 1) {
      page -= 1;
      loadComments().catch((error) => showError(error.message));
    }
  });
  next.addEventListener('click', () => {
    if (page < totalPages) {
      page += 1;
      loadComments().catch((error) => showError(error.message));
    }
  });

  /* maxlength 按 UTF-16 计数（一个 emoji 算 2），所以这里按码点自己计数与提示。 */
  const bodyCount = document.getElementById('comment-body-count');
  const refreshCounts = () => {
    if (bodyCount) bodyCount.textContent = `${codeLength(bodyInput.value.trim())} / 500 字（按字符计，emoji 算一个字）`;
  };
  bodyInput.addEventListener('input', refreshCounts);
  refreshCounts();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    showError('');
    receipt.hidden = true;
    const visitor = SY.visitor && SY.visitor.current();
    if (!visitor) {
      if (SY.visitor && SY.visitor.requireIdentity) SY.visitor.requireIdentity();
      else showError('创建昵称身份后即可留言');
      return;
    }
    const body = bodyInput.value.trim();
    if (!codeLength(body) || codeLength(body) > 500) return showError('留言内容需要 1–500 个字');

    submit.disabled = true;
    try {
      const fresh = await ensureToken();
      const response = await fetch(`/api/resources/${resourceId}/comments`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'x-comment-token': fresh,
        },
        body: JSON.stringify({ body }),
      });
      const text = await response.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      if (response.ok) {
        /* 成功后立刻换一张凭证：每张凭证只用于一次提交。 */
        token = '';
        bodyInput.value = '';
        refreshCounts();
        receipt.textContent = (data && data.receipt) || '留言已提交，审核通过后会显示在下方。';
        receipt.hidden = false;
        return;
      }
      const message = (data && data.error && data.error.message) || `提交失败（${response.status}）`;
      const code = data && data.error && data.error.code;
      if (response.status === 401 || code === 'AUTH_REQUIRED') {
        SY.visitor && SY.visitor.refresh && SY.visitor.refresh();
        if (SY.visitor && SY.visitor.requireIdentity) SY.visitor.requireIdentity('这个身份已失效，请重新创建或恢复后再留言。');
        else showError('会话已失效，请刷新页面后重试');
      } else if (response.status === 403 && code === 'VISITOR_BANNED') {
        showError('这个身份已被限制留言');
      } else if (response.status === 429) {
        const retry = response.headers.get('retry-after');
        showError(retry ? `${message}（约 ${retry} 秒后可以再试）` : message);
      } else if (response.status === 400 && code === 'COMMENT_TOKEN_INVALID') {
        token = '';
        showError('页面停留太久，凭证已过期，请再点一次提交。');
      } else {
        showError(message);
      }
    } catch (error) {
      showError(error && error.message ? error.message : '提交失败，请稍后再试');
    } finally {
      /* 被禁用时保持禁用：游客不该看到可点的提交按钮。 */
      if (SY.visitor && SY.visitor.current()) submit.disabled = false;
    }
  });

  section.hidden = Boolean(SY.detailUnavailable);
  ensureToken().catch(() => {});
  loadComments().catch((error) => showError(error.message));
})();
;
/* share-ui.js */
/* From Uiverse.io by Mohammad-Rahme-576 - https://uiverse.io/Mohammad-Rahme-576/hard-starfish-64 */
/* MIT License, Copyright (c) Mohammad-Rahme-576 */
/* Share button design: "hard-starfish-64" by Mohammad-Rahme-576 — Uiverse.io — https://uiverse.io/Mohammad-Rahme-576/hard-starfish-64 */
/* Reused under Uiverse's terms; adapted for SHIYONG site/resource sharing. */
(function () {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var SY = window.SY || {};
  var el = SY.el;
  var uid = 0;
  var reduceMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  function make(tag, attrs, children) {
    if (typeof el === 'function') return el(tag, attrs, children);
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value === undefined || value === null || value === false) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'dataset') {
          Object.keys(value).forEach(function (dataKey) {
            node.dataset[dataKey] = value[dataKey];
          });
        } else if (value === true) node.setAttribute(key, '');
        else node.setAttribute(key, value);
      });
    }
    if (children) {
      [].concat(children).forEach(function (child) {
        if (child === null || child === undefined || child === false) return;
        node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
      });
    }
    return node;
  }

  function svg(paths, opts) {
    var config = opts || {};
    var node = document.createElementNS(NS, 'svg');
    node.setAttribute('viewBox', '0 0 24 24');
    node.setAttribute('width', String(config.size || 22));
    node.setAttribute('height', String(config.size || 22));
    node.setAttribute('aria-hidden', 'true');
    node.setAttribute('focusable', 'false');
    if (config.stroke) {
      node.setAttribute('fill', 'none');
      node.setAttribute('stroke', 'currentColor');
      node.setAttribute('stroke-width', config.strokeWidth || '2');
      node.setAttribute('stroke-linecap', 'round');
      node.setAttribute('stroke-linejoin', 'round');
      paths.forEach(function (d) {
        var path = document.createElementNS(NS, 'path');
        path.setAttribute('d', d);
        node.appendChild(path);
      });
    } else {
      node.setAttribute('fill', 'currentColor');
      paths.forEach(function (d) {
        var path = document.createElementNS(NS, 'path');
        path.setAttribute('d', d);
        node.appendChild(path);
      });
    }
    return node;
  }

  function shareGlyph() {
    return svg(['M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92s2.92-1.31 2.92-2.92c0-1.61-1.31-2.92-2.92-2.92zM18 4c.55 0 1 .45 1 1s-.45 1-1 1-1-.45-1-1 .45-1 1-1zM6 13c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1zm12 7.02c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1z'], { size: 24 });
  }

  function copyGlyph() {
    return svg(['M9 9h10v12H9z', 'M5 15V3h10'], { size: 17, stroke: true });
  }

  var SOCIAL = [
    {
      id: 'x',
      label: '分享到 X',
      href: function (url, title) {
        return 'https://twitter.com/intent/tweet?url=' + encodeURIComponent(url) + '&text=' + encodeURIComponent(title);
      },
      path: 'M18.9 2H22l-6.8 7.9L23 22h-6.3l-4.9-6.5L6.3 22H3.1l7.3-8.4L2.3 2h6.4l4.4 5.9L18.9 2Zm-1.1 18h1.7L7.9 3.7H6L17.8 20Z',
    },
    {
      id: 'facebook',
      label: '分享到 Facebook',
      href: function (url) {
        return 'https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(url);
      },
      path: 'M13.5 22v-8h2.7l.4-3.1h-3.1V8.9c0-.9.3-1.5 1.6-1.5h1.7V4.6c-.3 0-1.3-.1-2.5-.1-2.5 0-4.2 1.5-4.2 4.3v2.1H7.3V14H10v8h3.5Z',
    },
    {
      id: 'linkedin',
      label: '分享到 LinkedIn',
      href: function (url) {
        return 'https://www.linkedin.com/sharing/share-offsite/?url=' + encodeURIComponent(url);
      },
      path: 'M4.98 3.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5ZM3 9h4v12H3V9Zm6.5 0H13v1.7h.05c.5-.95 1.7-1.95 3.5-1.95 3.2 0 3.8 2.1 3.8 4.9V21h-4v-6.4c0-1.5-.03-3.4-2.1-3.4-2.1 0-2.4 1.6-2.4 3.3V21h-4V9Z',
    },
  ];

  function sensitivePage() {
    var path = window.location.pathname || '';
    var body = document.body;
    if (path.indexOf('/admin') === 0) return true;
    if (body && (body.getAttribute('data-page') === 'admin' || body.hasAttribute('data-admin'))) return true;
    return false;
  }

  function shareUrl(kind) {
    var path = kind === 'resource' ? window.location.pathname : '/';
    if (kind === 'resource' && !/^\/resources\/[1-9]\d*\/?$/.test(path)) return null;
    var canonical = document.querySelector('link[rel="canonical"]');
    if (canonical) {
      try {
        var parsed = new URL(canonical.href, window.location.href);
        if (parsed.origin === window.location.origin && parsed.pathname === path) {
          return parsed.origin + parsed.pathname;
        }
      } catch (error) { /* fall back to the current public route */ }
    }
    return window.location.origin + path;
  }

  function shareTitle(node, kind) {
    var explicit = node.getAttribute('data-sy-title');
    if (explicit) return explicit;
    var title = (document.title || '').replace(/\s*[·|｜-]\s*拾用\s*$/, '').trim();
    if (title) return title;
    return kind === 'resource' ? '资源分享' : '拾用 · 好用的资源，清楚地呈现';
  }

  function clipboardWrite(text) {
    var clipboard = navigator.clipboard;
    if (!clipboard || typeof clipboard.writeText !== 'function') return Promise.resolve(false);
    return new Promise(function (resolve) {
      var settled = false;
      var timer = window.setTimeout(function () {
        if (settled) return;
        settled = true;
        resolve(false);
      }, 800);
      function done(ok) {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(ok);
      }
      try {
        Promise.resolve(clipboard.writeText(text)).then(function () { done(true); }, function () { done(false); });
      } catch (error) { done(false); }
    });
  }

  function copyWithFallback(text) {
    return clipboardWrite(text).then(function (ok) {
      return ok ? true : legacyCopy(text);
    });
  }

  function legacyCopy(text) {
    var area = document.createElement('textarea');
    var previous = document.activeElement;
    area.value = text;
    area.setAttribute('readonly', '');
    area.setAttribute('aria-hidden', 'true');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.left = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, area.value.length);
    var ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (error) {
      ok = false;
    }
    area.remove();
    if (previous && typeof previous.focus === 'function') {
      try {
        previous.focus({ preventScroll: true });
      } catch (error) {
        /* ignore */
      }
    }
    return ok;
  }

  function ripple(button, event) {
    if (reduceMotion && reduceMotion.matches) return;
    var rect = button.getBoundingClientRect();
    var size = Math.max(rect.width, rect.height) * 2;
    var x = (event && typeof event.clientX === 'number' ? event.clientX : rect.left + rect.width / 2) - rect.left;
    var y = (event && typeof event.clientY === 'number' ? event.clientY : rect.top + rect.height / 2) - rect.top;
    var span = document.createElement('span');
    span.className = 'sy-share-ripple';
    span.setAttribute('aria-hidden', 'true');
    span.style.width = size + 'px';
    span.style.height = size + 'px';
    span.style.left = x - size / 2 + 'px';
    span.style.top = y - size / 2 + 'px';
    button.appendChild(span);
    span.addEventListener('animationend', function () {
      span.remove();
    });
    setTimeout(function () {
      span.remove();
    }, 700);
  }

  function mount(node) {
    if (!node || node.getAttribute('data-sy-ready') === '1') return;
    var kind = node.getAttribute('data-sy-share') === 'resource' ? 'resource' : 'site';
    var title = shareTitle(node, kind);
    var url = shareUrl(kind);
    if (!url) return;
    node.setAttribute('data-sy-ready', '1');
    var label = kind === 'resource' ? '分享资源' : '分享网站';
    var panelId = 'sy-share-panel-' + (++uid);

    var wrap = make('div', { class: 'sy-share' });
    var button = make('button', {
      type: 'button',
      class: 'sy-share-btn',
      'aria-expanded': 'false',
      'aria-controls': panelId,
      'aria-haspopup': 'dialog',
    }, [
      make('span', { class: 'sy-share-btn-label', text: label }),
      make('span', { class: 'sy-share-btn-icon' }, [shareGlyph()]),
    ]);

    var status = make('p', { class: 'sy-share-status', role: 'status', 'aria-live': 'polite' });
    var copyLabel = make('span', { text: '复制链接' });
    var copyButton = make('button', { type: 'button', class: 'sy-share-copy' }, [copyGlyph(), copyLabel]);
    var urlInput = make('input', {
      type: 'text',
      class: 'sy-share-url',
      readonly: true,
      value: url,
      'aria-label': '分享链接',
      spellcheck: 'false',
    });
    var socialRow = make('div', { class: 'sy-share-socials' });
    SOCIAL.forEach(function (item) {
      var link = make('a', {
        class: 'sy-share-social',
        href: item.href(url, title),
        target: '_blank',
        rel: 'noopener noreferrer',
        'aria-label': item.label,
        title: item.label,
        dataset: { network: item.id },
      }, [svg([item.path], { size: 24 })]);
      socialRow.appendChild(link);
    });

    var panel = make('div', {
      class: 'sy-share-panel',
      id: panelId,
      role: 'dialog',
      'aria-label': label,
      hidden: true,
      'aria-hidden': 'true',
    }, [
      make('p', { class: 'sy-share-head', text: '分享到' }),
      socialRow,
      copyButton,
      urlInput,
      status,
    ]);

    if (typeof navigator.share === 'function') {
      var nativeButton = make('button', {
        type: 'button',
        class: 'sy-share-social sy-share-native',
        'aria-label': '系统分享',
        title: '系统分享',
      }, [shareGlyph()]);
      nativeButton.addEventListener('click', function () {
        status.textContent = '';
        delete status.dataset.state;
        try {
          var result = navigator.share({ title: title, url: url });
          if (result && typeof result.then === 'function') {
            result.then(function () { status.dataset.state = 'success'; status.textContent = '分享已交给系统'; }).catch(function (error) {
              if (error && error.name === 'AbortError') return;
              status.dataset.state = 'error';
              status.textContent = '系统分享未完成，可复制链接';
            });
          }
        } catch (error) {
          if (!error || error.name !== 'AbortError') { status.dataset.state = 'error'; status.textContent = '系统分享未完成，可复制链接'; }
        }
      });
      socialRow.appendChild(nativeButton);
    }

    wrap.appendChild(button);
    node.appendChild(wrap);
    // A fixed portal keeps the original floating panel visible outside clipped hero/side cards.
    document.body.appendChild(panel);

    var open = false;
    var hoverOpened = false;
    var hoverTimer = 0;
    var closeTimer = 0;
    var hideTimer = 0;
    var statusTimer = 0;

    function positionPanel() {
      var margin = 12;
      var wrapRect = button.getBoundingClientRect();
      if (!wrap.isConnected || wrapRect.bottom < 0 || wrapRect.top > window.innerHeight) {
        setOpen(false);
        return;
      }
      var panelWidth = panel.offsetWidth;
      var panelHeight = panel.offsetHeight;
      var left = Math.max(margin, Math.min(wrapRect.left + wrapRect.width / 2 - panelWidth / 2, window.innerWidth - panelWidth - margin));
      var below = window.innerHeight - wrapRect.bottom - 8;
      var above = wrapRect.top - 8;
      var flip = below < panelHeight && above > below;
      var top = flip ? wrapRect.top - panelHeight - 8 : wrapRect.bottom + 8;
      top = Math.max(margin, Math.min(top, window.innerHeight - panelHeight - margin));
      panel.classList.toggle('sy-share--above', flip);
      panel.style.left = left + 'px';
      panel.style.top = top + 'px';
      panel.style.setProperty('--sy-share-arrow-x', Math.max(16, Math.min(panelWidth - 16, wrapRect.left + wrapRect.width / 2 - left)) + 'px');
    }

    function setOpen(next, opts) {
      window.clearTimeout(hoverTimer);
      if (next === open) return;
      open = next;
      button.setAttribute('aria-expanded', String(open));
      var options = opts || {};
      if (open) {
        window.clearTimeout(closeTimer);
        window.clearTimeout(hideTimer);
        panel.hidden = false;
        panel.inert = false;
        panel.removeAttribute('aria-hidden');
        void panel.offsetWidth;
        panel.classList.add('sy-share--open');
        positionPanel();
        if (options.focusPanel) {
          var first = panel.querySelector('a, button, input');
          if (first) first.focus({ preventScroll: true });
        }
      } else {
        if (options.restoreFocus && panel.contains(document.activeElement)) {
          try {
            button.focus({ preventScroll: true });
          } catch (error) {
            /* ignore */
          }
        }
        panel.classList.remove('sy-share--open');
        panel.setAttribute('aria-hidden', 'true');
        panel.inert = true;
        window.clearTimeout(hideTimer);
        hideTimer = window.setTimeout(function () {
          if (!open) panel.hidden = true;
        }, 220);
        hoverOpened = false;
      }
    }

    button.addEventListener('click', function (event) {
      ripple(button, event);
      if (open) {
        if (hoverOpened) {
          hoverOpened = false;
          return;
        }
        setOpen(false);
      } else {
        hoverOpened = false;
        setOpen(true, { focusPanel: event.detail === 0 });
      }
    });

    function enter() {
      if (window.matchMedia('(hover: none)').matches) return;
      window.clearTimeout(closeTimer);
      if (open) return;
      window.clearTimeout(hoverTimer);
      hoverTimer = window.setTimeout(function () {
        if (!open) {
          hoverOpened = true;
          setOpen(true);
        }
      }, 140);
    }

    function leave() {
      window.clearTimeout(hoverTimer);
      if (!open || !hoverOpened) return;
      window.clearTimeout(closeTimer);
      closeTimer = window.setTimeout(function () {
        if (open && hoverOpened && !wrap.contains(document.activeElement) && !panel.contains(document.activeElement)) setOpen(false);
      }, 260);
    }
    wrap.addEventListener('mouseenter', enter);
    wrap.addEventListener('mouseleave', leave);
    panel.addEventListener('mouseenter', enter);
    panel.addEventListener('mouseleave', leave);
    button.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setOpen(true, { focusPanel: true });
        panel.querySelector('a,button,input').focus({ preventScroll: true });
      }
    });
    function focusOut() {
      window.setTimeout(function () {
        if (open && !wrap.contains(document.activeElement) && !panel.contains(document.activeElement)) setOpen(false);
      }, 0);
    }
    wrap.addEventListener('focusout', focusOut);
    panel.addEventListener('focusout', focusOut);

    document.addEventListener('pointerdown', function (event) {
      if (open && !wrap.contains(event.target) && !panel.contains(event.target)) setOpen(false);
    }, true);

    document.addEventListener('keydown', function (event) {
      if ((event.key === 'Escape' || event.key === 'Esc') && open) {
        event.preventDefault();
        setOpen(false, { restoreFocus: true });
      }
    });

    window.addEventListener('resize', function () {
      if (open) positionPanel();
    });
    window.addEventListener('scroll', function () {
      if (open) positionPanel();
    }, { passive: true });
    new MutationObserver(function () {
      if (open && document.querySelector('dialog[open]')) setOpen(false);
      if (!node.isConnected) panel.remove();
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });

    urlInput.addEventListener('focus', function () {
      urlInput.select();
    });

    function resetCopyState() {
      status.textContent = '';
      delete status.dataset.state;
      copyLabel.textContent = '复制链接';
    }

    copyButton.addEventListener('click', function () {
      if (copyButton.disabled) return;
      copyButton.disabled = true;
      window.clearTimeout(statusTimer);
      status.textContent = '';
      copyLabel.textContent = '复制中…';
      copyWithFallback(url).then(function (ok) {
        copyButton.disabled = false;
        if (ok) {
          status.dataset.state = 'success';
          status.textContent = '已复制';
          copyLabel.textContent = '已复制';
          statusTimer = window.setTimeout(resetCopyState, 2000);
        } else {
          status.dataset.state = 'error';
          copyLabel.textContent = '复制链接';
          urlInput.focus();
          urlInput.select();
          status.textContent = '自动复制失败，请手动复制下面的链接';
        }
      });
    });
  }

  function scan() {
    var nodes = document.querySelectorAll('[data-sy-share]');
    for (var i = 0; i < nodes.length; i += 1) mount(nodes[i]);
  }

  function boot() {
    if (sensitivePage()) return;
    var queued = false;
    function schedule() {
      if (queued) return;
      queued = true;
      window.requestAnimationFrame(function () {
        queued = false;
        scan();
      });
    }
    scan();
    if (typeof MutationObserver === 'function' && document.body) {
      new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    }
    window.addEventListener('load', scan);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
