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
/* stage.js */
/* 页头工作台的指针光：只更新 CSS 变量，交给合成层处理，不产生布局抖动。
   触屏 / 低动效 / 无精细指针的环境不绑定监听，页面保持静态。 */
(function () {
  'use strict';

  var labs = Array.prototype.slice.call(document.querySelectorAll('[data-lab]'));
  if (!labs.length) return;

  var reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var fine = !!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches);
  if (reduced || !fine) return;

  labs.forEach(function (lab) {
    var frame = 0;
    var point = { x: 0, y: 0 };

    function paint() {
      frame = 0;
      var rect = lab.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      lab.style.setProperty('--lab-x', ((point.x - rect.left) / rect.width * 100).toFixed(2) + '%');
      lab.style.setProperty('--lab-y', ((point.y - rect.top) / rect.height * 100).toFixed(2) + '%');
    }

    lab.addEventListener('pointermove', function (event) {
      if (event.pointerType === 'touch') return;
      point.x = event.clientX;
      point.y = event.clientY;
      lab.classList.add('is-lit');
      if (!frame) frame = window.requestAnimationFrame(paint);
    });

    lab.addEventListener('pointerleave', function () {
      lab.classList.remove('is-lit');
    });

    lab.addEventListener('blur', function () {
      lab.classList.remove('is-lit');
    }, true);
  });

  window.addEventListener('pagehide', function () {
    labs.forEach(function (lab) {
      lab.classList.remove('is-lit');
    });
  });
})();
;
/* list.js */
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
