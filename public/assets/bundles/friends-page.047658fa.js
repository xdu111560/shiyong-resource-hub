/* friends.js */
/* Members-only directory: use visitor session events and never persist member data. */
(function () {
  'use strict';
  const SY = window.SY;
  const status = document.getElementById('friends-status');
  if (!status || !SY || !SY.visitor) return;
  const gate = document.getElementById('friends-gate');
  const member = document.getElementById('friends-member');
  const grid = document.getElementById('friends-grid');
  const input = document.getElementById('friends-q');
  const previous = document.getElementById('friends-prev');
  const next = document.getElementById('friends-next');
  const pageText = document.getElementById('friends-page');
  const pageInput = document.getElementById('friends-page-input');
  const jumpButton = document.getElementById('friends-jump-button');
  let totalPages = 1;
  const retry = document.getElementById('friends-retry');
  const clear = document.getElementById('friends-clear');
  const create = document.getElementById('friends-create');
  const restore = document.getElementById('friends-restore');
  let viewer = null;
  let identityKey;
  let sequence = 0;
  let controller = null;
  let state = readState();
  function readState() {
    const params = new URLSearchParams(location.search);
    const page = Number.parseInt(params.get('page') || '1', 10);
    return { q: (params.get('q') || '').trim().slice(0, 80), page: Number.isFinite(page) ? Math.max(1, page) : 1 };
  }
  function updateUrl(replace) {
    const params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.page > 1) params.set('page', String(state.page));
    const url = '/friends' + (params.size ? '?' + params : '');
    if (url !== location.pathname + location.search) history[replace ? 'replaceState' : 'pushState'](null, '', url);
  }
  function showGate(blocked) {
    sequence += 1;
    if (controller) controller.abort();
    viewer = null;
    grid.textContent = '';
    grid.setAttribute('aria-busy', 'false');
    member.hidden = true;
    gate.hidden = false;
    status.textContent = blocked ? '当前身份暂时无法查看拾友' : '登录后即可查看拾友名录';
    gate.querySelector('h2').textContent = blocked ? '当前身份无法查看拾友' : '登录后再来认识拾友';
    gate.querySelector('.cta-row').hidden = Boolean(blocked);
  }
  function renderIdentity(visitor) {
    const key = visitor ? JSON.stringify([visitor.publicId, visitor.status, visitor.nickname, visitor.bio, visitor.avatarUrl]) : 'guest';
    if (key === identityKey) return;
    identityKey = key;
    if (!visitor || visitor.status !== 'active') { showGate(Boolean(visitor)); return; }
    viewer = visitor;
    gate.hidden = true;
    member.hidden = false;
    state = readState();
    input.value = state.q;
    load();
  }
  async function load() {
    if (!viewer) return;
    const owner = viewer.publicId;
    const ticket = ++sequence;
    if (controller) controller.abort();
    controller = new AbortController();
    status.textContent = '正在读取拾友名录…';
    grid.textContent = '';
    grid.setAttribute('aria-busy', 'true');
    previous.disabled = true;
    next.disabled = true;
    pageInput.disabled = true;
    jumpButton.disabled = true;
    retry.hidden = true;
    pageText.textContent = '';
    clear.hidden = !state.q;
    try {
      const params = new URLSearchParams({ q: state.q, page: String(state.page) });
      const response = await fetch('/api/visitors?' + params, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
      const data = await response.json();
      if (!response.ok) throw Object.assign(new Error(data.error && data.error.message || '暂时无法读取拾友名录'), { status: response.status });
      if (ticket !== sequence || !viewer || viewer.publicId !== owner) return;
      state.page = data.page;
      updateUrl(true);
      if (data.total) status.textContent = (state.q ? '找到 ' : '共 ') + data.total + ' 位拾友';
      else if (state.q) status.textContent = '没有找到这个昵称，换个关键词试试';
      else status.textContent = '拾友名录还是空的，等更多朋友加入后再来看看';
      for (const person of data.items) {
        const name = SY.el('h2', { text: person.nickname });
        const meta = SY.el('div', { class: 'friend-name' }, [name]);
        if (person.publicId === viewer.publicId) meta.append(SY.el('span', { class: 'friend-self', text: '你' }));
        grid.append(SY.el('article', { class: 'friend-card' }, [
          SY.el('div', { class: 'friend-head' }, [SY.visitor.avatarNode(person, 'lg'), meta]),
          SY.el('p', { class: 'friend-bio' + (person.bio ? '' : ' is-empty'), text: person.bio || '还没有填写简介' }),
        ]));
      }
      previous.disabled = data.page <= 1;
      next.disabled = data.page >= data.totalPages;
      totalPages = data.totalPages;
      pageInput.max = String(totalPages);
      pageInput.value = String(data.page);
      pageInput.setCustomValidity('');
      pageInput.disabled = !data.total;
      jumpButton.disabled = !data.total;
      pageText.textContent = '第 ' + data.page + ' / ' + data.totalPages + ' 页';
    } catch (error) {
      if (ticket !== sequence || error.name === 'AbortError') return;
      if (error.status === 401 || error.status === 403) {
        showGate(error.status === 403);
        SY.visitor.refresh();
      } else {
        status.textContent = '暂时无法读取拾友名录，请重试';
        retry.hidden = false;
      }
    } finally {
      if (ticket === sequence) grid.setAttribute('aria-busy', 'false');
    }
  }
  document.getElementById('friends-search').addEventListener('submit', (event) => {
    event.preventDefault(); state = { q: input.value.trim().slice(0, 80), page: 1 }; updateUrl(false); load();
  });
  clear.addEventListener('click', () => { input.value = ''; state = { q: '', page: 1 }; updateUrl(false); load(); });
  previous.addEventListener('click', () => { state.page = Math.max(1, state.page - 1); updateUrl(false); load(); });
  next.addEventListener('click', () => { state.page += 1; updateUrl(false); load(); });
  document.getElementById('friends-jump').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!viewer || jumpButton.disabled) return;
    const value = Number(pageInput.value);
    if (!pageInput.value.trim() || !Number.isFinite(value) || !Number.isInteger(value)) {
      pageInput.setCustomValidity('请输入整数页码');
      pageInput.reportValidity();
      return;
    }
    pageInput.setCustomValidity('');
    const page = Math.min(totalPages, Math.max(1, value));
    pageInput.value = String(page);
    if (page === state.page) return;
    state.page = page;
    updateUrl(false);
    load();
  });
  pageInput.addEventListener('input', () => pageInput.setCustomValidity(''));
  retry.addEventListener('click', load);
  create.addEventListener('click', () => (SY.visitor.openAuth ? SY.visitor.openAuth('登录后即可查看拾友名录') : SY.visitor.openCreate()));
  restore.addEventListener('click', () => SY.visitor.openRestore());
  window.addEventListener('popstate', () => { state = readState(); input.value = state.q; load(); });
  SY.visitor.onChange(renderIdentity);
  if (!SY.visitor.state.loading) renderIdentity(SY.visitor.current());
})();
