'use strict';

/**
 * 访客身份前端（V1–V6）
 *
 * 身份状态完全来自服务端 /api/visitor/session：
 * - 没有任何会话 = 游客（可读不可留言），「进入」菜单里可创建身份或恢复身份
 * - 有会话 = 已进入，右上角显示头像 + 昵称，可改资料 / 备份凭证 / 切换为游客
 *
 * 这里不保存恢复凭证到 localStorage，只在创建成功的那一次把明文显示在对话框里，
 * 让用户自己复制或下载；关闭对话框后明文不再出现在页面上。
 */
(function () {
  const SY = (window.SY = window.SY || {});
  const GUEST_FLAG = 'shiyong.visitor.guest';
  const BUILTIN = ['orbit', 'grid', 'wave', 'prism', 'leaf', 'spark', 'ring', 'stack'];
  const BIO_MAX = 100;
  const NICKNAME_MIN = 2;
  const NICKNAME_MAX = 20;

  const state = {
    session: null, // { visitor, csrf, expiresAt } | null
    loading: true,
    guest: false,
    listeners: [],
  };

  const listeners = {
    add(fn) {
      state.listeners.push(fn);
      return () => {
        state.listeners = state.listeners.filter((item) => item !== fn);
      };
    },
    emit() {
      for (const fn of state.listeners.slice()) {
        try {
          fn(state.session ? state.session.visitor : null);
        } catch (err) {
          /* 订阅方出错不影响身份 UI */
        }
      }
    },
  };

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const key of Object.keys(attrs)) {
        const value = attrs[key];
        if (value === undefined || value === null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'dataset') Object.assign(node.dataset, value);
        else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value === true ? '' : String(value));
      }
    }
    const list = Array.isArray(children) ? children : children ? [children] : [];
    for (const child of list) {
      if (child === null || child === undefined) continue;
      node.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  async function request(path, options) {
    const opts = Object.assign({ credentials: 'same-origin' }, options || {});
    opts.headers = Object.assign({}, opts.headers || {});
    if (opts.body !== undefined && typeof opts.body !== 'string' && !(opts.body instanceof Blob)) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(path, opts);
    const isJson = (res.headers.get('content-type') || '').includes('application/json');
    const data = isJson ? await res.json().catch(() => ({})) : {};
    if (!res.ok) {
      const error = (data && data.error) || {};
      error.status = res.status;
      error.retryAfter = res.headers.get('retry-after');
      throw error;
    }
    return data;
  }

  function csrfHeader() {
    return state.session && state.session.csrf ? { 'x-csrf-token': state.session.csrf } : {};
  }

  // -------------------------------------------------------------------------
  // 状态
  // -------------------------------------------------------------------------

  async function refresh() {
    try {
      const data = await request('/api/visitor/session');
      state.session = data.visitor ? data : null;
    } catch (err) {
      state.session = null;
    }
    state.loading = false;
    renderHeader();
    listeners.emit();
    return state.session;
  }

  function current() {
    return state.session ? state.session.visitor : null;
  }

  function isGuestMode() {
    try {
      return localStorage.getItem(GUEST_FLAG) === '1';
    } catch (err) {
      return false;
    }
  }

  function setGuestMode(on) {
    try {
      if (on) localStorage.setItem(GUEST_FLAG, '1');
      else localStorage.removeItem(GUEST_FLAG);
    } catch (err) {
      /* 隐私模式下忽略 */
    }
    state.guest = on && !state.session;
  }

  function avatarNode(visitor, size) {
    const box = el('span', { class: `v-avatar v-avatar-${size || 'md'}` });
    const url = visitor && visitor.avatarUrl ? visitor.avatarUrl : '';
    if (url) box.append(el('img', { src: url, alt: '', loading: 'lazy' }));
    else box.append(el('span', { class: 'v-avatar-fallback', text: '游' }));
    return box;
  }

  // -------------------------------------------------------------------------
  // 右上角入口
  // -------------------------------------------------------------------------

  let popover = null;
  let entryButton = null;

  function closePopover() {
    if (!popover) return;
    popover.hidden = true;
    if (entryButton) entryButton.setAttribute('aria-expanded', 'false');
  }

  function menuItem(label, hint, onClick, iconName) {
    const ic = iconName && SY.svgIcon ? SY.svgIcon(iconName, 16, 'identity-item-ic') : null;
    const textWrap = el('span', { class: 'identity-item-copy' }, [
      el('span', { class: 'identity-item-label', text: label }),
      hint ? el('span', { class: 'identity-item-hint', text: hint }) : null,
    ]);
    return el(
      'button',
      {
        type: 'button',
        class: 'identity-item',
        role: 'menuitem',
        onclick: () => {
          closePopover();
          onClick();
        },
        onkeydown: (event) => {
          if (event.key === 'Escape') {
            closePopover();
            if (entryButton) entryButton.focus();
          }
        },
      },
      [ic, textWrap]
    );
  }

  function buildPopover() {
    if (popover) return popover;
    popover = el('div', { class: 'identity-pop', id: 'identity-pop', role: 'menu', 'aria-label': '进入方式', hidden: true });
    document.body.append(popover);
    document.addEventListener('pointerdown', (event) => {
      if (!popover || popover.hidden) return;
      if (popover.contains(event.target) || (entryButton && entryButton.contains(event.target))) return;
      closePopover();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closePopover();
    });
    return popover;
  }

  function openPopover() {
    const pop = buildPopover();
    const visitor = current();
    pop.textContent = '';
    if (visitor) {
      const card = el('div', { class: 'identity-card' }, [
        avatarNode(visitor, 'lg'),
        el('div', { class: 'identity-card-text' }, [
          el('strong', { text: visitor.nickname }),
          el('span', { class: 'identity-card-bio', text: visitor.bio || '还没有填写简介' }),
        ]),
      ]);
      pop.append(card);
      pop.append(menuItem('编辑资料与头像', '昵称锁定，可改简介和头像', openProfile, 'edit'));
      pop.append(menuItem('我的留言', '查看内容、审核状态与回复', openMyComments, 'message'));
      pop.append(menuItem('最近浏览', '仅保留在当前标签页', () => location.assign('/saved#recent'), 'clock'));
      pop.append(menuItem('我的收藏', '下次回来继续使用', () => location.assign('/saved'), 'bookmark'));
      pop.append(menuItem('我的反馈', '查看资源问题的处理进度', () => location.assign('/saved?tab=reports'), 'flag'));
      pop.append(menuItem('备份 / 恢复凭证', '换设备时用它找回身份', openBackup, 'key'));
      pop.append(
        menuItem('切换为游客', '只退出本浏览器，不删除资料与留言', () => {
          confirmDialog('切换为游客？', '当前浏览器会退出这个身份，资料与已提交的留言都会保留。换回来需要恢复凭证。', '切换为游客', async () => {
            await request('/api/visitor/logout', { method: 'POST', headers: csrfHeader(), body: {} });
            try { sessionStorage.removeItem('sy:recent'); } catch {}
            setGuestMode(true);
            await refresh();
            toast('已切换为游客');
          });
        }, 'logout')
      );
    } else {
      pop.append(menuItem('游客浏览', '只能浏览，创建身份后才能留言', async () => {
        setGuestMode(true);
        renderHeader();
        toast('以游客身份浏览');
      }, 'user'));
      pop.append(menuItem('创建我的身份', '免注册，收藏工具、留言和认识拾友', openCreate, 'plus'));
      pop.append(menuItem('恢复身份', '粘贴之前备份的恢复凭证', openRestore, 'key'));
    }
    pop.hidden = false;
    if (entryButton) entryButton.setAttribute('aria-expanded', 'true');
    const first = pop.querySelector('button, [tabindex]');
    if (first) first.focus();
  }

  function renderHeader() {
    const side = document.querySelector('.nav-side');
    if (!side) return;
    const visitor = current();
    if (!entryButton) {
      entryButton = el('button', {
        type: 'button',
        class: 'identity-btn',
        id: 'identity-btn',
        'aria-haspopup': 'menu',
        'aria-controls': 'identity-pop',
        'aria-expanded': 'false',
        onclick: () => {
          if (popover && !popover.hidden) closePopover();
          else openPopover();
        },
      });
      const holder = el('div', { class: 'nav-identity' }, [entryButton]);
      side.insertBefore(holder, side.firstChild);
    }
    entryButton.textContent = '';
    entryButton.classList.toggle('is-identified', Boolean(visitor));
    entryButton.classList.toggle('has-avatar', Boolean(visitor) || isGuestMode());
    if (visitor) {
      entryButton.append(avatarNode(visitor, 'sm'));
      entryButton.append(el('span', { class: 'identity-name', text: visitor.nickname }));
      entryButton.setAttribute('aria-label', `${visitor.nickname}，打开身份菜单`);
    } else if (isGuestMode()) {
      entryButton.append(el('span', { class: 'v-avatar sm is-fallback', text: '游', 'aria-hidden': 'true' }));
      entryButton.append(el('span', { class: 'identity-name', text: '游客' }));
      entryButton.setAttribute('aria-label', '游客身份，打开进入菜单');
    } else {
      // 未进入：不显示头像，避免与「进入」文案叠成一个字
      entryButton.append(el('span', { class: 'identity-name', text: '登录' }));
      entryButton.setAttribute('aria-label', '登录、创建身份或以游客身份浏览');
    }
  }

  // -------------------------------------------------------------------------
  // 通用对话框
  // -------------------------------------------------------------------------

  /* F2：必填星号。星号仅视觉提示，真正必填仍由服务端归一化与校验决定。 */
  function starMark() {
    return el('span', { class: 'req-star', 'aria-hidden': 'true', text: '*' });
  }

  function requiredLabel(text, forId) {
    const label = el('label', { for: forId });
    label.append(document.createTextNode(text), starMark());
    return label;
  }

  function dialog(title, bodyNodes, footerNodes, onClose) {
    const dlg = el('dialog', { class: 'modal identity-modal' });
    const closeBtn = el('button', { type: 'button', class: 'modal-close', 'aria-label': '关闭', text: '×', onclick: () => dlg.close() });
    const head = el('div', { class: 'modal-head' }, [el('h2', { text: title }), closeBtn]);
    const body = el('div', { class: 'modal-body' }, bodyNodes);
    const foot = el('div', { class: 'modal-foot' }, footerNodes || []);
    dlg.append(head, body, foot);
    dlg.addEventListener('close', () => {
      dlg.remove();
      if (typeof onClose === 'function') onClose();
    });
    document.body.append(dlg);
    dlg.showModal();
    return dlg;
  }

  function confirmDialog(title, text, okLabel, onOk) {
    const error = el('p', { class: 'form-error', hidden: true });
    const ok = el('button', {
      type: 'button',
      class: 'btn-solid',
      text: okLabel,
      onclick: async () => {
        ok.disabled = true;
        try {
          await onOk();
          dlg.close();
        } catch (err) {
          error.hidden = false;
          error.textContent = err.message || '操作失败，请稍后再试';
        } finally {
          ok.disabled = false;
        }
      },
    });
    const dlg = dialog(title, [el('p', { class: 'identity-text', text }), error], [
      el('button', { type: 'button', class: 'btn-line', text: '取消', onclick: () => dlg.close() }),
      ok,
    ]);
    return dlg;
  }

  function toast(message) {
    if (SY.toast) SY.toast(message);
    else {
      const tip = el('div', { class: 'identity-toast', role: 'status', text: message });
      document.body.append(tip);
      setTimeout(() => tip.remove(), 2600);
    }
  }

  // -------------------------------------------------------------------------
  // 头像选择器
  // -------------------------------------------------------------------------

  function avatarPicker(picked, onChange) {
    const wrap = el('div', { class: 'avatar-picker' });
    const grid = el('div', { class: 'avatar-grid', role: 'radiogroup', 'aria-label': '选择头像' });
    for (const key of BUILTIN) {
      const btn = el('button', {
        type: 'button',
        class: 'avatar-choice',
        role: 'radio',
        'aria-checked': String(picked.kind === 'builtin' && picked.key === key),
        'aria-label': `头像 ${key}`,
        onclick: () => {
          onChange({ kind: 'builtin', key });
          for (const other of grid.querySelectorAll('.avatar-choice')) other.setAttribute('aria-checked', 'false');
          btn.setAttribute('aria-checked', 'true');
          preview.textContent = '';
          preview.append(el('img', { src: `/assets/visitor-avatars/${key}.svg`, alt: '' }));
        },
      }, [el('img', { src: `/assets/visitor-avatars/${key}.svg`, alt: '', loading: 'lazy' })]);
      grid.append(btn);
    }
    const preview = el('div', { class: 'avatar-preview' });
    preview.append(
      el('img', {
        src: picked.previewUrl || (picked.kind === 'builtin' ? `/assets/visitor-avatars/${picked.key || BUILTIN[0]}.svg` : ''),
        alt: '',
      })
    );
    const input = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', class: 'sr-only', id: 'avatar-file' });
    const status = el('p', { class: 'hint', text: 'PNG / JPEG / WebP 单帧图片，不超过 2MB，建议 256×256。' });
    const uploadRow = el('div', { class: 'avatar-upload' }, [
      el('label', { class: 'btn-line sm', for: 'avatar-file', text: '上传图片' }),
      input,
      el('span', { class: 'hint', text: '选择后会先预览，保存后才生效' }),
    ]);
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
        status.textContent = '只支持 PNG、JPEG、WebP 图片。';
        return;
      }
      if (file.size > 2 * 1024 * 1024) {
        status.textContent = '图片不能超过 2MB。';
        return;
      }
      status.textContent = '正在处理图片…';
      try {
        const result = await uploadAvatarFile(file);
        onChange({ kind: 'upload', token: result.token, previewUrl: result.previewUrl });
        preview.textContent = '';
        preview.append(el('img', { src: result.previewUrl, alt: '' }));
        status.textContent = '已就绪，保存后生效。';
        for (const other of grid.querySelectorAll('.avatar-choice')) other.setAttribute('aria-checked', 'false');
      } catch (err) {
        status.textContent = err.message || '上传失败，请重试。';
      }
    });
    wrap.append(preview, grid, uploadRow, status);
    return wrap;
  }

  async function uploadAvatarFile(file) {
    const headers = { 'Content-Type': file.type };
    if (state.session && state.session.csrf) headers['x-csrf-token'] = state.session.csrf;
    else await request('/api/visitor/avatar-ticket', { method: 'POST', body: {} });
    // File extends Blob: request() sends it as binary instead of JSON-serializing an ArrayBuffer.
    return request('/api/visitor/avatar', { method: 'POST', headers, body: file });
  }

  // -------------------------------------------------------------------------
  // 创建 / 恢复 / 资料 / 备份
  // -------------------------------------------------------------------------

  function openCreate() {
    const nickname = el('input', { id: 'identity-nickname', name: 'nickname', maxlength: String(NICKNAME_MAX), autocomplete: 'off', placeholder: '例如：夜航船', 'aria-required': 'true' });
    const bio = el('textarea', { id: 'identity-bio', name: 'bio', maxlength: String(BIO_MAX), rows: '2', placeholder: '一句话介绍（最多 100 字）' });
    const bioCount = el('span', { class: 'field-count', text: `0 / ${BIO_MAX}` });
    bio.addEventListener('input', () => {
      bioCount.textContent = `${Array.from(bio.value).length} / ${BIO_MAX}`;
    });
    const picked = { kind: 'builtin', key: BUILTIN[0] };
    const picker = avatarPicker(picked, (next) => Object.assign(picked, next, { kind: next.kind, key: next.key, token: next.token, previewUrl: next.previewUrl }));
    const error = el('p', { class: 'form-error', hidden: true });
    const submit = el('button', {
      type: 'button',
      class: 'btn-solid',
      text: '创建身份',
      onclick: async () => {
        error.hidden = true;
        const name = nickname.value.trim();
        const codePoints = Array.from(name).length;
        if (codePoints < NICKNAME_MIN || codePoints > NICKNAME_MAX) {
          error.hidden = false;
          error.textContent = `昵称需要 ${NICKNAME_MIN}–${NICKNAME_MAX} 个字`;
          nickname.focus();
          return;
        }
        submit.disabled = true;
        try {
          const payload = {
            nickname: name,
            bio: bio.value.trim(),
            avatarKind: picked.kind,
          };
          if (picked.kind === 'builtin') payload.avatarKey = picked.key;
          else payload.avatarToken = picked.token;
          const data = await request('/api/visitor/identities', { method: 'POST', body: payload });
          state.session = { visitor: data.visitor, csrf: data.csrf, expiresAt: data.expiresAt };
          setGuestMode(false);
          renderHeader();
          listeners.emit();
          dlg.close();
          showRecovery(data.recovery, true, () => maybeWelcome());
        } catch (err) {
          error.hidden = false;
          error.textContent = err.message || '创建失败，请稍后再试';
        } finally {
          submit.disabled = false;
        }
      },
    });
    const dlg = dialog(
      '创建我的身份',
      [
        el('p', { class: 'identity-text', text: '免注册：设置昵称、头像和一句简介即可参与交流。昵称创建后不可自行修改。' }),
        el('p', { class: 'req-legend', text: '标 * 为必填项' }),
        el('div', { class: 'field' }, [requiredLabel('昵称（2–20 字，全站唯一）', 'identity-nickname'), nickname]),
        el('div', { class: 'field' }, [el('label', { for: 'identity-bio', text: '简介（可选，最多 100 字）' }), bio, bioCount]),
        el('div', { class: 'field' }, [el('span', { class: 'field-label', text: '头像' }), picker]),
        error,
      ],
      [el('button', { type: 'button', class: 'btn-line', text: '取消', onclick: () => dlg.close() }), submit]
    );
    nickname.focus();
  }

  function openRestore() {
    const input = el('textarea', { id: 'identity-recovery', rows: '3', placeholder: '粘贴恢复凭证，例如：xxxx-xxxx-xxxx-…', class: 'recovery-input', 'aria-required': 'true' });
    const error = el('p', { class: 'form-error', hidden: true });
    error.setAttribute('role', 'alert');
    const file = el('input', { type: 'file', accept: '.txt,text/plain', id: 'identity-recovery-file' });
    file.addEventListener('change', async () => {
      error.hidden = true;
      try {
        const selected = file.files[0];
        if (!selected) return;
        if (selected.size > 16384 || !/\.txt$/i.test(selected.name)) throw Error('请选择最多16 KB的 .txt 恢复凭证文件');
        if (!window.SYRecoveryFile) throw Error('凭证工具未加载，请刷新页面后重试');
        input.value = window.SYRecoveryFile.parse(await selected.text());
        input.focus();
      } catch (err) { error.textContent = err.message; error.hidden = false; }
      finally { file.value = ''; }
    });
    const submit = el('button', {
      type: 'button',
      class: 'btn-solid',
      text: '恢复身份',
      onclick: async () => {
        error.hidden = true;
        submit.disabled = true;
        try {
          const data = await request('/api/visitor/restore', { method: 'POST', body: { recovery: input.value } });
          state.session = { visitor: data.visitor, csrf: data.csrf, expiresAt: data.expiresAt };
          setGuestMode(false);
          renderHeader();
          listeners.emit();
          dlg.close();
          toast(`已恢复身份：${data.visitor.nickname}`);
        } catch (err) {
          error.hidden = false;
          error.textContent = err.message || '恢复凭证无效，请检查后重试';
        } finally {
          submit.disabled = false;
        }
      },
    });
    const dlg = dialog(
      '恢复身份',
      [
        el('p', { class: 'identity-text', text: '用保存的凭证找回昵称、头像、简介、收藏、留言和反馈。每台设备都可以恢复同一身份，原设备不会退出。' }),
        el('p', { class: 'req-legend', text: '标 * 为必填项' }),
        el('div', { class: 'field' }, [requiredLabel('恢复凭证', 'identity-recovery'), input]),
        el('div', { class: 'field' }, [el('label', { for: 'identity-recovery-file', text: '或导入恢复文件（.txt）' }), file, el('p', { class: 'hint', text: '文件只在当前浏览器读取，点击“恢复身份”后才验证凭证' })]),
        el('details', { class: 'identity-note' }, [el('summary', { text: '找不到恢复凭证？' }), el('p', { text: '若还有设备保持登录，请在那台设备右上角打开“备份 / 恢复凭证”，生成并保存新凭证。若所有设备都已退出且没有备份，无法凭昵称找回身份，也无法合并到新身份。' })]),
        error,
      ],
      [el('button', { type: 'button', class: 'btn-line', text: '取消', onclick: () => dlg.close() }), submit]
    );
    input.focus();
  }

  function openProfile() {
    const visitor = current();
    if (!visitor) return;
    const bio = el('textarea', { id: 'profile-bio', rows: '2', maxlength: String(BIO_MAX) });
    bio.value = visitor.bio || '';
    const count = el('span', { class: 'field-count', text: `${Array.from(visitor.bio || '').length} / ${BIO_MAX}` });
    bio.addEventListener('input', () => {
      count.textContent = `${Array.from(bio.value).length} / ${BIO_MAX}`;
    });
    const picked = { kind: 'keep', previewUrl: visitor.avatarUrl };
    if (visitor.avatarUrl && visitor.avatarUrl.includes('/assets/visitor-avatars/')) {
      picked.kind = 'builtin';
      picked.key = visitor.avatarUrl.split('/').pop().replace('.svg', '');
    }
    const picker = avatarPicker(picked, (next) => Object.assign(picked, next));
    const error = el('p', { class: 'form-error', hidden: true });
    const save = el('button', {
      type: 'button',
      class: 'btn-solid',
      text: '保存资料',
      onclick: async () => {
        error.hidden = true;
        save.disabled = true;
        try {
          const payload = { bio: bio.value.trim() };
          if (picked.kind === 'upload' && picked.token) {
            payload.avatarKind = 'upload';
            payload.avatarToken = picked.token;
          } else if (picked.kind === 'builtin' && picked.key) {
            payload.avatarKind = 'builtin';
            payload.avatarKey = picked.key;
          } else if (picked.kind === 'keep') {
            payload.avatarKind = 'keep';
          }
          const data = await request('/api/visitor/profile', {
            method: 'PATCH',
            headers: csrfHeader(),
            body: payload,
          });
          state.session.visitor = data.visitor;
          renderHeader();
          listeners.emit();
          dlg.close();
          toast('资料已更新');
        } catch (err) {
          error.hidden = false;
          error.textContent = err.message || '保存失败，请重试';
        } finally {
          save.disabled = false;
        }
      },
    });
    const dlg = dialog(
      '我的资料',
      [
        el('div', { class: 'identity-head' }, [avatarNode(visitor, 'lg'), el('div', {}, [el('strong', { text: visitor.nickname }), el('p', { class: 'hint', text: '昵称创建后不可自行修改；如需更正请联系站长。' })])]),
        el('div', { class: 'field' }, [el('label', { for: 'profile-bio', text: '简介' }), bio, count]),
        el('div', { class: 'field' }, [el('span', { class: 'field-label', text: '头像' }), picker]),
        error,
      ],
      [
        el('button', { type: 'button', class: 'btn-line', text: '备份凭证', onclick: () => openBackup() }),
        el('button', { type: 'button', class: 'btn-line', text: '取消', onclick: () => dlg.close() }),
        save,
      ]
    );
  }

  function openMyComments() {
    const visitor = current();
    if (!visitor) return;
    const owner = visitor.publicId;
    const status = el('p', { class: 'hint', role: 'status', 'aria-live': 'polite', text: '正在读取留言…' });
    const list = el('ol', { class: 'my-comment-list' });
    const retry = el('button', { type: 'button', class: 'btn-line sm', hidden: true, text: '重新加载', onclick: () => load(page) });
    const pageText = el('span', { class: 'my-comment-page' });
    const previous = el('button', { type: 'button', class: 'btn-line sm', disabled: true, text: '上一页', onclick: () => load(page - 1) });
    const next = el('button', { type: 'button', class: 'btn-line sm', disabled: true, text: '下一页', onclick: () => load(page + 1) });
    let page = 1;
    let sequence = 0;
    let controller = null;
    let unsubscribe = () => {};
    const dlg = dialog('我的留言', [
      el('p', { class: 'identity-text', text: '这里只显示你发过的留言，其他人看不到这份记录。' }), status, list, retry,
    ], [previous, pageText, next, el('button', { type: 'button', class: 'btn-line sm', text: '关闭', onclick: () => dlg.close() })], () => {
      sequence += 1;
      if (controller) controller.abort();
      unsubscribe();
    });
    dlg.classList.add('my-comments-modal');
    dlg.setAttribute('aria-label', '我的留言');
    unsubscribe = listeners.add((value) => {
      if (!value || value.publicId !== owner) {
        sequence += 1;
        if (controller) controller.abort();
        list.textContent = '';
        status.textContent = '';
        pageText.textContent = '';
        dlg.close();
      }
    });
    const labels = { pending: '待审核', approved: '已通过', rejected: '未通过', hidden: '已隐藏', trashed: '已移入回收站' };
    function dateLabel(value) {
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? '时间未知' : date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
    }
    async function load(requestedPage) {
      const ticket = ++sequence;
      if (controller) controller.abort();
      controller = new AbortController();
      previous.disabled = true;
      next.disabled = true;
      retry.hidden = true;
      list.textContent = '';
      list.setAttribute('aria-busy', 'true');
      status.textContent = '正在读取留言…';
      pageText.textContent = '';
      try {
        const data = await request('/api/visitor/comments?page=' + requestedPage, { signal: controller.signal, cache: 'no-store' });
        if (ticket !== sequence || !dlg.isConnected || !current() || current().publicId !== owner) return;
        page = data.page;
        status.textContent = data.total ? '共 ' + data.total + ' 条留言' : '你还没有发过留言，可以在资源详情页分享使用体验。';
        for (const item of data.items) {
          const title = el('h3');
          if (item.resource) title.append(el('a', { href: item.resource.url, text: item.resource.name }));
          else title.textContent = '资源暂不可用';
          const entry = el('li', { class: 'my-comment-item' }, [
            el('div', { class: 'my-comment-head' }, [title, el('span', { class: 'my-comment-status', 'data-status': item.status, text: labels[item.status] || '状态未知' })]),
            el('p', { class: 'my-comment-body', text: item.body }),
            el('time', { class: 'my-comment-time', datetime: item.createdAt, text: '提交于 ' + dateLabel(item.createdAt) }),
          ]);
          if (item.reply) entry.append(el('div', { class: 'my-comment-reply' }, [el('strong', { text: '管理员回复' }), el('p', { text: item.reply.body })]));
          list.append(entry);
        }
        previous.disabled = page <= 1;
        next.disabled = page >= data.totalPages;
        pageText.textContent = '第 ' + page + ' / ' + data.totalPages + ' 页';
        dlg.querySelector('.modal-body').scrollTop = 0;
      } catch (err) {
        if (ticket !== sequence || err.name === 'AbortError' || !dlg.isConnected) return;
        status.textContent = err.status && err.message ? err.message : '暂时无法读取留言，请重试';
        retry.hidden = err.status === 401;
        if (err.status === 401) await refresh();
      } finally {
        if (ticket === sequence) list.setAttribute('aria-busy', 'false');
      }
    }
    load(1);
  }

  function openBackup() {
    const visitor = current();
    if (!visitor) return;
    const status = el('p', { class: 'hint', text: '恢复凭证只在生成时显示一次，请保存到安全的地方。' });
    const box = el('div', { class: 'recovery-box', hidden: true });
    const regen = el('button', {
      type: 'button',
      class: 'btn-solid',
      text: '生成新的恢复凭证',
      onclick: () => {
        confirmDialog(
          '生成新的恢复凭证？',
          '生成后，之前备份的恢复凭证会立即失效；已经进入这个身份的设备不受影响。',
          '生成新凭证',
          async () => {
            const data = await request('/api/visitor/recovery', { method: 'POST', headers: csrfHeader(), body: {} });
            showRecoveryInto(box, data.recovery, false);
            box.hidden = false;
            status.textContent = '新凭证已生成，旧凭证从现在起失效。';
          }
        );
      },
    });
    const dlg = dialog(
      '备份 / 恢复凭证',
      [
        el('p', { class: 'identity-text', text: `当前身份：${visitor.nickname}` }),
        el('p', { class: 'identity-text', text: '换设备或清除浏览器数据后，用恢复凭证找回昵称、头像、简介、收藏、留言和反馈。凭证等同于钥匙，不要发给别人。' }),
        status,
        box,
        el('p', { class: 'identity-note', text: '多设备可以各自用恢复凭证回来；旧设备不会自动退出。' }),
      ],
      [el('button', { type: 'button', class: 'btn-line', text: '关闭', onclick: () => dlg.close() }), regen]
    );
  }

  function recoveryText(value) {
    return String(value || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .replace(/(.{8})(?=.)/g, '$1-');
  }

  function showRecoveryInto(container, recovery, firstTime) {
    container.textContent = '';
    const text = recoveryText(recovery);
    const field = el('textarea', { class: 'recovery-input', rows: '2', readonly: true, 'aria-label': '恢复凭证' });
    field.value = text;
    const copy = el('button', {
      type: 'button',
      class: 'btn-line sm',
      text: '复制',
      onclick: async () => {
        field.select();
        try {
          await navigator.clipboard.writeText(field.value);
          toast('恢复凭证已复制');
        } catch (err) {
          const copied = document.execCommand('copy');
          toast(copied ? '恢复凭证已复制' : '复制未成功，请长按凭证复制，或下载恢复文件');
        }
      },
    });
    const download = el('button', {
      type: 'button',
      class: 'btn-line sm',
      text: '下载 .txt',
      onclick: () => {
        const blob = new Blob([`拾用 · 访客身份恢复凭证\n网站：${location.origin}\n昵称：${current()?.nickname || ''}\n\n${field.value}\n\n在网站右上角选择“恢复身份”，可导入本文件或粘贴凭证。\n凭证可访问此身份的资料、收藏、留言和反馈，请保存在密码管理器或私人备份中，不要分享。\n生成新凭证后此凭证立即失效；丢失凭证且没有已登录设备时无法找回身份。\n`], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = el('a', { href: url, download: 'shiyong-recovery.txt' });
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      },
    });
    container.append(
      el('p', { class: 'recovery-warn', text: firstTime ? '这是唯一一次显示，请立刻保存。关闭后无法再次查看。' : '请保存新凭证；旧凭证已失效。' }),
      field,
      el('div', { class: 'recovery-actions' }, [copy, download])
    );
  }

  function showRecovery(recovery, firstTime, onClosed) {
    const box = el('div', { class: 'recovery-box' });
    showRecoveryInto(box, recovery, firstTime);
    const dlg = dialog('保存你的恢复凭证', [
      el('p', { class: 'identity-text', text: '以后换设备、清除浏览器数据时，用它找回同一个身份及收藏、留言和反馈。建议下载一份私人备份；所有设备退出后，没有凭证就无法找回。' }),
      box,
    ], [el('button', { type: 'button', class: 'btn-solid', text: '我已保存', onclick: () => dlg.close() })]);
    // W5：欢迎层必须等恢复凭证界面关闭后再出现，绝不叠开。
    if (typeof onClosed === 'function') {
      dlg.addEventListener('close', () => onClosed(), { once: true });
    }
    return dlg;
  }

  /**
   * 新身份首次欢迎（W1/W5）。
   *
   * 只有服务器把这个身份标记为 `welcomePending` 时才加载独立的欢迎岛；
   * 游客、老账号、恢复身份之后 welcomePending 都是 false，因此不会播放。
   * 加载失败只记一条警告，不影响页面与其他交互（不出现死罩）。
   */
  let welcomeRequested = false;

  // 欢迎层关闭（或没打开）后解除 gate：同一页面里再建身份时仍能欢迎，
  // 是否真的再播一次仍由服务端 welcome_pending 决定（幂等）。
  function onWelcomeToggle(event) {
    if (!event.detail || !event.detail.open) welcomeRequested = false;
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('sy-welcome-toggle', onWelcomeToggle);
  }

  function maybeWelcome() {
    if (welcomeRequested) return;
    const viewer = current();
    if (!viewer || !viewer.welcomePending) return;
    if (!state.session || !state.session.csrf) return;
    welcomeRequested = true;
    import('/assets/welcome.js')
      .then((mod) => mod.start({ visitor: viewer, csrf: state.session.csrf }))
      .then((shown) => {
        if (!shown) welcomeRequested = false;
      })
      .catch((err) => {
        welcomeRequested = false;
        if (window.console) console.warn('[visitor] welcome island unavailable', err);
      });
  }

  // -------------------------------------------------------------------------
  // 对外接口
  // -------------------------------------------------------------------------

  SY.visitor = {
    state,
    current,
    refresh,
    isGuestMode,
    setGuestMode,
    openCreate,
    openRestore,
    openProfile,
    openMyComments,
    openBackup,
    logout: () => {
      confirmDialog('切换为游客？', '当前浏览器会退出这个身份，资料与已提交的留言都会保留。换回来需要恢复凭证。', '切换为游客', async () => {
        await request('/api/visitor/logout', { method: 'POST', headers: csrfHeader(), body: {} });
        try { sessionStorage.removeItem('sy:recent'); } catch {}
        setGuestMode(true);
        await refresh();
        toast('已切换为游客');
      });
    },
    avatarNode,
    onChange: (fn) => listeners.add(fn),
    requireIdentity(promptText) {
      if (current()) return true;
      const box = dialog(
        '先创建昵称身份',
        [
          el('p', { class: 'identity-text', text: promptText || '创建昵称身份后即可参与交流：不需要邮箱或手机号，右上角随时可以创建或恢复。' }),
        ],
        [
          el('button', { type: 'button', class: 'btn-line', text: '恢复身份', onclick: () => { box.close(); openRestore(); } }),
          el('button', { type: 'button', class: 'btn-solid', text: '创建身份', onclick: () => { box.close(); openCreate(); } }),
        ]
      );
      return false;
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => refresh());
  } else {
    refresh();
  }
})();
