/* 首页：统一搜索网站与软件 + 最近更新列表。
   查询与地址栏同步（q/type/page），复用 /api/resources；无数据时不构造示意条目。 */
(function () {
  'use strict';
  const { api, el, resourceCard, isReducedMotion } = window.SY;
  const form = document.getElementById('home-search');
  const input = document.getElementById('home-q');
  const typeSelect = document.getElementById('home-type');
  const host = document.getElementById('latest-list');
  const count = document.getElementById('results-count');
  const note = document.getElementById('results-note');
  const pager = document.getElementById('results-pager');
  const resultsSection = document.getElementById('latest');
  const PAGE_SIZE = 6;
  let seq = 0;
  let controller = null;

  function readState() {
    const params = new URLSearchParams(window.location.search);
    const type = params.get('type');
    return {
      topic: params.get('topic') || '',
      q: (params.get('q') || '').slice(0, 80),
      type: type === 'website' || type === 'software' ? type : '',
      page: Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1),
    };
  }

  function hasFilters(state) {
    return Boolean(state.q || state.type || state.topic || state.page > 1);
  }

  function urlFor(state) {
    const params = new URLSearchParams();
    if (state.topic) params.set('topic', state.topic);
    if (state.q) params.set('q', state.q);
    if (state.type) params.set('type', state.type);
    if (state.page > 1) params.set('page', String(state.page));
    const query = params.toString();
    return window.location.pathname + (query ? '?' + query : '');
  }

  function syncForm(state) {
    input.value = state.q;
    typeSelect.value = state.type;
  }

  function scrollToResults() {
    if (!resultsSection) return;
    (document.body.classList.contains('searching') ? document.getElementById('hero') : resultsSection).scrollIntoView({
      block: 'start',
      behavior: isReducedMotion() ? 'auto' : 'smooth',
    });
  }

  // B3-R3：翻页后把焦点送到结果标题，键盘用户不会掉回 body。
  function focusResultsHeading() {
    const heading = resultsSection && resultsSection.querySelector('.section-head h2');
    if (!heading) return;
    heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: true });
  }

  function rememberListHref(state) {
    try {
      window.sessionStorage.setItem('sy:lastList', urlFor(state));
    } catch {
      /* 隐私模式忽略 */
    }
  }

  function updateUrl(state, replace) {
    const url = urlFor(state);
    if (url === window.location.pathname + window.location.search) return;
    if (replace) window.history.replaceState(null, '', url);
    else window.history.pushState(null, '', url);
  }

  function renderNote(state, total) {
    note.textContent = '';
    const chips = [];
    if (state.topic) chips.push('合集：' + (topics.get(state.topic) || '工具合集'));
    if (state.q) chips.push('关键词：' + state.q);
    if (state.type) chips.push('类型：' + (state.type === 'website' ? '网站' : '软件'));
    if (!chips.length) {
      note.hidden = true;
      return;
    }
    note.hidden = false;
    note.appendChild(el('span', { text: total === 0 ? '当前条件没有结果：' : '当前条件：' }));
    for (const chip of chips) note.appendChild(el('span', { class: 'pill', text: chip }));
    const clear = el('button', { class: 'link-btn', type: 'button', text: '清除条件' });
    clear.addEventListener('click', () => apply({ q: '', type: '', page: 1 }, { scroll: true, replace: true }));
    note.appendChild(clear);
  }

  function renderEmpty(state) {
    const bits = [];
    if (state.q) bits.push('“' + state.q + '”');
    if (state.type) bits.push(state.type === 'website' ? '网站' : '软件');
    const box = el('div', { class: 'empty empty-wide' }, [
      el('p', { class: 'big', text: bits.length ? '没有找到 ' + bits.join(' · ') : '没有符合条件的资源' }),
      el('p', { text: '换个关键词试试，或直接浏览目录' }),
      el('div', { class: 'cta-row' }, [
        el('a', { class: 'btn sm', href: '/websites' }, [el('span', { text: '浏览网站' }), el('span', { class: 'knob' }, [el('span', { class: 'dot' })])]),
        el('a', { class: 'btn ghost sm', href: '/software' }, [el('span', { text: '浏览软件' }), el('span', { class: 'knob' }, [el('span', { class: 'dot' })])]),
      ]),
    ]);
    if (state.q) {
      box.appendChild(el('p',{text:'也可以试试其他用途'}));
      for (const q of ['画流程图','传文件','剪视频'].filter(x=>x!==state.q)) {
        box.appendChild(el('a',{class:'btn-line',href:urlFor({q,page:1}),text:q}));
      }
      box.appendChild(el('button', {class:'btn-line',type:'button',text:'修改关键词',onclick:()=>{input.focus();input.select();}}));
    }
    host.appendChild(box);
  }

  function renderError(message, state) {
    host.textContent = '';
    const retry = el('button', { class: 'btn sm', type: 'button' }, [el('span', { text: '重试' })]);
    retry.addEventListener('click', () => load(state, { scroll: false }));
    host.appendChild(
      el('div', { class: 'empty empty-wide' }, [
        el('p', { class: 'big', text: '资源暂时未能载入' }),
        el('p', { text: message || '请稍后再试' }),
        el('div', { class: 'cta-row' }, [retry]),
      ])
    );
  }

  function renderPagination(state, data) {
    pager.textContent = '';
    if (!data || data.totalPages <= 1) return;
    const prev = el('button', { class: 'page-btn', type: 'button', text: '上一页', disabled: state.page <= 1 });
    const next = el('button', { class: 'page-btn', type: 'button', text: '下一页', disabled: state.page >= data.totalPages });
    prev.addEventListener('click', () => apply({ ...state, page: state.page - 1 }, { scroll: true, focus: true }));
    next.addEventListener('click', () => apply({ ...state, page: state.page + 1 }, { scroll: true, focus: true }));
    pager.append(prev, el('span', { class: 'page-info', text: '第 ' + data.page + ' / ' + data.totalPages + ' 页' }), next);
  }

  async function load(state, options) {
    const opts = options || {};
    const searching = Boolean(state.q || state.type || state.topic);
    document.body.classList.toggle('searching', searching);
    document.getElementById('results-title').textContent = state.topic ? (topics.get(state.topic) || '工具合集') : searching ? '搜索结果' : '最近更新';
    const mySeq = ++seq;
    if (controller) controller.abort();
    controller = new AbortController();
    host.setAttribute('aria-busy', 'true');
    count.textContent = '正在读取…';
    try {
      const params = new URLSearchParams({ pageSize: String(PAGE_SIZE) });
      if (!searching) params.set('omitFeatured','1');
      if (state.topic) params.set('topic', state.topic);
      if (state.q) params.set('q', state.q);
      if (state.type) params.set('type', state.type);
      if (state.page > 1) params.set('page', String(state.page));
      const data = await api('/api/resources?' + params.toString(), { signal: controller.signal });
      if (mySeq !== seq) return;
      host.textContent = '';
      host.setAttribute('aria-busy', 'false');
      count.textContent = (hasFilters(state) ? '找到 ' : '共 ') + data.total + ' 条';
      renderNote(state, data.total);
      renderPagination(state, data);
      if (!data.items.length) {
        renderEmpty(state);
      } else {
        for (const item of data.items) host.appendChild(resourceCard(item));
        if (window.SYEffect) window.SYEffect.refresh(host);
      }
      if (opts.scroll) scrollToResults();
      rememberListHref(state);
      if (opts.focus || (opts.scroll && searching)) focusResultsHeading();
    } catch (error) {
      if (mySeq !== seq || (error && error.name === 'AbortError')) return;
      host.setAttribute('aria-busy', 'false');
      count.textContent = '读取失败';
      note.hidden = true;
      pager.textContent = '';
      renderError(error && error.message, state);
      if (opts.scroll) scrollToResults();
    }
  }

  function apply(state, options) {
    const opts = options || {};
    syncForm(state);
    updateUrl(state, Boolean(opts.replace));
    load(state, { scroll: opts.scroll !== false, focus: Boolean(opts.focus) });
  }

  if (form) {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      apply({ q: input.value.trim().slice(0, 80), type: typeSelect.value, page: 1 }, { scroll: true });
    });
    typeSelect.addEventListener('change', () => {
      apply({ q: input.value.trim().slice(0, 80), type: typeSelect.value, page: 1 }, { scroll: true });
    });
  }

  window.addEventListener('popstate', () => {
    const state = readState();
    syncForm(state);
    load(state, { scroll: false });
  });

  const platformToggle = document.querySelector('.platform-toggle');
  const desktop=matchMedia('(min-width: 761px)');
  const syncPlatforms=()=>{platformToggle.open=desktop.matches;};
  desktop.addEventListener('change',syncPlatforms);
  syncPlatforms();
  const topics = new Map();
  const shelf = document.getElementById('topic-links');
  api('/api/discovery').then(data=>{
    for (const {key,label,total} of data.topics) {
      topics.set(key,label);
      shelf.append(el('a',{href:'/?topic='+encodeURIComponent(key),text:label+' · '+total}));
    }
    const current = readState();
    if (topics.has(current.topic)) {
      document.getElementById('results-title').textContent = topics.get(current.topic);
      renderNote(current,host.querySelector('.empty') ? 0 : 1);
    }
    if (data.popular.length) {
      const hot = document.getElementById('popular-links');
      hot.append(el('strong',{text:'收藏榜'}));
      for (const item of data.popular) hot.append(el('a',{href:'/resources/'+item.id,text:item.name}));
    }
  }).catch(()=>{ /* optional shelf */ });
  const initial = readState();
  syncForm(initial);
  load(initial, { scroll: hasFilters(initial) });
})();
