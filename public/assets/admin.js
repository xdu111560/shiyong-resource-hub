/* 管理后台：会话引导、CSRF、资源/分类/投稿审核/设置。 */
(function () {
  'use strict';
  const { el, formatDate, formatBytes, toast } = window.SY;

  let csrf = null;
  // 补发请求代次：关闭弹窗、退出登录、切换目标都会递增，迟到的响应据此丢弃。
  let reissueAttemptSeq = 0;
  let operator = '';
  let cachedCategories = [];
  let editingResourceId = null;
  let editingCategoryId = null;
  let activeTab = 'dashboard';

  const $ = (selector, root) => (root || document).querySelector(selector);
  const loginView = $('#login-view');
  const adminView = $('#admin-view');
  const loginForm = $('#login-form');
  const loginError = $('#login-error');
  const loginSubmit = $('#login-submit');

  function readCookie(name) {
    const parts = document.cookie ? document.cookie.split(';') : [];
    for (const part of parts) {
      const index = part.indexOf('=');
      const key = (index < 0 ? part : part.slice(0, index)).trim();
      if (key === name) return decodeURIComponent((index < 0 ? '' : part.slice(index + 1)).trim());
    }
    return '';
  }

  function errorText(error) {
    return (error && error.message) || '请求失败，请稍后重试';
  }

  async function adminFetch(path, options) {
    const opts = options || {};
    const method = opts.method || 'GET';
    const headers = Object.assign({ accept: 'application/json' }, opts.headers || {});
    const init = { method, credentials: 'same-origin', headers };
    if (opts.signal) init.signal = opts.signal;
    if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    if (method !== 'GET' && method !== 'HEAD') headers['x-csrf-token'] = csrf || readCookie('csrf');
    const response = await fetch(`/api/admin${path}`, init);
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!response.ok) {
      const error = new Error((data && data.error && data.error.message) || `请求失败（${response.status}）`);
      error.status = response.status;
      error.code = data && data.error && data.error.code;
      error.retryAfter = response.headers.get('retry-after');
      if (response.status === 401) {
        csrf = null;
        showLogin();
        toast('登录状态已失效，请重新登录', 'error');
      }
      throw error;
    }
    return data;
  }

  function showLogin() {
    adminView.hidden = true;
    loginView.hidden = false;
    // 登录态变化（401/退出）时，作废在途补发响应，并清除弹窗里的密码与凭证。
    reissueAttemptSeq += 1;
    clearReissueSensitive();
    for (const selector of ['#visitor-reissue-modal', '#visitor-reissue-result-modal']) {
      const dialog = $(selector);
      if (dialog && dialog.open) dialog.close();
    }
    const input = $('#login-username');
    if (input instanceof HTMLInputElement) input.focus();
    window.dispatchEvent(new CustomEvent('sy:admin-logout'));
  }

  function enterAdmin(name) {
    operator = name || '管理员';
    loginView.hidden = true;
    adminView.hidden = false;
    loginError.hidden = true;
    $('#side-who').textContent = `已登录：${operator}`;
    $('#admin-who').textContent = `当前账号：${operator}`;
    window.dispatchEvent(new CustomEvent('sy:admin-enter', { detail: { username: operator } }));
    setTab(activeTab);
    loadDashboard();
    loadResources();
    loadCategories();
    loadSubmissionCounts();
    loadSettings();
  }

  // ---------- tabs ----------
  const TAB_TITLES = {
    dashboard: '概览', traffic:'数据分析',
    resources: '资源管理',
    categories: '分类管理',
    submissions: '投稿审核',
    comments: '留言管理',
    reports: '资源纠错',
    maintenance: '维护检查',
    ai: '拾用 AI',
    agent: '运营 Agent',
    chat: '团队聊天',
    team: '管理员管理',
    visitors: '访客管理',
    settings: '站点设置',
  };

  function setTab(name) {
    activeTab = name;
    window.SYTraffic?.select(name,adminFetch);
    for (const button of document.querySelectorAll('#admin-tabs button')) {
      button.setAttribute('aria-selected', String(button.dataset.tab === name));
    }
    for (const panel of document.querySelectorAll('[data-panel]')) {
      panel.classList.toggle('hidden', panel.dataset.panel !== name);
    }
    $('#admin-title').textContent = TAB_TITLES[name] || '后台';
    const focusTarget = document.querySelector(`[data-panel="${name}"] h2`);
    if (focusTarget) {
      focusTarget.setAttribute('tabindex', '-1');
      focusTarget.focus({ preventScroll: true });
    }
  }

  for (const button of document.querySelectorAll('#admin-tabs button')) {
    button.addEventListener('click', () => {
      setTab(button.dataset.tab);
      if (button.dataset.tab === 'ai') loadAI();
      if (button.dataset.tab === 'dashboard') loadDashboard();
      if (button.dataset.tab === 'resources') loadResources();
      if (button.dataset.tab === 'categories') loadCategories();
      if (button.dataset.tab === 'submissions') { loadSubmissions(); loadSubmissionCounts(); }
      if (button.dataset.tab === 'comments') loadComments();
      if (button.dataset.tab === 'visitors') loadVisitors();
      if (button.dataset.tab === 'audit') loadAudit();
      if (button.dataset.tab === 'settings') loadSettings();
    });
  }

  // ---------- dashboard ----------
  const STAT_LABELS = [
    ['total', '资源总数'],
    ['published', '已发布'],
    ['draft', '草稿'],
    ['websites', '网站'],
    ['software', '软件'],
    ['featured', '首页推荐'],
  ];

  async function loadDashboard() {
    const grid = $('#stat-grid');
    try {
      const { stats } = await adminFetch('/stats');
      grid.textContent = '';
      for (const [key, label] of STAT_LABELS) {
        grid.appendChild(el('div', { class: 'stat' }, [el('div', { class: 'n', text: String(stats.resources[key]) }), el('div', { class: 'k', text: label })]));
      }
      grid.appendChild(el('div', { class: 'stat' }, [el('div', { class: 'n', text: String(stats.categories) }), el('div', { class: 'k', text: '分类' })]));
    } catch (error) {
      toast(errorText(error), 'error');
    }
    const body = $('#recent-body');
    try {
      const data = await adminFetch('/resources?pageSize=5&sort=updated&status=all');
      body.textContent = '';
      if (!data.items.length) {
        body.appendChild(el('tr', {}, [el('td', { colspan: '4', class: 'muted', text: '还没有任何资源。到「资源」页新建第一条。' })]));
        return;
      }
      for (const item of data.items) {
        body.appendChild(
          el('tr', {}, [
            el('td', { class: 'cell-name', text: item.name }),
            el('td', { text: item.type === 'website' ? '网站' : item.platformLinks?.length > 1 ? '多平台软件' : (platformLabels[item.platformLinks?.[0]?.platform || item.platform] || '软件')+' 软件' }),
            el('td', {}, [el('span', { class: `badge-status ${item.status}`, text: item.status === 'published' ? '已发布' : '草稿' })]),
            el('td', { text: formatDate(item.updatedAt, true) }),
          ])
        );
      }
    } catch (error) {
      body.textContent = '';
      body.appendChild(el('tr', {}, [el('td', { colspan: '4', class: 'muted', text: errorText(error) })]));
    }
  }

  function refreshDashboard() {
    if (activeTab === 'dashboard') loadDashboard();
  }

  // ---------- resources ----------
  async function ensureCategories(force) {
    if (cachedCategories.length && !force) return cachedCategories;
    const data = await adminFetch('/categories');
    cachedCategories = data.items || [];
    return cachedCategories;
  }

  let resourceState = { page: 1, pageSize: 20, totalPages: 1 };
let auditState = { page: 1, pageSize: 20, totalPages: 1 };

// 规格 D2：分类增删改后筛选选项要同步。选项按缓存重建（不额外发请求），值保持不变；
// 只在分类集合真的变化时才重建 DOM，避免每次翻页都动下拉。
async function fillCategoryFilter() {
  const filter = $('#filter-category');
  if (!filter) return;
  try {
    const items = await ensureCategories(!cachedCategories.length);
    const signature = items.map((item) => `${item.slug}\u0000${item.name}`).join('\u0001');
    if (filter.dataset.optionsSignature === signature && filter.options.length > 1) return;
    const current = filter.value;
    filter.textContent = '';
    filter.appendChild(new Option('全部分类', ''));
    for (const item of items) filter.appendChild(new Option(item.name, item.slug));
    filter.value = current;
    filter.dataset.optionsSignature = signature;
  } catch { /* 分类加载失败不阻塞资源列表 */ }
}

async function loadResources() {
  const body = $('#resources-body');
  fillCategoryFilter();
  const note = $('#resources-note');
  const status = $('#filter-status').value || 'all';
  const trash = status === 'trash';
  const params = new URLSearchParams({
    status: trash ? 'all' : status,
    pageSize: String(resourceState.pageSize),
    page: String(resourceState.page),
    sort: 'updated',
  });
  if (trash) params.set('deleted', '1');
  const type = $('#filter-type').value;
  if (type) params.set('type', type);
  const category = $('#filter-category').value;
  if (category) params.set('category', category);
  const q = $('#filter-q').value.trim();
  if (q) params.set('q', q);
  const icon = $('#filter-icon').value || 'all';
  if (icon !== 'all') params.set('icon', icon);
  try {
    const data = await adminFetch(`/resources?${params.toString()}`);
    resourceState.totalPages = data.totalPages || 1;
    if (resourceState.page > resourceState.totalPages) {
      resourceState.page = resourceState.totalPages;
      return loadResources();
    }
    body.textContent = '';
    if (!data.items.length) {
      body.appendChild(el('tr', {}, [el('td', { colspan: '7', class: 'muted', text: trash ? '回收站为空。' : '当前筛选条件下没有资源。' })]));
    }
    for (const item of data.items) {
      const typeLabel = item.type === 'website' ? '网站' : item.platformLinks?.length > 1 ? '多平台软件' : (platformLabels[item.platformLinks?.[0]?.platform || item.platform] || '软件')+' 软件';
      const actions = el('div', { class: 'cell-actions' });
      if (trash) {
        const restore = el('button', { type: 'button', class: 'mini', text: '恢复为草稿' });
        restore.addEventListener('click', () => restoreResource(item, restore));
        actions.appendChild(restore);
      } else {
        const edit = el('button', { type: 'button', class: 'mini', text: '编辑' });
        edit.addEventListener('click', () => openResourceModal(item.id));
        actions.appendChild(edit);
        const toggle = el('button', { type: 'button', class: 'mini', text: item.status === 'published' ? '撤回为草稿' : '发布' });
        toggle.addEventListener('click', () => toggleStatus(item, toggle));
        actions.appendChild(toggle);
        if (item.status === 'published') {
          actions.appendChild(el('a', { class: 'mini', href: `/resources/${item.id}`, target: '_blank', rel: 'noopener', text: '预览' }));
        }
        const del = el('button', { type: 'button', class: 'mini danger', text: '移入回收站' });
        del.addEventListener('click', () => removeResource(item));
        actions.appendChild(del);
      }
      body.appendChild(
        el('tr', {}, [
          el('td', { class: 'cell-icon' }, [resourceIconThumb(item)]),
          el('td', { class: 'cell-name', title: item.name, text: item.name }),
          el('td', { text: typeLabel }),
          el('td', { text: item.category ? item.category.name : '未分类' }),
          el('td', {}, [el('span', { class: `badge-status ${item.status}`, text: trash ? '回收站' : item.status === 'published' ? '已发布' : '草稿' })]),
          el('td', { text: formatDate(item.updatedAt, true) }),
          el('td', {}, [actions]),
        ])
      );
    }
    note.textContent = `共 ${data.total} 条，第 ${data.page} / ${data.totalPages} 页。`;
    $('#resources-page').textContent = `第 ${data.page} / ${data.totalPages} 页`;
    $('#resources-prev').disabled = data.page <= 1;
    $('#resources-next').disabled = data.page >= data.totalPages;
  } catch (error) {
    body.textContent = '';
    body.appendChild(el('tr', {}, [el('td', { colspan: '7', class: 'muted', text: errorText(error) })]));
  }
}

async function restoreResource(item, button) {
  button.disabled = true;
  try {
    await adminFetch(`/resources/${item.id}/restore`, { method: 'POST', body: {} });
    toast('已恢复为草稿');
    loadResources();
    refreshDashboard();
  } catch (error) {
    toast(errorText(error), 'error');
  } finally {
    button.disabled = false;
  }
}

async function loadAudit() {
  const body = $('#audit-body');
  const params = new URLSearchParams({ page: String(auditState.page), pageSize: String(auditState.pageSize) });
  const rid = $('#audit-resource').value.trim();
  if (rid) params.set('resourceId', rid);
  const action = $('#audit-action').value;
  if (action) params.set('action', action);
  try {
    const data = await adminFetch(`/audit?${params.toString()}`);
    auditState.totalPages = data.totalPages || 1;
    if (auditState.page > auditState.totalPages) {
      auditState.page = auditState.totalPages;
      return loadAudit();
    }
    body.textContent = '';
    if (!data.items.length) body.appendChild(el('tr', {}, [el('td', { colspan: '5', class: 'muted', text: '暂无修改记录。' })]));
    const actionLabel = { create: '创建', update: '编辑', publish: '发布', unpublish: '撤回', trash: '移入回收站', restore: '恢复', sync: '清单同步', 'visitor.recovery': '用户再生成凭证', 'visitor.recoveryReissue': '管理员补发恢复凭证' };
    for (const item of data.items) {
      const changes = Object.entries(item.changes || {})
        .map(([key, v]) => `${key}: ${String(v.before ?? '空')} → ${String(v.after ?? '空')}`)
        .join('；');
      body.appendChild(
        el('tr', {}, [
          el('td', { text: formatDate(item.createdAt, true) }),
          el('td', { text: `#${item.resourceId || '-'} ${item.resourceName || ''}` }),
          el('td', { text: actionLabel[item.action] || item.action }),
          el('td', { text: `${item.source} / ${item.actor}` }),
          el('td', { class: 'cell-changes', title: changes, text: changes.slice(0, 120) + (changes.length > 120 ? '…' : '') }),
        ])
      );
    }
    $('#audit-page').textContent = `第 ${data.page} / ${data.totalPages} 页`;
    $('#audit-prev').disabled = data.page <= 1;
    $('#audit-next').disabled = data.page >= data.totalPages;
  } catch (error) {
    body.textContent = '';
    body.appendChild(el('tr', {}, [el('td', { colspan: '5', class: 'muted', text: errorText(error) })]));
  }
}

async function toggleStatus(item, button) {
    const next = item.status === 'published' ? 'draft' : 'published';
    button.disabled = true;
    try {
      await adminFetch(`/resources/${item.id}`, { method: 'PUT', body: { status: next } });
      toast(next === 'published' ? '已发布' : '已撤回为草稿');
      loadResources();
      refreshDashboard();
    } catch (error) {
      toast(errorText(error), 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function removeResource(item) {
    if (!window.confirm(`确定将「${item.name}」移入回收站？可从回收站恢复为草稿。`)) return;
    try {
      await adminFetch(`/resources/${item.id}`, { method: 'DELETE' });
      toast('已删除');
      loadResources();
      refreshDashboard();
    } catch (error) {
      toast(errorText(error), 'error');
    }
  }

  // ---------- resource modal ----------
  const resourceModal = $('#resource-modal');
  const resourceForm = $('#resource-form');
  const resourceError = $('#resource-error');
  const platformLabels = {windows:'Windows',android:'Android',macos:'macOS',linux:'Linux',ios:'iOS'};
  const platformEditor = el('div',{class:'platform-editor',id:'platform-editor'});
  platformEditor.append(el('p',{text:'支持平台与官方入口 '},[el('span',{class:'req-star',text:'*','aria-hidden':'true'}),document.createTextNode('（链接留空时使用默认官网）')]));
  const platformInputs = Object.entries(platformLabels).map(([key,label])=>{
    const check=el('input',{type:'checkbox',id:'platform-check-'+key});
    const url=el('input',{type:'url',class:'input',id:'platform-url-'+key,maxlength:2000,'aria-label':label+' 官方入口',placeholder:'https://…（可选，留空使用默认官网）'});
    platformEditor.append(el('div',{class:'platform-editor-row'},[el('label',{for:check.id},[check,document.createTextNode(' '+label)]),url]));
    return {key,check,url};
  });
  $('#field-software').append(platformEditor);
  $('#res-platform').parentElement.hidden=true;

  const categoryModal = $('#category-modal');
  const categoryForm = $('#category-form');
  const categoryError = $('#category-error');

  function resourceFields() {
    return {
      type: $('#res-type').value,
      platform: $('#res-platform').value,
      officialUrl: ($('#res-official') ? $('#res-official').value.trim() : ''),
    };
  }

  function syncTypeFields() {
    const type = $('#res-type').value;
    $('#field-url').hidden = type !== 'website';
    $('#field-software').hidden = type !== 'software';
    syncResourceRequired();
  }

  /* F2/F3：条件必填星号。星号是视觉提示，真正的必填仍由服务端校验决定。 */
  function setStar(id, on) {
    const star = document.getElementById(id);
    if (star) star.hidden = !on;
  }

  function setAriaRequired(id, on) {
    const field = document.getElementById(id);
    if (!field) return;
    if (on) field.setAttribute('aria-required', 'true');
    else field.removeAttribute('aria-required');
  }

  function syncResourceRequired() {
    const type = $('#res-type').value;
    const status = $('#res-status').value;
    const verification = $('#res-verification-state').value;
    const verifiedNeeded = verification === 'verified' || verification === 'partial';
    /* 官方下载地址只在「软件 + 已发布」时必填（server/resources.js:371-375）。 */
    const officialNeeded = type === 'software' && status === 'published';
    setStar('res-url-star', type === 'website');
    setStar('res-official-star', officialNeeded);
    setStar('res-verified-at-star', verifiedNeeded);
    setStar('res-platform-star', type === 'software');
    setStar('res-sources-star', verifiedNeeded);
    setAriaRequired('res-url', type === 'website');
    setAriaRequired('res-official', officialNeeded);
    setAriaRequired('res-platform', type === 'software');
    setAriaRequired('res-verified-at', verifiedNeeded);
    setAriaRequired('res-sources', verifiedNeeded);
  }

  function pickValue(id) {
    const node = document.getElementById(id);
    return node ? String(node.value || '').trim() : '';
  }

  function setValue(id, value) {
    const node = document.getElementById(id);
    if (node) node.value = value === null || value === undefined ? '' : String(value);
  }

  // ---- 资源图标（I1 / I2 / I4） ----
  const ICON_MAX_BYTES = 2 * 1024 * 1024;
  const iconState = {
    token: '', action: '', busy: false, notice: '',
    displayUrl: '', boundUrl: '', originalUrl: '',
    hasOriginal: false, sourceText: '未设置',
    generation: 0, controller: null, candidates: [], fromDiscovery: false,
  };

  async function adminFetchRaw(path, body, contentType) {
    const headers = {
      accept: 'application/json',
      'content-type': contentType,
      'x-csrf-token': csrf || readCookie('csrf'),
    };
    const response = await fetch(`/api/admin${path}`, { method: 'POST', credentials: 'same-origin', headers, body });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!response.ok) {
      const error = new Error((data && data.error && data.error.message) || `请求失败（${response.status}）`);
      error.status = response.status;
      error.code = data && data.error && data.error.code;
      if (response.status === 401) {
        csrf = null;
        showLogin();
        toast('登录状态已失效，请重新登录', 'error');
      }
      throw error;
    }
    return data;
  }

  function resourceIconThumb(item) {
    const icon = item.icon;
    if (icon && icon.available && icon.previewUrl) {
      return el('img', { class: 'cell-icon-img', src: icon.previewUrl, alt: '', width: '32', height: '32', loading: 'lazy' });
    }
    const span = el('span', { class: 'cell-icon-missing', text: '待补' });
    span.title = icon && icon.fileName && !icon.available ? '图标文件缺失' : '未设置图标';
    return span;
  }

  function iconSourceText(icon) {
    if (!icon || !icon.fileName) return '未设置';
    if (!icon.available) return '文件缺失';
    if (icon.origin) return `官网抓取 · ${new URL(icon.origin.url).hostname} · ${formatDate(icon.origin.fetchedAt)}`;
    return icon.source === 'legacy' ? '原有图标' : '已上传';
  }

  function iconError(message) {
    const box = $('#res-icon-error');
    box.textContent = message || '';
    box.hidden = !message;
  }

  function renderIconEditor() {
    // 预览地址只接受本站相对路径，避免把任意协议或外部地址设进 img.src。
    const url = /^\/(?!\/)/.test(iconState.displayUrl || '') ? iconState.displayUrl : '';
    for (const [imgId, fallbackId] of [['res-icon-preview', 'res-icon-fallback'], ['res-icon-preview-dark', 'res-icon-fallback-dark']]) {
      const img = $('#' + imgId);
      const fallback = $('#' + fallbackId);
      img.hidden = !url;
      fallback.hidden = Boolean(url);
      if (url) img.src = url;
      else img.removeAttribute('src');
    }
    $('#res-icon-source').textContent = `来源：${iconState.sourceText}`;
    $('#res-icon-remove').disabled = iconState.busy || (!url && iconState.action !== 'remove');
    $('#res-icon-restore').disabled = iconState.busy || !iconState.hasOriginal;
    $('#res-icon-file').disabled = iconState.busy;
    $('#res-icon-discover').disabled = iconState.busy;
    $('#res-icon-discover').textContent = iconState.busy && iconState.controller ? '正在查找图标…' : '抓取官网图标';
    $('#res-icon-pick').classList.toggle('is-busy', iconState.busy);
    $('#res-icon-status').textContent = iconState.notice;
  }

  function discardIconTokens(tokens) {
    const unique = [...new Set(tokens.filter(Boolean))];
    if (unique.length) adminFetch('/icons/discard', {method:'POST',body:{tokens:unique}}).catch(()=>{});
  }

  function cancelIconDiscovery(includeSelected) {
    iconState.generation++;
    iconState.controller?.abort();
    iconState.controller = null;
    discardIconTokens(iconState.candidates.map(c=>c.token).filter(t=>includeSelected || t!==iconState.token));
    if (includeSelected) discardIconTokens([iconState.token]);
    iconState.candidates = [];
    const panel = $('#res-icon-candidates');
    panel.replaceChildren(); panel.hidden = true;
  }

  function renderIconCandidates() {
    const panel = $('#res-icon-candidates');
    panel.replaceChildren(); panel.hidden = !iconState.candidates.length;
    for (const candidate of iconState.candidates) {
      const button = document.createElement('button');
      button.type='button'; button.className='icon-candidate';
      button.setAttribute('aria-pressed', String(iconState.token===candidate.token));
      const image=document.createElement('img'); image.src=candidate.previewUrl; image.alt='';
      const label=document.createElement('span');
      label.textContent=`${candidate.width}×${candidate.height} · ${candidate.recommended?'推荐':candidate.label}${candidate.lowResolution?' · 清晰度较低':''}`;
      const source=document.createElement('small'); source.textContent=new URL(candidate.sourceUrl).hostname;
      button.title=candidate.sourceUrl; button.append(image,label,source);
      button.addEventListener('click',()=>{
        if(iconState.token && !iconState.candidates.some(c=>c.token===iconState.token)) discardIconTokens([iconState.token]);
        Object.assign(iconState,{token:candidate.token,action:'',fromDiscovery:true,displayUrl:candidate.previewUrl,sourceText:`官网抓取 · ${source.textContent}（未保存）`,notice:'已选中候选图标，保存资源后生效'});
        iconError(''); renderIconEditor(); renderIconCandidates();
      });
      panel.append(button);
    }
  }

  async function discoverIconCandidates() {
    cancelIconDiscovery(false); iconError('');
    const url=$($('#res-type').value==='website'?'#res-url':'#res-official').value.trim();
    if(!/^https?:\/\//i.test(url)){iconError('请先填写完整的网站地址或软件官网地址');return;}
    const generation=iconState.generation, controller=new AbortController();
    iconState.controller=controller; iconState.busy=true;
    iconState.notice='正在读取官网图标，通常需要几秒，最多等待20秒'; renderIconEditor();
    try {
      const data=await adminFetch('/icons/discover',{method:'POST',body:{url},signal:controller.signal});
      if(generation!==iconState.generation){discardIconTokens(data.candidates.map(c=>c.token));return;}
      iconState.candidates=data.candidates;
      iconState.notice=[data.warning,'请选择候选图标，保存后才会替换现有图标'].filter(Boolean).join('；');
      renderIconCandidates();
    } catch(error) {
      if(generation===iconState.generation && error.name!=='AbortError'){iconState.notice='';iconError(errorText(error));}
    } finally {
      if(generation===iconState.generation){iconState.busy=false;iconState.controller=null;renderIconEditor();}
    }
  }

  function resetIconEditor(item) {
    cancelIconDiscovery(true);
    const icon = item && item.icon;
    iconState.token = '';
    iconState.fromDiscovery = false;
    iconState.action = '';
    iconState.busy = false;
    iconState.notice = '';
    iconState.boundUrl = icon && icon.available ? icon.previewUrl : '';
    iconState.hasOriginal = Boolean(icon && icon.hasOriginal);
    iconState.originalUrl = icon && icon.originalPreviewUrl ? icon.originalPreviewUrl : '';
    iconState.sourceText = iconSourceText(icon);
    iconState.displayUrl = iconState.boundUrl;
    const input = $('#res-icon-file');
    if (input) input.value = '';
    iconError('');
    renderIconEditor();
  }

  function bindIconEditor() {
    const fileInput = $('#res-icon-file');
    if (!fileInput || fileInput.dataset.bound === '1') return;
    fileInput.dataset.bound = '1';
    $('#res-icon-discover').addEventListener('click', discoverIconCandidates);
    resourceModal.addEventListener('close',()=>{cancelIconDiscovery(true);iconState.busy=false;});
    for(const id of ['res-url','res-official','res-type'])$('#'+id).addEventListener('input',()=>{
      if(iconState.busy && !iconState.controller) return;
      if(!iconState.controller && !iconState.candidates.length && !iconState.fromDiscovery) return;
      cancelIconDiscovery(false);
      if(iconState.fromDiscovery){discardIconTokens([iconState.token]);iconState.token='';iconState.action='';iconState.fromDiscovery=false;iconState.displayUrl=iconState.boundUrl;iconState.sourceText='地址已修改，请重新选择图标';iconState.notice='';}
      iconState.busy=false;renderIconEditor();
    });

    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      cancelIconDiscovery(false);
      const generation=iconState.generation;
      iconError('');
      if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
        iconError('只支持 PNG、JPEG、WebP 图片。');
        fileInput.value = '';
        return;
      }
      if (file.size > ICON_MAX_BYTES) {
        iconError('图片超过 2MB，请先压缩后再试。');
        fileInput.value = '';
        return;
      }
      const before = { displayUrl: iconState.displayUrl, sourceText: iconState.sourceText, token:iconState.token, action:iconState.action, fromDiscovery:iconState.fromDiscovery };
      const localUrl = URL.createObjectURL(file);
      iconState.busy = true;
      iconState.action = '';
      iconState.displayUrl = localUrl;
      iconState.sourceText = '正在上传临时图片';
      iconState.notice = '正在校验图片并上传临时文件……';
      renderIconEditor();
      try {
        const buffer = await file.arrayBuffer();
        const staged = await adminFetchRaw('/icons/stage', buffer, file.type);
        if(generation!==iconState.generation){discardIconTokens([staged.token]);return;}
        if(before.token)discardIconTokens([before.token]);
        iconState.token = staged.token;
        iconState.fromDiscovery = false;
        iconState.displayUrl = staged.previewUrl || localUrl;
        iconState.sourceText = '新选择的图标（未保存）';
        iconState.notice = `已就绪：${staged.width}×${staged.height}，${formatBytes(staged.bytes)}。保存资源后生效。`;
      } catch (error) {
        if(generation!==iconState.generation)return;
        Object.assign(iconState,before);
        iconState.displayUrl = before.displayUrl;
        iconState.sourceText = before.sourceText;
        iconState.notice = '';
        iconError(errorText(error));
      } finally {
        if(generation===iconState.generation)iconState.busy = false;
        fileInput.value = '';
        URL.revokeObjectURL(localUrl);
        if(generation===iconState.generation)renderIconEditor();
      }
    });

    $('#res-icon-remove').addEventListener('click', () => {
      cancelIconDiscovery(true);iconState.fromDiscovery=false;
      iconError('');
      if (iconState.action === 'remove') return;
      iconState.token = '';
      iconState.action = 'remove';
      iconState.displayUrl = '';
      iconState.sourceText = '未设置（保存后移除）';
      iconState.notice = iconState.hasOriginal
        ? '保存后移除图标；原有图标仍保留，可随时点「恢复原有图标」。'
        : '保存后移除图标。';
      renderIconEditor();
    });

    $('#res-icon-restore').addEventListener('click', () => {
      cancelIconDiscovery(true);iconState.fromDiscovery=false;
      iconError('');
      if (!iconState.hasOriginal) return;
      iconState.token = '';
      iconState.action = 'restore';
      iconState.displayUrl = iconState.originalUrl || iconState.boundUrl;
      iconState.sourceText = '原有图标（保存后恢复）';
      iconState.notice = '保存后恢复为迁移前的原有图标。';
      renderIconEditor();
    });

    $('#res-icon-pick').addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (!iconState.busy) fileInput.click();
      }
    });
  }
  async function openResourceModal(id) {
    editingResourceId = id || null;
    resourceError.hidden = true;
    resourceForm.reset();
    resetIconEditor(null);
    bindIconEditor();
    $('#resource-modal-title').textContent = id ? '编辑资源' : '新建资源';
    await ensureCategories();
    const select = $('#res-category');
    select.textContent = '';
    select.appendChild(el('option', { value: '', text: '未分类' }));
    for (const category of cachedCategories) {
      select.appendChild(el('option', { value: String(category.id), text: category.name }));
    }
    setValue('res-type', 'website');
    setValue('res-status', 'draft');
    let item = null;
    if (id) {
      const data = await adminFetch(`/resources/${id}`);
      item = data.resource;
      setValue('res-type', item.type);
      setValue('res-name', item.name);
      setValue('res-summary', item.summary);
      setValue('res-description', item.description || '');
      setValue('res-url', item.url || '');
      setValue('res-platform', item.platform || 'windows');
      setValue('res-version', item.version || '');
      setValue('res-version-source', item.versionSource || '');
      setValue('res-official', item.officialUrl || '');
      setValue('res-tutorial', item.tutorialUrl || '');
      setValue('res-tutorial-title', item.tutorialTitle || '');
      setValue('res-tutorial-author', item.tutorialAuthor || '');
      setValue('res-tutorial-likes', item.tutorialLikes === null || item.tutorialLikes === undefined ? '' : item.tutorialLikes);
      setValue('res-tutorial-checked', item.tutorialCheckedAt || '');
      setValue('res-tutorial-kind', item.tutorialKind || 'tutorial');
      setValue('res-category', item.categoryId || '');
      setValue('res-status', item.status);
      setValue('res-tags', (item.tags || []).join(', '));
      setValue('res-audience', (item.audience || []).join(', '));
      setValue('res-recommendation', item.recommendation || '');
      setValue('res-pricing-type', (item.pricing && item.pricing.type) || 'unknown');
      setValue('res-pricing-note', (item.pricing && item.pricing.note) || '');
      setValue('res-limitations', item.limitations || '');
      setValue('res-verification-state', item.verificationState || 'pending');
      setValue('res-verified-at', item.verifiedAt || '');
      setValue('res-sources', (item.sources || []).map((src) => `${src.label || '来源'}|${src.url}`).join('\n'));
      $('#res-featured').checked = Boolean(item.featured);
      resetIconEditor(item);
    }
    syncTypeFields();
    resourceModal.showModal();
    const selectedLinks = item ? item.platformLinks || [{platform:item.platform,url:item.officialUrl}] : [{platform:'windows',url:''}];
    for(const input of platformInputs){const selected=selectedLinks.find(x=>x.platform===input.key);input.check.checked=Boolean(selected);input.url.value=selected?.url || '';}
    $('#res-name').focus();
  }

  function resourcePayload() {
    const type = $('#res-type').value;
    const payload = {
      type,
      name: pickValue('res-name'),
      summary: pickValue('res-summary'),
      description: pickValue('res-description'),
      status: pickValue('res-status') || 'draft',
      categoryId: pickValue('res-category') || null,
      tags: pickValue('res-tags'),
      featured: $('#res-featured').checked,
      officialUrl: pickValue('res-official'),
      tutorialUrl: pickValue('res-tutorial'),
      tutorialTitle: pickValue('res-tutorial-title'),
      tutorialAuthor: pickValue('res-tutorial-author'),
      tutorialLikes: pickValue('res-tutorial-likes'),
      tutorialCheckedAt: pickValue('res-tutorial-checked'),
      tutorialKind: pickValue('res-tutorial-kind') || 'tutorial',
      versionSource: pickValue('res-version-source'),
      audience: pickValue('res-audience'),
      recommendation: pickValue('res-recommendation'),
      pricingType: pickValue('res-pricing-type') || 'unknown',
      pricingNote: pickValue('res-pricing-note'),
      limitations: pickValue('res-limitations'),
      verificationState: pickValue('res-verification-state') || 'pending',
      verifiedAt: pickValue('res-verified-at'),
      sources: pickValue('res-sources')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const index = line.indexOf('|');
          return index === -1 ? { label: '', url: line } : { label: line.slice(0, index).trim(), url: line.slice(index + 1).trim() };
        }),
    };
    if (iconState.token) payload.iconToken = iconState.token;
    else if (iconState.action) payload.iconAction = iconState.action;
    if (type === 'website') {
      payload.url = pickValue('res-url');
    } else {
      payload.platform = pickValue('res-platform') || 'windows';
      payload.platformLinks = platformInputs.filter(x=>x.check.checked).map(x=>({platform:x.key,url:x.url.value.trim() || pickValue('res-official')}));
      payload.version = pickValue('res-version');
    }
    return payload;
  }

  resourceForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if(iconState.busy){iconError('图标正在处理中，请稍候再保存');return;}
    resourceError.hidden = true;
    const payload = resourcePayload();
    if (!payload.name || !payload.summary) {
      resourceError.textContent = '名称与一句话简介是必填项。';
      resourceError.hidden = false;
      return;
    }
    if (payload.type === 'software' && !payload.officialUrl) {
      resourceError.textContent = '软件条目必须填写官方下载地址（本站不托管安装包）。';
      resourceError.hidden = false;
      return;
    }
    $('#resource-submit').disabled = true;
    try {
      if (editingResourceId) await adminFetch(`/resources/${editingResourceId}`, { method: 'PUT', body: payload });
      else await adminFetch('/resources', { method: 'POST', body: payload });
      resourceModal.close();
      resetIconEditor(null);
      toast(editingResourceId ? '资源已保存' : '已创建资源');
      loadResources();
      refreshDashboard();
    } catch (error) {
      resourceError.textContent = errorText(error);
      resourceError.hidden = false;
    } finally {
      $('#resource-submit').disabled = false;
    }
  });

  $('#res-type').addEventListener('change', syncTypeFields);
  $('#res-status').addEventListener('change', syncResourceRequired);
  $('#res-verification-state').addEventListener('change', syncResourceRequired);
  $('#btn-new-resource').addEventListener('click', () => openResourceModal(null));
  window.addEventListener('sy-import-edit',event=>openResourceModal(event.detail.id));
  window.addEventListener('sy-import-saved',()=>{loadResources();refreshDashboard();});
  for (const id of ['filter-status', 'filter-type', 'filter-category', 'filter-icon', 'filter-page-size']) {
    $('#' + id).addEventListener('change', () => {
      if (id === 'filter-page-size') resourceState.pageSize = Number($('#filter-page-size').value) || 20;
      resourceState.page = 1;
      loadResources();
    });
  }
  let qTimer = null;
  $('#filter-q').addEventListener('input', () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => {
      resourceState.page = 1;
      loadResources();
    }, 220);
  });
  $('#resources-prev').addEventListener('click', () => {
    if (resourceState.page > 1) { resourceState.page -= 1; loadResources(); }
  });
  $('#resources-next').addEventListener('click', () => {
    if (resourceState.page < resourceState.totalPages) { resourceState.page += 1; loadResources(); }
  });
  for (const id of ['audit-resource', 'audit-action']) {
    $('#' + id).addEventListener('change', () => { auditState.page = 1; loadAudit(); });
  }
  $('#audit-prev').addEventListener('click', () => { if (auditState.page > 1) { auditState.page -= 1; loadAudit(); } });
  $('#audit-next').addEventListener('click', () => { if (auditState.page < auditState.totalPages) { auditState.page += 1; loadAudit(); } });

  async function loadCategories() {
    const body = $('#categories-body');
    try {
      const items = await ensureCategories(true);
      body.textContent = '';
      if (!items.length) {
        body.appendChild(el('tr', {}, [el('td', { colspan: '5', class: 'muted', text: '还没有分类。' })]));
        return;
      }
      for (const item of items) {
        const actions = el('div', { class: 'cell-actions' });
        const edit = el('button', { type: 'button', class: 'mini', text: '编辑' });
        edit.addEventListener('click', () => openCategoryModal(item));
        actions.appendChild(edit);
        const remove = el('button', { type: 'button', class: 'mini danger', text: '删除' });
        remove.addEventListener('click', () => removeCategory(item));
        actions.appendChild(remove);
        body.appendChild(
          el('tr', {}, [
            el('td', { class: 'cell-name', text: item.name }),
            el('td', { class: 'mono', text: item.slug }),
            el('td', { text: String(item.sortOrder) }),
            el('td', { text: String(item.count) }),
            el('td', {}, [actions]),
          ])
        );
      }
    } catch (error) {
      body.textContent = '';
      body.appendChild(el('tr', {}, [el('td', { colspan: '5', class: 'muted', text: errorText(error) })]));
    }
  }

  function openCategoryModal(category) {
    editingCategoryId = category ? category.id : null;
    categoryForm.reset();
    categoryError.hidden = true;
    $('#category-modal-title').textContent = category ? '编辑分类' : '新建分类';
    if (category) {
      $('#cat-name').value = category.name;
      $('#cat-slug').value = category.slug;
      $('#cat-sort').value = String(category.sortOrder);
    } else {
      $('#cat-sort').value = '0';
    }
    categoryModal.showModal();
    $('#cat-name').focus();
  }

  categoryForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    categoryError.hidden = true;
    const payload = {
      name: $('#cat-name').value.trim(),
      slug: $('#cat-slug').value.trim(),
      sortOrder: $('#cat-sort').value,
    };
    try {
      if (editingCategoryId) await adminFetch(`/categories/${editingCategoryId}`, { method: 'PUT', body: payload });
      else await adminFetch('/categories', { method: 'POST', body: payload });
      categoryModal.close();
      toast('分类已保存');
      loadCategories();
      loadResources();
      refreshDashboard();
    } catch (error) {
      categoryError.textContent = errorText(error);
      categoryError.hidden = false;
    }
  });

  async function removeCategory(category) {
    if (!window.confirm(`确定删除分类「${category.name}」？`)) return;
    try {
      await adminFetch(`/categories/${category.id}`, { method: 'DELETE' });
      toast('分类已删除');
      loadCategories();
      refreshDashboard();
    } catch (error) {
      toast(errorText(error), 'error');
    }
  }

  $('#btn-new-category').addEventListener('click', () => openCategoryModal(null));

  // ---------- settings ----------
  const settingsForm = $('#settings-form');
  const settingsError = $('#settings-error');
  const settingsOk = $('#settings-ok');
  let settingsDefaults = null;

  function fillSettings(settings) {
    $('#set-siteName').value = settings.siteName || '';
    $('#set-tagline').value = settings.tagline || '';
    $('#set-description').value = settings.description || '';
    $('#set-announcement').value = settings.announcement || '';
  }

  async function loadSettings() {
    try {
      const data = await adminFetch('/settings');
      settingsDefaults = data.defaults;
      fillSettings(data.settings);
      loadCommercialPilot();
    } catch (error) {
      toast(errorText(error), 'error');
    }
  }

  // Stage 4: Commercial Pilot Control Panel (all switches default OFF)
  async function loadCommercialPilot() {
    const panel = document.querySelector('section[data-panel="settings"]');
    if (!panel) return;
    let host = document.getElementById('admin-commercial-panel');
    if (!host) {
      host = el('div', { class: 'panel', id: 'admin-commercial-panel', style: 'margin-top:18px' });
      panel.append(host);
    }
    host.textContent = '';
    host.append(el('div', { class: 'panel-head' }, [el('h2', { text: '商业化试点总控（默认全关）' })]), el('p', { class: 'muted small', text: '所有试点入口默认关闭；关闭时公共站恢复原状，自然榜单、评分、AI 推荐与免费额度不受任何影响。' }));
    try {
      const data = await adminFetch('/commercial');
      const flagSpecs = [
        ['developerPromo', 'R4.1 独立开发者推广'],
        ['sponsorSlots', 'R4.2 赞助推荐位'],
        ['vendorCoop', 'R4.3 软件厂商合作'],
        ['proAiDemo', 'R4.4 高级 AI 演示（模拟权益）'],
        ['enterpriseDemo', 'R4.5 企业工具选型报告样例'],
      ];
      const checks = {};
      const flagBox = el('div', { style: 'display:flex;flex-wrap:wrap;gap:12px;margin:12px 0' });
      for (const [key, label] of flagSpecs) {
        const chk = el('input', { type: 'checkbox' });
        chk.checked = Boolean(data.flags && data.flags[key]);
        checks[key] = chk;
        flagBox.append(el('label', { style: 'display:inline-flex;align-items:center;gap:6px;cursor:pointer' }, [chk, el('span', { text: label })]));
      }
      const saveFlagsBtn = el('button', { type: 'button', class: 'btn-solid sm', text: '保存试点开关' });
      saveFlagsBtn.addEventListener('click', async () => {
        saveFlagsBtn.disabled = true;
        try {
          const body = {};
          for (const [k] of flagSpecs) body[k] = checks[k].checked;
          await adminFetch('/commercial/flags', { method: 'PUT', body });
          toast('商业化试点开关已更新');
          loadCommercialPilot();
        } catch (e) { toast(errorText(e), 'error'); saveFlagsBtn.disabled = false; }
      });
      host.append(flagBox, saveFlagsBtn);
      host.append(el('p', { class: 'small muted', style: 'margin-top:12px', text: `开发者推广申请：${(data.devPromos || []).length} 条 ｜ 赞助位：${(data.sponsors || []).length} 条 ｜ 厂商合作申请：${(data.vendorInquiries || []).length} 条` }));
    } catch (e) {
      host.append(el('p', { class: 'form-error', text: '加载试点状态失败：' + errorText(e) }));
    }
  }

  settingsForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    settingsError.hidden = true;
    settingsOk.hidden = true;
    const payload = {
      siteName: $('#set-siteName').value.trim(),
      tagline: $('#set-tagline').value.trim(),
      description: $('#set-description').value.trim(),
      announcement: $('#set-announcement').value.trim(),
    };
    try {
      const data = await adminFetch('/settings', { method: 'PUT', body: payload });
      fillSettings(data.settings);
      settingsOk.textContent = '设置已保存，公开页面刷新后生效。';
      settingsOk.hidden = false;
      toast('设置已保存');
      try {
        const site = await window.SY.api('/api/settings');
        for (const node of document.querySelectorAll('[data-site-name]')) node.textContent = site.settings.siteName;
      } catch {
        /* ignore */
      }
    } catch (error) {
      settingsError.textContent = errorText(error);
      settingsError.hidden = false;
    }
  });

  $('#btn-reset-settings').addEventListener('click', () => {
    if (!settingsDefaults) {
      toast('默认文案还没加载完成', 'error');
      return;
    }
    fillSettings(settingsDefaults);
    toast('已填入默认文案，点击「保存设置」后生效');
  });

  // ---------- password visibility ----------
  function setPasswordToggle(button, visible) {
    const input = document.getElementById(button.dataset.pwToggle);
    if (!input) return;
    input.type = visible ? 'text' : 'password';
    button.setAttribute('aria-pressed', String(visible));
    const name = button.dataset.pwLabel || '密码';
    const label = visible ? `隐藏${name}` : `显示${name}`;
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
  }

  function resetPasswordToggles(root) {
    (root || document).querySelectorAll('[data-pw-toggle]').forEach((button) => setPasswordToggle(button, false));
  }

  document.querySelectorAll('[data-pw-toggle]').forEach((button) => {
    button.addEventListener('click', () => {
      setPasswordToggle(button, button.getAttribute('aria-pressed') !== 'true');
    });
  });

  // ---------- password ----------
  const passwordModal = $('#password-modal');
  const passwordForm = $('#password-form');
  const passwordError = $('#password-error');

  $('#btn-password').addEventListener('click', () => {
    passwordForm.reset();
    resetPasswordToggles(passwordForm);
    passwordError.hidden = true;
    passwordModal.showModal();
    $('#pw-current').focus();
  });

  passwordForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    passwordError.hidden = true;
    const currentPassword = $('#pw-current').value;
    const newPassword = $('#pw-new').value;
    const confirmPassword = $('#pw-confirm').value;
    if (newPassword !== confirmPassword) {
      passwordError.textContent = '两次输入的新密码不一致';
      passwordError.hidden = false;
      return;
    }
    try {
      await adminFetch('/password', { method: 'POST', body: { currentPassword, newPassword } });
      passwordModal.close();
      csrf = null;
      toast('密码已更新，请用新密码重新登录');
      showLogin();
    } catch (error) {
      passwordError.textContent = errorText(error);
      passwordError.hidden = false;
    }
  });

  // ---------- 欢迎动画预览（仅后台，手动只读） ----------
  // welcome.js 与 React 岛只在点击时按需加载；预览不会请求 claim、不会写用户记录。
  const previewWelcomeButton = $('#btn-preview-welcome');
  if (previewWelcomeButton) {
    let previewBusy = false;
    previewWelcomeButton.addEventListener('click', async () => {
      if (previewBusy) return;
      // 不设置 disabled：按钮被禁用会先丢焦点，欢迎层关闭时就没法把焦点还回来。
      previewBusy = true;
      previewWelcomeButton.setAttribute('aria-busy', 'true');
      try {
        const welcome = await import('/assets/welcome.js');
        const shown = await welcome.preview();
        if (!shown) toast('预览暂时无法打开，请关闭其他弹窗后重试');
      } catch {
        toast('欢迎动画加载失败，请稍后重试', 'error');
      } finally {
        previewBusy = false;
        previewWelcomeButton.removeAttribute('aria-busy');
      }
    });
  }

  // ---------- logout ----------
  $('#btn-logout').addEventListener('click', async () => {
    try {
      await adminFetch('/logout', { method: 'POST' });
    } catch {
      /* 即使请求失败也回到登录界面 */
    }
    csrf = null;
    operator = '';
    loginForm.reset();
    resetPasswordToggles(loginForm);
    showLogin();
    toast('已退出登录');
  });

  // ---------- submissions（投稿审核） ----------
  const submissionModal = $('#submission-modal');
  const submissionError = $('#submission-error');
  let submissionState = { status: 'pending', page: 1, pageSize: 10, totalPages: 1 };
  let currentSubmission = null;

  const SUB_STATUS_TEXT = { pending: '待审核', approved: '已通过', rejected: '已拒绝' };

  async function loadSubmissionCounts() {
    try {
      const { counts } = await adminFetch('/submissions/counts');
      const badge = $('#pending-count');
      if (!badge) return;
      const pending = (counts && counts.pending) || 0;
      badge.textContent = String(pending);
      badge.hidden = pending === 0;
    } catch {
      /* 角标失败不影响审核列表 */
    }
  }

  async function loadSubmissions() {
    const body = $('#submissions-body');
    const note = $('#submission-note');
    body.textContent = '';
    try {
      const data = await adminFetch(
        `/submissions?status=${encodeURIComponent(submissionState.status)}&page=${submissionState.page}&pageSize=${submissionState.pageSize}`
      );
      submissionState.totalPages = data.totalPages || 1;
      $('#submissions-page').textContent = `第 ${data.page} / ${data.totalPages} 页 · 共 ${data.total} 条`;
      $('#submissions-prev').disabled = data.page <= 1;
      $('#submissions-next').disabled = data.page >= data.totalPages;
      note.textContent =
        data.counts && data.counts.pending
          ? `还有 ${data.counts.pending} 条待审核。投稿只收官方链接，维护者打开来源核对后再决定是否发布。`
          : '当前筛选下没有待处理投稿。投稿只收官方链接，维护者打开来源核对后再决定是否发布。';
      if (!data.items.length) {
        body.appendChild(el('tr', {}, [el('td', { colspan: '7', class: 'muted', text: '这一栏还没有投稿。' })]));
        return;
      }
      for (const item of data.items) {
        const open = el('button', { class: 'mini', type: 'button', text: '查看' });
        open.addEventListener('click', () => openSubmission(item.id));
        const actions = el('div', { class: 'cell-actions' }, [open]);
        if (item.status === 'rejected') {
          const remove = el('button', { class: 'mini danger', type: 'button', text: '删除' });
          remove.addEventListener('click', () => deleteSubmission(item));
          actions.appendChild(remove);
        }
        body.appendChild(
          el('tr', {}, [
            el('td', { class: 'mono small', text: item.code }),
            el('td', { class: 'cell-name', text: item.name }),
            el('td', { text: item.type === 'website' ? '网站' : item.platformLinks?.length ? item.platformLinks.map(p=>platformLabels[p.platform]).join(' / ') : platformLabels[item.platform] }),
            el('td', { text: item.category ? item.category.name : '未指定' }),
            el('td', { text: formatDate(item.createdAt, true) }),
            el('td', {}, [el('span', { class: `badge-status ${item.status === 'approved' ? 'published' : item.status === 'rejected' ? 'draft' : 'pending'}`, text: SUB_STATUS_TEXT[item.status] || item.status })]),
            el('td', {}, [actions]),
          ])
        );
      }
    } catch (error) {
      body.appendChild(el('tr', {}, [el('td', { colspan: '7', class: 'muted', text: errorText(error) })]));
    }
  }

  function fillSubmissionModal(item) {
    $('#submission-code').textContent = `回执 ${item.code} · ${SUB_STATUS_TEXT[item.status] || item.status} · 提交于 ${formatDate(item.createdAt, true)}`;
    $('#sub-edit-name').value = item.name || '';
    $('#sub-edit-summary').value = item.summary || '';
    $('#sub-edit-description').value = item.description || '';
    $('#sub-edit-url').value = item.url || '';
    $('#sub-edit-version').value = item.version || '';
    $('#sub-edit-platform').value = item.platform || 'android';
    $('#sub-edit-tags').value = (item.tags || []).join(', ');
    $('#sub-edit-note').value = item.reviewNote || '';

    const category = $('#sub-edit-category');
    category.textContent = '';
    category.appendChild(el('option', { value: '', text: '未指定分类' }));
    for (const cat of cachedCategories || []) {
      category.appendChild(el('option', { value: cat.slug, text: cat.name }));
    }
    category.value = item.category ? item.category.slug : '';
    if (category.value !== (item.category ? item.category.slug : '')) category.value = '';

    const fileChip = $('#submission-file');
    if (item.file && item.file.available) {
      fileChip.textContent = '';
      fileChip.appendChild(
        el('span', {
          text: `${item.file.name} · ${formatBytes(item.file.size)} · ${item.file.sha256.slice(0, 16)}…`,
        })
      );
      if (item.status === 'pending') {
        const link = el('a', { class: 'mini', href: `/api/admin/submissions/${item.id}/file`, text: '下载核对' });
        fileChip.appendChild(link);
        fileChip.appendChild(el('span', { class: 'small muted', text: '历史附件，仅登录管理员可下载' }));
      } else if (item.file.transferred) {
        fileChip.appendChild(el('span', { class: 'small muted', text: '已移交到正式链装包库' }));
      } else {
        fileChip.appendChild(el('span', { class: 'small muted', text: '附件已清理' }));
      }
    } else {
      fileChip.textContent = '没有附件';
    }

    const contact = [];
    if (item.contact && item.contact.name) contact.push(item.contact.name);
    if (item.contact && item.contact.email) contact.push(item.contact.email);
    $('#submission-contact').textContent = '联系方式（仅管理员可见）：' + (contact.length ? contact.join(' · ') : '未填写');
    $('#submission-review').textContent =
      item.status === 'pending'
        ? '审核记录：尚未审核'
        : `审核记录：${SUB_STATUS_TEXT[item.status]} · ${item.reviewer || 'admin'} · ${item.reviewedAt ? formatDate(item.reviewedAt, true) : ''}${item.reviewNote ? ' · ' + item.reviewNote : ''}`;

    const isWebsite = item.type === 'website';
    const urlRow = $('#sub-edit-url-row');
    const platformRow = $('#sub-edit-platform-row');
    if (urlRow) urlRow.hidden = !isWebsite;
    if (platformRow) platformRow.hidden = isWebsite;
    setStar('sub-edit-platform-star', !isWebsite);
    /* 软件投稿批准时 admin.js 始终提交 version 字段，服务端 normalizeSubmission 对已出现的
       version 做 required 校验（server/submissions.js:168-170），因此软件走版本必填。 */
    setStar('sub-edit-version-star', !isWebsite);
    setAriaRequired('sub-edit-platform', !isWebsite);
    setAriaRequired('sub-edit-version', !isWebsite);
    setStar('sub-edit-note-star', false);
    setAriaRequired('sub-edit-note', false);

    const locked = item.status !== 'pending';
    for (const id of ['#sub-edit-name', '#sub-edit-summary', '#sub-edit-description', '#sub-edit-url', '#sub-edit-version', '#sub-edit-platform', '#sub-edit-tags', '#sub-edit-note', '#sub-edit-category']) {
      $(id).disabled = locked;
    }
    $('#submission-approve').disabled = locked;
    $('#submission-reject').disabled = locked;
    $('#submission-approve').textContent = item.type === 'website' ? '批准并发布到网站导航' : '批准并发布到软件下载';
  }

  async function openSubmission(id) {
    submissionError.hidden = true;
    try {
      await ensureCategories();
      const { submission } = await adminFetch(`/submissions/${id}`);
      currentSubmission = submission;
      fillSubmissionModal(submission);
      submissionModal.showModal();
    } catch (error) {
      toast(errorText(error), 'error');
    }
  }

  function submissionPayload() {
    return {
      name: $('#sub-edit-name').value.trim(),
      summary: $('#sub-edit-summary').value.trim(),
      description: $('#sub-edit-description').value.trim(),
      url: $('#sub-edit-url').value.trim(),
      platform: $('#sub-edit-platform').value,
      version: $('#sub-edit-version').value.trim(),
      categorySlug: $('#sub-edit-category').value,
      tags: $('#sub-edit-tags').value.trim(),
      reviewNote: $('#sub-edit-note').value.trim(),
    };
  }

  /* F3：拒绝时审核备注必填、批准时选填——按即将执行的操作同步星号。 */
  function syncSubmissionNoteRequired(rejecting) {
    setStar('sub-edit-note-star', rejecting);
    setAriaRequired('sub-edit-note', rejecting);
  }

  $('#submission-reject').addEventListener('focus', () => syncSubmissionNoteRequired(true));
  $('#submission-approve').addEventListener('focus', () => syncSubmissionNoteRequired(false));

  $('#submission-approve').addEventListener('click', async () => {
    if (!currentSubmission) return;
    submissionError.hidden = true;
    try {
      await adminFetch(`/submissions/${currentSubmission.id}/approve`, { method: 'POST', body: submissionPayload() });
      submissionModal.close();
      toast('已批准并发布');
      await loadSubmissions();
      await loadSubmissionCounts();
    } catch (error) {
      submissionError.textContent = errorText(error);
      submissionError.hidden = false;
    }
  });

  $('#submission-reject').addEventListener('click', async () => {
    if (!currentSubmission) return;
    syncSubmissionNoteRequired(true);
    const note = $('#sub-edit-note').value.trim();
    submissionError.hidden = true;
    if (!note) {
      submissionError.textContent = '拒绝时请填写理由。';
      submissionError.hidden = false;
      return;
    }
    if (!window.confirm('确认拒绝这条投稿？附件会被删除。')) return;
    try {
      await adminFetch(`/submissions/${currentSubmission.id}/reject`, { method: 'POST', body: { note } });
      submissionModal.close();
      toast('已拒绝并清理附件');
      await loadSubmissions();
      await loadSubmissionCounts();
    } catch (error) {
      submissionError.textContent = errorText(error);
      submissionError.hidden = false;
    }
  });

  async function deleteSubmission(item) {
    if (!window.confirm(`确认删除投稿「${item.name}」？`)) return;
    try {
      await adminFetch(`/submissions/${item.id}`, { method: 'DELETE' });
      toast('已删除');
      await loadSubmissions();
      await loadSubmissionCounts();
    } catch (error) {
      toast(errorText(error), 'error');
    }
  }

  $('#submission-status').addEventListener('change', (event) => {
    submissionState.status = event.target.value;
    submissionState.page = 1;
    loadSubmissions();
  });

  $('#submissions-prev').addEventListener('click', () => {
    if (submissionState.page > 1) {
      submissionState.page -= 1;
      loadSubmissions();
    }
  });

  $('#submissions-next').addEventListener('click', () => {
    if (submissionState.page < submissionState.totalPages) {
      submissionState.page += 1;
      loadSubmissions();
    }
  });

  $('#btn-refresh-submissions').addEventListener('click', () => {
    loadSubmissions();
    loadSubmissionCounts();
  });

  // ---------- modal close buttons ----------
  for (const button of document.querySelectorAll('[data-close]')) {
    button.addEventListener('click', () => {
      const dialog = button.closest('dialog');
      if (dialog) dialog.close();
    });
  }

  // ---------- login ----------
  async function fetchCsrf() {
    const response = await fetch('/api/admin/session', { credentials: 'same-origin', headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error('无法连接管理接口');
    return response.json();
  }

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    loginError.hidden = true;
    const username = $('#login-username').value.trim();
    const password = $('#login-password').value;
    if (!username || !password) {
      loginError.textContent = '请输入用户名和密码';
      loginError.hidden = false;
      return;
    }
    loginSubmit.disabled = true;
    try {
      // 先取一次匿名 CSRF token（写入 csrf cookie），再做 double-submit
      await fetchCsrf();
      const response = await fetch('/api/admin/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-csrf-token': readCookie('csrf') },
        body: JSON.stringify({ username, password }),
      });
      const text = await response.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      if (response.ok && data && data.ok) {
        csrf = data.csrfToken;
        $('#login-password').value = '';
        resetPasswordToggles(loginForm);
        enterAdmin(data.username || username);
        toast('登录成功');
        return;
      }
      const message = (data && data.error && data.error.message) || `登录失败（${response.status}）`;
      loginError.textContent = response.status === 429 ? `${message}（请等待后重试）` : message;
      loginError.hidden = false;
    } catch (error) {
      loginError.textContent = errorText(error);
      loginError.hidden = false;
    } finally {
      loginSubmit.disabled = false;
    }
  });

  // ---------- comments（C4：留言管理）----------
  const commentState = { page: 1, pageSize: 20, totalPages: 1, status: 'pending', q: '', resource: '' };
  let replyingCommentId = 0;
  let rejectingCommentId = 0;

  function commentStatusLabel(status) {
    return (
      { pending: '待审核', approved: '已通过', rejected: '已拒绝', hidden: '已隐藏', trashed: '回收站' }[status] || status
    );
  }

  function commentCell(text, className) {
    return el('div', { class: className || '', text, title: text });
  }

  function commentActions(item) {
    const actions = [];
    if (item.status !== 'approved' && item.status !== 'trashed') {
      actions.push(el('button', { class: 'mini', type: 'button', 'data-action': 'approved', 'data-id': String(item.id) }, ['通过']));
    }
    if (item.status === 'approved') {
      actions.push(el('button', { class: 'mini', type: 'button', 'data-action': 'hidden', 'data-id': String(item.id) }, ['隐藏']));
    }
    if (item.status === 'pending') {
      actions.push(el('button', { class: 'mini', type: 'button', 'data-action': 'reject', 'data-id': String(item.id) }, ['拒绝']));
    }
    if (item.status !== 'trashed') {
      actions.push(el('button', { class: 'mini', type: 'button', 'data-action': 'trashed', 'data-id': String(item.id) }, ['回收']));
    } else {
      actions.push(el('button', { class: 'mini', type: 'button', 'data-action': 'pending', 'data-id': String(item.id) }, ['恢复待审']));
    }
    actions.push(el('button', { class: 'mini', type: 'button', 'data-action': 'reply', 'data-id': String(item.id) }, [item.reply ? '改回复' : '回复']));
    return el('div', { class: 'cta-row' }, actions);
  }

  function renderComments(result) {
    const body = $('#comments-body');
    body.textContent = '';
    if (!result.items.length) {
      const row = el('tr', null, [el('td', { colspan: '6', class: 'empty-cell', text: '当前筛选下没有留言' })]);
      body.append(row);
    }
    for (const item of result.items) {
      const status = el('span', { class: `badge-status is-${item.status}`, text: commentStatusLabel(item.status) });
      if (item.rejectReason) status.title = `拒绝理由：${item.rejectReason}`;
      const content = el('div', { class: 'cell-comment' }, [
        el('p', { text: item.body }),
        item.reply ? el('p', { class: 'small muted', text: `管理员回复：${item.reply.body}` }) : null,
      ]);
      body.append(
        el('tr', null, [
          el('td', null, [el('a', { href: `/resources/${item.resourceId}`, target: '_blank', rel: 'noopener', text: item.resourceName || `#${item.resourceId}` })]),
          el('td', { text: item.nickname }),
          el('td', null, [content]),
          el('td', null, [status]),
          el('td', { class: 'small muted', text: formatDate(item.createdAt) }),
          el('td', null, [commentActions(item)]),
        ])
      );
    }
    const counts = result.counts || {};
    const badge = $('#comment-count');
    if (badge) {
      const pending = counts.pending || 0;
      badge.textContent = String(pending);
      badge.hidden = pending === 0;
    }
    $('#comments-page').textContent = `第 ${result.page} / ${result.totalPages} 页 · 共 ${result.total} 条`;
    $('#comments-prev').disabled = result.page <= 1;
    $('#comments-next').disabled = result.page >= result.totalPages;
  }

  async function loadComments() {
    const params = new URLSearchParams({
      status: commentState.status,
      pageSize: String(commentState.pageSize),
      page: String(commentState.page),
    });
    if (commentState.q) params.set('q', commentState.q);
    if (commentState.resource.trim()) {
      const text = commentState.resource.trim();
      if (/^\d+$/.test(text)) params.set('resourceId', text);
      else params.set('resource', text);
    }
    try {
      const result = await adminFetch(`/comments?${params.toString()}`);
      commentState.totalPages = result.totalPages;
      commentState.items = result.items;
      renderComments(result);
    } catch (error) {
      $('#comments-body').textContent = '';
      $('#comments-body').append(el('tr', null, [el('td', { colspan: '6', class: 'empty-cell', text: errorText(error) })]));
    }
  }

  function commentActionPayload(id, action) {
    return adminFetch(`/comments/${id}/status`, { method: 'POST', body: { action } });
  }

  $('#btn-refresh-comments').addEventListener('click', () => loadComments());
  $('#comment-status').addEventListener('change', (event) => {
    commentState.status = event.target.value;
    commentState.page = 1;
    loadComments();
  });
  $('#comment-page-size').addEventListener('change', (event) => {
    commentState.pageSize = Number(event.target.value) || 20;
    commentState.page = 1;
    loadComments();
  });
  $('#comment-resource').addEventListener('input', (event) => {
    commentState.resource = event.target.value;
    commentState.page = 1;
    window.clearTimeout(commentState.timer);
    commentState.timer = window.setTimeout(loadComments, 220);
  });

  $('#comment-q').addEventListener('input', (event) => {
    commentState.q = event.target.value.trim();
    commentState.page = 1;
    window.clearTimeout(commentState.timer);
    commentState.timer = window.setTimeout(loadComments, 220);
  });
  $('#comments-prev').addEventListener('click', () => {
    if (commentState.page > 1) {
      commentState.page -= 1;
      loadComments();
    }
  });
  $('#comments-next').addEventListener('click', () => {
    if (commentState.page < commentState.totalPages) {
      commentState.page += 1;
      loadComments();
    }
  });

  $('#comments-body').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const id = Number(button.dataset.id);
    const action = button.dataset.action;
    if (action === 'reply') {
      const item = (commentState.items || []).find((row) => row.id === id);
      if (!item) return;
      replyingCommentId = id;
      $('#comment-reply-title').textContent = '回复留言';
      $('#comment-reply-quote').textContent = `${item.nickname}：${item.body}`;
      $('#comment-reply-text').value = item.reply ? item.reply.body : '';
      $('#comment-reply-error').hidden = true;
      $('#comment-reply-modal').showModal();
      $('#comment-reply-text').focus();
      return;
    }
    if (action === 'reject') {
      rejectingCommentId = id;
      $('#comment-reject-note').value = '';
      $('#comment-reject-error').hidden = true;
      $('#comment-reject-modal').showModal();
      $('#comment-reject-note').focus();
      return;
    }
    button.disabled = true;
    try {
      await commentActionPayload(id, action);
      toast(`已${commentStatusLabel(action)}`);
      loadComments();
    } catch (error) {
      toast(errorText(error), 'error');
      button.disabled = false;
    }
  });

  $('#comment-reply-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const error = $('#comment-reply-error');
    error.hidden = true;
    const submit = $('#comment-reply-submit');
    submit.disabled = true;
    try {
      await adminFetch(`/comments/${replyingCommentId}/reply`, {
        method: 'POST',
        body: { reply: $('#comment-reply-text').value },
      });
      $('#comment-reply-modal').close();
      toast('回复已保存');
      loadComments();
    } catch (err) {
      error.textContent = errorText(err);
      error.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });

  $('#comment-reject-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const error = $('#comment-reject-error');
    error.hidden = true;
    const note = $('#comment-reject-note').value.trim();
    if (!note) {
      error.textContent = '请填写拒绝理由';
      error.hidden = false;
      return;
    }
    const submit = $('#comment-reject-submit');
    submit.disabled = true;
    try {
      await adminFetch(`/comments/${rejectingCommentId}/status`, {
        method: 'POST',
        body: { action: 'rejected', note },
      });
      $('#comment-reject-modal').close();
      toast('已拒绝该留言');
      loadComments();
    } catch (err) {
      error.textContent = errorText(err);
      error.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });


  // ---------- visitors（V7：访客管理）----------
  const VISITOR_STATUS_LABELS = { active: '正常', banned: '已封禁' };
  const visitorState = { page: 1, pageSize: 20, totalPages: 1 };

  function visitorStatusBadge(status) {
    const label = VISITOR_STATUS_LABELS[status] || status;
    return el('span', { class: `badge-status is-${status}`, text: label });
  }

  // 封禁身份不可补发：按钮直接禁用，并给出可读的原因（服务端仍会独立拒绝）。
  function reissueButton(item) {
    const button = el('button', { type: 'button', class: 'mini danger reissue-trigger', text: '补发凭证', onclick: () => openVisitorReissue(item) });
    if (item.status === 'banned') {
      button.disabled = true;
      button.title = '已封禁身份不可补发恢复凭证';
      button.setAttribute('aria-disabled', 'true');
    }
    return button;
  }

  function renderVisitors(result) {
    visitorState.page = result.page;
    visitorState.totalPages = result.totalPages;
    const body = $('#visitors-body');
    body.textContent = '';
    if (!result.items.length) {
      body.append(el('tr', {}, [el('td', { colspan: '6', class: 'muted' }, ['还没有访客身份。'])]));
    }
    for (const item of result.items) {
      const avatar = el('span', { class: 'v-avatar v-avatar-sm' });
      if (item.avatarUrl) avatar.append(el('img', { src: item.avatarUrl, alt: '', loading: 'lazy' }));
      else avatar.append(el('span', { class: 'v-avatar-fallback', text: '游' }));
      const who = el('div', { class: 'cell-name' }, [
        el('div', { class: 'visitor-cell' }, [
          avatar,
          el('div', {}, [
            el('strong', { text: item.nickname }),
            el('p', { class: 'small muted', text: item.publicId }),
          ]),
        ]),
      ]);
      const actions = el('div', { class: 'row-actions' }, [
        el('button', {
          type: 'button',
          class: 'mini',
          text: item.status === 'banned' ? '解封' : '封禁',
          onclick: async () => {
            const next = item.status === 'banned' ? 'unban' : 'ban';
            try {
              await adminFetch(`/visitors/${item.id}/status`, { method: 'POST', body: { action: next } });
              toast(next === 'ban' ? '已封禁该访客' : '已解封该访客');
              loadVisitors();
            } catch (err) {
              toast(errorText(err));
            }
          },
        }),
        el('button', {
          type: 'button',
          class: 'mini',
          text: '重置头像',
          onclick: async () => {
            try {
              await adminFetch(`/visitors/${item.id}/reset`, { method: 'POST', body: { field: 'avatar' } });
              toast('已重置为默认头像');
              loadVisitors();
            } catch (err) {
              toast(errorText(err));
            }
          },
        }),
        el('button', {
          type: 'button',
          class: 'mini',
          text: '清空简介',
          onclick: async () => {
            try {
              await adminFetch(`/visitors/${item.id}/reset`, { method: 'POST', body: { field: 'bio' } });
              toast('已清空简介');
              loadVisitors();
            } catch (err) {
              toast(errorText(err));
            }
          },
        }),
        reissueButton(item),
        el('button', { type: 'button', class: 'mini', text: '更正昵称', onclick: () => openVisitorRename(item) }),
      ]);
      body.append(
        el('tr', {}, [
          el('td', {}, [who]),
          el('td', { class: 'small' }, [item.bio || '—']),
          el('td', { class: 'small' }, [String(item.commentCount || 0)]),
          el('td', {}, [visitorStatusBadge(item.status)]),
          el('td', { class: 'small muted' }, [formatDate(item.createdAt)]),
          el('td', {}, [actions]),
        ])
      );
    }
    $('#visitors-page').textContent = `第 ${result.page} / ${result.totalPages} 页`;
    $('#visitors-prev').disabled = result.page <= 1;
    $('#visitors-next').disabled = result.page >= result.totalPages;
  }

  async function loadVisitors() {
    const params = new URLSearchParams({
      page: String(visitorState.page),
      pageSize: String(visitorState.pageSize),
      status: $('#visitor-status').value,
    });
    const q = $('#visitor-q').value.trim();
    if (q) params.set('q', q);
    const note = $('#visitors-note');
    try {
      const result = await adminFetch(`/visitors?${params.toString()}`);
      renderVisitors(result);
      note.textContent = `访客身份免注册，昵称全站唯一。当前共 ${result.counts.all} 个身份，其中已封禁 ${result.counts.banned} 个；这里不展示恢复凭证与会话明文。`;
    } catch (err) {
      note.textContent = errorText(err);
    }
  }

  function openVisitorRename(item) {
    const modal = $('#visitor-rename-modal');
    const input = $('#visitor-rename-input');
    const error = $('#visitor-rename-error');
    error.hidden = true;
    input.value = item.nickname;
    $('#visitor-rename-hint').textContent = `当前昵称：${item.nickname}。更正后历史留言会显示新昵称；不能改成冒名或与他人重复的昵称。`;
    modal.dataset.visitorId = String(item.id);
    modal.showModal();
    input.focus();
    input.select();
  }

  $('#visitor-rename-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const modal = $('#visitor-rename-modal');
    const error = $('#visitor-rename-error');
    const id = modal.dataset.visitorId;
    const nickname = $('#visitor-rename-input').value.trim();
    const submit = $('#visitor-rename-submit');
    error.hidden = true;
    submit.disabled = true;
    try {
      await adminFetch(`/visitors/${id}/rename`, { method: 'POST', body: { nickname } });
      modal.close();
      toast('昵称已更正');
      loadVisitors();
    } catch (err) {
      error.textContent = errorText(err);
      error.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });

  for (const close of document.querySelectorAll('#visitor-rename-modal [data-close]')) {
    close.addEventListener('click', () => $('#visitor-rename-modal').close());
  }

  // ---------- 补发恢复凭证（R5：明文只活在本次弹窗，关闭即清） ----------
  const reissueState = { visitorId: '', recovery: '', nickname: '', publicId: '', objectUrl: '', suppressCloseClear: false };

  // 清空密码/原因/凭证 DOM 与内存，并撤销下载 object URL；不可用于重开历史结果。
  // keepRecovery：成功接力到结果弹窗时只清密码与原因，保留本次凭证。
  function clearReissueSensitive(options = {}) {
    const keepRecovery = options.keepRecovery === true;
    const selectors = keepRecovery
      ? ['#visitor-reissue-password', '#visitor-reissue-note']
      : ['#visitor-reissue-password', '#visitor-reissue-note', '#visitor-reissue-credential'];
    for (const selector of selectors) {
      const field = $(selector);
      if (field) field.value = '';
    }
    if (keepRecovery) return;
    for (const selector of ['#visitor-reissue-error', '#visitor-reissue-hint', '#visitor-reissue-result-error']) {
      const node = $(selector);
      if (node) {
        node.textContent = '';
        node.hidden = true;
      }
    }
    for (const selector of ['#visitor-reissue-target', '#visitor-reissue-result-target']) {
      const node = $(selector);
      if (node) node.textContent = '';
    }
    if (reissueState.objectUrl) {
      URL.revokeObjectURL(reissueState.objectUrl);
      reissueState.objectUrl = '';
    }
    reissueState.visitorId = '';
    reissueState.recovery = '';
    reissueState.nickname = '';
    reissueState.publicId = '';
  }

  function recoveryDisplay(value) {
    return String(value || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .replace(/(.{8})(?=.)/g, '$1-');
  }

  function openVisitorReissue(item) {
    // 切换目标：作废上一个目标在途的响应，绝不复用到新目标。
    reissueAttemptSeq += 1;
    // 接力标记只属于「刚刚成功」的那一次关闭，新开弹窗必须复位。
    reissueState.suppressCloseClear = false;
    clearReissueSensitive();
    const submit = $('#visitor-reissue-submit');
    submit.disabled = false;
    submit.textContent = '确认补发';
    reissueState.visitorId = String(item.id);
    reissueState.nickname = item.nickname || '';
    reissueState.publicId = item.publicId || '';
    $('#visitor-reissue-target').textContent = `目标身份：${item.nickname}（公开 ID ${item.publicId}）`;
    const error = $('#visitor-reissue-error');
    error.hidden = true;
    const modal = $('#visitor-reissue-modal');
    modal.showModal();
    $('#visitor-reissue-note').focus();
  }

  function showReissueResult(recovery, visitor) {
    const modal = $('#visitor-reissue-result-modal');
    reissueState.recovery = String(recovery || '');
    reissueState.nickname = (visitor && visitor.nickname) || reissueState.nickname || '';
    reissueState.publicId = (visitor && visitor.publicId) || reissueState.publicId || '';
    const field = $('#visitor-reissue-credential');
    field.value = recoveryDisplay(reissueState.recovery);
    $('#visitor-reissue-result-target').textContent = `目标身份：${reissueState.nickname}（公开 ID ${reissueState.publicId}）`;
    const error = $('#visitor-reissue-result-error');
    error.hidden = true;
    modal.showModal();
    field.focus();
    field.select();
  }

  $('#visitor-reissue-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const error = $('#visitor-reissue-error');
    const hint = $('#visitor-reissue-hint');
    const submit = $('#visitor-reissue-submit');
    if (submit.disabled) return; // 防重复提交：请求在途时忽略再次提交
    error.hidden = true;
    hint.hidden = true;
    const note = $('#visitor-reissue-note').value.trim();
    const password = $('#visitor-reissue-password').value;
    if (!note) {
      error.textContent = '请填写补发原因';
      error.hidden = false;
      return;
    }
    if (!password) {
      error.textContent = '请输入当前管理员密码';
      error.hidden = false;
      return;
    }
    const visitorId = reissueState.visitorId;
    const attempt = ++reissueAttemptSeq;
    const confirmModal = $('#visitor-reissue-modal');
    // 过期判定：代次变化（关闭/退出/换目标）、目标变化、或不处于确认弹窗中，一律丢弃。
    const stale = () => attempt !== reissueAttemptSeq || reissueState.visitorId !== visitorId || !confirmModal.open;
    submit.disabled = true;
    submit.textContent = '正在补发…';
    try {
      const data = await adminFetch(`/visitors/${visitorId}/recovery`, {
        method: 'POST',
        body: { currentPassword: password, note },
      });
      if (stale()) return; // 迟到成功不弹结果、不复活凭证，也不提示
      $('#visitor-reissue-password').value = '';
      $('#visitor-reissue-note').value = '';
      // 显式接力标记：成功关闭确认框时保留本次凭证，不依赖任一弹窗是否 open。
      reissueState.suppressCloseClear = true;
      confirmModal.close();
      toast('已补发新的恢复凭证');
      showReissueResult(data.recovery, data.visitor);
    } catch (err) {
      if (stale()) return; // 迟到失败不得污染已关闭或已换目标的弹窗
      if (typeof err.status === 'number') {
        // 明确失败：凭证未变或未生成，可修正后重试。
        error.textContent = errorText(err);
        error.hidden = false;
      } else {
        // 网络中断/超时：结果未知，不能诱导用户重试（可能已生效并让旧凭证失效）。
        hint.textContent = '网络异常，无法确认补发是否生效。请勿重复提交：先刷新页面与访客列表，再让对方试一次旧凭证；仍无法恢复时再补发一次。';
        hint.hidden = false;
      }
    } finally {
      if (attempt === reissueAttemptSeq) {
        submit.disabled = false;
        submit.textContent = '确认补发';
      }
    }
  });

  $('#visitor-reissue-copy').addEventListener('click', async () => {
    if (!reissueState.recovery) return;
    const field = $('#visitor-reissue-credential');
    field.select();
    try {
      await navigator.clipboard.writeText(field.value);
      toast('恢复凭证已复制');
    } catch {
      const copied = document.execCommand('copy');
      toast(copied ? '恢复凭证已复制' : '复制未成功，请长按凭证复制，或下载恢复文件');
    }
  });

  $('#visitor-reissue-download').addEventListener('click', () => {
    if (!reissueState.recovery) return;
    // 与 public/assets/recovery-file.js 的解析格式兼容：8 位一组、共 8 段。
    const text =
      `拾用 · 访客身份恢复凭证（管理员补发）\n` +
      `网站：${location.origin}\n` +
      `昵称：${reissueState.nickname}\n\n` +
      `${recoveryDisplay(reissueState.recovery)}\n\n` +
      `在网站右上角选择“恢复身份”，可导入本文件或粘贴凭证。\n` +
      `这是管理员补发的新凭证，此前备份的凭证已失效；请通过安全渠道交给对方，并删除聊天记录。\n` +
      `凭证可访问此身份的资料、收藏、留言和反馈，请保存在密码管理器或私人备份中，不要分享。\n`;
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    if (reissueState.objectUrl) URL.revokeObjectURL(reissueState.objectUrl);
    reissueState.objectUrl = URL.createObjectURL(blob);
    const link = el('a', { href: reissueState.objectUrl, download: 'shiyong-recovery.txt' });
    document.body.append(link);
    link.click();
    link.remove();
    toast('恢复文件已下载');
  });

  for (const dialog of document.querySelectorAll('#visitor-reissue-modal, #visitor-reissue-result-modal')) {
    for (const close of dialog.querySelectorAll('[data-close]')) {
      close.addEventListener('click', () => dialog.close());
    }
    // 取消 / 关闭 / Esc 都走 close 事件。
    // 成功接力：确认框关闭后结果框接力展示，显式标记下只清密码/原因，保留本次凭证。
    dialog.addEventListener('close', () => {
      // close 事件是异步任务：若同一弹窗已被新的目标重新打开，这次事件属于上一次关闭，
      // 不能清空新目标正在输入的状态。
      if (dialog.open) return;
      if (dialog.id === 'visitor-reissue-modal' && reissueState.suppressCloseClear) {
        reissueState.suppressCloseClear = false;
        clearReissueSensitive({ keepRecovery: true });
        return;
      }
      // 用户主动关闭/取消：作废在途请求，迟到响应不再打开结果或回填凭证。
      const other = dialog.id === 'visitor-reissue-modal' ? $('#visitor-reissue-result-modal') : $('#visitor-reissue-modal');
      if (other && other.open) return; // 另一个弹窗已经承载了新状态，迟到的关闭事件不得清空它
      reissueAttemptSeq += 1;
      const submit = $('#visitor-reissue-submit');
      submit.disabled = false;
      submit.textContent = '确认补发';
      clearReissueSensitive();
    });
  }

  $('#btn-refresh-visitors').addEventListener('click', () => {
    visitorState.page = 1;
    loadVisitors();
  });
  $('#visitor-status').addEventListener('change', () => {
    visitorState.page = 1;
    loadVisitors();
  });
  $('#visitor-page-size').addEventListener('change', () => {
    visitorState.pageSize = Number($('#visitor-page-size').value) || 20;
    visitorState.page = 1;
    loadVisitors();
  });
  let visitorQueryTimer = null;
  $('#visitor-q').addEventListener('input', () => {
    clearTimeout(visitorQueryTimer);
    visitorQueryTimer = setTimeout(() => {
      visitorState.page = 1;
      loadVisitors();
    }, 220);
  });
  $('#visitors-prev').addEventListener('click', () => {
    if (visitorState.page > 1) {
      visitorState.page -= 1;
      loadVisitors();
    }
  });
  $('#visitors-next').addEventListener('click', () => {
    if (visitorState.page < visitorState.totalPages) {
      visitorState.page += 1;
      loadVisitors();
    }
  });

  // ---------- 拾用 AI 管理 ----------
  let aiLoadSeq = 0;
  let aiSearchBound = false;
  let aiLastQuery = '';

  function formatYuanFromMicro(micro) {
    return (Number(micro || 0) / 1000000).toFixed(4);
  }

  function formatYuanFromCents(cents) {
    return (Number(cents || 0) / 100).toFixed(2);
  }

  function aiProgressCard(title, valueText, ratio, subText) {
    const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
    const level = ratio >= 1 ? 'is-danger' : ratio >= 0.7 ? 'is-warn' : '';
    const bar = el('div', { class: `ai-admin-bar ${level}`.trim() }, [el('span')]);
    bar.firstChild.style.width = `${pct}%`;
    return el('div', { class: 'ai-admin-metric' }, [
      el('small', { text: title }),
      el('strong', { text: valueText }),
      bar,
      el('small', { text: subText }),
    ]);
  }

  async function loadAI(queryOverride) {
    const statusEl = $('#ai-admin-status');
    const settingsBox = $('#ai-admin-settings');
    const usersBox = $('#ai-admin-users');
    const searchForm = $('#ai-admin-search');
    if (!statusEl || !settingsBox || !usersBox) return;

    if (!aiSearchBound && searchForm) {
      aiSearchBound = true;
      searchForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const input = searchForm.querySelector('input');
        aiLastQuery = input ? input.value.trim() : '';
        loadAI(aiLastQuery);
      });
    }

    if (typeof queryOverride === 'string') aiLastQuery = queryOverride;
    const seq = ++aiLoadSeq;
    statusEl.className = '';
    statusEl.textContent = '正在读取拾用 AI 状态与用量…';

    try {
      const qs = aiLastQuery ? `?q=${encodeURIComponent(aiLastQuery)}` : '';
      const data = await adminFetch(`/ai${qs}`);
      if (seq !== aiLoadSeq) return;

      const cfg = data.settings || {};
      const totals = data.totals || {};
      const dayCapMicro = Number(cfg.dayCents || 0) * 10000;
      const monthCapMicro = Number(cfg.monthCents || 0) * 10000;
      const dayRatio = dayCapMicro > 0 ? Number(totals.spentDay || 0) / dayCapMicro : (Number(totals.spentDay || 0) > 0 ? 1 : 0);
      const monthRatio = monthCapMicro > 0 ? Number(totals.spentMonth || 0) / monthCapMicro : (Number(totals.spentMonth || 0) > 0 ? 1 : 0);
      const reqRatio = Number(cfg.siteDaily || 0) > 0 ? Number(totals.requests || 0) / Number(cfg.siteDaily) : 0;
      const maxRatio = Math.max(dayRatio, monthRatio, reqRatio);

      const statusParts = [
        data.fallbackConfigured ? 'DeepSeek 备用已配置' : '未配置 DeepSeek 备用',
        data.configured ? '智谱已配置' : '未配置密钥（SHIYONG_ZHIPU_KEY）',
        cfg.enabled ? '全站开关：已开启' : '全站开关：已暂停',
      ];
      statusEl.className = '';
      if (!data.configured || !cfg.enabled) {
        statusEl.classList.add('is-warn');
      } else if (maxRatio >= 1) {
        statusEl.classList.add('is-danger');
        statusParts.push(reqRatio >= 1 ? '全站请求数已达上限' : '付费预算已达上限，仅使用智谱');
      } else if (maxRatio >= 0.7) {
        statusEl.classList.add('is-warn');
        statusParts.push(`预算预警：已达上限的 ${Math.round(maxRatio * 100)}%（超过 70% 阈值）`);
      }
      statusEl.textContent = statusParts.join(' · ');

      settingsBox.replaceChildren();
      const metrics = el('div', { class: 'ai-admin-metrics' }, [
        aiProgressCard(
          '今日估算费用（估算，非账单）',
          `¥${formatYuanFromMicro(totals.spentDay)} / ¥${formatYuanFromCents(cfg.dayCents)}`,
          dayRatio,
          `已用约 ${Math.round(dayRatio * 100)}% · 日上限 ${cfg.dayCents ?? 0} 分`
        ),
        aiProgressCard(
          '本月估算费用（估算，非账单）',
          `¥${formatYuanFromMicro(totals.spentMonth)} / ¥${formatYuanFromCents(cfg.monthCents)}`,
          monthRatio,
          `已用约 ${Math.round(monthRatio * 100)}% · 月上限 ${cfg.monthCents ?? 0} 分`
        ),
        aiProgressCard(
          '今日全站请求次数',
          `${totals.requests || 0} / ${cfg.siteDaily ?? 0}`,
          reqRatio,
          `今日独立提问身份 ${totals.users || 0} 人`
        ),
      ]);
      settingsBox.append(
        metrics,
        el('p', {
          class: 'ai-admin-note',
          text: '优先使用智谱 GLM-4.7-Flash，智谱与缓存不消耗个人额度。仅 DeepSeek 成功回答扣次，费用按 Flash 高峰未缓存价格估算，以实际账单为准。',
        })
      );

      // 全局配置表单
      const enabledInput = el('input', { type: 'checkbox' });
      enabledInput.checked = Boolean(cfg.enabled);
      const fieldSpecs = [
        ['newDaily', 'DeepSeek 新身份（<24h）日额度', cfg.newDaily],
        ['daily', 'DeepSeek 普通身份日额度', cfg.daily],
        ['monthly', 'DeepSeek 普通身份月额度', cfg.monthly],
        ['deviceDaily', '同设备日上限', cfg.deviceDaily],
        ['ipDaily', '同 IP 日上限', cfg.ipDaily],
        ['siteDaily', '全站日请求上限', cfg.siteDaily],
        ['dayCents', '全站日预算上限（分）', cfg.dayCents],
        ['monthCents', '全站月预算上限（分）', cfg.monthCents],
      ];
      const fieldInputs = {};
      const grid = el('div', { class: 'ai-admin-grid' });
      for (const [key, label, val] of fieldSpecs) {
        const input = el('input', { type: 'number', min: 0, max: 1000000, step: 1 });
        input.value = String(val ?? 0);
        fieldInputs[key] = input;
        grid.append(el('label', { class: 'ai-admin-field' }, [el('span', { text: label }), input]));
      }
      const saveGlobalBtn = el('button', { type: 'submit', class: 'btn-solid', text: '保存全局配置' });
      const refreshBtn = el('button', { type: 'button', class: 'btn-line', text: '刷新统计' });
      refreshBtn.addEventListener('click', () => loadAI());

      const globalForm = el('form', { class: 'ai-admin-card' }, [
        el('label', { class: 'ai-admin-switch' }, [enabledInput, el('span', { text: '开放拾用 AI 助手（关闭后全站暂停生成，保留普通搜索）' })]),
        grid,
        el('div', { class: 'ai-admin-actions' }, [saveGlobalBtn, refreshBtn]),
      ]);
      globalForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (saveGlobalBtn.disabled) return;
        const payload = { enabled: enabledInput.checked };
        for (const [key] of fieldSpecs) {
          const parsed = Number.parseInt(fieldInputs[key].value, 10);
          if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 1000000) {
            toast('请填写 0–1000000 之间的合法整数', 'error');
            return;
          }
          payload[key] = parsed;
        }
        saveGlobalBtn.disabled = true;
        saveGlobalBtn.textContent = '保存中…';
        try {
          await adminFetch('/ai/0', { method: 'PUT', body: payload });
          toast('拾用 AI 全局配置已保存');
          await loadAI();
        } catch (err) {
          toast(errorText(err), 'error');
          saveGlobalBtn.disabled = false;
          saveGlobalBtn.textContent = '保存全局配置';
        }
      });
      settingsBox.append(globalForm);

      // 近 7 天主题分布
      const topics = Array.isArray(data.topics) ? data.topics : [];
      const topicCard = el('div', { class: 'ai-admin-card' }, [
        el('strong', { text: '近 7 天提问主题分布' }),
        el(
          'div',
          { class: 'ai-admin-topics', style: 'margin-top:10px' },
          topics.length
            ? topics.map((t) => el('span', { class: 'ai-admin-topic', text: `${t.topic || '其他'}：${t.n} 次` }))
            : [el('span', { class: 'ai-admin-note', text: '近 7 天暂无提问记录' })]
        ),
      ]);
      settingsBox.append(topicCard);

      // R3.5: 待收录清单（搜索零结果与用户缺口汇总，已过滤敏感信息并去重）
      const gapCard = el('div', { class: 'ai-admin-card', id: 'admin-gaps-card' }, [
        el('strong', { text: '待收录清单（搜索零结果 & 用户缺口汇总）' }),
        el('p', { class: 'ai-admin-note', text: '仅展示已过滤隐私/密钥、按日去重且达到统计门槛（≥ 2 次）的真实缺口；转草稿仅进入投稿待审队列，不会自动发布。' }),
      ]);
      const gapListBox = el('div', { class: 'ai-admin-gaps', style: 'margin-top:10px;display:grid;gap:8px' }, [
        el('span', { class: 'ai-admin-note', text: '正在读取待收录清单…' }),
      ]);
      gapCard.append(gapListBox);
      settingsBox.append(gapCard);

      adminFetch('/gaps?status=open&minHits=2').then((gapData) => {
        if (seq !== aiLoadSeq || !gapListBox.isConnected) return;
        gapListBox.replaceChildren();
        const items = Array.isArray(gapData.items) ? gapData.items : [];
        if (!items.length) {
          gapListBox.append(el('span', { class: 'ai-admin-note', text: '暂无达到门槛的待收录缺口' }));
          return;
        }
        for (const item of items) {
          const ignoreBtn = el('button', { type: 'button', class: 'mini', text: '忽略' });
          const draftBtn = el('button', { type: 'button', class: 'mini', text: '转为待审草稿' });
          ignoreBtn.addEventListener('click', async () => {
            ignoreBtn.disabled = true;
            try {
              await adminFetch(`/gaps/${item.id}`, { method: 'PATCH', body: { action: 'ignore' } });
              toast(`已忽略「${item.term}」`);
              await loadAI();
            } catch (e) { toast(errorText(e), 'error'); ignoreBtn.disabled = false; }
          });
          draftBtn.addEventListener('click', async () => {
            draftBtn.disabled = true;
            try {
              const out = await adminFetch(`/gaps/${item.id}`, { method: 'PATCH', body: { action: 'draft' } });
              toast(`已转为投稿待审草稿（${out.receiptCode}），请在「投稿审核」核验后发布`);
              await loadAI();
            } catch (e) { toast(errorText(e), 'error'); draftBtn.disabled = false; }
          });
          gapListBox.append(
            el('div', { class: 'ai-admin-user', style: 'padding:10px 12px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap' }, [
              el('span', { text: `${item.term}（${item.hitCount} 次 · ${item.source === 'feedback' ? '用户反馈' : '搜索零结果'}）` }),
              el('div', { style: 'display:flex;gap:6px' }, [draftBtn, ignoreBtn]),
            ])
          );
        }
      }).catch(() => {
        if (seq === aiLoadSeq && gapListBox.isConnected) {
          gapListBox.replaceChildren(el('span', { class: 'ai-admin-note', text: '待收录清单读取失败' }));
        }
      });

      // 个人额度列表
      usersBox.replaceChildren();
      const users = Array.isArray(data.users) ? data.users : [];
      if (!users.length) {
        usersBox.append(el('p', { class: 'ai-admin-note', text: '没有匹配的访客身份' }));
        return;
      }
      for (const u of users) {
        const limits = u.limits || {};
        const qInfo = u.quota || {};
        const dailyInput = el('input', { type: 'number', min: 0, max: 1000000, step: 1 });
        dailyInput.value = String(limits.daily ?? 0);
        const monthlyInput = el('input', { type: 'number', min: 0, max: 1000000, step: 1 });
        monthlyInput.value = String(limits.monthly ?? 0);
        const bonusInput = el('input', { type: 'number', min: 0, max: 1000000, step: 1 });
        bonusInput.value = String(limits.bonus ?? 0);
        const blockedInput = el('input', { type: 'checkbox' });
        blockedInput.checked = Boolean(limits.blocked);

        const saveUserBtn = el('button', { type: 'button', class: 'btn-line', text: '保存个人配置' });
        saveUserBtn.addEventListener('click', async () => {
          if (saveUserBtn.disabled) return;
          const daily = Number.parseInt(dailyInput.value, 10);
          const monthly = Number.parseInt(monthlyInput.value, 10);
          const bonus = Number.parseInt(bonusInput.value, 10);
          if (![daily, monthly, bonus].every((v) => Number.isSafeInteger(v) && v >= 0 && v <= 1000000)) {
            toast('个人额度必须是 0–1000000 的整数', 'error');
            return;
          }
          saveUserBtn.disabled = true;
          saveUserBtn.textContent = '保存中…';
          try {
            // 严格不提交只读 day 字段
            await adminFetch(`/ai/${u.id}`, {
              method: 'PUT',
              body: { daily, monthly, bonus, blocked: blockedInput.checked },
            });
            toast(`已更新 ${u.name} 的 AI 额度`);
            await loadAI();
          } catch (err) {
            toast(errorText(err), 'error');
            saveUserBtn.disabled = false;
            saveUserBtn.textContent = '保存个人配置';
          }
        });

        const card = el('div', { class: 'ai-admin-user' }, [
          el('div', { class: 'ai-admin-user-head' }, [
            el('strong', { text: `${u.name || '未命名'}（#${u.id}）` }),
            el('span', {
              class: 'ai-admin-user-meta',
              text: `今日 ${qInfo.today ?? 0}/${qInfo.daily ?? 0} · 本月 ${qInfo.month ?? 0}/${qInfo.monthly ?? 0} · 剩余 ${qInfo.left ?? 0}${limits.blocked ? ' · 已禁用' : ''}`,
            }),
          ]),
          el('div', { class: 'ai-admin-user-controls' }, [
            el('label', {}, [el('span', { text: 'DeepSeek 日额度（0=默认）' }), dailyInput]),
            el('label', {}, [el('span', { text: 'DeepSeek 月额度（0=默认）' }), monthlyInput]),
            el('label', {}, [el('span', { text: '今日额外额度' }), bonusInput]),
            el('label', { class: 'ai-admin-block-toggle' }, [blockedInput, el('span', { text: '禁用 AI' })]),
            saveUserBtn,
          ]),
        ]);
        usersBox.append(card);
      }
    } catch (err) {
      if (seq !== aiLoadSeq) return;
      statusEl.className = 'is-danger';
      statusEl.textContent = `加载失败：${errorText(err)}`;
    }
  }

  // ---------- boot ----------
  (async function boot() {
    try {
      const data = await fetchCsrf();
      if (data.authenticated) {
        csrf = data.csrfToken;
        enterAdmin(data.username);
      } else {
        showLogin();
      }
    } catch (error) {
      // 便于排查：把真实异常留在控制台，页面上仍给读者友好提示。
      console.error('[admin] boot failed', error);
      showLogin();
      loginError.textContent = '管理接口暂时不可用，请确认服务已启动。';
      loginError.hidden = false;
    }
  })();
})();
