'use strict';

/**
 * 资源详情页的留言区（C1/C2）。
 *
 * - 只渲染已通过审核的留言；字段由服务端白名单决定，这里一律用 textContent。
 * - 提交前先取一次性凭证（与资源绑定），成功后只显示「已提交待审核」。
 * - 不做链接自动识别、不插入 HTML：留言永远是纯文本。
 */
(function () {
  const { el, formatDate } = window.SY || {};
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
  const nicknameInput = document.getElementById('comment-nickname');
  const bodyInput = document.getElementById('comment-body');
  const errorText = document.getElementById('comment-error');
  const receipt = document.getElementById('comment-receipt');
  const submit = document.getElementById('comment-submit');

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

  function renderItem(item) {
    const meta = el('div', { class: 'comment-meta' }, [
      el('span', { class: 'comment-nick', text: item.nickname }),
      el('time', { class: 'small muted', datetime: item.createdAt, text: formatDate(item.createdAt) }),
    ]);
    const body = el('p', { class: 'comment-body', text: item.body });
    const reply = item.reply
      ? el('div', { class: 'comment-reply' }, [
          el('span', { class: 'comment-reply-tag', text: '拾用回复' }),
          el('p', { class: 'comment-body', text: item.reply.body }),
        ])
      : null;
    return el('li', { class: 'comment-item' }, [meta, body, reply]);
  }

  async function loadComments() {
    const response = await fetch(`/api/resources/${resourceId}/comments?page=${page}`, {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error('留言暂时无法读取');
    const data = await response.json();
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
  const nickCount = document.getElementById('comment-nickname-count');
  const bodyCount = document.getElementById('comment-body-count');
  const refreshCounts = () => {
    if (nickCount) nickCount.textContent = `${codeLength(nicknameInput.value.trim())} / 20 字（按字符计，emoji 算一个字）`;
    if (bodyCount) bodyCount.textContent = `${codeLength(bodyInput.value.trim())} / 500 字（按字符计，emoji 算一个字）`;
  };
  nicknameInput.addEventListener('input', refreshCounts);
  bodyInput.addEventListener('input', refreshCounts);
  refreshCounts();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    showError('');
    receipt.hidden = true;
    const nickname = nicknameInput.value.trim();
    const body = bodyInput.value.trim();
    if (!codeLength(nickname) || codeLength(nickname) > 20) return showError('昵称需要 1–20 个字');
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
        body: JSON.stringify({ nickname, body }),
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
        receipt.textContent = (data && data.receipt) || '留言已提交，审核通过后会显示在下方。';
        receipt.hidden = false;
        return;
      }
      const message = (data && data.error && data.error.message) || `提交失败（${response.status}）`;
      if (response.status === 429) {
        const retry = response.headers.get('retry-after');
        showError(retry ? `${message}（约 ${retry} 秒后可以再试）` : message);
      } else if (response.status === 400 && data && data.error && data.error.code === 'COMMENT_TOKEN_INVALID') {
        token = '';
        showError('页面停留太久，凭证已过期，请再点一次提交。');
      } else {
        showError(message);
      }
    } catch (error) {
      showError(error && error.message ? error.message : '提交失败，请稍后再试');
    } finally {
      submit.disabled = false;
    }
  });

  section.hidden = false;
  ensureToken().catch(() => {});
  loadComments().catch((error) => showError(error.message));
})();