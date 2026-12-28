/* 列表页：筛选 / 排序 / 分页，条件与地址栏双向同步。 */
(function () {
  'use strict';
  const { api, el, resourceCard, toast } = window.SY;
  const type = document.body.dataset.listType === 'software' ? 'software' : 'website';
  const form = document.getElementById('filter-form');
  const qInput = document.getElementById('q');
  const categorySelect = document.getElementById('category');
  const platformSelect = document.getElementById('platform');
  const sortSelect = document.getElementById('sort');
  const note = document.getElementById('filter-note');
  const quickbar = document.getElementById('cat-quickbar');
  const status = document.getElementById('list-status');
  const results = document.getElementById('results');
  const pager = document.getElementById('pagination');
  const seed = window.SY.randomSeed();
  const PAGE_SIZE = 12;
  let categories = [];

  const traits = {free:'基础免费',open:'开源',guest:'免注册',zh:'支持中文'};
  let facets=[];
  const filters=el('div',{class:'catalog-extra'});
  const topics=el('div',{class:'catalog-row','aria-label':'二级分类',role:'group'});
  const options=el('div',{class:'catalog-row','aria-label':'资源特性',role:'group'});
  filters.append(topics,options);
  note.before(filters);

  function renderFacets(state){
    const selected = (state.traits || '').split(',').filter(Boolean);
    const values = facets.filter(f=>f.category===state.category);
    topics.hidden=!values.length;
    topics.replaceChildren(el('span',{text:'细分用途'}));
    options.replaceChildren(el('span',{text:'资源特性'}));
    function option(parent,label,pressed,change){
      const btn=el('button',{type:'button',text:label,'aria-pressed':String(pressed)});
      btn.addEventListener('click',()=>{
        navigate({...state,q:qInput.value.trim(),...change,page:1},false,{stay:true});
        const next=Array.from(parent.querySelectorAll('button')).find(b=>b.textContent===label);
        if(next)next.focus({preventScroll:true});
      });
      parent.append(btn);
    }
    for(const f of values){
      option(topics,f.name,state.sub===f.name,{sub:state.sub===f.name?'':f.name});
    }
    for(const [id,label] of Object.entries(traits)){
      const on=selected.includes(id);
      option(options,label,on,{traits:(on?selected.filter(x=>x!==id):selected.concat(id)).join(',')});
    }
    options.append(el('small',{text:'可多选 · 基础免费包含免费版'}));
  }

  function readState() {
    const params = new URLSearchParams(window.location.search);
    const platform = params.get('platform') || '';
    return {
      q: (params.get('q') || '').slice(0, 80),
      traits: (params.get('traits') || '').split(',').filter(x=>Object.hasOwn(traits,x)).join(','),
      sub: (params.get('sub') || '').slice(0,40),
      category: params.get('category') || '',
      sort: ['random', 'updated', 'created', 'name'].includes(params.get('sort')) ? params.get('sort') : 'random',
      page: Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1),
      platform: type === 'software' && ['windows','android','macos','linux','ios'].includes(platform) ? platform : '',
    };
  }

  function buildQuery(state) {
    const params = new URLSearchParams();
    params.set('type', type);
    if (state.traits) params.set('traits',state.traits);
    if (state.sub && state.category) params.set('sub',state.sub);
    if (state.q) params.set('q', state.q);
    if (state.category) params.set('category', state.category);
    if (state.sort !== 'random') params.set('sort', state.sort);
    if (state.platform) params.set('platform', state.platform);
    if (state.page > 1) params.set('page', String(state.page));
    return params;
  }

  function urlFor(state) {
    const params = buildQuery(state);
    const query = params.toString();
    return `${window.location.pathname}${query ? `?${query}` : ''}`;
  }

  function renderQuickbar(activeSlug) {
    if (!quickbar) return;
    quickbar.textContent = '';
    if (!categories.length) return;
    const allItems = [{ slug: '', name: '全部分类' }, ...categories];
    for (const item of allItems) {
      const active = (activeSlug || '') === item.slug;
      const btn = el('button', {
        type: 'button',
        class: 'cat-quick-pill' + (active ? ' is-active' : ''),
        'aria-pressed': String(active),
        text: item.name,
      });
      btn.addEventListener('click', () => {
        const cur = readState();
        navigate(
          {
            q: qInput.value.trim().slice(0, 80),
            traits:cur.traits,
            category: item.slug,
            sort: sortSelect.value,
            platform: platformSelect ? platformSelect.value : cur.platform,
            page: 1,
          },
          false, {stay:true}
        );
      });
      quickbar.appendChild(btn);
    }
  }

  function syncForm(state) {
    qInput.value = state.q;
    categorySelect.value = state.category;
    sortSelect.value = state.sort;
    if (platformSelect) platformSelect.value = state.platform;
    renderQuickbar(state.category);
    renderFacets(state);
  }

  function scrollToResults() {
    const top = document.getElementById('list-top') || results;
    if (!top) return;
    top.scrollIntoView({ block: 'start', behavior: 'auto' });
  }

  function navigate(state, replace, options) {
    const opts = options || {};
    const url = urlFor(state);
    if (url !== window.location.pathname + window.location.search) {
      if (replace) window.history.replaceState(null, '', url);
      else window.history.pushState(null, '', url);
    }
    render(state, { scroll: !opts.stay, focus: opts.focus });
  }

  // B3-R3：翻页后焦点落在结果区标题，键盘用户不会掉回 body。
  function focusResultsHeading() {
    const heading = document.querySelector('.page-head h1');
    const target = heading || document.getElementById('list-status');
    if (!target) return;
    target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
  }

  function rememberListHref() {
    try {
      window.sessionStorage.setItem('sy:lastList', window.location.pathname + window.location.search);
    } catch {
      /* 隐私模式忽略 */
    }
  }

  function renderNote(state) {
    note.textContent = '';
    const chips = [];
    if (state.q) chips.push({ key: 'q', label: `关键词：${state.q}` });
    if (state.category) {
      const found = categories.find((c) => c.slug === state.category);
      chips.push({ key: 'category', label: `分类：${found ? found.name : state.category}` });
    }
    if (state.platform) chips.push({ key: 'platform', label: `平台：${({android:'Android',windows:'Windows',macos:'macOS',linux:'Linux',ios:'iOS'})[state.platform]}` });
    if (state.sort !== 'random') {
      const labels = { updated: '最近更新', created: '最近收录', name: '按名称' };
      chips.push({ key: 'sort', label: `排序：${labels[state.sort] || state.sort}` });
    }
    if(state.sub && state.category) chips.push({key:'sub',label:state.sub});
    if(state.traits) chips.push({key:'traits',label:state.traits.split(',').map(k=>traits[k]).join(' · ')});
    if (!chips.length) return;
    note.appendChild(el('span', { text: '当前条件：' }));
    for (const chip of chips) {
      const pill = el('span', { class: 'pill' }, [chip.label]);
      const remove = el('button', { type: 'button', text: '移除', 'aria-label': `移除${chip.label}` });
      remove.addEventListener('click', () => {
        const next = Object.assign({}, state, { page: 1 });
        if(chip.key==='category') next.sub='';
        next[chip.key] = chip.key === 'sort' ? 'random' : '';
        navigate(next, false);
      });
      pill.appendChild(remove);
      note.appendChild(pill);
    }
    const clear = el('button', { type: 'button', text: '清除全部筛选' });
    clear.addEventListener('click', () => navigate({ q: '', category: '', sort: 'random', page: 1, platform: '' }, false));
    note.appendChild(clear);
  }

  function renderEmpty(state, hasFilters) {
    results.textContent = '';
    const box = el('div', { class: 'empty empty-wide' });
    if (hasFilters) {
      box.appendChild(el('p', { class: 'big', text: type === 'website' ? '暂时没有匹配的网站' : '暂时没有匹配的软件' }));
      box.appendChild(el('p', { text: '试试其他关键词，或清除筛选条件' }));
      const clear = el('button', { type: 'button', class: 'btn sm' }, [
        el('span', { text: '清除筛选' }),
        el('span', { class: 'knob' }, [el('span', { class: 'dot' })]),
      ]);
      clear.addEventListener('click', () => navigate({ q: '', category: '', sort: 'random', page: 1, platform: '' }, false));
      const row = el('div', { class: 'cta-row' }, [clear]);
      box.appendChild(row);
    } else {
      box.appendChild(el('span', { class: 'eyebrow', text: '空库状态' }));
      box.appendChild(el('p', { class: 'big', text: type === 'website' ? '网站目录正在整理' : '软件目录正在整理' }));
      box.appendChild(
        el('p', {
          text: '确认用途与来源后，条目会在这里呈现',
        })
      );
      box.appendChild(
        el('div', { class: 'cta-row' }, [
          el('a', { class: 'btn ghost sm', href: type === 'website' ? '/software' : '/websites' }, [
            el('span', { text: type === 'website' ? '找软件' : '找网站' }),
            el('span', { class: 'knob' }, [el('span', { class: 'dot' })]),
          ]),
        ])
      );
    }
    results.appendChild(box);
  }

  function renderPagination(state, data) {
    pager.textContent = '';
    if (data.totalPages <= 1) return;
    const makeLink = (label, page, options) => {
      const opts = options || {};
      const node = el(opts.current || opts.disabled ? 'span' : 'a', {
        href: urlFor(Object.assign({}, state, { page })),
        class: opts.current ? 'current' : opts.disabled ? 'disabled' : '',
        text: label,
        'aria-current': opts.current ? 'page' : null,
        'aria-disabled': opts.disabled ? 'true' : null,
      });
      if (!opts.current && !opts.disabled) {
        node.addEventListener('click', (event) => {
          event.preventDefault();
          navigate(Object.assign({}, state, { page }), false, { focus: true });
        });
      }
      return node;
    };
    pager.appendChild(makeLink('上一页', Math.max(1, state.page - 1), { disabled: state.page <= 1 }));
    const start = Math.max(1, Math.min(state.page - 2, data.totalPages - 4));
    const end = Math.min(data.totalPages, start + 4);
    for (let page = start; page <= end; page += 1) {
      pager.appendChild(makeLink(String(page), page, { current: page === state.page }));
    }
    pager.appendChild(makeLink('下一页', Math.min(data.totalPages, state.page + 1), { disabled: state.page >= data.totalPages }));
  }

  let renderSeq = 0;
  let renderAbort = null;

  async function render(state, options) {
  const opts = options || {};
    // 连续筛选时只让最后一次请求写回 DOM：旧请求先中止，序号再兜底。
    renderSeq += 1;
    const seq = renderSeq;
    if (renderAbort) renderAbort.abort();
    renderAbort = typeof AbortController === 'function' ? new AbortController() : null;
    syncForm(state);
    renderNote(state);
    results.textContent = '';
    pager.textContent = '';
    // 真实等待超过 260ms 才显示立方加载器，快请求不闪。
    const stopLoading = window.SYEffect
      ? window.SYEffect.showLoading(status, '正在读取资源库…')
      : null;
    if (!stopLoading) status.textContent = '正在读取资源库…';
    try {
      const params = buildQuery(state);
      if (state.sort === 'random') {
        params.set('sort', 'random');
        params.set('seed', seed);
      }
      params.set('pageSize', String(PAGE_SIZE));
      const endpoint = `/api/resources?${params.toString()}`;
      const data = await api(endpoint, renderAbort ? { signal: renderAbort.signal } : undefined);
      if (seq !== renderSeq) return;
      if (stopLoading) stopLoading();
      const hasFilters = Boolean(state.sub || state.traits || state.q || state.category || state.platform || state.sort !== 'random');
      if (+state.page===1) window.dispatchEvent(new CustomEvent('sy:result',{detail:{term:state.q,empty:!data.total}}));
      status.textContent = data.total === 0 ? '共 0 条' : `共 ${data.total} 条 · 第 ${data.page} / ${data.totalPages} 页`;
      if (!data.items.length) {
        renderEmpty(state, hasFilters);
        return;
      }
      for (const item of data.items) results.appendChild(resourceCard(item));
      if (window.SYEffect) window.SYEffect.refresh(results);
      renderPagination(state, data);
      rememberListHref();
      if (opts.scroll) scrollToResults();
      if (opts.focus) focusResultsHeading();
    } catch (error) {
      if (seq !== renderSeq || (error && error.name === 'AbortError')) return;
      if (stopLoading) stopLoading();
      status.textContent = '读取失败';
      results.textContent = '';
      const retry = el('button', { type: 'button', class: 'btn sm' }, [
        el('span', { text: '重试' }),
        el('span', { class: 'knob' }, [el('span', { class: 'dot' })]),
      ]);
      retry.addEventListener('click', () => render(readState()));
      results.appendChild(
        el('div', { class: 'empty' }, [
          el('p', { class: 'big', text: type === 'website' ? '网站列表暂时无法载入' : '软件列表暂时无法载入' }),
          el('p', { text: '请稍后重试' }),
          el('div', { class: 'cta-row' }, [retry]),
        ])
      );
    }
  }

  function syncSearchFloat() {
    const wrap = document.querySelector('.search-float');
    const input = document.getElementById('q');
    if (!wrap || !input) return;
    const update = () => wrap.classList.toggle('has-value', Boolean(input.value.trim()));
    input.addEventListener('input', update);
    input.addEventListener('change', update);
    update();
  }

  async function init() {
    syncSearchFloat();
    try {
      const [data,groups] = await Promise.all([api('/api/categories'),api('/api/catalog/facets?type='+type).catch(()=>({items:[]}))]);
      facets=groups.items;
      categories = data.items || [];
      for (const category of categories) {
        categorySelect.appendChild(el('option', { value: category.slug, text: category.name }));
      }
    } catch {
      toast('分类读取失败，仍可按关键词浏览', 'error');
    }
    const state = readState();
    if (state.page > 1) {
      const params = buildQuery(state);
      if (state.sort === 'random') {
        params.set('sort', 'random');
        params.set('seed', seed);
      }
      params.set('pageSize', String(PAGE_SIZE));
      try {
        const probe = await api(`/api/resources?${params.toString()}`);
        if (state.page > probe.totalPages) state.page = probe.totalPages;
      } catch {
        /* fall through to normal render */
      }
    }
    render(state, { scroll: state.page > 1 });

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      navigate(
        {
          q: qInput.value.trim().slice(0, 80),
          traits: readState().traits,
          sub: readState().category===categorySelect.value ? readState().sub : '',
          category: categorySelect.value,
          sort: sortSelect.value,
          platform: platformSelect ? platformSelect.value : '',
          page: 1,
        },
        false
      );
    });
    for (const select of [categorySelect, sortSelect, platformSelect]) {
      if (!select) continue;
      select.addEventListener('change', () => {
        navigate(
          {
            q: qInput.value.trim().slice(0, 80),
            traits: readState().traits,
          sub: readState().category===categorySelect.value ? readState().sub : '',
          category: categorySelect.value,
            sort: sortSelect.value,
            platform: platformSelect ? platformSelect.value : '',
            page: 1,
          },
          false, {stay:true}
        );
      });
    }
    window.addEventListener('popstate', () => render(readState(), { scroll: false }));
  }

  init();
})();
