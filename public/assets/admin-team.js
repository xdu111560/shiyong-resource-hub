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
  let retentionDays = 30;
  let imageMaxMb = 10;
  let videoMaxMb = 30;
  let pendingFile = null;
  let pendingPreviewUrl = null;
  let searchState = { offset: 0, total: 0, hasMore: false, items: [] };

  const EMOJI_GROUPS = [
    {
      label: '常用',
      items: ['😀', '😄', '😁', '😂', '🥹', '😉', '😊', '😎', '🥳', '🤔', '😅', '😮', '😭', '😤', '😴', '🤯', '🫡', '🤝', '🫶', '🙏', '🔥', '✨', '🎉', '💯'],
    },
    {
      label: '手势',
      items: ['👍', '👎', '👌', '✌️', '🤞', '👏', '🙌', '💪', '👀', '✍️', '📌', '📍', '✅', '❌', '⚠️', '❓', '❗', '💡', '🚀', '⚡', '🛠️', '📦', '📁', '🔗'],
    },
    {
      label: '运营',
      items: ['📢', '📊', '📈', '📝', '🔍', '🔎', '🧪', '🐛', '🛡️', '🔒', '🔑', '🌐', '💻', '📱', '🖥️', '🎮', '🎬', '🖼️', '🎨', '🤖', '⏰', '📅', '☕', '🍵'],
    },
    {
      label: '符号',
      items: ['❤️', '🧡', '💛', '💚', '💙', '💜', '⭐', '🌟', '💎', '🏆', '🎯', '🔔', '🔕', '💬', '💭', '🏷️', '🔖', '➡️', '⬆️', '🔄', '🆕', '🆗', '🔝', '🏁'],
    },
  ];

  // ---------- 2. 团队实时聊天 ----------
  const channelListEl = document.getElementById('chat-channel-list');
  const chatTitleEl = document.getElementById('chat-active-title');
  const chatRetentionHintEl = document.getElementById('chat-retention-hint');
  const chatLiveEl = document.getElementById('chat-live-status');
  const chatMessagesEl = document.getElementById('chat-messages');
  const chatFormEl = document.getElementById('chat-form');
  const chatInputEl = document.getElementById('chat-input');
  const chatSendBtn = document.getElementById('chat-send');
  const chatRefreshBtn = document.getElementById('chat-refresh-peers');
  const chatDropzoneEl = document.getElementById('chat-dropzone');
  const chatEmojiBtn = document.getElementById('chat-emoji-btn');
  const chatEmojiPopover = document.getElementById('chat-emoji-popover');
  const chatImageBtn = document.getElementById('chat-image-btn');
  const chatVideoBtn = document.getElementById('chat-video-btn');
  const chatImageInput = document.getElementById('chat-image-input');
  const chatVideoInput = document.getElementById('chat-video-input');
  const chatPendingEl = document.getElementById('chat-pending-media');
  const chatPinOnSendEl = document.getElementById('chat-pin-on-send');
  const chatSearchToggle = document.getElementById('chat-search-toggle');
  const chatSearchDrawer = document.getElementById('chat-search-drawer');
  const chatSearchForm = document.getElementById('chat-search-form');
  const chatSearchQ = document.getElementById('chat-search-q');
  const chatSearchScope = document.getElementById('chat-search-scope');
  const chatSearchType = document.getElementById('chat-search-type');
  const chatSearchFrom = document.getElementById('chat-search-from');
  const chatSearchTo = document.getElementById('chat-search-to');
  const chatSearchPinned = document.getElementById('chat-search-pinned');
  const chatSearchReset = document.getElementById('chat-search-reset');
  const chatSearchStatus = document.getElementById('chat-search-status');
  const chatSearchResults = document.getElementById('chat-search-results');
  const chatLightbox = document.getElementById('chat-lightbox');
  const chatLightboxTitle = document.getElementById('chat-lightbox-title');
  const chatLightboxImg = document.getElementById('chat-lightbox-img');
  const chatLightboxClose = document.getElementById('chat-lightbox-close');

  function formatBytes(n) {
    const num = Number(n || 0);
    if (num < 1024) return `${num} B`;
    if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
    return `${(num / (1024 * 1024)).toFixed(2)} MB`;
  }

  function channelLabelByKey(key) {
    const found = channelCache.find((c) => c.key === key);
    if (found) return (found.kind === 'lobby' ? '# ' : '私聊 · ') + found.label;
    return key === 'lobby' ? '# 全部管理员群聊' : key;
  }

  function setUnread(n) {
    unreadCount = Math.max(0, n);
    if (!unreadBadge) return;
    unreadBadge.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
    unreadBadge.hidden = unreadCount === 0;
  }

  function isChatVisible() {
    return chatPanel && !chatPanel.classList.contains('hidden');
  }

  function clearPendingFile() {
    pendingFile = null;
    if (pendingPreviewUrl) {
      URL.revokeObjectURL(pendingPreviewUrl);
      pendingPreviewUrl = null;
    }
    if (chatImageInput) chatImageInput.value = '';
    if (chatVideoInput) chatVideoInput.value = '';
    if (chatPendingEl) {
      chatPendingEl.textContent = '';
      chatPendingEl.hidden = true;
    }
  }

  function attachFile(file) {
    if (!file) return;
    const isImage = /^image\/(png|jpeg|gif|webp)$/i.test(file.type) || /\.(png|jpe?g|gif|webp)$/i.test(file.name);
    const isVideo = /^video\/(mp4|webm|quicktime)$/i.test(file.type) || /\.(mp4|webm|mov)$/i.test(file.name);
    if (!isImage && !isVideo) {
      alert('仅支持 PNG/JPEG/GIF/WebP 图片，或 MP4/WebM/MOV 视频');
      return;
    }
    const maxBytes = (isImage ? imageMaxMb : videoMaxMb) * 1024 * 1024;
    if (file.size > maxBytes) {
      alert(`${isImage ? '图片' : '视频'}大小超过上限（最大 ${isImage ? imageMaxMb : videoMaxMb}MB）`);
      return;
    }
    clearPendingFile();
    pendingFile = file;
    if (!chatPendingEl) return;
    chatPendingEl.textContent = '';

    const infoParts = [];
    if (isImage) {
      const thumbImg = el('img', { class: 'chat-pending-thumb', alt: file.name });
      const reader = new FileReader();
      reader.onload = () => {
        if (pendingFile === file && typeof reader.result === 'string') {
          thumbImg.src = reader.result;
        }
      };
      reader.readAsDataURL(file);
      infoParts.push(thumbImg);
    } else {
      infoParts.push(el('span', { class: 'chat-pending-thumb is-video', text: '🎬' }));
    }
    infoParts.push(
      el('div', { class: 'chat-pending-meta' }, [
        el('span', { class: 'chat-pending-name', text: file.name || (isImage ? '截图.png' : '视频.mp4') }),
        el('span', { class: 'muted', text: `${isImage ? '图片' : '视频'} · ${formatBytes(file.size)}` }),
      ])
    );
    const removeBtn = el('button', { type: 'button', class: 'mini', text: '移除' });
    removeBtn.addEventListener('click', clearPendingFile);
    chatPendingEl.append(el('div', { class: 'chat-pending-info' }, infoParts), removeBtn);
    chatPendingEl.hidden = false;
    if (chatInputEl) chatInputEl.focus();
  }

  function openLightbox(url, title) {
    if (!chatLightbox || !chatLightboxImg) return;
    chatLightboxImg.src = url;
    if (chatLightboxTitle) chatLightboxTitle.textContent = title || '查看图片';
    chatLightbox.showModal();
  }
  if (chatLightboxClose && chatLightbox) {
    chatLightboxClose.addEventListener('click', () => chatLightbox.close());
    chatLightbox.addEventListener('click', (e) => {
      if (e.target === chatLightbox) chatLightbox.close();
    });
  }

  // 表情选择器
  let emojiTabIdx = 0;
  function insertEmoji(emoji) {
    if (!chatInputEl) return;
    const start = chatInputEl.selectionStart ?? chatInputEl.value.length;
    const end = chatInputEl.selectionEnd ?? chatInputEl.value.length;
    const before = chatInputEl.value.slice(0, start);
    const after = chatInputEl.value.slice(end);
    chatInputEl.value = before + emoji + after;
    const caret = start + emoji.length;
    chatInputEl.focus();
    try { chatInputEl.setSelectionRange(caret, caret); } catch { /* ignore */ }
  }

  function renderEmojiPopover() {
    if (!chatEmojiPopover) return;
    chatEmojiPopover.textContent = '';
    const tabs = el(
      'div',
      { class: 'chat-emoji-tabs' },
      EMOJI_GROUPS.map((g, idx) => {
        const btn = el('button', {
          type: 'button',
          class: 'chat-emoji-tab' + (idx === emojiTabIdx ? ' is-active' : ''),
          text: g.label,
        });
        btn.addEventListener('click', () => {
          emojiTabIdx = idx;
          renderEmojiPopover();
        });
        return btn;
      })
    );
    const grid = el(
      'div',
      { class: 'chat-emoji-grid' },
      EMOJI_GROUPS[emojiTabIdx].items.map((emoji) => {
        const btn = el('button', { type: 'button', class: 'chat-emoji-cell', text: emoji, title: emoji });
        btn.addEventListener('click', () => insertEmoji(emoji));
        return btn;
      })
    );
    chatEmojiPopover.append(tabs, grid);
  }

  function closeEmojiPopover() {
    if (!chatEmojiPopover || !chatEmojiBtn) return;
    chatEmojiPopover.hidden = true;
    chatEmojiBtn.setAttribute('aria-expanded', 'false');
  }

  if (chatEmojiBtn && chatEmojiPopover) {
    renderEmojiPopover();
    chatEmojiPopover.addEventListener('click', (e) => e.stopPropagation());
    chatEmojiBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = chatEmojiPopover.hidden;
      chatEmojiPopover.hidden = !willOpen;
      chatEmojiBtn.setAttribute('aria-expanded', String(willOpen));
    });
    document.addEventListener('click', (e) => {
      if (!chatEmojiPopover.hidden && !chatEmojiPopover.contains(e.target) && e.target !== chatEmojiBtn) {
        closeEmojiPopover();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !chatEmojiPopover.hidden) closeEmojiPopover();
    });
  }

  if (chatImageBtn && chatImageInput) {
    chatImageBtn.addEventListener('click', () => chatImageInput.click());
    chatImageInput.addEventListener('change', () => {
      if (chatImageInput.files && chatImageInput.files[0]) attachFile(chatImageInput.files[0]);
    });
  }
  if (chatVideoBtn && chatVideoInput) {
    chatVideoBtn.addEventListener('click', () => chatVideoInput.click());
    chatVideoInput.addEventListener('change', () => {
      if (chatVideoInput.files && chatVideoInput.files[0]) attachFile(chatVideoInput.files[0]);
    });
  }
  if (chatInputEl) {
    chatInputEl.addEventListener('paste', (e) => {
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (const item of items) {
        if (item.kind === 'file' && /^image\//.test(item.type)) {
          const f = item.getAsFile();
          if (f) {
            e.preventDefault();
            attachFile(f);
            break;
          }
        }
      }
    });
  }
  if (chatDropzoneEl) {
    chatDropzoneEl.addEventListener('dragover', (e) => {
      if (e.dataTransfer && e.dataTransfer.types && e.dataTransfer.types.includes('Files')) {
        e.preventDefault();
        chatDropzoneEl.classList.add('is-dragover');
      }
    });
    chatDropzoneEl.addEventListener('dragleave', (e) => {
      if (!chatDropzoneEl.contains(e.relatedTarget)) chatDropzoneEl.classList.remove('is-dragover');
    });
    chatDropzoneEl.addEventListener('drop', (e) => {
      chatDropzoneEl.classList.remove('is-dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        e.preventDefault();
        attachFile(e.dataTransfer.files[0]);
      }
    });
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

  function renderMessages(options = {}) {
    if (!chatMessagesEl) return;
    chatMessagesEl.textContent = '';
    if (!renderedMessages.length) {
      chatMessagesEl.append(el('p', { class: 'chat-empty', text: '当前频道还没有消息，发一句或发张图开启沟通吧。' }));
      return;
    }

    if (renderedMessages.length >= 40) {
      const olderBtn = el('button', { type: 'button', class: 'mini chat-load-older', text: '加载更早记录' });
      olderBtn.addEventListener('click', async () => {
        const oldestId = renderedMessages[0]?.id;
        if (!oldestId) return;
        olderBtn.disabled = true;
        try {
          const data = await api(`/chat/messages?channel=${encodeURIComponent(activeChannel)}&beforeId=${oldestId}&limit=40`);
          const older = data.items || [];
          if (!older.length) {
            olderBtn.textContent = '已显示最早记录';
            return;
          }
          const existing = new Set(renderedMessages.map((m) => m.id));
          renderedMessages = [...older.filter((m) => !existing.has(m.id)), ...renderedMessages];
          renderMessages({ preserveTop: true });
        } catch (err) {
          alert(err.message);
          olderBtn.disabled = false;
        }
      });
      chatMessagesEl.append(olderBtn);
    }

    const myId = sessionInfo?.adminId;
    const iAmSuper = Boolean(sessionInfo?.isSuper);
    for (const msg of renderedMessages) {
      const isMe = myId && msg.senderId === myId;
      const metaParts = [el('strong', { text: msg.senderName })];
      if (msg.senderRole === 'super') {
        metaParts.push(el('span', { class: 'chat-role-pill is-super', text: '总管理员' }));
      }
      if (msg.isPinned) {
        metaParts.push(el('span', { class: 'chat-pin-pill', text: '📌 永久保存' }));
      }
      metaParts.push(el('span', { text: formatTime(msg.createdAt) }));

      const pinBtn = el('button', {
        type: 'button',
        class: 'chat-pin-btn' + (msg.isPinned ? ' is-active' : ''),
        text: msg.isPinned ? '取消永久' : '永久保存',
      });
      pinBtn.addEventListener('click', async () => {
        pinBtn.disabled = true;
        try {
          const res = await api(`/chat/messages/${msg.id}/pin`, {
            method: 'PATCH',
            body: { pinned: !msg.isPinned },
          });
          if (res.message) {
            const idx = renderedMessages.findIndex((m) => m.id === msg.id);
            if (idx >= 0) renderedMessages[idx] = res.message;
            renderMessages({ keepScroll: true });
          }
        } catch (err) {
          alert(err.message);
          pinBtn.disabled = false;
        }
      });
      metaParts.push(pinBtn);

      if (isMe || iAmSuper) {
        const delBtn = el('button', { type: 'button', class: 'chat-recall', text: isMe ? '撤回' : '删除' });
        delBtn.addEventListener('click', async () => {
          try {
            await api(`/chat/messages/${msg.id}`, { method: 'DELETE' });
            renderedMessages = renderedMessages.filter((m) => m.id !== msg.id);
            renderMessages({ keepScroll: true });
            loadChatPeers();
          } catch (err) {
            alert(err.message);
          }
        });
        metaParts.push(delBtn);
      }

      const bubbleChildren = [];
      if (msg.media && msg.msgType === 'image') {
        const img = el('img', {
          class: 'chat-media-img',
          src: msg.media.url,
          alt: msg.media.name || '聊天图片',
          loading: 'lazy',
        });
        img.addEventListener('click', () => openLightbox(msg.media.url, msg.media.name));
        bubbleChildren.push(img);
        bubbleChildren.push(el('span', { class: 'chat-media-caption', text: `${msg.media.name} · ${formatBytes(msg.media.size)}` }));
      } else if (msg.media && msg.msgType === 'video') {
        const video = el('video', {
          class: 'chat-media-video',
          src: msg.media.url,
          controls: true,
          preload: 'metadata',
          playsinline: true,
        });
        bubbleChildren.push(video);
        bubbleChildren.push(el('span', { class: 'chat-media-caption', text: `🎬 ${msg.media.name} · ${formatBytes(msg.media.size)}` }));
      }
      if (msg.body) {
        bubbleChildren.push(el('div', { text: msg.body }));
      }

      chatMessagesEl.append(
        el(
          'article',
          {
            class: 'chat-item' + (isMe ? ' is-me' : '') + (msg.isPinned ? ' is-pinned' : ''),
            dataset: { messageId: String(msg.id) },
          },
          [
            el('div', { class: 'chat-meta' }, metaParts),
            el('div', { class: 'chat-bubble' }, bubbleChildren),
          ]
        )
      );
    }

    if (options.highlightId) {
      const target = chatMessagesEl.querySelector(`[data-message-id="${options.highlightId}"]`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('is-flash');
        setTimeout(() => target.classList.remove('is-flash'), 2400);
        return;
      }
    }
    if (!options.keepScroll && !options.preserveTop) {
      chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
    }
  }

  // 查询聊天记录
  function appendHighlightedText(container, text, keyword) {
    const str = String(text || '');
    const kw = String(keyword || '').trim();
    if (!kw) {
      container.textContent = str;
      return;
    }
    const lower = str.toLowerCase();
    const needle = kw.toLowerCase();
    let pos = 0;
    while (pos < str.length) {
      const idx = lower.indexOf(needle, pos);
      if (idx === -1) {
        container.append(document.createTextNode(str.slice(pos)));
        break;
      }
      if (idx > pos) container.append(document.createTextNode(str.slice(pos, idx)));
      container.append(el('mark', { text: str.slice(idx, idx + kw.length) }));
      pos = idx + kw.length;
    }
  }

  async function runChatSearch(append = false) {
    if (!chatSearchResults || !chatSearchStatus) return;
    const scope = chatSearchScope?.value === 'all' ? 'all' : activeChannel;
    const qVal = String(chatSearchQ?.value || '').trim();
    const typeVal = chatSearchType?.value || 'all';
    const fromVal = chatSearchFrom?.value || '';
    const toVal = chatSearchTo?.value || '';
    const pinnedVal = chatSearchPinned?.checked ? '1' : '';
    const nextOffset = append ? searchState.offset : 0;

    const qs = new URLSearchParams({
      channel: scope,
      type: typeVal,
      limit: '25',
      offset: String(nextOffset),
    });
    if (qVal) qs.set('q', qVal);
    if (fromVal) qs.set('from', fromVal);
    if (toVal) qs.set('to', toVal);
    if (pinnedVal) qs.set('pinned', '1');

    chatSearchStatus.textContent = '正在查询聊天记录…';
    try {
      const data = await api('/chat/search?' + qs.toString());
      const items = data.items || [];
      searchState = {
        total: Number(data.total || 0),
        hasMore: Boolean(data.hasMore),
        offset: nextOffset + items.length,
        items: append ? [...searchState.items, ...items] : items,
      };
      chatSearchStatus.textContent = `共找到 ${searchState.total} 条记录（默认保留 ${retentionDays} 天，永久保存不受清理）`;
      chatSearchResults.textContent = '';
      if (!searchState.items.length) {
        chatSearchResults.append(el('p', { class: 'muted small', text: '没有符合条件的聊天记录。' }));
        return;
      }
      for (const item of searchState.items) {
        const metaNodes = [
          el('strong', { text: item.senderName }),
          el('span', { class: 'chat-role-pill', text: channelLabelByKey(item.channel) }),
          el('span', { text: formatTime(item.createdAt) }),
        ];
        if (item.isPinned) metaNodes.push(el('span', { class: 'chat-pin-pill', text: '📌 永久' }));
        if (item.msgType === 'image') metaNodes.push(el('span', { text: `🖼️ ${item.media?.name || '图片'}` }));
        if (item.msgType === 'video') metaNodes.push(el('span', { text: `🎬 ${item.media?.name || '视频'}` }));

        const textEl = el('div', { class: 'chat-search-item-text' });
        const snippet = item.body || (item.media ? item.media.name : '');
        appendHighlightedText(textEl, snippet, qVal);

        const jumpBtn = el('button', { type: 'button', class: 'mini', text: '定位到对话' });
        jumpBtn.addEventListener('click', () => jumpToMessage(item.channel, item.id));

        chatSearchResults.append(
          el('div', { class: 'chat-search-item' }, [
            el('div', { class: 'chat-search-item-body' }, [
              el('div', { class: 'chat-search-item-meta' }, metaNodes),
              textEl,
            ]),
            jumpBtn,
          ])
        );
      }
      if (searchState.hasMore) {
        const moreBtn = el('button', { type: 'button', class: 'mini', text: '加载更多查询结果' });
        moreBtn.addEventListener('click', () => runChatSearch(true));
        chatSearchResults.append(moreBtn);
      }
    } catch (err) {
      chatSearchStatus.textContent = err.message;
    }
  }

  async function jumpToMessage(channelKey, messageId) {
    activeChannel = channelKey || 'lobby';
    if (chatTitleEl) chatTitleEl.textContent = channelLabelByKey(activeChannel);
    renderChannels();
    try {
      const data = await api(`/chat/messages?channel=${encodeURIComponent(activeChannel)}&aroundId=${encodeURIComponent(String(messageId))}&limit=60`);
      renderedMessages = data.items || [];
      renderMessages({ highlightId: messageId });
    } catch (err) {
      alert(err.message);
    }
  }

  if (chatSearchToggle && chatSearchDrawer) {
    chatSearchToggle.addEventListener('click', () => {
      const open = chatSearchDrawer.hidden;
      chatSearchDrawer.hidden = !open;
      chatSearchToggle.setAttribute('aria-expanded', String(open));
      if (open && chatSearchQ) chatSearchQ.focus();
    });
  }
  if (chatSearchForm) {
    chatSearchForm.addEventListener('submit', (e) => {
      e.preventDefault();
      runChatSearch(false);
    });
  }
  if (chatSearchReset) {
    chatSearchReset.addEventListener('click', () => {
      if (chatSearchQ) chatSearchQ.value = '';
      if (chatSearchScope) chatSearchScope.value = 'current';
      if (chatSearchType) chatSearchType.value = 'all';
      if (chatSearchFrom) chatSearchFrom.value = '';
      if (chatSearchTo) chatSearchTo.value = '';
      if (chatSearchPinned) chatSearchPinned.checked = false;
      if (chatSearchStatus) chatSearchStatus.textContent = '';
      if (chatSearchResults) chatSearchResults.textContent = '';
    });
  }

  async function loadChatPeers() {
    try {
      const data = await api('/chat/peers');
      if (data.me) sessionInfo = { ...(sessionInfo || {}), adminId: data.me.id, ...data.me };
      if (data.retentionDays) retentionDays = data.retentionDays;
      if (data.imageMaxMb) imageMaxMb = data.imageMaxMb;
      if (data.videoMaxMb) videoMaxMb = data.videoMaxMb;
      if (chatRetentionHintEl) {
        chatRetentionHintEl.textContent = `默认保存 ${retentionDays} 天 · 可手动永久保存`;
      }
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
    es.addEventListener('pin', (evt) => {
      let data;
      try { data = JSON.parse(evt.data); } catch { return; }
      if (data && data.channel === activeChannel) {
        const idx = renderedMessages.findIndex((m) => m.id === data.id);
        if (idx >= 0) {
          renderedMessages[idx] = { ...renderedMessages[idx], isPinned: Boolean(data.isPinned), pinnedAt: data.pinnedAt || null };
          renderMessages({ keepScroll: true });
        }
      }
    });
    es.addEventListener('delete', (evt) => {
      let data;
      try { data = JSON.parse(evt.data); } catch { return; }
      if (data && data.channel === activeChannel) {
        renderedMessages = renderedMessages.filter((m) => m.id !== data.id);
        renderMessages({ keepScroll: true });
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
      const pinned = Boolean(chatPinOnSendEl?.checked);
      if ((!body && !pendingFile) || !chatSendBtn) return;
      closeEmojiPopover();
      chatSendBtn.disabled = true;
      const origLabel = chatSendBtn.textContent;
      chatSendBtn.textContent = pendingFile ? '上传中…' : '发送中…';
      try {
        let res;
        if (pendingFile) {
          const qs = new URLSearchParams({
            channel: activeChannel,
            filename: pendingFile.name || 'attachment',
            pinned: pinned ? '1' : '0',
          });
          const headers = {
            'x-csrf-token': csrfToken(),
            'content-type': pendingFile.type || 'application/octet-stream',
            'x-file-name': encodeURIComponent(pendingFile.name || 'attachment'),
          };
          if (body) headers['x-chat-caption'] = encodeURIComponent(body);
          const resp = await fetch('/api/admin/chat/upload?' + qs.toString(), {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers,
            body: pendingFile,
          });
          res = await resp.json().catch(() => ({}));
          if (!resp.ok) throw new Error(res?.error?.message || `上传失败（HTTP ${resp.status}）`);
          clearPendingFile();
        } else {
          res = await api('/chat/messages', {
            method: 'POST',
            body: { channel: activeChannel, body, pinned },
          });
        }
        if (chatInputEl) chatInputEl.value = '';
        if (chatPinOnSendEl) chatPinOnSendEl.checked = false;
        if (res.message && !renderedMessages.some((m) => m.id === res.message.id)) {
          renderedMessages.push(res.message);
          renderMessages();
        }
        loadChatPeers();
      } catch (err) {
        alert(err.message);
      } finally {
        chatSendBtn.disabled = false;
        chatSendBtn.textContent = origLabel;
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
