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
/* ai.js */
(function () {
  'use strict';

  const DEFAULT_PRESETS = [
    '电脑和手机之间怎么传文件？',
    '有哪些画流程图的工具？',
    'Ollama 和 Chatbox 有什么区别？',
    '新电脑适合安装哪些工具？',
  ];
  const RESOURCE_PRESETS = [
    '适合什么人使用？',
    '怎么开始使用？',
    '有哪些收费或平台限制？',
    '有类似工具吗？',
  ];
  const PRICING_LABELS = {
    free: '免费',
    freemium: '部分免费',
    paid: '付费',
    unknown: '',
  };

  function mountAI(root, options = {}) {
    if (!root || !window.SY) return null;
    const { el, visitor, library } = window.SY;
    const q = (attr) => root.querySelector(`[data-ai-${attr}]`);

    const rail = q('rail');
    const railBackdrop = q('rail-backdrop');
    const railToggle = q('rail-toggle') || options.railToggle || null;
    const railClose = q('rail-close');
    const newBtn = q('new');
    const newMobileBtn = q('new-mobile');
    const clearBtn = q('clear');
    const historyBox = q('history');
    const quotaBox = q('quota');
    const introBox = q('intro');
    const presetsBox = q('presets');
    const messages = q('messages');
    const statusBox = q('status');
    const composeForm = q('compose');
    const text = q('text');
    const deviceToggle = q('device-toggle');
    const deviceInput = q('device');
    const lenBox = q('len');
    const stopBtn = q('stop');
    const sendBtn = q('send');

    const resourceId = Number(options.resourceId) || null;
    const isDrawer = Boolean(options.drawer);

    let active = null;
    let owner = '';
    let epoch = 0;
    let pending = false;
    let request = null;
    let cancelledByUser = false;
    let seq = 0;
    let composing = false;
    let threadsCache = [];

    const button = (label, onclick, cls) => {
      const attrs = { type: 'button', text: label, onclick };
      if (cls) attrs.class = cls;
      return el('button', attrs);
    };

    function setStatus(msg, isError = false) {
      statusBox.textContent = msg || '';
      statusBox.classList.toggle('is-error', Boolean(isError && msg));
    }

    function setRailOpen(open) {
      if (!rail) return;
      const next = Boolean(open);
      rail.classList.toggle('is-open', next);
      if (railBackdrop) railBackdrop.classList.toggle('is-open', next);
      if (railToggle) railToggle.setAttribute('aria-expanded', String(next));
    }

    function showQuota(info) {
      if (!quotaBox) return;
      if (!info) {
        quotaBox.textContent = '登录后可提问 · 每天有 5 次备用额度';
        return;
      }
      if (info.blocked) {
        quotaBox.textContent = '当前身份暂不可用 AI，普通搜索正常使用';
        return;
      }
      if (!info.enabled) {
        quotaBox.textContent = 'AI 助手当前已暂停 · 普通搜索正常使用';
        return;
      }
      quotaBox.textContent =
        '备用额度 · 今日剩余 ' + info.left + ' / ' + info.daily + ' 次 · 月剩余 ' + Math.max(0, info.monthly - info.month) + ' 次';
    }

    function count() {
      lenBox.textContent = text.value.length + ' / 1000';
    }

    function renderHistory() {
      if (!historyBox) return;
      historyBox.replaceChildren();
      if (!threadsCache.length) {
        historyBox.append(el('p', { class: 'ai-history-empty', text: owner ? '近 7 天暂无对话记录' : '登录后自动保留近 7 天对话' }));
        return;
      }
      for (const row of threadsCache) {
        const title = row.title || '未命名对话';
        const openBtn = button(title, () => {
          setRailOpen(false);
          loadThread(row.thread);
        });
        openBtn.title = title;
        const delBtn = button('×', () => remove(row.thread));
        delBtn.setAttribute('aria-label', '删除对话 ' + title);
        const wrap = el('div', { class: 'ai-history-row' + (row.thread === active ? ' is-active' : '') }, [openBtn, delBtn]);
        historyBox.append(wrap);
      }
    }

    function reset(opts = {}) {
      ++seq;
      active = null;
      messages.replaceChildren();
      introBox.hidden = false;
      setStatus('');
      if (!opts.keepDraft) {
        text.value = '';
        count();
      }
      if (opts.clearDevice && deviceInput) {
        deviceInput.value = '';
      }
      renderHistory();
    }

    function busy(value) {
      pending = value;
      sendBtn.disabled = value;
      if (newBtn) newBtn.disabled = value;
      if (newMobileBtn) newMobileBtn.disabled = value;
      if (clearBtn) clearBtn.disabled = value;
      text.readOnly = value;
      sendBtn.textContent = value ? '生成中…' : '发送 ↑';
      if (stopBtn) stopBtn.hidden = !value;
    }

    function bubble(who, value) {
      const entry = el('article', { class: 'ai-entry ' + who });
      const answer = el('p', { text: value });
      entry.append(el('strong', { text: who === 'user' ? '你' : '拾用 AI' }), answer);
      messages.append(entry);
      introBox.hidden = true;
      return { entry, answer };
    }

    function choices(entry, options) {
      if (!Array.isArray(options) || !options.length) return;
      const group = el('div', { class: 'ai-choices' });
      for (const label of options) {
        group.append(button(label, () => {
          if (pending || messages.lastElementChild !== entry) return;
          if (text.value.trim()) { text.focus(); return; }
          text.value = label;
          count();
          composeForm.requestSubmit();
        }));
      }
      entry.append(group);
    }

    function attach(entry, cards) {
      if (!Array.isArray(cards) || !cards.length) return;
      const validCards = cards.filter((item) => item && Number.isSafeInteger(Number(item.id)) && Number(item.id) > 0);
      if (!validCards.length) return;
      const grid = el('div', { class: 'ai-cards' });
      for (const item of validCards) {
        const id = Number(item.id);
        const head = el('div', { class: 'ai-tool-head' }, [
          el('strong', { text: item.name || '' }),
          el('span', { class: 'ai-tool-go', text: '查看详情 ↗' }),
        ]);
        const bodyParts = [head];
        if (item.summary) {
          bodyParts.push(el('span', { class: 'ai-tool-sum', text: item.summary }));
        }
        const priceLabel = PRICING_LABELS[item.pricing] || '';
        const typeLabel = item.type === 'website' ? '网站' : '软件';
        const badges = [el('span', { class: 'ai-tool-badge', text: typeLabel })];
        if (priceLabel) badges.push(el('span', { class: 'ai-tool-badge', text: priceLabel }));
        bodyParts.push(el('div', { class: 'ai-tool-meta' }, badges));

        const link = el('a', { class: 'ai-tool', href: '/resources/' + id }, [
          window.SY.iconImage(item, 'ai-icon', 38),
          el('div', { class: 'ai-tool-body' }, bodyParts),
        ]);
        grid.append(link);
      }
      entry.append(grid);

      const save = button(validCards.length > 1 ? '收藏以上工具' : '收藏工具', async () => {
        if (!visitor.requireIdentity('创建或恢复身份后即可收藏工具')) return;
        const token = epoch;
        save.disabled = true;
        save.textContent = '收藏中…';
        try {
          for (const card of validCards) {
            if (token !== epoch) return;
            await library.call('/resources/' + Number(card.id) + '/favorite', { method: 'POST' });
          }
          if (token === epoch) save.textContent = '已收藏 ✓';
        } catch {
          if (token === epoch) {
            save.disabled = false;
            save.textContent = '收藏未完成，点击重试';
          }
        }
      }, 'ai-save-btn');
      entry.append(save);
    }

    async function loadThread(id) {
      if (pending) return;
      reset();
      const ticket = seq;
      const ep = epoch;
      setStatus('正在加载对话…');
      try {
        const data = await library.call('/ai/threads/' + encodeURIComponent(id));
        if (ticket !== seq || ep !== epoch) return;
        if (!data.turns || !data.turns.length) {
          setStatus('该对话已过期或不存在', true);
          return;
        }
        active = id;
        setStatus('');
        for (const t of data.turns) {
          bubble('user', t.question);
          const reply = bubble('assistant', t.answer);
          attach(reply.entry, t.cards);
          choices(reply.entry, t.choices);
        }
        renderHistory();
        if (messages.lastElementChild) messages.lastElementChild.scrollIntoView({ block: 'nearest' });
      } catch (e) {
        if (ticket === seq && ep === epoch) setStatus(e.message || '加载失败，请稍后重试', true);
      }
    }

    async function remove(id) {
      if (pending) return;
      if (!confirm(id ? '删除这段对话？' : '清空本账号的全部 AI 对话？')) return;
      const ticket = epoch;
      try {
        await library.call('/ai/threads' + (id ? '/' + encodeURIComponent(id) : ''), { method: 'DELETE' });
        if (ticket !== epoch) return;
        if (!id || active === id) reset();
        refresh();
      } catch (e) {
        if (ticket === epoch) setStatus(e.message || '删除失败，请重试', true);
      }
    }

    async function refresh() {
      const current = visitor.current()?.publicId || '';
      if (owner !== current) {
        const hadSignedInOwner = Boolean(owner);
        owner = current;
        ++epoch;
        if (request) {
          cancelledByUser = true;
          request.abort();
          request = null;
        }
        busy(false);
        threadsCache = [];
        if (hadSignedInOwner) {
          // 退出登录或切换账号：彻底清空对话、草稿、偏好、历史与在途状态
          reset({ keepDraft: false, clearDevice: true });
        } else {
          // 首次会话加载或游客登录发问：保留用户刚带入/输入的草稿与偏好
          reset({ keepDraft: true, clearDevice: false });
        }
      }
      if (!current) {
        showQuota(null);
        renderHistory();
        return;
      }
      const ticket = epoch;
      try {
        const data = await library.call('/ai/me');
        if (ticket !== epoch) return;
        showQuota(data.quota);
        if (!data.configured || !data.quota.enabled) {
          setStatus('助手暂未开放，可先用普通搜索');
        }
        threadsCache = Array.isArray(data.threads) ? data.threads : [];
        renderHistory();
      } catch (e) {
        if (ticket === epoch) setStatus(e.message || '状态获取失败', true);
      }
    }

    async function ask(event) {
      event.preventDefault();
      const question = text.value.trim();
      if (pending || !question) return;
      if (!visitor.requireIdentity('创建或恢复身份后即可使用拾用 AI，仅使用备用额度成功回答时扣 1 次')) return;
      const csrf = visitor.state && visitor.state.session ? visitor.state.session.csrf : '';
      const ticket = epoch;
      ++seq;
      cancelledByUser = false;
      busy(true);
      setStatus('正在查找站内工具…');
      request = new AbortController();
      const mine = bubble('user', question);
      const reply = bubble('assistant', '');
      text.value = '';
      count();
      let finished = false;
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        if (request) request.abort();
      }, 55000);
      try {
        const res = await fetch('/api/ai/chat', {
          method: 'POST',
          credentials: 'same-origin',
          signal: request.signal,
          headers: {
            'Content-Type': 'application/json',
            'x-csrf-token': csrf,
          },
          body: JSON.stringify({
            question,
            thread: active,
            device: deviceInput ? deviceInput.value : '',
            resourceId,
          }),
        });
        if (!res.ok) {
          let errMsg = '请求失败，请稍后重试';
          try {
            const parsed = await res.json();
            if (parsed && parsed.error && parsed.error.message) errMsg = parsed.error.message;
          } catch {
            if (res.status === 401) errMsg = '身份状态已失效，请重新登录';
            else if (res.status === 429) errMsg = '请求过于频繁，请稍后再试';
          }
          throw new Error(errMsg);
        }
        if (!res.body) throw new Error('浏览器不支持流式响应，请稍后重试');
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let raw = '';
        while (true) {
          const { value, done } = await reader.read();
          if (ticket !== epoch) return;
          if (done) break;
          raw += value;
          const parts = raw.split('\n');
          raw = parts.pop();
          for (const line of parts) {
            if (!line.startsWith('data: ')) continue;
            let item;
            try {
              item = JSON.parse(line.slice(6));
            } catch {
              continue;
            }
            if (item.error) throw new Error(item.error);
            if (item.status) setStatus(item.status);
            if (item.delta) {
              reply.answer.textContent += item.delta;
              messages.scrollTop = messages.scrollHeight;
            }
            if (item.done) {
              active = item.thread;
              reply.answer.textContent = item.answer;
              attach(reply.entry, item.cards);
              choices(reply.entry, item.choices);
              showQuota(item.quota);
              finished = true;
              setStatus(item.charged ? '本次消耗 1 次' : '本次未扣次数');
            }
          }
        }
        if (!finished) throw new Error('连接中断，未扣个人额度，请重试');
        reply.entry.scrollIntoView({ block: 'nearest' });
      } catch (e) {
        if (ticket !== epoch) return;
        if (!finished) {
          mine.entry.remove();
          reply.entry.remove();
          text.value = question;
          count();
          introBox.hidden = Boolean(messages.childElementCount);
          if (cancelledByUser) {
            setStatus('已停止生成，未扣个人额度，可修改后重试');
          } else if (timedOut || e.name === 'AbortError') {
            setStatus('等待超时，未扣个人额度，请稍后重试', true);
          } else if (e instanceof TypeError) {
            setStatus('网络连接异常，请检查网络后重试', true);
          } else {
            setStatus(e.message || '生成失败，请稍后重试', true);
          }
        }
      } finally {
        clearTimeout(timeout);
        request = null;
        if (ticket === epoch) {
          busy(false);
          refresh();
        }
      }
    }

    if (newBtn) newBtn.addEventListener('click', () => { reset(); setRailOpen(false); text.focus(); });
    if (newMobileBtn) newMobileBtn.addEventListener('click', () => { reset(); setRailOpen(false); text.focus(); });
    if (clearBtn) clearBtn.addEventListener('click', () => remove(null));
    if (railToggle) {
      railToggle.addEventListener('click', () => setRailOpen(!rail.classList.contains('is-open')));
    }
    if (railClose) railClose.addEventListener('click', () => setRailOpen(false));
    if (railBackdrop) railBackdrop.addEventListener('click', () => setRailOpen(false));

    if (stopBtn) {
      stopBtn.addEventListener('click', () => {
        if (request) {
          cancelledByUser = true;
          request.abort();
        }
      });
    }

    if (deviceToggle && deviceInput) {
      deviceToggle.addEventListener('click', () => {
        deviceInput.hidden = !deviceInput.hidden;
        deviceToggle.setAttribute('aria-expanded', String(!deviceInput.hidden));
        if (!deviceInput.hidden) deviceInput.focus();
      });
    }

    composeForm.addEventListener('submit', ask);
    text.addEventListener('input', count);
    text.addEventListener('compositionstart', () => { composing = true; });
    text.addEventListener('compositionend', () => { composing = false; });
    text.addEventListener('blur', () => { composing = false; });
    text.addEventListener('keydown', (e) => {
      if (
        e.key === 'Enter' &&
        !e.shiftKey &&
        !composing &&
        !e.isComposing &&
        !window.matchMedia('(pointer: coarse)').matches
      ) {
        e.preventDefault();
        composeForm.requestSubmit();
      }
    });

    const prompts = resourceId ? RESOURCE_PRESETS : DEFAULT_PRESETS;
    if (presetsBox) {
      presetsBox.replaceChildren();
      for (const prompt of prompts) {
        presetsBox.append(
          button(prompt, () => {
            if (!pending) {
              text.value = prompt;
              count();
              text.focus();
            }
          })
        );
      }
    }

    if (resourceId) {
      window.SY.api('/api/resources/' + resourceId)
        .then(({ resource }) => {
          const heading = introBox.querySelector('h1, h2');
          if (heading) heading.textContent = '关于 ' + resource.name;
        })
        .catch(() => {
          setStatus('资源不可用，请从目录重新进入', true);
        });
    }

    // 读取首页带入草稿（必须在绑定 onChange 之前写入，且首次 refresh 不会清空）
    if (!isDrawer && !resourceId) {
      try {
        const draft = sessionStorage.getItem('sy:ai-draft');
        if (draft) {
          text.value = draft.slice(0, 1000);
          count();
        }
        sessionStorage.removeItem('sy:ai-draft');
      } catch {
        /* ignore storage errors */
      }
    }

    const unsubscribe = visitor.onChange(refresh);
    refresh();

    return {
      focusInput() { text.focus(); },
      closeRail() { setRailOpen(false); },
      isRailOpen() { return Boolean(rail && rail.classList.contains('is-open')); },
      refresh,
      destroy() {
        if (typeof unsubscribe === 'function') unsubscribe();
        if (request) {
          cancelledByUser = true;
          request.abort();
        }
      },
    };
  }

  window.SY = window.SY || {};
  window.SY.mountAI = mountAI;

  if (document.body && document.body.dataset.page === 'ai') {
    const main = document.getElementById('main');
    const resourceId = Number(new URLSearchParams(location.search).get('resource')) || null;
    const instance = mountAI(main, { resourceId, drawer: false });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && instance && instance.isRailOpen()) {
        instance.closeRail();
      }
    });
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) location.reload();
    });
  }
})();
;
/* ai-tools.js */
(() => {
  'use strict';
  const { el, library, visitor } = window.SY;
  const intro = document.querySelector('#ai-intro');
  if (!intro) return;
  const choices = [
    ['spec','按配置选工具','M4 6h16v10H4zM8 20h8M12 16v4M7 10h4M7 13h7'],
    ['compare','工具对比','M3 4h7v16H3zM14 4h7v16h-7zM6 8h1m10 0h1'],
    ['alt','找替代品','M3 7h17l-4-4M21 17H4l4 4'],
    ['kit','装机清单','M3 5h18v12H3zM8 21h8m-4-4v4m-4-10 3 3 5-6'],
    ['pick','为我推荐','M12 21 3 12a5.5 5.5 0 0 1 9-7 5.5 5.5 0 0 1 9 7z'],
    ['learn','操作教程','M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14'],
    ['shot','截图与报错','M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5M3 12h18'],
    ['web','联网搜索','M20 11a9 9 0 1 1-18 0 9 9 0 1 1 18 0M2 11h18M11 2q-8 9 0 18 8-9 0-18m7 16 4 4'],
  ];
  const prices = { free:'免费', freemium:'部分免费', paid:'付费', unknown:'价格待确认' };
  const action = (text, onclick, cls = '') => el('button', { text, type:'button', onclick, class:cls });
  const note = text => el('p', { class:'lab-note', text });
  const field = (text, input) => el('label', { class:'lab-field' }, [el('span',{text}),input]);
  const select = values => el('select', {}, values.map(([value,text]) => el('option',{value,text})));
  const form = el('div',{class:'lab-content'});
  const title = el('h2',{id:'lab-heading'});
  const dlg = el('dialog', { class:'tool-lab', 'aria-labelledby':'lab-heading' }, [
    el('header',{},[title,action('关闭',()=>dlg.close())]),form,
  ]);
  document.body.append(dlg);
  let ticket = 0;
  let rows = [];
  let owner;
  dlg.addEventListener('close',()=>{ ticket++; form.replaceChildren(); });
  visitor.onChange(() => {
    if (dlg.open && visitor.current()?.publicId !== owner) dlg.close();
  });
  const icon = path => {
    const ns='http://www.w3.org/2000/svg';
    const svg=document.createElementNS(ns,'svg'), line=document.createElementNS(ns,'path');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    line.setAttribute('d',path);
    svg.append(line);
    return svg;
  };
  const launcher = el('div',{class:'lab-launch'},choices.map(([id,label,path])=>{
    const b=action(label,()=>open(id));
    b.prepend(icon(path));
    return b;
  }));
  if (!new URLSearchParams(location.search).get('resource')) {
    const examples = [
      'Mac 上有什么离线录音转文字软件？',
      'Windows 上剪视频，哪款免费又没有水印？',
      '安卓手机和电脑怎么互传文件？',
      '想背英语单词，有哪些工具能提醒我复习？',
      'LM Studio 和 Ollama 怎么选？',
      '怎么给图片去背景？',
    ];
    const input = document.querySelector('#ai-text');
    let last = '';
    const sample = action('随机一问', () => {
      if (input.readOnly) return;
      if (!input.value.trim() || input.value === last) {
        const pool = examples.filter(item => item !== last);
        last = pool[Math.floor(Math.random() * pool.length)];
        input.value = last;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      input.focus();
    });
    sample.prepend(icon('M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3ZM8 8h.6M12 12h.6M16 16h.6M8 16h.6M16 8h.6'));
    launcher.append(sample);
    document.querySelector('#ai-presets').replaceWith(launcher);
  }
  const tools = action('工具箱',()=>open('menu'),'lab-trigger');
  document.querySelector('#ai-device-toggle').after(tools);
  const normalize = s=>String(s).toLowerCase().replace(/\s+/g,'');
  const supports = (r,os)=>!os || library.links(r).some(p=>p.platform===os);
  const platform = r=>r.type==='website'?'网页':library.platformText(r)||'平台待确认';
  const money = r=>prices[r.pricing?.type]||prices.unknown;
  const link = r=>el('a',{href:'/resources/'+r.id,text:r.name});
  const card = (r,why)=>el('article',{},[link(r),note([platform(r),money(r),why].filter(Boolean).join(' · ')),el('p',{text:r.summary})]);
  const input = placeholder=>el('input',{type:'search',placeholder,maxlength:60,autocomplete:'off'});
  function ask(question,id) {
    const url=new URL('/ai',location.origin);
    if(id) url.searchParams.set('resource',id);
    try { sessionStorage.setItem('sy-lab-question',JSON.stringify({question,id:id||0})); }
    catch {
      const box=document.querySelector('#ai-text');
      dlg.close();box.value=question;box.dispatchEvent(new Event('input'));box.focus();return;
    }
    location.assign(url.href);
  }
  let draft;
  try { draft=sessionStorage.getItem('sy-lab-question'); } catch {}
  if (draft) {
    sessionStorage.removeItem('sy-lab-question');
    try {
      const data=JSON.parse(draft);
      if ((Number(new URLSearchParams(location.search).get('resource'))||0)===data.id) {
        const box=document.querySelector('#ai-text');
        box.value=data.question;
        box.dispatchEvent(new Event('input'));
        box.focus();
      }
    } catch {}
  }
  async function open(mode) {
    if (['web','shot','pick','spec','kit'].includes(mode) && !visitor.current()) {
      if(dlg.open) dlg.close();
      visitor.requireIdentity('登录后即可使用这项功能');
      return;
    }
    const current=++ticket;
    owner=visitor.current()?.publicId;
    title.textContent=choices.find(x=>x[0]===mode)?.[1]||'工具箱';
    form.replaceChildren();
    if (!dlg.open) dlg.showModal();
    if(mode==='menu') {
      form.append(el('div',{class:'lab-launch'},choices.map(([id,name,path])=>{
        const b=action(name,()=>open(id));b.prepend(icon(path));return b;
      })));
      return;
    }
    const out=el('div',{class:'lab-results','aria-live':'polite'});
    if(mode==='web') return web(out,current);
    if(mode==='spec') return specPicker(out,current);
    if(mode==='kit') return kit(out,current);
    try {
      form.append(note('正在读取拾用目录…'));
      const list=[];
      for(let page=1; ;page++){
        const data=await library.call('/resources?pageSize=50&page='+page);
        if(ticket!==current)return;
        list.push(...data.items);
        if(page>=data.totalPages || !data.items.length)break;
      }
      rows=[...new Map(list.map(r=>[r.id,r])).values()].sort((a,b)=>a.name.localeCompare(b.name,'zh'));
      form.replaceChildren();
      if(mode==='shot') return shot(out,current);
      if(mode==='kit') return kit(out);
      if(mode==='pick') {
        const data=await library.call('/visitor/favorite-ids');
        if(ticket===current) recommend(out,rows.filter(r=>data.ids.map(Number).includes(r.id)));
        return;
      }
      const selected=[];
      const query=input('输入名称，例如 Shotcut');
      const chips=el('div',{class:'lab-chips'});
      const options=el('div',{class:'lab-options'});
      const render=()=>{
        chips.replaceChildren(...selected.map((r,i)=>action(r.name+' ×',()=>{selected.splice(i,1);render();})));
        options.replaceChildren(...rows.filter(r=>normalize(r.name).includes(normalize(query.value))&&!selected.includes(r))
          .map(r=>action(r.name,()=>{
            if(mode!=='compare') selected.length=0;
            if(selected.length>=3)return;
            selected.push(r);query.value='';render();
          })));
        if(!options.childElementCount)options.append(note('没有找到，试试产品英文名'));
        options.hidden=selected.length===(mode==='compare'?3:1);
        query.hidden=options.hidden;
        out.replaceChildren();
        if(mode==='compare'&&selected.length>1) compare(out,selected);
        if(mode==='alt'&&selected.length) recommend(out,selected);
        if(mode==='learn'&&selected.length) learn(out,selected[0]);
      };
      query.oninput=render;
      form.append(note(mode==='compare'?'选择 2–3 款工具，点击已选名称可移除':'选择一个网站或应用，点击已选名称可更换'),chips,query,options,out);
      render();query.focus();
    }catch{if(ticket===current)form.replaceChildren(note('目录读取失败，请稍后再试'));}
  }

  function compare(out,list){
    const table=el('table');
    table.append(el('thead',{},[el('tr',{},[el('th',{text:'项目'}),...list.map(r=>el('th',{},[link(r)]))])]));
    const body=el('tbody');
    for(const [name,value] of [['平台',platform],['价格',r=>r.pricing?.note||money(r)],['用途',r=>r.summary],['适合谁',r=>r.audience],['限制',r=>r.limitations]]){
      body.append(el('tr',{},[el('th',{text:name}),...list.map(r=>el('td',{text:value(r)||'未注明'}))]));
    }
    table.append(body);
    out.append(el('div',{class:'lab-scroll',tabindex:0},[table]),action('继续问 AI 怎么选',()=>ask('请比较'+list.map(r=>r.name).join('、')+'，按适用场景说明怎么选。'),'lab-primary'));
  }

  const groups=[
    /视频剪辑|视频编辑|视频剪切|剪视频/,/传文件|文件传输|文件同步|互传/,/白板|流程图|思维导图/,/笔记|知识库/,
    /远程桌面|远程控制|远程协助/,/录屏|屏幕录制/,/截图|截屏/,/浏览器/,/音乐播放|视频播放|媒体播放/,
    /文本编辑|代码编辑|编程环境|代码开发/,/图像编辑|修图|图片处理|绘画/,/大模型客户端|AI 客户端|AI 对话|本地大模型|本地模型/,
    /下载器|下载工具|多线程下载/,/语音合成|文字转语音/,/压缩包|解压/,/密码管理/,/PDF/,/终端模拟|命令行终端/,
    /启动盘|启动 U 盘/,/游戏商店|游戏平台/,/设计素材|视频素材/,/图标库|组件库|UI 组件/,
  ];
  const describe=r=>[r.name,...(r.tags||[]),r.summary.slice(0,32)].join(' ');
  const tags=r=>(r.tags||[]).filter(t=>!/免费|开源|跨平台|效率工具|软件|^AI$|^Windows$|^安卓$/i.test(t));
  function filters(){
    const os=select([['','不限平台'],...Object.entries(library.labels)]);
    const free=el('input',{type:'checkbox'});
    return {os,free,bar:el('div',{class:'lab-filters'},[field('平台',os),el('label',{},[free,el('span',{text:'仅免费'})])])};
  }
  function recommend(out,seed){
    const personal=title.textContent==='为我推荐';
    const {os,free,bar}=filters();
    const result=el('div');
    if(personal){
      form.append(note(seed.length?'根据你收藏的 '+seed.length+' 项资源推荐，已排除收藏过的工具':'还没有收藏？先选一个用途试试。收藏后会自动参考你的喜好。'),out);
    }
    const interest=select([['','全部用途'],...Array.from(new Set(rows.map(r=>r.category?.name).filter(Boolean))).map(x=>[x,x])]);
    if(personal)bar.prepend(field('分类',interest));
    out.append(bar,result);
    function update(){
      const ranked=[];
      for(const r of rows){
        if(seed.includes(r)||!supports(r,os.value)||(free.checked&&r.pricing?.type!=='free')||
          (interest.value&&r.category?.name!==interest.value))continue;
        let score=0,reason='';
        for(const s of seed){
          const common=tags(r).filter(t=>tags(s).includes(t));
          const match=groups.find(g=>g.test(describe(s))&&g.test(describe(r)));
          const category=r.category?.name&&r.category.name===s.category?.name;
          const points=common.length*5+(match?8:0)+(category?1:0);
          if(!points || (!personal && !common.length && (!match || r.type !== s.type)))continue;
          score+=points;
          if(!reason||match) reason=(personal?'与收藏的 '+s.name+' 同属':'相近用途 · ')+(common[0]||match?.exec(describe(r))[0]||r.category.name);
        }
        if(score||!seed.length)ranked.push({r,score,reason:reason||r.category?.name});
      }
      result.replaceChildren(...ranked.sort((a,b)=>b.score-a.score||b.r.id-a.r.id).slice(0,6).map(x=>card(x.r,x.reason)));
      if(!result.childElementCount)result.append(note('当前条件下没有合适的资源，可放宽筛选或试试联网搜索'));
    }
    bar.onchange=update;update();
  }
  // R3.1: Structured hardware & budget recommendation (hard conditions first, unknown hardware marked clearly)
  function specPicker(out, current) {
    const os = select([['', '暂不填写'], ['windows', 'Windows'], ['macos', 'macOS'], ['linux', 'Linux'], ['android', 'Android'], ['ios', 'iOS']]);
    const ram = select([['unknown', '不确定 / 未知'], ['4gb', '4 GB（低配）'], ['8gb', '8 GB（轻薄本/入门）'], ['16gb', '16 GB（主流）'], ['32gb', '32 GB 及以上']]);
    const gpu = select([['unknown', '不确定 / 未知'], ['integrated', '核显 / 无独显'], ['entry', '入门独显'], ['high', '高性能独显']]);
    const goal = select([['', '暂未确定（让助手引导）'], ['office', '日常办公'], ['dev', '编程开发'], ['video', '视频剪辑'], ['design', '画图设计'], ['study', '学习研究'], ['ai', '本地 AI']]);
    const budgetSel = select([['free', '仅免费'], ['freemium', '基础免费即可'], ['any', '预算不限']]);

    async function runSpec() {
      submitBtn.disabled = true;
      out.replaceChildren(note('正在按你的配置与硬条件筛选站内已核验工具…'));
      try {
        const data = await library.call('/ai/recommend-spec', {
          method: 'POST',
          body: { os: os.value, ram: ram.value, gpu: gpu.value, goal: goal.value, budget: budgetSel.value },
        });
        if (ticket !== current) return;
        out.replaceChildren();
        if (data.needsClarification) {
          out.append(note(data.followUpQuestion));
          const row = el('div', { class: 'lab-chips' });
          for (const ch of (data.choices || [])) {
            row.append(action(ch.label, () => { goal.value = ch.key; runSpec(); }));
          }
          out.append(row);
          return;
        }
        out.append(note(data.hardwareNote));
        if (!data.items || !data.items.length) {
          out.append(note('当前配置与预算条件下暂无完全匹配的站内工具，可放宽预算或更换用途重试。'));
          return;
        }
        for (const item of data.items) {
          out.append(
            el('article', {}, [
              link(item),
              note([item.reason, money(item)].filter(Boolean).join(' · ')),
              el('p', { text: item.summary }),
              el('p', { class: 'lab-hw-note', text: '硬件要求：' + item.hardwareRequirement }),
            ])
          );
        }
      } catch (e) {
        if (ticket === current) out.replaceChildren(note(e.message));
      } finally {
        submitBtn.disabled = false;
      }
    }

    const submitBtn = action('生成配置推荐', runSpec, 'lab-primary');
    form.append(
      note('手动填写设备配置，绝不自动采集指纹。硬条件优先，未核实的硬件门槛标为「未知」。'),
      el('div', { class: 'lab-filters' }, [
        field('操作系统', os),
        field('内存', ram),
        field('显卡', gpu),
        field('主要用途', goal),
        field('预算', budgetSel),
      ]),
      submitBtn,
      out
    );
  }

  // R3.4: Grouped personalized setup kit (required/optional, swap item, batch favorite, copy verified official links)
  function kit(out, current) {
    const os = select([['windows', 'Windows'], ['macos', 'macOS'], ['linux', 'Linux']]);
    const profile = select([['office', '新电脑办公'], ['study_low', '低配置学习'], ['dev', '开发环境'], ['media', '影音创作']]);
    const freeChk = el('input', { type: 'checkbox' });
    const controls = el('div', { class: 'lab-filters' }, [
      field('系统', os),
      field('使用场景', profile),
      el('label', {}, [freeChk, el('span', { text: '仅免费' })]),
    ]);
    const statusLine = note('');
    form.append(controls, statusLine, out);

    async function update() {
      out.replaceChildren(note('正在生成装机方案…'));
      statusLine.textContent = '';
      try {
        const qs = new URLSearchParams({ os: os.value, profile: profile.value, freeOnly: freeChk.checked ? '1' : '0' });
        const data = await library.call('/ai/setup-kit?' + qs.toString());
        if (ticket !== current) return;
        statusLine.textContent = `${data.description} ${data.notice}`;
        out.replaceChildren();

        const selectedEntries = [];
        for (const grp of (data.groups || [])) {
          if (!grp.items || !grp.items.length) continue;
          const grpBox = el('section', { class: 'kit-group' }, [
            el('div', { class: 'kit-group-head' }, [
              el('strong', { text: grp.title }),
              el('span', { class: 'kit-badge' + (grp.key === 'required' ? ' is-req' : ''), text: grp.badge }),
              el('span', { class: 'kit-explain', text: grp.explain }),
            ]),
          ]);

          for (const slot of grp.items) {
            const pool = [slot.primary, ...(slot.alternatives || [])];
            let cursor = 0;
            const entry = { checked: grp.key === 'required', current: () => pool[cursor] };
            selectedEntries.push(entry);

            const chk = el('input', { type: 'checkbox', checked: entry.checked, 'aria-label': slot.slotLabel });
            chk.onchange = () => { entry.checked = chk.checked; };
            const slotContent = el('div', { class: 'kit-slot-copy' });
            const swapBtn = pool.length > 1
              ? action('换一款', () => {
                  cursor = (cursor + 1) % pool.length;
                  paintSlot();
                })
              : null;

            function paintSlot() {
              const cur = pool[cursor];
              chk.setAttribute('aria-label', `${slot.slotLabel}：${cur.name}`);
              slotContent.replaceChildren(
                el('div', { class: 'kit-slot-top' }, [
                  el('span', { class: 'kit-slot-label', text: slot.slotLabel }),
                  link(cur),
                  el('span', { class: 'kit-slot-price', text: money(cur) }),
                ]),
                el('p', { class: 'kit-slot-sum', text: cur.summary || '' })
              );
            }
            paintSlot();
            grpBox.append(el('div', { class: 'kit-slot' }, [chk, slotContent, swapBtn || '']));
          }
          out.append(grpBox);
        }

        if (!selectedEntries.length) {
          out.append(note('该系统与筛选条件下暂无匹配的装机工具，可尝试取消「仅免费」。'));
          return;
        }

        const copyBtn = action('复制装机清单', async () => {
          const picked = selectedEntries.filter((e) => e.checked).map((e) => e.current());
          if (!picked.length) { copyBtn.textContent = '请先勾选工具'; return; }
          const lines = picked.map((r) => `${r.name} ｜ 站内详情：${location.origin}/resources/${r.id}${r.officialUrl ? ` ｜ 官方入口：${r.officialUrl}` : ''}`);
          try {
            await navigator.clipboard.writeText(lines.join('\n'));
            copyBtn.textContent = `已复制 ${picked.length} 项官方清单`;
          } catch {
            out.append(el('textarea', { readonly: true, text: lines.join('\n') }));
          }
        }, 'lab-primary');

        const favBtn = action('收藏已选工具', async () => {
          const picked = selectedEntries.filter((e) => e.checked).map((e) => e.current());
          if (!picked.length) { favBtn.textContent = '请先勾选工具'; return; }
          favBtn.disabled = true;
          let ok = 0;
          for (const item of picked) {
            try { await library.call('/resources/' + item.id + '/favorite', { method: 'POST' }); ok += 1; } catch {}
          }
          favBtn.textContent = `已收藏 ${ok} 项`;
          favBtn.disabled = false;
          if (library.refreshFavoriteIds) library.refreshFavoriteIds();
        });

        out.append(el('div', { class: 'cta-row' }, [copyBtn, favBtn]));
      } catch (e) {
        if (ticket === current) out.replaceChildren(note(e.message));
      }
    }

    controls.onchange = update;
    update();
  }
  function learn(out,r){
    const target=input('例如：导出透明背景图片');
    const level=select([['第一次使用','新手入门'],['已有基础','进阶操作']]);
    const os=select([['','通用'],...library.links(r).map(x=>[x.platform,library.labels[x.platform]])]);
    out.append(el('div',{class:'lab-filters'},[field('熟悉程度',level),field('平台',os)]),field('想完成什么？',target),
      action('生成教程提问',()=>ask('我'+level.value+r.name+'，'+(os.value?'系统是'+library.labels[os.value]+'，':'')+'想要'+(target.value.trim()||'完成第一次使用')+'。请按步骤说明操作、如何判断成功和常见错误。',r.id),'lab-primary'),
      note('问题将填入新对话，确认后点击发送。'));
  }
  function web(out,current){
    const term=input('例如：LocalSend 或视频剪辑');
    const search=action('搜索',async()=>{
      if(!term.value.trim()){term.focus();return;}
      search.disabled=true;out.replaceChildren(note('正在查询外部来源…'));
      try{
        const data=await library.call('/ai/discover',{method:'POST',body:{term:term.value.trim()}});
        if(ticket!==current)return;
        out.replaceChildren(...data.results.map(r=>el('article',{},[
          el('a',{href:r.href,target:'_blank',rel:'noopener noreferrer',text:r.name+' ↗'}),
          note(r.source+' · '+r.detail),el('p',{text:r.summary}),
        ])));
        if(data.missing)out.prepend(note(data.missing+' 暂时不可用'));
        if(!data.results.length)out.append(note('没有找到结果，请更换关键词'));
      }catch(e){out.replaceChildren(note(e.message));}
      finally{search.disabled=false;}
    },'lab-primary');
    term.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)search.click();};
    form.append(note('搜索词将发送至 GitHub 和中国区 App Store。结果来自站外，未经拾用审核。请勿输入个人信息。'),term,search,out);term.focus();
  }
  // R3.3: Screenshot recognition & error troubleshooting (privacy reminder, preview + remove, prompt-injection safe)
  function shot(out,current){
    const modeSel = select([['analyze', '报错与截图分析（可见信息 / 可能原因 / 排查步骤）'], ['identify', '仅识别软件或网站名称']]);
    const file=el('input',{type:'file',accept:'image/png,image/jpeg,image/webp'});
    const canvas=el('canvas',{hidden:true});
    let blob;
    const removeBtn = action('移除图片', () => {
      blob = null;
      file.value = '';
      canvas.hidden = true;
      removeBtn.hidden = true;
      send.disabled = true;
      out.replaceChildren();
    });
    removeBtn.hidden = true;

    const send=action('确认发送并分析',async()=>{
      if(!blob)return;
      file.disabled=true;
      send.disabled=true;
      removeBtn.disabled=true;
      out.replaceChildren(note('正在安全分析截图…'));
      try{
        const isAnalyze = modeSel.value === 'analyze';
        const res=await fetch(isAnalyze ? '/api/ai/analyze-screenshot' : '/api/ai/identify',{
          method:'POST',
          headers:{'Content-Type':'image/jpeg','x-csrf-token':visitor.state.session?.csrf||''},
          body:blob,
        });
        const data=await res.json();
        if(ticket!==current)return;
        if(!res.ok)throw Error(data.error?.message||'分析失败');
        if (!isAnalyze) {
          if(!data.name)return out.replaceChildren(note('暂时无法判断，请截取包含软件名称和图标的区域'));
          const name=normalize(data.name);
          const hits=rows.filter(r=>normalize(r.name).includes(name)||(r.name.length>2&&name.includes(normalize(r.name))));
          out.replaceChildren(note('可能是 '+data.name+'，请核对识别结果'),...hits.slice(0,3).map(r=>card(r)));
          if(!hits.length)out.append(note('站内暂无同名资源'));
          return;
        }
        const box = el('div', { class: 'shot-result-box' }, [
          el('h3', { text: '可见信息' }),
          el('p', { text: data.visibleInfo || '未能辨认明确信息' }),
          el('h3', { text: '可能原因' }),
          el('ul', {}, (data.possibleCauses || []).map((c) => el('li', { text: c }))),
          el('h3', { text: '安全排查步骤' }),
          el('ol', {}, (data.safeSteps || []).map((s) => el('li', { text: s }))),
        ]);
        out.replaceChildren(box);
        if (data.matchedName) {
          const name = normalize(data.matchedName);
          const hits = rows.filter(r => normalize(r.name).includes(name) || (r.name.length > 2 && name.includes(normalize(r.name))));
          if (hits.length) out.append(note('站内关联工具：'), ...hits.slice(0, 2).map(r => card(r)));
        }
      }catch(e){out.replaceChildren(note(e.message));}
      finally{send.disabled=!blob;file.disabled=false;removeBtn.disabled=false;}
    },'lab-primary');
    send.disabled=true;
    file.onchange=async()=>{
      send.disabled=true;blob=null;canvas.hidden=true;removeBtn.hidden=true;out.replaceChildren();
      const image=file.files[0];if(!image)return;
      if(!['image/png','image/jpeg','image/webp'].includes(image.type)||image.size>6000000)return out.append(note('请选择 6 MB 以内的 PNG、JPEG 或 WebP 图片'));
      file.disabled=true;
      try{
        const bitmap=await createImageBitmap(image);
        const scale=Math.min(1,1400/Math.max(bitmap.width,bitmap.height));
        canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
        canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
        blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.82));
        if(!blob||blob.size>950*1024)throw Error();
        canvas.hidden=false;removeBtn.hidden=false;send.disabled=false;
      }catch{out.append(note('无法处理图片，请先裁剪后重试'));}
      finally{file.disabled=false;}
    };
    form.append(
      note('隐私提醒：上传前请务必遮挡账号、邮箱、密钥、Token 和私人对话。确认后会发送预览图进行分析，拾用不保存图片也不记录图片文本。'),
      field('分析模式', modeSel),
      file,
      canvas,
      el('div', { class: 'cta-row' }, [send, removeBtn]),
      out
    );
  }
})();
