/* 拾用管理后台：风格切换（晴空/深空/暖纸） + 实时团队聊天 + 总管理员账号增删改查 */
(function () {
  'use strict';

  const { el } = window.SY;
  const THEME_KEY = 'sy_admin_theme';
  const VALID_THEMES = new Set(['light', 'dark', 'warm']);

  // ---------- 1. 页面风格切换 ----------
  function applyTheme(theme) {
    const next = VALID_THEMES.has(theme) ? theme : 'light';
    document.body.dataset.adminTheme = next;
    try { localStorage.setItem(THEME_KEY, next); } catch { /* ignore */ }
    for (const btn of document.querySelectorAll('.admin-theme-btn')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.themeChoice === next));
    }
  }

  let savedTheme = 'light';
  try { savedTheme = localStorage.getItem(THEME_KEY) || 'light'; } catch { /* ignore */ }
  applyTheme(savedTheme);

  for (const btn of document.querySelectorAll('.admin-theme-btn')) {
    btn.addEventListener('click', () => applyTheme(btn.dataset.themeChoice));
  }

  // ---------- 公共请求与会话工具 ----------
  function csrfToken() {
    const m = /(?:^|;\s*)csrf=([^;]+)/.exec(document.cookie || '');
    return m ? decodeURIComponent(m[1]) : '';
  }

  async function api(path, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (opts.method && opts.method !== 'GET') headers['x-csrf-token'] = csrfToken();
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    const resp = await fetch('/api/admin' + path, {
      method: opts.method || 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data?.error?.message || `请求失败（HTTP ${resp.status}）`);
    }
    return data;
  }

  function formatTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  const main = document.getElementById('admin-main');
  const chatPanel = document.getElementById('admin-chat-panel');
  const teamPanel = document.getElementById('admin-team-panel');
  if (main && chatPanel && chatPanel.parentElement !== main) main.append(chatPanel);
  if (main && teamPanel && teamPanel.parentElement !== main) main.append(teamPanel);

  const teamTabBtn = document.querySelector('[data-tab="team"]');
  const chatTabBtn = document.querySelector('[data-tab="chat"]');
  const unreadBadge = document.getElementById('chat-unread-badge');

  let sessionInfo = null;
  let activeChannel = 'lobby';
  let channelCache = [];
  let renderedMessages = [];
  let chatStream = null;
  let unreadCount = 0;

  // ---------- 2. 团队实时聊天 ----------
  const channelListEl = document.getElementById('chat-channel-list');
  const chatTitleEl = document.getElementById('chat-active-title');
  const chatLiveEl = document.getElementById('chat-live-status');
  const chatMessagesEl = document.getElementById('chat-messages');
  const chatFormEl = document.getElementById('chat-form');
  const chatInputEl = document.getElementById('chat-input');
  const chatSendBtn = document.getElementById('chat-send');
  const chatRefreshBtn = document.getElementById('chat-refresh-peers');

  function setUnread(n) {
    unreadCount = Math.max(0, n);
    if (!unreadBadge) return;
    unreadBadge.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
    unreadBadge.hidden = unreadCount === 0;
  }

  function isChatVisible() {
    return chatPanel && !chatPanel.classList.contains('hidden');
  }

  function renderChannels() {
    if (!channelListEl) return;
    channelListEl.textContent = '';
    for (const ch of channelCache) {
      const topChildren = [el('span', { text: (ch.kind === 'lobby' ? '# ' : '@ ') + ch.label })];
      if (ch.peerRole === 'super') {
        topChildren.push(el('span', { class: 'chat-role-pill is-super', text: '总管' }));
      }
      const preview = ch.lastMessage
        ? `${ch.lastMessage.senderName}：${ch.lastMessage.preview}`
        : (ch.kind === 'lobby' ? '全员公共群聊，暂无消息' : '点此发起一对一私聊');
      const btn = el(
        'button',
        {
          type: 'button',
          class: 'chat-channel-btn' + (ch.key === activeChannel ? ' is-active' : ''),
          dataset: { channelKey: ch.key },
        },
        [
          el('span', { class: 'chat-channel-top' }, topChildren),
          el('span', { class: 'chat-channel-preview', text: preview }),
        ]
      );
      btn.addEventListener('click', () => selectChannel(ch.key));
      channelListEl.append(btn);
    }
  }

  function renderMessages() {
    if (!chatMessagesEl) return;
    chatMessagesEl.textContent = '';
    if (!renderedMessages.length) {
      chatMessagesEl.append(el('p', { class: 'chat-empty', text: '当前频道还没有消息，发一句开启沟通吧。' }));
      return;
    }
    const myId = sessionInfo?.adminId;
    const iAmSuper = Boolean(sessionInfo?.isSuper);
    for (const msg of renderedMessages) {
      const isMe = myId && msg.senderId === myId;
      const metaParts = [el('strong', { text: msg.senderName })];
      if (msg.senderRole === 'super') {
        metaParts.push(el('span', { class: 'chat-role-pill is-super', text: '总管理员' }));
      }
      metaParts.push(el('span', { text: formatTime(msg.createdAt) }));
      if (isMe || iAmSuper) {
        const delBtn = el('button', { type: 'button', class: 'chat-recall', text: isMe ? '撤回' : '删除' });
        delBtn.addEventListener('click', async () => {
          try {
            await api(`/chat/messages/${msg.id}`, { method: 'DELETE' });
            renderedMessages = renderedMessages.filter((m) => m.id !== msg.id);
            renderMessages();
            loadChatPeers();
          } catch (err) {
            alert(err.message);
          }
        });
        metaParts.push(delBtn);
      }
      chatMessagesEl.append(
        el('article', { class: 'chat-item' + (isMe ? ' is-me' : ''), dataset: { messageId: String(msg.id) } }, [
          el('div', { class: 'chat-meta' }, metaParts),
          el('div', { class: 'chat-bubble', text: msg.body }),
        ])
      );
    }
    chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
  }

  async function loadChatPeers() {
    try {
      const data = await api('/chat/peers');
      if (data.me) sessionInfo = { ...(sessionInfo || {}), adminId: data.me.id, ...data.me };
      channelCache = data.channels || [];
      if (!channelCache.some((c) => c.key === activeChannel)) activeChannel = 'lobby';
      const activeObj = channelCache.find((c) => c.key === activeChannel);
      if (chatTitleEl && activeObj) {
        chatTitleEl.textContent = (activeObj.kind === 'lobby' ? '# ' : '私聊 · ') + activeObj.label;
      }
      renderChannels();
    } catch { /* ignore until authed */ }
  }

  async function selectChannel(key) {
    activeChannel = key || 'lobby';
    const activeObj = channelCache.find((c) => c.key === activeChannel);
    if (chatTitleEl && activeObj) {
      chatTitleEl.textContent = (activeObj.kind === 'lobby' ? '# ' : '私聊 · ') + activeObj.label;
    }
    renderChannels();
    try {
      const data = await api(`/chat/messages?channel=${encodeURIComponent(activeChannel)}&limit=80`);
      renderedMessages = data.items || [];
      renderMessages();
    } catch (err) {
      if (chatMessagesEl) {
        chatMessagesEl.textContent = '';
        chatMessagesEl.append(el('p', { class: 'chat-empty', text: err.message }));
      }
    }
  }

  function closeChatStream() {
    if (chatStream) {
      chatStream.close();
      chatStream = null;
    }
    if (chatLiveEl) chatLiveEl.textContent = '';
  }

  function connectChatStream() {
    closeChatStream();
    if (typeof EventSource === 'undefined') return;
    const es = new EventSource('/api/admin/chat/stream', { withCredentials: true });
    chatStream = es;
    es.addEventListener('ready', () => {
      if (chatLiveEl) chatLiveEl.textContent = '● 实时连接已就绪';
    });
    es.addEventListener('message', (evt) => {
      let data;
      try { data = JSON.parse(evt.data); } catch { return; }
      const msg = data && data.message;
      if (!msg) return;
      if (msg.channel === activeChannel && isChatVisible()) {
        if (!renderedMessages.some((m) => m.id === msg.id)) {
          renderedMessages.push(msg);
          renderMessages();
        }
      } else if (msg.senderId !== sessionInfo?.adminId) {
        setUnread(unreadCount + 1);
      }
      loadChatPeers();
    });
    es.addEventListener('delete', (evt) => {
      let data;
      try { data = JSON.parse(evt.data); } catch { return; }
      if (data && data.channel === activeChannel) {
        renderedMessages = renderedMessages.filter((m) => m.id !== data.id);
        renderMessages();
      }
      loadChatPeers();
    });
    es.onerror = () => {
      if (chatLiveEl) chatLiveEl.textContent = '正在重连…';
    };
  }

  if (chatFormEl) {
    chatFormEl.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = String(chatInputEl?.value || '').trim();
      if (!body || !chatSendBtn) return;
      chatSendBtn.disabled = true;
      try {
        const res = await api('/chat/messages', {
          method: 'POST',
          body: { channel: activeChannel, body },
        });
        if (chatInputEl) chatInputEl.value = '';
        if (res.message && !renderedMessages.some((m) => m.id === res.message.id)) {
          renderedMessages.push(res.message);
          renderMessages();
        }
        loadChatPeers();
      } catch (err) {
        alert(err.message);
      } finally {
        chatSendBtn.disabled = false;
        if (chatInputEl) chatInputEl.focus();
      }
    });
  }
  if (chatInputEl) {
    chatInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        chatFormEl?.requestSubmit();
      }
    });
  }
  if (chatRefreshBtn) {
    chatRefreshBtn.addEventListener('click', () => {
      loadChatPeers();
      selectChannel(activeChannel);
    });
  }
  if (chatTabBtn) {
    chatTabBtn.addEventListener('click', async () => {
      setUnread(0);
      await loadChatPeers();
      await selectChannel(activeChannel);
    });
  }

  // ---------- 3. 总管理员（admin）多管理员账号管理 ----------
  const teamTableBody = document.getElementById('team-admin-body');
  const teamCreateForm = document.getElementById('team-create-form');
  const teamMsgEl = document.getElementById('team-status-msg');
  const teamRefreshBtn = document.getElementById('team-refresh');
  const teamEditModal = document.getElementById('team-edit-modal');
  const teamEditForm = document.getElementById('team-edit-form');
  const teamEditId = document.getElementById('team-edit-id');
  const teamEditUser = document.getElementById('team-edit-username');
  const teamEditName = document.getElementById('team-edit-displayname');
  const teamEditStatus = document.getElementById('team-edit-status');
  const teamEditPass = document.getElementById('team-edit-password');
  const teamEditError = document.getElementById('team-edit-error');

  function setTeamMsg(text, isError = false) {
    if (!teamMsgEl) return;
    teamMsgEl.textContent = text || '';
    teamMsgEl.style.color = isError ? '#b42318' : '';
  }

  async function loadTeamAdmins() {
    if (!teamTableBody || !sessionInfo?.isSuper) return;
    setTeamMsg('正在读取管理员列表…');
    try {
      const data = await api('/admins');
      teamTableBody.textContent = '';
      for (const a of (data.items || [])) {
        const actions = [];
        if (!a.isSuper) {
          const editBtn = el('button', { type: 'button', class: 'mini', text: '编辑/重设密码' });
          editBtn.addEventListener('click', () => openEditAdmin(a));
          const toggleBtn = el('button', {
            type: 'button',
            class: 'mini',
            text: a.status === 'active' ? '停用' : '启用',
          });
          toggleBtn.addEventListener('click', async () => {
            try {
              const nextStatus = a.status === 'active' ? 'disabled' : 'active';
              await api(`/admins/${a.id}`, { method: 'PATCH', body: { status: nextStatus } });
              setTeamMsg(`已${nextStatus === 'active' ? '启用' : '停用'}管理员 ${a.username}`);
              await loadTeamAdmins();
              loadChatPeers();
            } catch (err) {
              setTeamMsg(err.message, true);
            }
          });
          const delBtn = el('button', { type: 'button', class: 'mini', text: '删除' });
          delBtn.addEventListener('click', async () => {
            if (!confirm(`确定删除管理员「${a.username}（${a.displayName}）」？其当前会话会立即失效，历史聊天记录会保留。`)) return;
            try {
              await api(`/admins/${a.id}`, { method: 'DELETE' });
              setTeamMsg(`已删除管理员 ${a.username}`);
              await loadTeamAdmins();
              loadChatPeers();
            } catch (err) {
              setTeamMsg(err.message, true);
            }
          });
          actions.push(editBtn, toggleBtn, delBtn);
        } else {
          const editSelfBtn = el('button', { type: 'button', class: 'mini', text: '改昵称' });
          editSelfBtn.addEventListener('click', () => openEditAdmin(a));
          actions.push(editSelfBtn);
        }

        teamTableBody.append(
          el('tr', {}, [
            el('td', { class: 'cell-name', text: a.username }),
            el('td', { text: a.displayName }),
            el('td', {}, [
              el('span', {
                class: 'team-role-pill' + (a.isSuper ? ' is-super' : ''),
                text: a.isSuper ? '总管理员' : '普通管理员',
              }),
            ]),
            el('td', {}, [
              el('span', {
                class: 'team-status-pill' + (a.status !== 'active' ? ' is-disabled' : ''),
                text: a.status === 'active' ? '正常' : '已停用',
              }),
            ]),
            el('td', { text: formatTime(a.lastLoginAt) }),
            el('td', { class: 'team-actions-cell' }, actions),
          ])
        );
      }
      setTeamMsg(`共 ${(data.items || []).length} 位管理员`);
    } catch (err) {
      setTeamMsg(err.message, true);
    }
  }

  function openEditAdmin(a) {
    if (!teamEditModal) return;
    teamEditId.value = String(a.id);
    teamEditUser.textContent = a.username + (a.isSuper ? '（总管理员）' : '');
    teamEditName.value = a.displayName || a.username;
    teamEditStatus.value = a.status || 'active';
    teamEditStatus.disabled = Boolean(a.isSuper);
    teamEditPass.value = '';
    teamEditPass.disabled = Boolean(a.isSuper);
    teamEditError.hidden = true;
    teamEditModal.showModal();
  }

  if (teamEditForm) {
    teamEditForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      teamEditError.hidden = true;
      const id = teamEditId.value;
      const body = { displayName: teamEditName.value.trim() };
      if (!teamEditStatus.disabled) body.status = teamEditStatus.value;
      if (!teamEditPass.disabled && teamEditPass.value) body.newPassword = teamEditPass.value;
      try {
        await api(`/admins/${encodeURIComponent(id)}`, { method: 'PATCH', body });
        teamEditModal.close();
        setTeamMsg('管理员信息已更新');
        await loadTeamAdmins();
        loadChatPeers();
      } catch (err) {
        teamEditError.textContent = err.message;
        teamEditError.hidden = false;
      }
    });
  }
  if (teamEditModal) {
    for (const closeBtn of teamEditModal.querySelectorAll('[data-close]')) {
      closeBtn.addEventListener('click', () => teamEditModal.close());
    }
  }

  if (teamCreateForm) {
    teamCreateForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(teamCreateForm);
      const username = String(fd.get('username') || '').trim();
      const displayName = String(fd.get('displayName') || '').trim();
      const password = String(fd.get('password') || '');
      try {
        await api('/admins', { method: 'POST', body: { username, displayName, password } });
        teamCreateForm.reset();
        setTeamMsg(`已创建管理员「${username}」`);
        await loadTeamAdmins();
        loadChatPeers();
      } catch (err) {
        setTeamMsg(err.message, true);
      }
    });
  }
  if (teamRefreshBtn) {
    teamRefreshBtn.addEventListener('click', loadTeamAdmins);
  }
  if (teamTabBtn) {
    teamTabBtn.addEventListener('click', loadTeamAdmins);
  }

  // ---------- 4. 监听登录态切换，同步总管权限与实时聊天连接 ----------
  async function syncSessionRole() {
    try {
      const s = await api('/session');
      if (!s || !s.authenticated) {
        sessionInfo = null;
        if (teamTabBtn) teamTabBtn.hidden = true;
        closeChatStream();
        return;
      }
      sessionInfo = s;
      if (teamTabBtn) teamTabBtn.hidden = !s.isSuper;
      const who = document.getElementById('admin-who');
      if (who) {
        who.textContent = `当前账号：${s.displayName || s.username}${s.isSuper ? '（总管理员）' : ''}`;
      }
      connectChatStream();
      loadChatPeers();
    } catch { /* ignore */ }
  }

  window.addEventListener('sy:admin-enter', syncSessionRole);
  window.addEventListener('sy:admin-logout', () => {
    sessionInfo = null;
    if (teamTabBtn) teamTabBtn.hidden = true;
    closeChatStream();
    setUnread(0);
  });

  // Initial check (if already logged in on page refresh)
  syncSessionRole();
})();
