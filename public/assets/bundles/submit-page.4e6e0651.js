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
/* submit.js */
(function () {
  'use strict';

  var SY = window.SY;
  var form = document.getElementById('submit-form');
  if (!form || !SY) return;

  var errorBox = document.getElementById('submit-error');
  var statusLine = document.getElementById('submit-status');
  var waitBox = document.getElementById('submit-wait');
  var progressWrap = document.getElementById('submit-progress-wrap');
  var progressBar = document.getElementById('submit-progress');
  var submitBtn = document.getElementById('submit-button');
  var receipt = document.getElementById('submit-receipt');
  var categorySelect = document.getElementById('sub-category');
  var typeInputs = Array.prototype.slice.call(document.querySelectorAll('input[name="type"]'));
  var token = '';

  function readCookie(name) {
    var match = document.cookie.match(new RegExp('(?:^|; )' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=([^;]*)'));
    return match ? decodeURIComponent(match[1]) : '';
  }

  function setError(message) {
    if (!message) {
      errorBox.hidden = true;
      errorBox.textContent = '';
      return;
    }
    errorBox.hidden = false;
    errorBox.textContent = message;
  }

  function setBusy(busy) {
    submitBtn.disabled = busy;
    submitBtn.textContent = busy ? '正在提交…' : '提交资源';
  }

  function currentType() {
    var picked = typeInputs.filter(function (input) { return input.checked; })[0];
    return picked ? picked.value : 'website';
  }

  /* 按类型显示对应字段：网站填网站地址，软件填官方下载地址 + 平台 + 版本 */
  function syncType() {
    var type = currentType();
    Array.prototype.forEach.call(document.querySelectorAll('[data-when]'), function (node) {
      var when = node.getAttribute('data-when');
      var shouldShow = when === type;
      node.hidden = !shouldShow;
      Array.prototype.forEach.call(node.querySelectorAll('input, select, textarea'), function (field) {
        field.disabled = !shouldShow;
      });
    });
  }

  function loadConfig() {
    return fetch('/api/submit/config', { credentials: 'same-origin' })
      .then(function (response) { return response.json(); })
      .then(function (data) {
        token = (data && data.token) || readCookie('submit_token');
        if (categorySelect && data && Array.isArray(data.categories)) {
          data.categories.forEach(function (category) {
            var option = document.createElement('option');
            option.value = category.slug;
            option.textContent = category.name;
            categorySelect.appendChild(option);
          });
        }
      })
      .catch(function () {
        token = readCookie('submit_token');
      });
  }

  function valueOf(id) {
    var node = document.getElementById(id);
    return node ? String(node.value || '').trim() : '';
  }

  form.addEventListener('invalid', function(event) {
    const group = event.target.closest('details');
    if (group) group.open=true;
  }, true);

  function validate() {
    var type = currentType();
    if (valueOf('sub-name').length < 2) return '名称至少 2 个字符。';
    if (!valueOf('sub-summary')) return '请填写一句话简介。';

    var url = type === 'website' ? valueOf('sub-url') : valueOf('sub-url-software');
    if (!/^https?:\/\/[^\s]+$/i.test(url)) {
      return type === 'website'
        ? '网站地址必须以 http:// 或 https:// 开头。'
        : '官方链接地址必须以 http:// 或 https:// 开头。';
    }
    if (!document.getElementById('sub-consent').checked) return '请先勾选授权与待审核说明。';
    return '';
  }

  function collect() {
    var type = currentType();
    var payload = {
      type: type,
      name: valueOf('sub-name'),
      summary: valueOf('sub-summary'),
      description: valueOf('sub-description'),
      url: type === 'website' ? valueOf('sub-url') : valueOf('sub-url-software'),
      categorySlug: valueOf('sub-category'),
      tags: valueOf('sub-tags'),
      contactName: valueOf('sub-contact-name'),
      contactEmail: valueOf('sub-contact-email'),
      consent: document.getElementById('sub-consent').checked,
    };
    if (valueOf('sub-company')) payload.company = valueOf('sub-company');
    if (type === 'software') {
      payload.platform = valueOf('sub-platform');
      payload.version = valueOf('sub-version');
    }
    return payload;
  }

  function send(retried) {
    return fetch('/api/submissions', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        'x-submit-token': token || readCookie('submit_token'),
      },
      body: JSON.stringify(collect()),
    }).then(function (response) {
      return response.json().catch(function () { return null; }).then(function (data) {
        if (response.ok && data) return data;
        var message = (data && data.error && data.error.message) || '提交失败（HTTP ' + response.status + '）';
        if (response.status === 403 && !retried) {
          return loadConfig().then(function () { return send(true); });
        }
        var error = new Error(message);
        error.status = response.status;
        throw error;
      });
    });
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    setError('');
    var problem = validate();
    if (problem) {
      setError(problem);
      statusLine.textContent = '';
      return;
    }
    progressWrap.hidden = false;
    progressBar.style.width = '40%';
    setBusy(true);
    statusLine.textContent = '正在提交…';
    var stopLoading = window.SYEffect
      ? window.SYEffect.showLoading(statusLine, '正在提交，请不要关闭页面…')
      : null;
    send(false).then(
      function (data) {
        if (stopLoading) stopLoading();
        setBusy(false);
        progressBar.style.width = '100%';
        waitBox.hidden = true;
        form.hidden = true;
        var grid = document.querySelector('.submit-grid');
        if (grid) grid.hidden = true;
        receipt.hidden = false;
        document.getElementById('receipt-code').textContent = data.submission.code;
        statusLine.textContent = '';
        progressWrap.hidden = true;
      },
      function (error) {
        if (stopLoading) stopLoading();
        setBusy(false);
        progressWrap.hidden = true;
        statusLine.textContent = '';
        setError(error.message || '提交失败，请稍后重试。');
      }
    );
  });

  typeInputs.forEach(function (input) {
    input.addEventListener('change', syncType);
  });

  var again = document.getElementById('submit-again');
  if (again) {
    again.addEventListener('click', function () {
      receipt.hidden = true;
      form.hidden = false;
      var grid = document.querySelector('.submit-grid');
      if (grid) grid.hidden = false;
      form.reset();
      syncType();
      setError('');
    });
  }

  syncType();
  loadConfig();

  // R4.1 & R4.3: Commercial pilot entries (hidden by default unless admin enables flags)
  (function initCommercialSubmit() {
    var box = document.getElementById('commercial-submit-extras');
    if (!box || !SY || !SY.el) return;
    var el = SY.el;
    fetch('/api/commercial/status', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (!data || !data.flags) return;
        var flags = data.flags;
        if (!flags.developerPromo && !flags.vendorCoop) {
          box.hidden = true;
          return;
        }
        box.textContent = '';
        box.hidden = false;

        if (flags.developerPromo) {
          var dMsg = el('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });
          var dForm = el('form', { class: 'submit-form commercial-card' }, [
            el('h2', { text: '独立开发者推广申请（试点）' }),
            el('p', { class: 'hint', text: '须登录后提交，经管理员审核通过后才可展示；退回后可修改重提。' }),
            el('input', { class: 'input', name: 'productName', required: true, maxlength: 80, placeholder: '产品名称 *' }),
            el('input', { class: 'input', name: 'productUrl', required: true, maxlength: 400, placeholder: '产品官方链接（https://...）*' }),
            el('input', { class: 'input', name: 'developerClaim', required: true, maxlength: 240, placeholder: '开发者身份声明（如：本项目独立作者 / 官方维护者）*' }),
            el('input', { class: 'input', name: 'freeScope', required: true, maxlength: 240, placeholder: '长期免费功能范围说明 *' }),
            el('input', { class: 'input', name: 'assetLicense', required: true, maxlength: 240, placeholder: '图标与截图素材授权声明 *' }),
            el('textarea', { class: 'textarea', name: 'summary', rows: 2, required: true, maxlength: 240, placeholder: '一句话产品介绍 *' }),
            el('button', { type: 'submit', class: 'btn-solid sm', text: '提交推广审核' }),
            dMsg,
          ]);
          dForm.addEventListener('submit', function (ev) {
            ev.preventDefault();
            if (!SY.visitor || !SY.visitor.requireIdentity('请先登录后提交独立开发者推广申请')) return;
            var fd = new FormData(dForm);
            var body = {};
            fd.forEach(function (v, k) { body[k] = String(v).trim(); });
            fetch('/api/commercial/dev-promos', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json', 'x-csrf-token': (SY.visitor.state.session && SY.visitor.state.session.csrf) || '' },
              body: JSON.stringify(body),
            })
              .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
              .then(function (res) {
                if (!res.ok) throw new Error((res.j.error && res.j.error.message) || '提交失败');
                dForm.reset();
                dMsg.textContent = '已提交审核（编号 #' + res.j.id + '），审核通过前不会公开展示。';
              })
              .catch(function (err) { dMsg.textContent = err.message; });
          });
          box.append(dForm);
        }

        if (flags.vendorCoop) {
          var vMsg = el('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });
          var vForm = el('form', { class: 'submit-form commercial-card' }, [
            el('h2', { text: '软件厂商合作申请（试点）' }),
            el('p', { class: 'hint', text: '联系人信息仅授权管理员后台查看。也可直接发送邮件至 ' + (data.businessContact || 'mse320769@gmail.com') }),
            el('input', { class: 'input', name: 'companyName', required: true, maxlength: 80, placeholder: '厂商或团队名称 *' }),
            el('input', { class: 'input', name: 'productName', required: true, maxlength: 80, placeholder: '产品名称 *' }),
            el('input', { class: 'input', name: 'productUrl', maxlength: 400, placeholder: '产品官网（选填，https://...）' }),
            el('input', { class: 'input', name: 'contactName', required: true, maxlength: 40, placeholder: '联系人姓名 *' }),
            el('input', { class: 'input', name: 'contactEmail', type: 'email', required: true, maxlength: 120, placeholder: '联系邮箱 *' }),
            el('textarea', { class: 'textarea', name: 'message', rows: 3, required: true, maxlength: 600, placeholder: '合作意向与说明 *' }),
            el('button', { type: 'submit', class: 'btn-solid sm', text: '提交合作申请' }),
            vMsg,
          ]);
          vForm.addEventListener('submit', function (ev) {
            ev.preventDefault();
            var fd = new FormData(vForm);
            var body = {};
            fd.forEach(function (v, k) { body[k] = String(v).trim(); });
            fetch('/api/commercial/vendor-inquiries', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            })
              .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
              .then(function (res) {
                if (!res.ok) throw new Error((res.j.error && res.j.error.message) || '提交失败');
                vForm.reset();
                vMsg.textContent = res.j.message || '合作申请已登记。';
              })
              .catch(function (err) { vMsg.textContent = err.message; });
          });
          box.append(vForm);
        }
      })
      .catch(function () { box.hidden = true; });
  })();
})();
