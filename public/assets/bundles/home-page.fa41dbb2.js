/* filter-select.js */
/* 站内自绘单选下拉（渐进增强）
 * 原 <select>/<option> 仍是唯一的值与选项来源：本脚本只在其旁边加一个触发器与一个 role="listbox" 面板，
 * 选择后把值写回 select 并派发一次 change，原有筛选逻辑与后端接口完全不变。
 * 无 JS 时 select 保持原生可用。 */
(function () {
  const SY = (window.SY = window.SY || {});
  if (SY.filterSelect) return;

  const SELECTOR = 'select[data-filter-select]';
  const PANEL_MARGIN = 8;
  const GAP = 6;
  const MAX_HEIGHT = 280;
  const PANEL_MAX_WIDTH = 220;
  const PANEL_ID = 'filter-select-panel';

  let openInstance = null;
  const all = [];

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // 图标一律用 DOM 构造，避免 innerHTML 注入式渲染。
  function makeSvg(viewBox, width, height, pathData, strokeWidth, lineJoin, className) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', viewBox);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('aria-hidden', 'true');
    if (className) svg.setAttribute('class', className);
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', pathData);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', String(strokeWidth));
    path.setAttribute('stroke-linecap', 'round');
    if (lineJoin) path.setAttribute('stroke-linejoin', lineJoin);
    svg.appendChild(path);
    return svg;
  }
  const labelFor = (select) => {
    const explicit = select.getAttribute('aria-label');
    if (explicit) return explicit;
    const label = select.id ? document.querySelector(`label[for="${select.id}"]`) : null;
    if (label && label.textContent.trim()) return label.textContent.trim();
    return select.name || '筛选';
  };

  // 前台各页的 select 尺寸/圆角/字号各不相同（胶囊筛选、首页搜索、投稿表单），
  // 增强时把原 select 的计算样式搬到触发器上，保持各页面原有视觉，而不是套一套后台尺度。
  function measureInheritedStyle(select) {
    const cs = window.getComputedStyle(select);
    const rect = select.getBoundingClientRect();
    const borderWidth = Number.parseFloat(cs.borderTopWidth);
    const bg = cs.backgroundColor;
    return {
      height: Math.round(rect.height || Number.parseFloat(cs.height) || 0),
      width: Math.round(rect.width),
      fontSize: cs.fontSize,
      fontFamily: cs.fontFamily,
      fontWeight: cs.fontWeight,
      color: cs.color,
      borderRadius: cs.borderRadius,
      border: borderWidth > 0 ? `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}` : '1px solid transparent',
      background: bg && bg !== 'rgba(0, 0, 0, 0)' ? bg : '#fff',
      paddingLeft: Math.round(Number.parseFloat(cs.paddingLeft) || 12),
      paddingRight: Math.round(Math.max(Number.parseFloat(cs.paddingRight) || 0, 30)),
      minWidth: Number.parseFloat(cs.minWidth) || 0,
    };
  }

  // 前台各页的 select 尺寸/圆角/字号各不相同（胶囊筛选、首页搜索、投稿表单），
  // 增强时把原 select 的度量搬到触发器上，保持各页面原有视觉，而不是套一套后台尺度。
  function applyInheritedStyle(trigger, metrics, mode) {
    if (!metrics) return;
    const style = trigger.style;
    if (metrics.height > 0) style.height = `${metrics.height}px`;
    style.fontSize = metrics.fontSize;
    style.fontFamily = metrics.fontFamily;
    style.fontWeight = metrics.fontWeight;
    style.color = metrics.color;
    style.borderRadius = metrics.borderRadius;
    style.border = metrics.border;
    style.background = metrics.background;
    style.paddingLeft = `${metrics.paddingLeft}px`;
    style.paddingRight = `${metrics.paddingRight}px`;
    if (mode === 'block') {
      style.display = 'flex';
      style.width = '100%';
      style.maxWidth = '100%';
    } else {
      style.flex = '0 0 auto';
      if (metrics.width > 0) style.minWidth = `${Math.max(metrics.width, metrics.minWidth)}`;
    }
  }

  function hidePanel(inst, options) {
    if (!inst.open) return;
    inst.open = false;
    inst.panel.hidden = true;
    inst.trigger.setAttribute('aria-expanded', 'false');
    inst.trigger.removeAttribute('aria-activedescendant');
    inst.panel.textContent = '';
    if (openInstance === inst) openInstance = null;
    const focusBack = options && options.focus;
    if (focusBack) inst.trigger.focus();
  }

  function buildOptions(inst) {
    const select = inst.select;
    inst.panel.textContent = '';
    if (!select.options.length) {
      // 规格 D3：没有选项时显示空态文案，而不是一片空白（面板此时不可确认任何值）。
      const empty = document.createElement('div');
      empty.className = 'select-empty';
      empty.setAttribute('role', 'presentation');
      empty.textContent = '暂无选项';
      inst.panel.appendChild(empty);
      inst.panel.dataset.empty = 'true';
      return;
    }
    delete inst.panel.dataset.empty;
    for (let index = 0; index < select.options.length; index += 1) {
      const opt = select.options[index];
      const row = document.createElement('div');
      row.className = 'select-option';
      row.setAttribute('role', 'option');
      row.id = `${inst.panel.id}-opt-${index}`;
      row.dataset.value = opt.value;
      row.dataset.index = String(index);
      const check = document.createElement('span');
      check.className = 'select-option-check';
      check.setAttribute('aria-hidden', 'true');
      check.appendChild(makeSvg('0 0 16 16', 14, 14, 'M3 8.5 6.5 12 13 4.5', 2, 'round'));
      const text = document.createElement('span');
      text.className = 'select-option-text';
      text.textContent = opt.text;
      row.title = opt.text;
      row.append(check, text);
      if (opt.value === select.value) {
        row.classList.add('is-selected');
        row.setAttribute('aria-selected', 'true');
      } else {
        row.setAttribute('aria-selected', 'false');
      }
      inst.panel.appendChild(row);
    }
  }

  function syncTrigger(inst) {
    const select = inst.select;
    const selected = select.options[select.selectedIndex];
    const placeholder = select.dataset.placeholder || '';
    // 宿主把 select 标成 aria-busy="true" 时进入加载态：触发器显示「加载中…」并禁用（D3 加载中）。
    const busy = select.getAttribute('aria-busy') === 'true';
    inst.trigger.querySelector('.select-trigger-label').textContent = busy
      ? select.dataset.busyLabel || '加载中…'
      : selected
        ? selected.text
        : placeholder;
    inst.trigger.setAttribute('aria-label', labelFor(select));
    inst.trigger.setAttribute('aria-busy', String(busy));
    inst.trigger.disabled = select.disabled || busy;
    inst.trigger.classList.toggle('is-busy', busy);
    inst.trigger.classList.toggle('is-placeholder', !selected && !busy);
  }

  function syncSelected(inst) {
    const select = inst.select;
    for (const row of inst.panel.querySelectorAll('.select-option')) {
      const isSelected = row.dataset.value === select.value;
      row.classList.toggle('is-selected', isSelected);
      row.setAttribute('aria-selected', String(isSelected));
    }
  }

  function setActive(inst, index) {
    const rows = Array.from(inst.panel.querySelectorAll('.select-option'));
    if (!rows.length) return;
    const clamped = Math.max(0, Math.min(rows.length - 1, index));
    rows.forEach((row, i) => row.classList.toggle('is-active', i === clamped));
    const row = rows[clamped];
    inst.trigger.setAttribute('aria-activedescendant', row.id);
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < inst.panel.scrollTop) inst.panel.scrollTop = top - 4;
    else if (bottom > inst.panel.scrollTop + inst.panel.clientHeight) inst.panel.scrollTop = bottom - inst.panel.clientHeight + 4;
  }

  function position(inst) {
    const rect = inst.trigger.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    if (!rect.width || !rect.height || rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) {
      hidePanel(inst, { focus: false });
      return;
    }
    // 规格 D1：最小跟随触发器（不小于 160px），加宽上限 220px；再长的分类名靠换行，不靠加宽。
    const minWidth = Math.min(160, vw - PANEL_MARGIN * 2);
    let width = Math.max(rect.width, minWidth);
    // 上限 220px，但触发器本身更宽时以触发器宽度为准（D1「最小跟随触发器」）。
    width = Math.min(width, Math.max(PANEL_MAX_WIDTH, rect.width), vw - PANEL_MARGIN * 2);
    const left = Math.max(PANEL_MARGIN, Math.min(rect.left, vw - width - PANEL_MARGIN));
    const below = vh - rect.bottom - PANEL_MARGIN - GAP;
    const above = rect.top - PANEL_MARGIN - GAP;
    const flipUp = below < 140 && above > below;
    const maxHeight = Math.min(MAX_HEIGHT, Math.max(120, flipUp ? above : below));
    inst.panel.style.width = `${width}px`;
    inst.panel.style.left = `${left}px`;
    inst.panel.style.maxHeight = `${maxHeight}px`;
    if (flipUp) {
      inst.panel.style.top = 'auto';
      inst.panel.style.bottom = `${vh - rect.top + GAP}px`;
    } else {
      inst.panel.style.bottom = 'auto';
      inst.panel.style.top = `${rect.bottom + GAP}px`;
    }
  }

  function fitWidth(inst) {
    // 面板出现滚动条后会吃掉十几像素：按实际渲染再补足，避免中文分类名被省略号截断。
    let needed = 0;
    for (const text of inst.panel.querySelectorAll('.select-option-text')) {
      needed = Math.max(needed, text.scrollWidth - text.clientWidth);
    }
    if (needed <= 0) return;
    const vw = document.documentElement.clientWidth;
    const current = parseFloat(inst.panel.style.width) || inst.panel.getBoundingClientRect().width;
    const width = Math.min(current + needed + 2, PANEL_MAX_WIDTH, vw - PANEL_MARGIN * 2);
    if (width <= current) return;
    inst.panel.style.width = `${width}px`;
    const rect = inst.panel.getBoundingClientRect();
    if (rect.right > vw - PANEL_MARGIN) inst.panel.style.left = `${Math.max(PANEL_MARGIN, vw - width - PANEL_MARGIN)}px`;
  }

  function openPanel(inst, direction) {
    if (!inst || inst.select.disabled) return;
    const rect = inst.trigger.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    if (openInstance && openInstance !== inst) hidePanel(openInstance, { focus: false });
    buildOptions(inst);
    syncSelected(inst);
    inst.panel.hidden = false;
    inst.open = true;
    openInstance = inst;
    inst.trigger.setAttribute('aria-expanded', 'true');
    position(inst);
    fitWidth(inst);
    const rows = Array.from(inst.panel.querySelectorAll('.select-option'));
    let start = rows.findIndex((row) => row.getAttribute('aria-selected') === 'true');
    if (start < 0) start = 0;
    if (direction === 'last') start = rows.length - 1;
    setActive(inst, start);
    if (reduceMotion()) inst.panel.scrollTop = Math.max(0, rows[start].offsetTop - 4);
  }

  function commit(inst, value) {
    const select = inst.select;
    if (select.value !== value) {
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      syncTrigger(inst);
    }
    hidePanel(inst, { focus: true });
  }

  function onTriggerKeydown(event, inst) {
    const key = event.key;
    const rows = Array.from(inst.panel.querySelectorAll('.select-option'));
    const activeId = inst.trigger.getAttribute('aria-activedescendant');
    const activeIndex = rows.findIndex((row) => row.id === activeId);
    if (inst.select.disabled) return;
    if (!inst.open) {
      if (key === 'Enter' || key === ' ' || key === 'Spacebar' || key === 'ArrowDown' || key === 'ArrowUp') {
        event.preventDefault();
        openPanel(inst, key === 'ArrowUp' ? 'last' : 'first');
      }
      return;
    }
    if (key === 'Escape') {
      event.preventDefault();
      hidePanel(inst, { focus: true });
      return;
    }
    if (key === 'Tab') {
      hidePanel(inst, { focus: false });
      return;
    }
    if (key === 'ArrowDown') {
      event.preventDefault();
      setActive(inst, Math.min(rows.length - 1, activeIndex + 1));
      return;
    }
    if (key === 'ArrowUp') {
      event.preventDefault();
      setActive(inst, Math.max(0, activeIndex - 1));
      return;
    }
    if (key === 'Home') {
      event.preventDefault();
      setActive(inst, 0);
      return;
    }
    if (key === 'End') {
      event.preventDefault();
      setActive(inst, rows.length - 1);
      return;
    }
    if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
      event.preventDefault();
      const row = rows[activeIndex < 0 ? 0 : activeIndex];
      if (row) commit(inst, row.dataset.value);
    }
  }

  function enhance(select) {
    if (!select || select.dataset.filterEnhanced === '1') return null;
    const mode = select.dataset.filterSelect || '';
    // 先量后藏：隐藏后 getBoundingClientRect 只剩 1px，前台触发器会塌掉。
    const metrics = mode ? measureInheritedStyle(select) : null;
    select.dataset.filterEnhanced = '1';
    select.classList.add('select-native');

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'select-trigger';
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    const triggerLabel = document.createElement('span');
    triggerLabel.className = 'select-trigger-label';
    trigger.append(triggerLabel, makeSvg('0 0 12 8', 12, 8, 'M1 1.5 6 6.5 11 1.5', 1.6, null, 'select-trigger-icon'));

    const panel = document.createElement('div');
    panel.className = 'select-panel';
    panel.id = `${PANEL_ID}-${select.id || Math.random().toString(16).slice(2, 8)}`;
    panel.setAttribute('role', 'listbox');
    panel.hidden = true;

    if (mode) {
      trigger.classList.add('is-inherit');
      applyInheritedStyle(trigger, metrics, mode);
    }
    select.insertAdjacentElement('afterend', trigger);
    document.body.appendChild(panel);
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');
    trigger.setAttribute('aria-controls', panel.id);

    const inst = { select, trigger, panel, open: false };
    all.push(inst);
    syncTrigger(inst);

    trigger.addEventListener('click', () => {
      if (inst.open) hidePanel(inst, { focus: true });
      else openPanel(inst, 'first');
    });
    trigger.addEventListener('keydown', (event) => onTriggerKeydown(event, inst));
    panel.addEventListener('mousedown', (event) => event.preventDefault());
    panel.addEventListener('click', (event) => {
      const row = event.target.closest('.select-option');
      if (!row) return;
      commit(inst, row.dataset.value);
    });
    panel.addEventListener('keydown', (event) => onTriggerKeydown(event, inst));
    select.addEventListener('change', () => {
      syncTrigger(inst);
      if (inst.open) syncSelected(inst);
    });

    // 程序更新 select.value（如分类刷新后回填）时同步触发器标签：拦截实例上的 value 设置器。
    const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    if (descriptor && descriptor.set) {
      Object.defineProperty(select, 'value', {
        configurable: true,
        get() { return descriptor.get.call(select); },
        set(next) {
          descriptor.set.call(select, next);
          syncTrigger(inst);
          if (inst.open) syncSelected(inst);
        },
      });
    }

    // 动态增删/改名 option（分类管理）后重建面板内容与标签。
    const observer = new MutationObserver(() => {
      syncTrigger(inst);
      if (inst.open) {
        const current = inst.trigger.getAttribute('aria-activedescendant');
        buildOptions(inst);
        syncSelected(inst);
        const rows = Array.from(inst.panel.querySelectorAll('.select-option'));
        const index = rows.findIndex((row) => row.id === current);
        setActive(inst, index < 0 ? 0 : index);
        position(inst);
      }
    });
    observer.observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'aria-busy'] });

    return inst;
  }

  document.addEventListener('pointerdown', (event) => {
    if (!openInstance) return;
    const { trigger, panel } = openInstance;
    if (trigger.contains(event.target) || panel.contains(event.target)) return;
    hidePanel(openInstance, { focus: false });
  });

  // 部分操作（脚本触发、对话框打开）只有 click 没有 pointerdown，补一层兜底。
  document.addEventListener('click', (event) => {
    if (!openInstance) return;
    const { trigger, panel } = openInstance;
    if (trigger.contains(event.target) || panel.contains(event.target)) return;
    hidePanel(openInstance, { focus: false });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && openInstance) hidePanel(openInstance, { focus: true });
  });

  const reposition = () => { if (openInstance) position(openInstance); };
  window.addEventListener('resize', reposition);
  window.addEventListener('scroll', reposition, true);

  function enhanceAll(root) {
    const scope = root || document;
    const found = [];
    for (const select of scope.querySelectorAll(SELECTOR)) {
      const inst = enhance(select);
      if (inst) found.push(inst);
    }
    return found;
  }

  SY.filterSelect = { enhanceAll, instances: all, closeAll: () => { if (openInstance) hidePanel(openInstance, { focus: false }); } };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => enhanceAll());
  else enhanceAll();
})();
;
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
/* home.js */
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
;
/* neon-featured.js */
/* Card design: "odd-fly-66" by Pravins01 — Uiverse.io — https://uiverse.io/Pravins01/odd-fly-66 */
/* Reused under Uiverse's terms; layout adapted for the SHIYONG resource grid. */
/* From Uiverse.io by Pravins01 - https://uiverse.io/Pravins01/odd-fly-66
   MIT License, Copyright (c) gharsh11032000, gharsh11032000 (Harsh Gupta), Pravins01 */
(function () {
  'use strict';

  // Homepage only: every other page leaves this script side-effect free.
  const grid = document.getElementById('featured-grid');
  if (!grid) return;
  if (!window.SY) return;

  const SY = window.SY;
  const section = document.getElementById('featured');
  const note = document.getElementById('featured-note');
  const FEATURED_PATH = '/api/resources?featured=1&pageSize=6&sort=updated';

  const MAX_CARDS = 6;

  const PRICING = {
    free: '免费',
    freemium: '基础免费 · 含付费项',
    paid: '付费',
    unknown: '费用待核验',
  };
  const VERIFY = {
    verified: '已核验',
    partial: '部分核验',
    pending: '待核验',
  };

  function text(value, fallback) {
    return typeof value === 'string' && value.trim() ? value : fallback;
  }

  function platformLabelFor(item) {
    if (!item || !item.platform) return '';
    const map = { android: 'Android', windows: 'Windows', macos: 'macOS', linux: 'Linux', ios: 'iOS' };
    if (Array.isArray(item.platformLinks) && item.platformLinks.length) {
      return item.platformLinks.map(function (x) { return map[x.platform] || x.platform; }).join(' / ');
    }
    return map[item.platform] || item.platform;
  }

  function card(item) {
    const id = String(item && item.id);
    const href = '/resources/' + encodeURIComponent(id);
    const name = text(item && (item.name || item.title), '未命名资源');
    const typeLabel = item && item.type === 'website' ? '网站' : '软件';
    const platformLabel = platformLabelFor(item);
    const category = text(item && item.category && item.category.name, '未分类');
    const pricing = PRICING[(item && item.pricing && item.pricing.type) || 'unknown'] || PRICING.unknown;
    const state = (item && item.verificationState) || 'pending';
    const verify = VERIFY[state] || VERIFY.pending;
    const count = Number(item && item.commentCount) || 0;
    const img = SY.iconImage(item, 'sy-neon-card-icon-img', 44);

    // Unified R7 info hierarchy: icon + title + 2-line purpose first; platform, fee, category, verify second.
    const main = SY.el('a', { class: 'sy-neon-card-main res-link', href: href, draggable: 'false' }, [
      SY.el('span', { class: 'sy-neon-card-head' }, [
        SY.el('span', { class: 'sy-neon-card-icon res-icon' }, [img]),
        SY.el('span', { class: 'sy-neon-card-title-wrap' }, [
          SY.el('h3', { class: 'sy-neon-card-title', text: name }),
          SY.el('span', { class: 'sy-neon-card-badge', text: typeLabel }),
        ]),
      ]),
      SY.el('p', { class: 'sy-neon-card-summary', text: text(item && item.summary, '暂无简介') }),
      SY.el('span', { class: 'sy-neon-card-meta' }, [
        platformLabel ? SY.el('span', { class: 'badge platform', text: platformLabel, title: platformLabel }) : null,
        SY.el('span', { class: 'sy-neon-card-price', text: pricing }),
        SY.el('span', { class: 'sy-neon-card-cat', text: category }),
        SY.el('span', { class: 'sy-neon-card-verify res-verify is-' + state, text: verify }),
      ]),
    ]);

    // Sibling comment link (when present) and sibling top-right favorite button.
    const comments = count > 0
      ? SY.el(
          'a',
          {
            class: 'sy-neon-card-comments',
            href: href + '#comments',
            'aria-label': '查看《' + name + '》的留言',
          },
          [
            SY.svgIcon ? SY.svgIcon('message', 13, 'res-comments-svg') : SY.el('span', { 'aria-hidden': 'true', text: '💬' }),
            SY.el('span', { text: '留言 · ' + count }),
          ]
        )
      : null;

    const article = SY.el('article', { class: 'sy-neon-card sy-neon-resource', dataset: { resId: id } }, [
      main,
      comments,
    ].filter(Boolean));
    if (SY.applyBrandTint) SY.applyBrandTint(article, img);
    if (SY.library && typeof SY.library.bindFavoriteButton === 'function') {
      const save = SY.el('button', {
        class: 'quick-save',
        type: 'button',
        'aria-pressed': 'false',
        'aria-label': '收藏 ' + name,
      });
      SY.library.bindFavoriteButton(save, item.id, name);
      article.append(save);
    }
    return article;
  }

  function render(items) {
    grid.textContent = '';
    if (!items.length) {
      grid.setAttribute('aria-busy', 'false');
      if (section) section.hidden = true;
      return;
    }
    const fragment = document.createDocumentFragment();
    items.slice(0, MAX_CARDS).forEach(function (item) {
      fragment.appendChild(card(item));
    });
    grid.appendChild(fragment);
    grid.setAttribute('aria-busy', 'false');
    if (window.SYEffect) window.SYEffect.refresh(grid);
    if (note) {
      note.textContent = '编辑推荐';
    }
    if (section) section.hidden = false;
  }

  function load() {
    SY.api(FEATURED_PATH)
      .then(function (data) {
        const featured = (data && Array.isArray(data.items) ? data.items : []).filter(Boolean);
        render(featured);
      })
      .catch(function () {
        // Keep the section out of the page and stop the busy state; no fake content.
        grid.setAttribute('aria-busy', 'false');
        if (section) section.hidden = true;
      });
  }

  load();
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
;
/* sy-editorial-cards.js */
/* SHIYONG editorial cards: visibility-aware CSS motion and an accessible form anchor. */
(function () {
  'use strict';
  function visibility() { document.documentElement.toggleAttribute('data-sy-cards-hidden', document.hidden); }
  document.addEventListener('visibilitychange', visibility);
  visibility();
  const card = document.querySelector('.sy-cyber-container');
  if (card) card.addEventListener('click', function (event) {
    const field = document.getElementById('sub-name');
    if (!field) return;
    event.preventDefault();
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  });
})();
;
/* hero-spotlight.js */
(function () {
  'use strict';

  const deck = document.getElementById('hero-spotlight');
  if (!deck || !window.SY) return;

  const SY = window.SY;
  const listEl = document.getElementById('spot-list');
  const countEl = document.getElementById('spot-count');
  const statsEl = document.getElementById('spot-stats');
  const moreEl = document.getElementById('spot-more');
  const shuffleBtn = document.getElementById('spot-shuffle');
  const cmdBtn = document.getElementById('spot-cmd');
  const tabs = Array.from(deck.querySelectorAll('.spot-tab'));

  const TABS = {
    featured: {
      url: '/api/resources?featured=1&pageSize=12&sort=updated',
      moreHref: '#featured',
      moreText: '全部精选 →',
    },
    ai: {
      url: '/api/resources?topic=ai&pageSize=12&sort=updated',
      moreHref: '/?topic=ai',
      moreText: 'AI 合集 →',
    },
    website: {
      url: '/api/resources?type=website&pageSize=12&sort=updated',
      moreHref: '/websites',
      moreText: '网站目录 →',
    },
    software: {
      url: '/api/resources?type=software&pageSize=12&sort=updated',
      moreHref: '/software',
      moreText: '软件目录 →',
    },
  };

  const PAGE_SIZE = 3;
  const cache = Object.create(null);
  const offsets = Object.create(null);
  let activeTab = 'featured';
  let seq = 0;

  function text(v, fb) {
    return typeof v === 'string' && v.trim() ? v.trim() : fb;
  }

  function badgeLabel(item) {
    if (!item) return { label: '', isWeb: false };
    if (item.type === 'website') {
      const cat = item.category && item.category.name;
      return { label: cat || '网站', isWeb: true };
    }
    const map = { windows: 'Win', macos: 'macOS', linux: 'Linux', android: 'Android', ios: 'iOS' };
    if (Array.isArray(item.platformLinks) && item.platformLinks.length > 1) {
      return { label: item.platformLinks.length + ' 平台', isWeb: false };
    }
    const p = item.platform && map[item.platform];
    return { label: p || '软件', isWeb: false };
  }

  function arrowSvg() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'spot-arrow');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M4.5 11.5L11.5 4.5M6 4.5H11.5V10');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.6');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    return svg;
  }

  function renderLoading() {
    if (!listEl) return;
    listEl.setAttribute('aria-busy', 'true');
    listEl.textContent = '';
    for (let i = 0; i < PAGE_SIZE; i += 1) {
      listEl.appendChild(SY.el('div', { class: 'spot-skel', 'aria-hidden': 'true' }));
    }
  }

  function renderItems(items, offset) {
    if (!listEl) return;
    listEl.setAttribute('aria-busy', 'false');
    listEl.textContent = '';
    if (!items || !items.length) {
      listEl.appendChild(SY.el('p', { class: 'spot-empty', text: '暂无可展示的工具' }));
      return;
    }
    const len = items.length;
    const start = ((offset || 0) % len + len) % len;
    const picked = [];
    for (let i = 0; i < Math.min(PAGE_SIZE, len); i += 1) {
      picked.push(items[(start + i) % len]);
    }
    const frag = document.createDocumentFragment();
    picked.forEach(function (item) {
      const id = String(item.id);
      const name = text(item.name || item.title, '未命名工具');
      const desc = text(item.summary, '点击查看用途介绍与官方入口');
      const badge = badgeLabel(item);
      const img = SY.iconImage(item, 'spot-icon-img', 28);
      const row = SY.el(
        'a',
        {
          class: 'spot-item',
          href: '/resources/' + encodeURIComponent(id),
          draggable: 'false',
        },
        [
          SY.el('span', { class: 'spot-icon' }, [img]),
          SY.el('span', { class: 'spot-copy' }, [
            SY.el('span', { class: 'spot-row-top' }, [
              SY.el('span', { class: 'spot-name', text: name }),
              badge.label
                ? SY.el('span', {
                    class: 'spot-tag' + (badge.isWeb ? ' is-web' : ''),
                    text: badge.label,
                  })
                : null,
            ].filter(Boolean)),
            SY.el('p', { class: 'spot-desc', text: desc }),
          ]),
          arrowSvg(),
        ]
      );
      frag.appendChild(row);
    });
    listEl.appendChild(frag);
  }

  function loadTab(key) {
    const spec = TABS[key];
    if (!spec) return;
    activeTab = key;
    tabs.forEach(function (btn) {
      const on = btn.dataset.spotTab === key;
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.setAttribute('tabindex', on ? '0' : '-1');
    });
    if (moreEl) {
      moreEl.href = spec.moreHref;
      moreEl.textContent = spec.moreText;
    }
    if (cache[key]) {
      renderItems(cache[key], offsets[key] || 0);
      return;
    }
    const reqId = ++seq;
    renderLoading();
    SY.api(spec.url)
      .then(function (data) {
        const items = (data && Array.isArray(data.items) ? data.items : []).filter(Boolean);
        cache[key] = items;
        if (offsets[key] == null) {
          offsets[key] = key === 'featured' && items.length >= PAGE_SIZE * 2 ? PAGE_SIZE : 0;
        }
        if (reqId === seq && activeTab === key) {
          renderItems(items, offsets[key]);
        }
      })
      .catch(function () {
        if (reqId === seq && activeTab === key && listEl) {
          listEl.setAttribute('aria-busy', 'false');
          listEl.textContent = '';
          listEl.appendChild(SY.el('p', { class: 'spot-empty', text: '读取稍慢，请直接搜索或切换分类' }));
        }
      });
  }

  function loadTotals() {
    Promise.all([
      SY.api('/api/resources?type=website&pageSize=1'),
      SY.api('/api/resources?type=software&pageSize=1'),
    ])
      .then(function (res) {
        const webTotal = Number(res[0] && res[0].total) || 0;
        const softTotal = Number(res[1] && res[1].total) || 0;
        const sum = webTotal + softTotal;
        if (countEl && sum > 0) {
          countEl.textContent = sum + ' 款已收录';
        }
        if (statsEl && sum > 0) {
          statsEl.textContent = '';
          statsEl.appendChild(SY.el('a', { href: '/websites', text: webTotal + ' 网站' }));
          statsEl.appendChild(SY.el('span', { class: 'spot-sep', 'aria-hidden': 'true', text: '·' }));
          statsEl.appendChild(SY.el('a', { href: '/software', text: softTotal + ' 软件' }));
        }
      })
      .catch(function () {});
  }

  tabs.forEach(function (btn, idx) {
    btn.addEventListener('click', function () {
      loadTab(btn.dataset.spotTab);
    });
    btn.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const next = tabs[(idx + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      next.focus();
      loadTab(next.dataset.spotTab);
    });
  });

  if (shuffleBtn) {
    shuffleBtn.addEventListener('click', function () {
      const items = cache[activeTab];
      shuffleBtn.classList.remove('is-spinning');
      void shuffleBtn.offsetWidth;
      shuffleBtn.classList.add('is-spinning');
      setTimeout(function () { shuffleBtn.classList.remove('is-spinning'); }, 340);
      if (items && items.length > PAGE_SIZE) {
        offsets[activeTab] = ((offsets[activeTab] || 0) + PAGE_SIZE) % items.length;
        renderItems(items, offsets[activeTab]);
      } else {
        loadTab(activeTab);
      }
    });
  }

  if (cmdBtn) {
    cmdBtn.addEventListener('click', function () {
      const navTrigger = document.querySelector('.nav-search-btn');
      if (navTrigger) {
        navTrigger.click();
      } else {
        const input = document.getElementById('home-q');
        if (input) input.focus();
      }
    });
  }

  // Subtle cursor-tracked glass rim highlight (desktop fine pointer only)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  if (matchMedia('(hover: hover) and (pointer: fine)').matches && !reduced.matches) {
    deck.addEventListener('pointermove', function (e) {
      const r = deck.getBoundingClientRect();
      deck.style.setProperty('--spot-x', (e.clientX - r.left).toFixed(1) + 'px');
      deck.style.setProperty('--spot-y', (e.clientY - r.top).toFixed(1) + 'px');
      deck.classList.add('is-hovered');
    });
    deck.addEventListener('pointerleave', function () {
      deck.classList.remove('is-hovered');
    });
  }

  // Only fetch when visible (skips wasted requests on mobile where the desktop widget is hidden)
  const desktopMq = matchMedia('(min-width: 1081px)');
  let started = false;
  function initIfDesktop() {
    if (started || !desktopMq.matches) return;
    started = true;
    loadTab('featured');
    loadTotals();
  }
  initIfDesktop();
  desktopMq.addEventListener('change', initIfDesktop);
})();
