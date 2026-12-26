'use strict';

/**
 * 资源详情页的留言区（C1/C2 + V5）。
 *
 * - 只渲染已通过审核的留言；字段由服务端白名单决定，这里一律用 textContent。
 * - 留言身份完全由服务端会话决定：游客只能看到提示，创建身份后表单才可用。
 * - 提交前先取一次性凭证（与资源绑定），成功后只显示「已提交待审核」。
 * - 不做链接自动识别、不插入 HTML：留言永远是纯文本。
 */
(function () {
  const SY = (window.SY = window.SY || {});
  const { el, formatDate } = SY;
  if (!el) return;

  const section = document.getElementById('comments');
  if (!section) return;

  const list = document.getElementById('comment-list');
  const empty = document.getElementById('comments-empty');
  const countText = document.getElementById('comments-count');
  const pager = document.getElementById('comments-pager');
  const pageText = document.getElementById('comments-page');
  const prev = document.getElementById('comments-prev');
  const next = document.getElementById('comments-next');
  const form = document.getElementById('comment-form');
  const bodyInput = document.getElementById('comment-body');
  const errorText = document.getElementById('comment-error');
  const receipt = document.getElementById('comment-receipt');
  const submit = document.getElementById('comment-submit');
  const identityText = document.getElementById('comment-identity-text');
  const enterBtn = document.getElementById('comment-enter');

  const match = /^\/resources\/(\d+)/.exec(window.location.pathname);
  if (!match) return;
  const resourceId = Number(match[1]);

  let page = 1;
  let totalPages = 1;
  let token = '';

  function codeLength(text) {
    return Array.from(text).length;
  }

  function showError(message) {
    errorText.textContent = message;
    errorText.hidden = !message;
  }

  // 有身份的头像可点开小资料卡；历史访客没有公开 ID，保持纯展示
  function visitorAvatar(comment) {
    const visitor = comment.visitor;
    const inner = visitor && visitor.avatarUrl
      ? el('img', { class: 'comment-avatar', src: visitor.avatarUrl, alt: '', loading: 'lazy' })
      : el('span', { class: 'comment-avatar is-fallback', text: comment.historical ? '史' : '游', 'aria-hidden': 'true' });
    if (!visitor || !visitor.publicId) return inner;
    return el(
      'button',
      {
        type: 'button',
        class: 'comment-avatar-btn',
        'data-public-id': visitor.publicId,
        'aria-label': `查看 ${comment.nickname || '访客'} 的资料`,
        'aria-haspopup': 'dialog',
      },
      [inner]
    );
  }

  function renderItem(item) {
    const name = item.nickname || '访客';
    const nick = el('span', { class: 'comment-nick', text: name });
    const badge = item.historical ? el('span', { class: 'comment-tag', text: '历史访客' }) : null;
    const meta = el('div', { class: 'comment-meta' }, [
      nick,
      badge,
      el('time', { class: 'small muted', datetime: item.createdAt, text: formatDate(item.createdAt) }),
    ]);
    const body = el('p', { class: 'comment-body', text: item.body });
    const reply = item.reply
      ? el('div', { class: 'comment-reply' }, [
          el('span', { class: 'comment-reply-tag', text: '拾用回复' }),
          el('p', { class: 'comment-body', text: item.reply.body }),
        ])
      : null;
    const bio = item.visitor && item.visitor.bio ? el('p', { class: 'comment-bio', text: item.visitor.bio }) : null;
    return el('li', { class: 'comment-item' }, [
      el('div', { class: 'comment-line' }, [visitorAvatar(item), el('div', { class: 'comment-main' }, [meta, bio, body, reply])]),
    ]);
  }

  let commentLoadSequence = 0;
  async function loadComments() {
    const sequence = ++commentLoadSequence;
    const response = await fetch(`/api/resources/${resourceId}/comments?page=${page}`, {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error('留言暂时无法读取');
    const data = await response.json();
    if (sequence !== commentLoadSequence) return;
    const profile = data.visitor || data;
    totalPages = data.totalPages || 1;
    list.textContent = '';
    for (const item of data.items) list.append(renderItem(item));
    empty.hidden = data.total > 0;
    countText.textContent = data.total ? `共 ${data.total} 条留言` : '';
    pager.hidden = totalPages <= 1;
    pageText.textContent = `第 ${data.page} / ${totalPages} 页`;
    prev.disabled = data.page <= 1;
    next.disabled = data.page >= totalPages;
  }

  list.addEventListener("click", (event) => {
    const trigger = event.target.closest && event.target.closest(".comment-avatar-btn");
    if (!trigger) return;
    openProfileCard(trigger).catch(() => {});
  });

  // ---------------------------------------------------------------------
  // 留言者小资料卡：只展示公开信息（昵称/简介/头像/加入时间）
  // ---------------------------------------------------------------------
  let profileCard = null;
  let profileAnchor = null;

  function closeProfileCard() {
    if (!profileCard) return;
    profileCard.remove();
    profileCard = null;
    if (profileAnchor && profileAnchor.isConnected) profileAnchor.focus();
    profileAnchor = null;
  }

  async function openProfileCard(button) {
    const viewer = SY.visitor && SY.visitor.current();
    if (!viewer) {
      if (SY.visitor) SY.visitor.requireIdentity('创建或恢复身份后，就可以查看其他拾友的资料。');
      return;
    }
    const publicId = button.getAttribute("data-public-id");
    if (!publicId) return;
    closeProfileCard();
    profileAnchor = button;
    const response = await fetch(`/api/visitors/${encodeURIComponent(publicId)}/card`, {
      headers: { accept: "application/json" },
      cache: 'no-store',
    });
    if (response.status === 401) {
      await SY.visitor.refresh();
      SY.visitor.requireIdentity('请先恢复身份，再查看拾友资料。');
      return;
    }
    if (!response.ok) return;
    const data = await response.json();
    if (!SY.visitor.current() || SY.visitor.current().publicId !== viewer.publicId) return;
    const profile = data.visitor || data;
    const card = el("div", {
      class: "profile-card",
      role: "dialog",
      "aria-label": `${profile.nickname || "访客"} 的资料`,
      tabindex: "-1",
    });
    const head = el("div", { class: "profile-head" }, [
      profile.avatarUrl
        ? el("img", { class: "profile-avatar", src: profile.avatarUrl, alt: "", loading: "lazy" })
        : el("span", { class: "profile-avatar is-fallback", text: (profile.nickname || "访").slice(0, 1), "aria-hidden": "true" }),
      el("div", { class: "profile-meta" }, [
        el("strong", { class: "profile-nick", text: profile.nickname || "访客" }),
        el("span", {
          class: "small muted",
          text: profile.createdAt ? `${formatDate(profile.createdAt)} 加入` : "拾用访客",
        }),
      ]),
    ]);
    const bio = el("p", { class: "profile-bio", text: profile.bio || "这个人很安静，还没有写简介。" });
    const close = el("button", {
      type: "button",
      class: "profile-close",
      "aria-label": "关闭资料卡",
      text: "×",
      onclick: () => closeProfileCard(),
    });
    card.append(head, bio, close);
    const rect = button.getBoundingClientRect();
    card.style.left = `${Math.max(12, Math.min(window.innerWidth - 300, rect.left))}px`;
    card.style.top = `${Math.min(window.innerHeight - 40, rect.bottom + 8)}px`;
    document.body.append(card);
    profileCard = card;
    card.focus();
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && profileCard) {
      event.preventDefault();
      closeProfileCard();
    }
  });
  document.addEventListener("click", (event) => {
    if (!profileCard) return;
    if (profileCard.contains(event.target)) return;
    const trigger = event.target.closest && event.target.closest(".comment-avatar-btn");
    if (trigger) return;
    closeProfileCard();
  });

  async function ensureToken(force) {
    if (token && !force) return token;
    const response = await fetch(`/api/resources/${resourceId}/comments/token`, {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error('无法准备留言表单，请刷新页面重试');
    const data = await response.json();
    token = data.token;
    return token;
  }

  /* 身份状态变化时同步表单：游客只能看，创建身份后才能提交。 */
  function syncIdentity(visitor) {
    if (!visitor) {
      identityText.textContent = '登录后即可发表留言';
      enterBtn.textContent = '登录拾用';
      enterBtn.hidden = false;
      bodyInput.disabled = true;
      submit.disabled = true;
      submit.setAttribute('aria-disabled', 'true');
      receipt.hidden = true;
      return;
    }
    identityText.textContent = `以「${visitor.nickname}」的身份留言`;
    enterBtn.hidden = true;
    bodyInput.disabled = false;
    submit.disabled = false;
    submit.removeAttribute('aria-disabled');
  }

  enterBtn.addEventListener('click', () => {
    if (SY.visitor && SY.visitor.openAuth) SY.visitor.openAuth('登录后即可发表留言');
    else if (SY.visitor && SY.visitor.openCreate) SY.visitor.openCreate();
  });

  if (SY.visitor) {
    SY.visitor.onChange((visitor) => {
      closeProfileCard();
      list.querySelectorAll('.comment-bio').forEach((node) => node.remove());
      syncIdentity(visitor);
      loadComments().catch((error) => showError(error.message));
    });
    syncIdentity(SY.visitor.current());
  }

  prev.addEventListener('click', () => {
    if (page > 1) {
      page -= 1;
      loadComments().catch((error) => showError(error.message));
    }
  });
  next.addEventListener('click', () => {
    if (page < totalPages) {
      page += 1;
      loadComments().catch((error) => showError(error.message));
    }
  });

  /* maxlength 按 UTF-16 计数（一个 emoji 算 2），所以这里按码点自己计数与提示。 */
  const bodyCount = document.getElementById('comment-body-count');
  const refreshCounts = () => {
    if (bodyCount) bodyCount.textContent = `${codeLength(bodyInput.value.trim())} / 500 字（按字符计，emoji 算一个字）`;
  };
  bodyInput.addEventListener('input', refreshCounts);
  refreshCounts();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    showError('');
    receipt.hidden = true;
    const visitor = SY.visitor && SY.visitor.current();
    if (!visitor) {
      if (SY.visitor && SY.visitor.requireIdentity) SY.visitor.requireIdentity();
      else showError('创建昵称身份后即可留言');
      return;
    }
    const body = bodyInput.value.trim();
    if (!codeLength(body) || codeLength(body) > 500) return showError('留言内容需要 1–500 个字');

    submit.disabled = true;
    try {
      const fresh = await ensureToken();
      const response = await fetch(`/api/resources/${resourceId}/comments`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'x-comment-token': fresh,
        },
        body: JSON.stringify({ body }),
      });
      const text = await response.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      if (response.ok) {
        /* 成功后立刻换一张凭证：每张凭证只用于一次提交。 */
        token = '';
        bodyInput.value = '';
        refreshCounts();
        receipt.textContent = (data && data.receipt) || '留言已提交，审核通过后会显示在下方。';
        receipt.hidden = false;
        return;
      }
      const message = (data && data.error && data.error.message) || `提交失败（${response.status}）`;
      const code = data && data.error && data.error.code;
      if (response.status === 401 || code === 'AUTH_REQUIRED') {
        SY.visitor && SY.visitor.refresh && SY.visitor.refresh();
        if (SY.visitor && SY.visitor.requireIdentity) SY.visitor.requireIdentity('这个身份已失效，请重新创建或恢复后再留言。');
        else showError('会话已失效，请刷新页面后重试');
      } else if (response.status === 403 && code === 'VISITOR_BANNED') {
        showError('这个身份已被限制留言');
      } else if (response.status === 429) {
        const retry = response.headers.get('retry-after');
        showError(retry ? `${message}（约 ${retry} 秒后可以再试）` : message);
      } else if (response.status === 400 && code === 'COMMENT_TOKEN_INVALID') {
        token = '';
        showError('页面停留太久，凭证已过期，请再点一次提交。');
      } else {
        showError(message);
      }
    } catch (error) {
      showError(error && error.message ? error.message : '提交失败，请稍后再试');
    } finally {
      /* 被禁用时保持禁用：游客不该看到可点的提交按钮。 */
      if (SY.visitor && SY.visitor.current()) submit.disabled = false;
    }
  });

  section.hidden = Boolean(SY.detailUnavailable);
  ensureToken().catch(() => {});
  loadComments().catch((error) => showError(error.message));
})();
