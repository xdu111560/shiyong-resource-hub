/* 首页：统一搜索网站与软件 + 随机发现列表。
   查询与地址栏同步（q/type/page），复用 /api/resources；无数据时不构造示意条目。 */
(function () {
  'use strict';
  const seed = window.SY.randomSeed();
  const { api, el, resourceCard, isReducedMotion } = window.SY;
  const form = document.getElementById('home-search');
  const input = document.getElementById('home-q');
  const typeSelect = document.getElementById('home-type');
  const host = document.getElementById('latest-list');
  const count = document.getElementById('results-count');
  const note = document.getElementById('results-note');
  const pager = document.getElementById('results-pager');
  const resultsSection = document.getElementById('latest');
  const LATEST_PAGE_SIZE = 9;
  const SEARCH_PAGE_SIZE = 6;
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
    document.getElementById('results-title').textContent = state.topic ? (topics.get(state.topic) || '工具合集') : searching ? '搜索结果' : '随机发现';
    const mySeq = ++seq;
    if (controller) controller.abort();
    controller = new AbortController();
    host.setAttribute('aria-busy', 'true');
    count.textContent = '正在读取…';
    const pageSize = searching ? SEARCH_PAGE_SIZE : LATEST_PAGE_SIZE;
    const skelTimer = window.setTimeout(() => {
      if (mySeq !== seq) return;
      host.textContent = '';
      for (let s = 0; s < pageSize; s += 1) {
        host.appendChild(el('div', { class: 'res-skeleton', 'aria-hidden': 'true' }, [
          el('div', { class: 'skel-row' }, [el('span', { class: 'skel-icon' }), el('span', { class: 'skel-title' })]),
          el('span', { class: 'skel-line' }),
          el('span', { class: 'skel-line is-short' }),
        ]));
      }
    }, 220);
    try {
      const params = new URLSearchParams({ pageSize: String(pageSize) });
      if (!searching) params.set('omitFeatured','1');
      if (!state.q && !state.topic) {
        params.set('sort', 'random');
        params.set('seed', seed);
      }
      if (state.topic) params.set('topic', state.topic);
      if (state.q) params.set('q', state.q);
      if (state.type) params.set('type', state.type);
      if (state.page > 1) params.set('page', String(state.page));
      const data = await api('/api/resources?' + params.toString(), { signal: controller.signal });
      window.clearTimeout(skelTimer);
      if (mySeq !== seq) return;
      host.textContent = '';
      host.setAttribute('aria-busy', 'false');
      count.textContent = (hasFilters(state) ? '找到 ' : '共 ') + data.total + ' 条';
      if (+state.page===1) window.dispatchEvent(new CustomEvent('sy:result',{detail:{term:state.q,empty:!data.total}}));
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
      window.clearTimeout(skelTimer);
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
      closeSuggest();
      apply({ q: input.value.trim().slice(0, 80), type: typeSelect.value, page: 1 }, { scroll: true });
    });
    typeSelect.addEventListener('change', () => {
      if (input.value.trim() && !suggestPanel.hidden) scheduleSuggest();
      apply({ q: input.value.trim().slice(0, 80), type: typeSelect.value, page: 1 }, { scroll: true });
    });
  }

  /* ---------- R4: Pointer-reactive blue-cyan search border & idle example rotation ---------- */
  const poda = form ? form.querySelector('.sy-search-poda') : null;
  if (poda && window.matchMedia) {
    const fine = window.matchMedia('(hover: hover) and (pointer: fine)');
    const clearGlow = () => {
      poda.style.removeProperty('--sx');
      poda.style.removeProperty('--sy');
      poda.classList.remove('is-lit');
    };
    poda.addEventListener('pointermove', (event) => {
      if (!fine.matches || isReducedMotion() || event.pointerType === 'touch') return;
      const rect = poda.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      poda.style.setProperty('--sx', `${(event.clientX - rect.left).toFixed(1)}px`);
      poda.style.setProperty('--sy', `${(event.clientY - rect.top).toFixed(1)}px`);
      poda.classList.add('is-lit');
    }, { passive: true });
    poda.addEventListener('pointerleave', clearGlow, { passive: true });
    document.addEventListener('visibilitychange', () => { if (document.hidden) clearGlow(); });
  }

  const EXAMPLES_DESKTOP = [
    '名称或用途，如：画流程图',
    '试试：传文件、局域网互传',
    '试试：开源免费剪视频',
    '试试：谷歌浏览器',
    '试试：本地 AI 模型',
  ];
  const EXAMPLES_MOBILE = [
    '搜工具：画流程图',
    '试试：传文件互传',
    '试试：免费剪视频',
    '试试：谷歌浏览器',
    '试试：本地 AI',
  ];
  const mqNarrow = window.matchMedia('(max-width: 480px)');
  const currentExamples = () => (mqNarrow && mqNarrow.matches ? EXAMPLES_MOBILE : EXAMPLES_DESKTOP);
  let exampleIdx = 0;
  let exampleTimer = 0;
  function stopExamples() {
    if (exampleTimer) { window.clearInterval(exampleTimer); exampleTimer = 0; }
  }
  function syncExamples() {
    stopExamples();
    if (!input || isReducedMotion() || document.hidden || document.activeElement === input || input.value) {
      if (input && !input.value && isReducedMotion()) input.placeholder = '名称或用途';
      return;
    }
    const list = currentExamples();
    input.placeholder = list[exampleIdx % list.length];
    exampleTimer = window.setInterval(() => {
      if (!input || document.hidden || document.activeElement === input || input.value || isReducedMotion()) {
        stopExamples();
        return;
      }
      const activeList = currentExamples();
      exampleIdx = (exampleIdx + 1) % activeList.length;
      input.placeholder = activeList[exampleIdx];
    }, 3400);
  }
  if (input) {
    input.addEventListener('focus', stopExamples);
    input.addEventListener('input', stopExamples);
    input.addEventListener('blur', syncExamples);
    document.addEventListener('visibilitychange', syncExamples);
    const mqReduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (mqReduce && mqReduce.addEventListener) mqReduce.addEventListener('change', syncExamples);
    if (mqNarrow && mqNarrow.addEventListener) mqNarrow.addEventListener('change', syncExamples);
    syncExamples();
  }

  /* ---------- R5: Live grouped search suggestions (IME-safe, 250ms debounce, abortable) ---------- */
  const suggestPanel = el('div', {
    class: 'sy-suggest-panel',
    id: 'home-suggest',
    role: 'listbox',
    'aria-label': '搜索建议',
    hidden: true,
  });
  if (form && poda) {
    const row = form.querySelector('.home-search-row');
    if (row) row.appendChild(suggestPanel);
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', 'home-suggest');
    input.setAttribute('aria-expanded', 'false');
  }

  let suggestSeq = 0;
  let suggestTimer = 0;
  let suggestAbort = null;
  let composing = false;
  let activeIdx = -1;

  function suggestOptions() {
    return Array.from(suggestPanel.querySelectorAll('[role="option"]'));
  }

  function setActiveOption(idx) {
    const opts = suggestOptions();
    activeIdx = idx;
    opts.forEach((node, i) => {
      const selected = i === idx;
      node.setAttribute('aria-selected', String(selected));
      node.classList.toggle('is-active', selected);
    });
    if (idx >= 0 && opts[idx]) {
      input.setAttribute('aria-activedescendant', opts[idx].id);
      opts[idx].scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function closeSuggest() {
    window.clearTimeout(suggestTimer);
    if (suggestAbort) { suggestAbort.abort(); suggestAbort = null; }
    suggestPanel.hidden = true;
    input && input.setAttribute('aria-expanded', 'false');
    input && input.removeAttribute('aria-activedescendant');
    activeIdx = -1;
  }

  function renderSuggestResults(queryText, items) {
    suggestPanel.textContent = '';
    activeIdx = -1;
    const websites = items.filter((x) => x.type === 'website');
    const software = items.filter((x) => x.type === 'software');
    let optIndex = 0;

    const appendGroup = (label, list) => {
      if (!list.length) return;
      suggestPanel.appendChild(el('div', { class: 'sy-suggest-group', text: label }));
      for (const item of list) {
        const href = '/resources/' + item.id;
        const opt = el(
          'a',
          {
            class: 'sy-suggest-item',
            id: `home-suggest-opt-${optIndex++}`,
            role: 'option',
            'aria-selected': 'false',
            href,
          },
          [
            el('span', { class: 'sy-suggest-thumb' }, [window.SY.iconImage(item, 'sy-suggest-icon', 28)]),
            el('span', { class: 'sy-suggest-text' }, [
              el('span', { class: 'sy-suggest-name', text: item.name }),
              el('span', { class: 'sy-suggest-summary', text: (item.summary || '暂无简介').trim() }),
            ]),
          ]
        );
        opt.addEventListener('click', () => {
          try {
            const retState = { q: queryText, type: typeSelect.value, page: 1 };
            sessionStorage.setItem('sy:resourceReturn', JSON.stringify({ id: String(item.id), type: item.type, href: urlFor(retState) }));
          } catch {}
        });
        suggestPanel.appendChild(opt);
      }
    };

    if (!items.length) {
      const emptyBox = el('div', { class: 'sy-suggest-empty' }, [
        el('span', { text: `没有直接匹配「${queryText}」的建议，按回车可查看完整搜索，或 ` }),
        (() => {
          const aiLink = el('a', { class: 'ai-ask', href: '/ai', text: '✦ 交给拾用 AI' });
          aiLink.addEventListener('click', () => {
            try { sessionStorage.setItem('sy:ai-draft', queryText); } catch {}
          });
          return aiLink;
        })(),
      ]);
      suggestPanel.appendChild(emptyBox);
    } else {
      appendGroup('网站', websites);
      appendGroup('软件', software);
    }

    const submitAll = el(
      'button',
      {
        type: 'button',
        class: 'sy-suggest-footer',
        id: `home-suggest-opt-${optIndex++}`,
        role: 'option',
        'aria-selected': 'false',
      },
      [
        el('span', { text: `搜索全部「${queryText}」结果` }),
        window.SY.svgIcon ? window.SY.svgIcon('arrowRight', 14) : null,
      ]
    );
    submitAll.addEventListener('click', () => {
      closeSuggest();
      apply({ q: queryText, type: typeSelect.value, page: 1 }, { scroll: true });
    });
    suggestPanel.appendChild(submitAll);
    suggestPanel.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  async function fetchSuggest(queryText) {
    const mySeq = ++suggestSeq;
    if (suggestAbort) suggestAbort.abort();
    suggestAbort = new AbortController();
    const qs = new URLSearchParams({ q: queryText, pageSize: '6', suggest: '1' });
    if (typeSelect.value) qs.set('type', typeSelect.value);
    try {
      const data = await api('/api/resources?' + qs.toString(), { signal: suggestAbort.signal });
      if (mySeq !== suggestSeq || document.activeElement !== input) return;
      renderSuggestResults(queryText, Array.isArray(data.items) ? data.items : []);
    } catch (error) {
      if (mySeq !== suggestSeq || (error && error.name === 'AbortError')) return;
      suggestPanel.textContent = '';
      suggestPanel.appendChild(el('p', { class: 'sy-suggest-empty', text: '建议暂时无法读取，仍可直接按回车提交搜索' }));
      suggestPanel.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    }
  }

  function scheduleSuggest() {
    window.clearTimeout(suggestTimer);
    const q = input.value.trim().slice(0, 80);
    if (!q) {
      closeSuggest();
      return;
    }
    suggestTimer = window.setTimeout(() => fetchSuggest(q), 250);
  }

  if (input) {
    input.addEventListener('compositionstart', () => { composing = true; window.clearTimeout(suggestTimer); });
    input.addEventListener('compositionend', () => { composing = false; scheduleSuggest(); });
    input.addEventListener('blur', () => { composing = false; });
    input.addEventListener('input', () => { if (!composing) scheduleSuggest(); });
    input.addEventListener('keydown', (event) => {
      if (suggestPanel.hidden) return;
      const opts = suggestOptions();
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (opts.length) setActiveOption((activeIdx + 1) % opts.length);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (opts.length) setActiveOption((activeIdx - 1 + opts.length) % opts.length);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeSuggest();
      } else if (event.key === 'Enter' && activeIdx >= 0 && opts[activeIdx]) {
        event.preventDefault();
        opts[activeIdx].click();
      }
    });
    document.addEventListener('pointerdown', (event) => {
      if (suggestPanel.hidden) return;
      if (form && form.contains(event.target)) return;
      closeSuggest();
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
  const TOPIC_SVG = {
    ai: {
      accent: 'ai',
      shapes: [
        ['circle', { cx: '6', cy: '7', r: '2.2', fill: '#7ea2ff' }],
        ['circle', { cx: '18', cy: '6', r: '2.2', fill: '#a78bfa' }],
        ['circle', { cx: '12', cy: '12', r: '2.8', fill: '#c4b5fd' }],
        ['circle', { cx: '7', cy: '18', r: '2.2', fill: '#66e6d4' }],
        ['circle', { cx: '18', cy: '17', r: '2.2', fill: '#7ea2ff' }],
        ['path', { d: 'M8 8.2 10.2 10.4M16 7.5 13.8 10.2M10.4 13.9 8.4 16.3M14 13.6 16.3 15.6', stroke: '#9db8ff', 'stroke-width': '1.5', 'stroke-linecap': 'round' }],
      ],
    },
    diagram: {
      accent: 'diagram',
      shapes: [
        ['rect', { x: '3.5', y: '4', width: '8', height: '8', rx: '2.2', fill: 'rgba(255,119,183,.28)', stroke: '#ff7eb8', 'stroke-width': '1.6' }],
        ['circle', { cx: '16.5', cy: '15.5', r: '4.5', fill: 'rgba(255,163,102,.28)', stroke: '#ffab73', 'stroke-width': '1.6' }],
        ['path', { d: 'M11.5 8h4a2 2 0 0 1 2 2v1', stroke: '#ffd0b0', 'stroke-width': '1.5', 'stroke-linecap': 'round', fill: 'none' }],
      ],
    },
    dev: {
      accent: 'dev',
      shapes: [
        ['rect', { x: '3', y: '4', width: '18', height: '16', rx: '3', fill: 'rgba(56,189,248,.16)', stroke: '#5cd6e6', 'stroke-width': '1.5' }],
        ['path', { d: 'm7.5 9.5 3 2.5-3 2.5M12.5 14.5h4', stroke: '#66e6d4', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }],
      ],
    },
    play: {
      accent: 'play',
      shapes: [
        ['rect', { x: '4', y: '5', width: '4', height: '4', rx: '1', fill: '#c084fc' }],
        ['rect', { x: '10', y: '5', width: '4', height: '4', rx: '1', fill: '#f472b6' }],
        ['rect', { x: '16', y: '5', width: '4', height: '4', rx: '1', fill: '#c084fc' }],
        ['rect', { x: '7', y: '10', width: '4', height: '4', rx: '1', fill: '#f472b6' }],
        ['rect', { x: '13', y: '10', width: '4', height: '4', rx: '1', fill: '#e879f9' }],
        ['rect', { x: '4', y: '15', width: '4', height: '4', rx: '1', fill: '#a855f7' }],
        ['rect', { x: '10', y: '15', width: '4', height: '4', rx: '1', fill: '#fb7185' }],
        ['rect', { x: '16', y: '15', width: '4', height: '4', rx: '1', fill: '#a855f7' }],
      ],
    },
  };

  function topicGraphic(key) {
    const def = TOPIC_SVG[key] || TOPIC_SVG.dev;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '24');
    svg.setAttribute('height', '24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'topic-card-svg');
    for (const [tag, attrs] of def.shapes) {
      const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      svg.appendChild(node);
    }
    return svg;
  }

  const topics = new Map();
  const shelf = document.getElementById('topic-links');
  const dailySection = document.getElementById('daily-discovery');
  const dailyDateEl = document.getElementById('daily-date');
  const dailyGridEl = document.getElementById('daily-grid');
  const rankingsSection = document.getElementById('rankings');
  const rankingsTabsEl = document.getElementById('rankings-tabs');
  const rankingsMetricEl = document.getElementById('rankings-metric');
  const rankingsBodyEl = document.getElementById('rankings-body');

  const PRICING_SHORT = { free: '免费', freemium: '基础免费', paid: '付费', unknown: '待核验' };
  let rankingsData = null;
  let activeRankWindow = 'week';

  function bindReturnOnClick(linkNode, item) {
    linkNode.addEventListener('click', () => {
      try {
        sessionStorage.setItem('sy:resourceReturn', JSON.stringify({ id: String(item.id), type: item.type, href: location.pathname + location.search }));
      } catch { /* ignore */ }
    });
  }

  function renderDailyDiscovery(daily) {
    if (!dailySection || !dailyGridEl) return;
    dailyGridEl.textContent = '';
    const items = (daily && Array.isArray(daily.items)) ? daily.items : [];
    if (!items.length) {
      dailySection.hidden = true;
      return;
    }
    dailySection.hidden = false;
    if (dailyDateEl && daily.date) {
      dailyDateEl.textContent = `${daily.date} · 北京时间`;
    }
    for (const item of items) {
      const href = `/resources/${item.id}`;
      const img = window.SY.iconImage(item, 'daily-icon-img', 44);
      const catName = item.category ? item.category.name : (item.type === 'website' ? '网站' : '软件');
      const priceText = PRICING_SHORT[(item.pricing && item.pricing.type) || 'unknown'] || '待核验';
      const link = el('a', { class: 'daily-card-link', href, draggable: 'false' }, [
        el('div', { class: 'daily-card-head' }, [
          el('span', { class: 'daily-icon-box' }, [img]),
          el('div', { class: 'daily-card-title-wrap' }, [
            el('h3', { class: 'daily-card-title', text: item.name }),
            el('div', { class: 'daily-card-tags' }, [
              el('span', { class: 'badge res-type-badge', text: item.type === 'website' ? '网站' : '软件' }),
              el('span', { class: 'daily-cat-label', text: catName }),
              el('span', { class: 'daily-price-label', text: priceText }),
            ]),
          ]),
        ]),
        el('p', { class: 'daily-card-blurb', text: item.blurb || item.summary || '查看详细介绍与官方入口' }),
      ]);
      bindReturnOnClick(link, item);
      const card = el('article', { class: 'daily-card', 'data-res-id': String(item.id) }, [link]);
      if (window.SY.applyBrandTint) window.SY.applyBrandTint(card, img);
      if (window.SY.library) {
        const save = el('button', {
          class: 'quick-save',
          type: 'button',
          'aria-pressed': 'false',
          'aria-label': '收藏 ' + (item.name || '资源'),
        });
        window.SY.library.bindFavoriteButton(save, item.id, item.name || '资源');
        card.append(save);
      }
      dailyGridEl.append(card);
    }
  }

  function renderRankingsWindow(windowKey) {
    if (!rankingsSection || !rankingsBodyEl || !rankingsData) return;
    const windows = rankingsData.windows || {};
    const win = windows[windowKey] || windows.week || windows.month || windows.all;
    if (!win) {
      rankingsSection.hidden = true;
      return;
    }
    activeRankWindow = win.key;
    if (rankingsTabsEl) {
      for (const tab of rankingsTabsEl.querySelectorAll('[data-rank-window]')) {
        const selected = tab.dataset.rankWindow === activeRankWindow;
        tab.setAttribute('aria-selected', String(selected));
        tab.setAttribute('tabindex', selected ? '0' : '-1');
      }
    }
    const minUsers = Number(rankingsData.minUsers || 3);
    if (rankingsMetricEl) {
      rankingsMetricEl.textContent = `统计指标：${win.metric}（至少 ${minUsers} 位有效用户收藏上榜，不含重复与封禁账号）`;
    }
    rankingsBodyEl.textContent = '';

    if (win.items && win.items.length) {
      const list = el('ol', { class: 'rankings-list' });
      win.items.forEach((item, idx) => {
        const rank = idx + 1;
        const href = `/resources/${item.id}`;
        const img = window.SY.iconImage(item, 'rank-icon-img', 36);
        const catName = item.category ? item.category.name : (item.type === 'website' ? '网站' : '软件');
        const link = el('a', { class: 'rank-item-link', href, draggable: 'false' }, [
          el('span', { class: `rank-num${rank <= 3 ? ` is-top-${rank}` : ''}`, text: String(rank) }),
          el('span', { class: 'rank-icon-box' }, [img]),
          el('div', { class: 'rank-info' }, [
            el('div', { class: 'rank-title-row' }, [
              el('strong', { class: 'rank-name', text: item.name }),
              el('span', { class: 'rank-cat', text: catName }),
            ]),
            el('p', { class: 'rank-summary', text: (item.summary || '').trim() || '查看详细介绍与官方入口' }),
          ]),
          el('span', { class: 'rank-count-pill', text: `${item.favoriteCount} 人收藏` }),
        ]);
        bindReturnOnClick(link, item);
        const li = el('li', { class: 'rank-item', 'data-res-id': String(item.id) }, [link]);
        if (window.SY.library) {
          const save = el('button', {
            class: 'quick-save rank-save',
            type: 'button',
            'aria-pressed': 'false',
            'aria-label': '收藏 ' + (item.name || '资源'),
          });
          window.SY.library.bindFavoriteButton(save, item.id, item.name || '资源');
          li.append(save);
        }
        list.append(li);
      });
      rankingsBodyEl.append(list);
      return;
    }

    // Real empty state: never fabricate popularity; optionally show separate labeled editor picks.
    const emptyBox = el('div', { class: 'rankings-empty' }, [
      el('p', { class: 'rankings-empty-title', text: `${win.label}暂无达到 ${minUsers} 人收藏门槛的上榜工具` }),
      el('p', { class: 'rankings-empty-sub', text: '榜单完全按真实有效用户的独立收藏记录统计，不虚构热度。登录后点爱心收藏你喜欢的工具即可参与统计。' }),
    ]);
    rankingsBodyEl.append(emptyBox);

    const picks = Array.isArray(rankingsData.editorPicks) ? rankingsData.editorPicks : [];
    if (picks.length) {
      const wrap = el('div', { class: 'rankings-editor-fallback' }, [
        el('div', { class: 'rankings-editor-head' }, [
          el('strong', { text: '编辑精选（另列参考，非自然热度榜）' }),
          el('span', { text: '按人工核验与实用度推荐' }),
        ]),
      ]);
      const grid = el('div', { class: 'rankings-editor-grid' });
      for (const item of picks.slice(0, 6)) {
        const href = `/resources/${item.id}`;
        const img = window.SY.iconImage(item, 'rank-icon-img', 32);
        const a = el('a', { class: 'rankings-editor-chip', href }, [
          el('span', { class: 'rank-icon-box is-sm' }, [img]),
          el('span', { class: 'rankings-editor-copy' }, [
            el('strong', { text: item.name }),
            el('span', { text: item.category ? item.category.name : (item.type === 'website' ? '网站' : '软件') }),
          ]),
        ]);
        bindReturnOnClick(a, item);
        grid.append(a);
      }
      wrap.append(grid);
      rankingsBodyEl.append(wrap);
    }
  }

  if (rankingsTabsEl) {
    const tabBtns = Array.from(rankingsTabsEl.querySelectorAll('[data-rank-window]'));
    tabBtns.forEach((btn, idx) => {
      btn.addEventListener('click', () => renderRankingsWindow(btn.dataset.rankWindow));
      btn.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const next = tabBtns[(idx + (e.key === 'ArrowRight' ? 1 : tabBtns.length - 1)) % tabBtns.length];
        next.focus();
        renderRankingsWindow(next.dataset.rankWindow);
      });
    });
  }

  function loadDiscovery() {
    if (shelf) shelf.textContent = '';
    const hot = document.getElementById('popular-links');
    if (hot) hot.textContent = '';
    api('/api/discovery').then(data=>{
      for (const {key,label,total} of (data.topics || [])) {
        topics.set(key,label);
        const card = el(
          'a',
          {
            class: `topic-card is-${key}`,
            href: '/?topic=' + encodeURIComponent(key),
          },
          [
            el('span', { class: 'topic-card-icon' }, [topicGraphic(key)]),
            el('span', { class: 'topic-card-copy' }, [
              el('span', { class: 'topic-card-title', text: label }),
              el('span', { class: 'topic-card-count', text: `${total} 款` }),
            ]),
          ]
        );
        shelf.append(card);
      }
      const current = readState();
      if (topics.has(current.topic)) {
        document.getElementById('results-title').textContent = topics.get(current.topic);
        renderNote(current,host.querySelector('.empty') ? 0 : 1);
      }
      if (data.popular && data.popular.length && hot) {
        hot.append(el('strong',{text:'收藏榜'}));
        for (const item of data.popular) hot.append(el('a',{href:'/resources/'+item.id,text:item.name}));
      }
      if (data.daily) renderDailyDiscovery(data.daily);
      if (data.rankings && rankingsSection) {
        rankingsData = data.rankings;
        rankingsSection.hidden = false;
        const defaultWin = data.rankings.windows?.week?.items?.length
          ? 'week'
          : data.rankings.windows?.month?.items?.length
            ? 'month'
            : data.rankings.windows?.all?.items?.length
              ? 'all'
              : 'week';
        renderRankingsWindow(defaultWin);
      }
    }).catch(()=>{
      if (dailySection && dailyGridEl) {
        dailySection.hidden = false;
        dailyGridEl.textContent = '';
        const retry = el('button', { type: 'button', class: 'btn-line sm', text: '重试加载' });
        retry.addEventListener('click', loadDiscovery);
        dailyGridEl.append(el('div', { class: 'rankings-empty' }, [
          el('p', { class: 'rankings-empty-title', text: '今日发现与榜单暂时无法加载' }),
          retry,
        ]));
      }
    });
  }
  loadDiscovery();

  // R4.2: Independent sponsored placements (default OFF; hidden when disabled or empty)
  (function loadSponsors() {
    const sec = document.getElementById('commercial-sponsors');
    const grid = document.getElementById('sponsors-grid');
    if (!sec || !grid) return;
    fetch('/api/commercial/sponsors', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data || !data.enabled || !Array.isArray(data.items) || !data.items.length) {
          sec.hidden = true;
          return;
        }
        grid.textContent = '';
        for (const sp of data.items) {
          grid.append(
            el('a', { class: 'sponsor-card', href: sp.targetUrl, target: '_blank', rel: 'sponsored noopener noreferrer' }, [
              el('div', { class: 'sponsor-card-head' }, [
                el('strong', { text: sp.title }),
                el('span', { class: 'sponsor-badge', text: sp.badgeLabel || '赞助' }),
              ]),
              el('p', { text: sp.summary }),
            ])
          );
        }
        sec.hidden = false;
      })
      .catch(() => { sec.hidden = true; });
  })();

  /* ---------- R2.4: Personalized "为你推荐" (logged-in only, zero device fingerprinting) ---------- */
  const forYouSection = document.getElementById('for-you');
  const forYouEditBtn = document.getElementById('for-you-edit-btn');
  const forYouToggleBtn = document.getElementById('for-you-toggle-btn');
  const forYouStatusEl = document.getElementById('for-you-status');
  const forYouPrefsForm = document.getElementById('for-you-prefs');
  const forYouBodyEl = document.getElementById('for-you-body');

  const PREF_PLATFORMS = [
    ['windows', 'Windows'],
    ['macos', 'macOS'],
    ['linux', 'Linux'],
    ['android', 'Android'],
    ['ios', 'iOS'],
  ];
  const PREF_GOALS = [
    ['office', '日常办公'],
    ['dev', '编程开发'],
    ['design', '画图设计'],
    ['media', '影音创作'],
    ['study', '学习研究'],
    ['play', '休闲解压'],
    ['privacy', '隐私安全'],
  ];

  let forYouSeq = 0;
  let forYouBusy = false;
  let cachedCategories = null;
  let currentForYouData = null;

  function visitorKey() {
    return (window.SY.visitor && window.SY.visitor.current && window.SY.visitor.current()?.publicId) || '';
  }

  async function ensureCategories() {
    if (cachedCategories) return cachedCategories;
    try {
      const data = await api('/api/categories');
      cachedCategories = Array.isArray(data.items) ? data.items : (Array.isArray(data) ? data : []);
    } catch {
      cachedCategories = [];
    }
    return cachedCategories;
  }

  async function prefCall(path, options) {
    if (window.SY.library && typeof window.SY.library.call === 'function') {
      return window.SY.library.call(path, options);
    }
    const opts = options || {};
    const method = opts.method || 'GET';
    const headers = { ...(opts.headers || {}) };
    if (method !== 'GET') {
      headers['x-csrf-token'] = (window.SY.visitor && window.SY.visitor.state.session?.csrf) || '';
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch('/api' + path, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...opts,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || '操作失败，请重试');
    return data;
  }

  function buildChipGroup(title, entries, selectedSet, groupName) {
    const row = el('div', { class: 'pref-group' }, [
      el('span', { class: 'pref-group-label', text: title }),
    ]);
    const list = el('div', { class: 'pref-chip-group', role: 'group', 'aria-label': title });
    for (const [value, label] of entries) {
      const pressed = selectedSet.has(value);
      const chip = el('button', {
        type: 'button',
        class: 'pref-chip',
        'aria-pressed': String(pressed),
        dataset: { prefGroup: groupName, prefValue: value },
        text: label,
      });
      chip.addEventListener('click', () => {
        const next = chip.getAttribute('aria-pressed') !== 'true';
        chip.setAttribute('aria-pressed', String(next));
      });
      list.append(chip);
    }
    row.append(list);
    return row;
  }

  async function openPrefEditor(prefs) {
    if (!forYouPrefsForm) return;
    const cats = await ensureCategories();
    const p = prefs || { platforms: [], categories: [], goals: [], freeOnly: false };
    forYouPrefsForm.textContent = '';
    forYouPrefsForm.append(
      el('p', { class: 'pref-hint', text: '仅根据你主动勾选的偏好与已收藏工具生成推荐，不采集设备指纹，随时可关闭或重置。' }),
      buildChipGroup('常用系统', PREF_PLATFORMS, new Set(p.platforms || []), 'platforms'),
      buildChipGroup('使用用途', PREF_GOALS, new Set(p.goals || []), 'goals')
    );
    if (cats.length) {
      forYouPrefsForm.append(
        buildChipGroup('兴趣分类', cats.map((c) => [c.slug, c.name]), new Set(p.categories || []), 'categories')
      );
    }
    const freeInput = el('input', { type: 'checkbox', id: 'pref-free-only' });
    freeInput.checked = Boolean(p.freeOnly);
    const freeRow = el('label', { class: 'pref-check-row', for: 'pref-free-only' }, [
      freeInput,
      el('span', { text: '仅推荐完全免费工具' }),
    ]);
    const saveBtn = el('button', { type: 'submit', class: 'btn-solid sm', text: '保存偏好' });
    const resetBtn = el('button', { type: 'button', class: 'btn-line sm', text: '重置偏好' });
    const closeBtn = el('button', { type: 'button', class: 'btn-line sm', text: '收起' });

    closeBtn.addEventListener('click', () => {
      forYouPrefsForm.hidden = true;
      if (forYouEditBtn) forYouEditBtn.setAttribute('aria-expanded', 'false');
    });

    resetBtn.addEventListener('click', async () => {
      if (forYouBusy) return;
      const key = visitorKey();
      if (!key) return;
      forYouBusy = true;
      saveBtn.disabled = true;
      resetBtn.disabled = true;
      try {
        await prefCall('/visitor/preferences', { method: 'DELETE' });
        if (key !== visitorKey()) return;
        forYouPrefsForm.hidden = true;
        if (forYouEditBtn) forYouEditBtn.setAttribute('aria-expanded', 'false');
        if (forYouStatusEl) forYouStatusEl.textContent = '已重置个性化偏好';
        await loadForYou();
      } catch (err) {
        if (key === visitorKey() && forYouStatusEl) forYouStatusEl.textContent = err.message;
      } finally {
        forYouBusy = false;
        saveBtn.disabled = false;
        resetBtn.disabled = false;
      }
    });

    forYouPrefsForm.onsubmit = async (event) => {
      event.preventDefault();
      if (forYouBusy) return;
      const key = visitorKey();
      if (!key) return;
      const collect = (group) =>
        Array.from(forYouPrefsForm.querySelectorAll(`button.pref-chip[data-pref-group="${group}"][aria-pressed="true"]`))
          .map((b) => b.dataset.prefValue);
      const payload = {
        enabled: true,
        platforms: collect('platforms'),
        goals: collect('goals'),
        categories: collect('categories'),
        freeOnly: freeInput.checked,
      };
      forYouBusy = true;
      saveBtn.disabled = true;
      resetBtn.disabled = true;
      try {
        await prefCall('/visitor/preferences', { method: 'PUT', body: payload });
        if (key !== visitorKey()) return;
        forYouPrefsForm.hidden = true;
        if (forYouEditBtn) forYouEditBtn.setAttribute('aria-expanded', 'false');
        if (forYouStatusEl) forYouStatusEl.textContent = '偏好已保存，推荐已更新';
        await loadForYou();
      } catch (err) {
        if (key === visitorKey() && forYouStatusEl) forYouStatusEl.textContent = err.message;
      } finally {
        forYouBusy = false;
        saveBtn.disabled = false;
        resetBtn.disabled = false;
      }
    };

    forYouPrefsForm.append(freeRow, el('div', { class: 'cta-row' }, [saveBtn, resetBtn, closeBtn]));
    forYouPrefsForm.hidden = false;
    if (forYouEditBtn) forYouEditBtn.setAttribute('aria-expanded', 'true');
  }

  function renderForYou(data) {
    if (!forYouSection || !forYouBodyEl) return;
    currentForYouData = data;
    forYouBodyEl.textContent = '';

    if (!data) {
      forYouSection.hidden = true;
      return;
    }

    forYouSection.hidden = false;
    const isDisabled = data.state === 'disabled';
    if (forYouToggleBtn) {
      forYouToggleBtn.textContent = isDisabled ? '开启推荐' : '关闭推荐';
    }
    if (forYouEditBtn) {
      forYouEditBtn.hidden = isDisabled;
    }

    if (isDisabled) {
      forYouPrefsForm.hidden = true;
      if (forYouEditBtn) forYouEditBtn.setAttribute('aria-expanded', 'false');
      if (forYouStatusEl) forYouStatusEl.textContent = '已关闭个性化推荐，当前展示通用首页内容。';
      const reopen = el('button', { type: 'button', class: 'btn-line sm', text: '重新开启为你推荐' });
      reopen.addEventListener('click', () => toggleForYouEnabled(true));
      forYouBodyEl.append(el('div', { class: 'for-you-collapsed' }, [
        el('span', { text: '你的个性化推荐已暂停，不会影响搜索与最近更新。' }),
        reopen,
      ]));
      return;
    }

    if (data.state === 'unconfigured') {
      if (forYouStatusEl) forYouStatusEl.textContent = '尚未设置偏好或收藏，目前展示通用首页。你可以随时自定义系统、用途和兴趣。';
      const setupBtn = el('button', { type: 'button', class: 'btn-solid sm', text: '设置我的偏好' });
      setupBtn.addEventListener('click', () => openPrefEditor(data.preferences));
      forYouBodyEl.append(el('div', { class: 'for-you-setup-card' }, [
        el('div', { class: 'for-you-setup-copy' }, [
          el('strong', { text: '定制你的「为你推荐」' }),
          el('p', { text: '勾选常用系统、用途与兴趣分类，或收藏常用工具后，这里会为你挑选最匹配的资源并注明理由。' }),
        ]),
        setupBtn,
      ]));
      return;
    }

    const items = Array.isArray(data.items) ? data.items : [];
    const prefCount = (data.preferences?.platforms?.length || 0)
      + (data.preferences?.goals?.length || 0)
      + (data.preferences?.categories?.length || 0)
      + (data.preferences?.freeOnly ? 1 : 0);
    if (forYouStatusEl) {
      const parts = [];
      if (prefCount) parts.push(`${prefCount} 项偏好`);
      if (data.favoriteCount) parts.push(`${data.favoriteCount} 条收藏`);
      forYouStatusEl.textContent = parts.length
        ? `结合你的 ${parts.join(' 与 ')} 生成（仅自己可见，不采集设备指纹）`
        : '结合你的偏好生成';
    }

    if (!items.length) {
      const adjustBtn = el('button', { type: 'button', class: 'btn-line sm', text: '调整偏好' });
      adjustBtn.addEventListener('click', () => openPrefEditor(data.preferences));
      forYouBodyEl.append(el('div', { class: 'rankings-empty' }, [
        el('p', { class: 'rankings-empty-title', text: '当前偏好组合下暂无未收藏的新推荐' }),
        el('p', { class: 'rankings-empty-sub', text: '可以放宽平台或免费筛选条件，或稍后再来看看新收录的工具。' }),
        adjustBtn,
      ]));
      return;
    }

    const grid = el('div', { class: 'for-you-grid' });
    for (const item of items) {
      const href = `/resources/${item.id}`;
      const img = window.SY.iconImage(item, 'daily-icon-img', 40);
      const catName = item.category ? item.category.name : (item.type === 'website' ? '网站' : '软件');
      const link = el('a', { class: 'daily-card-link', href, draggable: 'false' }, [
        el('div', { class: 'for-you-reason', text: item.recommendReason || '符合你的使用偏好' }),
        el('div', { class: 'daily-card-head' }, [
          el('span', { class: 'daily-icon-box' }, [img]),
          el('div', { class: 'daily-card-title-wrap' }, [
            el('h3', { class: 'daily-card-title', text: item.name }),
            el('div', { class: 'daily-card-tags' }, [
              el('span', { class: 'badge res-type-badge', text: item.type === 'website' ? '网站' : '软件' }),
              el('span', { class: 'daily-cat-label', text: catName }),
            ]),
          ]),
        ]),
        el('p', { class: 'daily-card-blurb', text: (item.summary || '').trim() || '查看详细介绍与官方入口' }),
      ]);
      bindReturnOnClick(link, item);
      const card = el('article', { class: 'daily-card for-you-card', 'data-res-id': String(item.id) }, [link]);
      if (window.SY.applyBrandTint) window.SY.applyBrandTint(card, img);
      if (window.SY.library) {
        const save = el('button', {
          class: 'quick-save',
          type: 'button',
          'aria-pressed': 'false',
          'aria-label': '收藏 ' + (item.name || '资源'),
        });
        window.SY.library.bindFavoriteButton(save, item.id, item.name || '资源');
        card.append(save);
      }
      grid.append(card);
    }
    forYouBodyEl.append(grid);
  }

  async function toggleForYouEnabled(nextEnabled) {
    if (forYouBusy) return;
    const key = visitorKey();
    if (!key) return;
    forYouBusy = true;
    if (forYouToggleBtn) forYouToggleBtn.disabled = true;
    try {
      await prefCall('/visitor/preferences', { method: 'PUT', body: { enabled: Boolean(nextEnabled) } });
      if (key !== visitorKey()) return;
      await loadForYou();
    } catch (err) {
      if (key === visitorKey() && forYouStatusEl) forYouStatusEl.textContent = err.message;
    } finally {
      forYouBusy = false;
      if (forYouToggleBtn) forYouToggleBtn.disabled = false;
    }
  }

  async function loadForYou() {
    if (!forYouSection) return;
    const mySeq = ++forYouSeq;
    const key = visitorKey();
    if (!key) {
      currentForYouData = null;
      forYouSection.hidden = true;
      if (forYouPrefsForm) forYouPrefsForm.hidden = true;
      if (forYouBodyEl) forYouBodyEl.textContent = '';
      if (forYouStatusEl) forYouStatusEl.textContent = '';
      return;
    }
    try {
      const data = await prefCall('/visitor/recommendations');
      if (mySeq !== forYouSeq || key !== visitorKey()) return;
      if (data.ownerPublicId && data.ownerPublicId !== key) return;
      renderForYou(data);
    } catch {
      if (mySeq !== forYouSeq || key !== visitorKey()) return;
      forYouSection.hidden = true;
    }
  }

  if (forYouEditBtn) {
    forYouEditBtn.addEventListener('click', () => {
      if (!forYouPrefsForm) return;
      if (!forYouPrefsForm.hidden) {
        forYouPrefsForm.hidden = true;
        forYouEditBtn.setAttribute('aria-expanded', 'false');
      } else {
        openPrefEditor(currentForYouData?.preferences);
      }
    });
  }
  if (forYouToggleBtn) {
    forYouToggleBtn.addEventListener('click', () => {
      const currentlyDisabled = currentForYouData && currentForYouData.state === 'disabled';
      toggleForYouEnabled(currentlyDisabled);
    });
  }

  if (window.SY.visitor && typeof window.SY.visitor.onChange === 'function') {
    window.SY.visitor.onChange(() => { loadForYou(); });
    if (!window.SY.visitor.state || !window.SY.visitor.state.loading) loadForYou();
  }

  const initial = readState();
  syncForm(initial);
  load(initial, { scroll: hasFilters(initial) });
})();
