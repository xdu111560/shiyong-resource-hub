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
    authMethods: { github: false, email: false, bound: [] },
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
    try {
      const m = await request('/api/visitor/auth/methods');
      state.authMethods = {
        github: Boolean(m && m.github),
        email: Boolean(m && m.email),
        bound: Array.isArray(m && m.bound) ? m.bound : [],
      };
    } catch {
      state.authMethods = { github: false, email: false, bound: [] };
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
      const boundSummary = state.authMethods.bound.length
        ? '已绑 ' + state.authMethods.bound.map((b) => (b.provider === 'github' ? 'GitHub ' + b.label : '邮箱 ' + b.label)).join(' · ')
        : '绑定 GitHub 或邮箱，换设备免记凭证';
      pop.append(menuItem('账号绑定（GitHub / 邮箱）', boundSummary, openBindings, 'user'));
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
      pop.append(menuItem('GitHub / 邮箱登录', '一键登录或注册，换设备自动同步', openAuth, 'user'));
      pop.append(menuItem('免注册创建匿名身份', '只填昵称，生成恢复凭证', openCreate, 'plus'));
      pop.append(menuItem('恢复凭证找回', '粘贴之前备份的恢复凭证', openRestore, 'key'));
      pop.append(menuItem('游客浏览', '仅浏览，登录后才能收藏、留言和使用 AI', async () => {
        setGuestMode(true);
        renderHeader();
        toast('以游客身份浏览');
      }, 'user'));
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

  function currentReturnPath() {
    const u = new URL(location.href);
    u.searchParams.delete('auth_ok');
    u.searchParams.delete('auth_error');
    return u.pathname + u.search + u.hash;
  }

  function githubStartHref(mode) {
    return `/api/visitor/auth/github/start?mode=${encodeURIComponent(mode)}&returnTo=${encodeURIComponent(currentReturnPath())}`;
  }

  function buildEmailOtpBlock({ purpose, onSuccess }) {
    const emailInput = el('input', {
      type: 'email',
      autocomplete: 'email',
      maxlength: 120,
      placeholder: '输入常用邮箱，例如 name@qq.com',
      'aria-label': '邮箱地址',
    });
    const codeInput = el('input', {
      type: 'text',
      inputmode: 'numeric',
      autocomplete: 'one-time-code',
      maxlength: 6,
      placeholder: '6 位数字验证码',
      'aria-label': '6 位数字验证码',
    });
    const nickInput = purpose === 'login'
      ? el('input', {
          type: 'text',
          maxlength: NICKNAME_MAX,
          placeholder: '首次注册选填昵称（2–20字，留空自动生成）',
          'aria-label': '选填昵称',
        })
      : null;

    const sendBtn = el('button', { type: 'button', class: 'btn-line auth-send-btn', text: '获取验证码' });
    const submitBtn = el('button', {
      type: 'submit',
      class: 'btn-solid auth-submit-btn',
      text: purpose === 'bind' ? '验证并绑定邮箱' : '验证并登录',
    });
    const statusMsg = el('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });
    const errMsg = el('p', { class: 'form-error', hidden: true });

    let timer = null;
    let leftSec = 0;
    function startCooldown(seconds) {
      clearInterval(timer);
      leftSec = Math.max(1, Number(seconds) || 60);
      sendBtn.disabled = true;
      sendBtn.textContent = `${leftSec}s 后重发`;
      timer = setInterval(() => {
        leftSec -= 1;
        if (leftSec <= 0) {
          clearInterval(timer);
          timer = null;
          sendBtn.disabled = !state.authMethods.email;
          sendBtn.textContent = '获取验证码';
        } else {
          sendBtn.textContent = `${leftSec}s 后重发`;
        }
      }, 1000);
    }

    if (!state.authMethods.email) {
      sendBtn.disabled = true;
      submitBtn.disabled = true;
      statusMsg.textContent = '邮箱验证码服务尚未在服务端配置发信通道，可先使用 GitHub 或恢复凭证。';
    }

    sendBtn.addEventListener('click', async () => {
      errMsg.hidden = true;
      const email = emailInput.value.trim();
      if (!email) {
        errMsg.hidden = false;
        errMsg.textContent = '请先输入邮箱地址';
        emailInput.focus();
        return;
      }
      sendBtn.disabled = true;
      sendBtn.textContent = '发送中…';
      try {
        const res = await request('/api/visitor/auth/email/send', {
          method: 'POST',
          headers: purpose === 'bind' ? csrfHeader() : {},
          body: { email, purpose },
        });
        statusMsg.textContent = `验证码已发送至 ${res.maskedEmail}，10 分钟内有效（如未收到请检查垃圾箱）`;
        startCooldown(res.cooldownSeconds || 60);
        codeInput.focus();
      } catch (err) {
        errMsg.hidden = false;
        errMsg.textContent = err.message || '发送失败，请稍后重试';
        if (err.status === 429 && err.retryAfter) {
          startCooldown(Number(err.retryAfter));
        } else {
          sendBtn.disabled = false;
          sendBtn.textContent = '获取验证码';
        }
      }
    });

    const form = el('form', { class: 'auth-email-form' }, [
      el('div', { class: 'field' }, [el('label', { text: '邮箱地址' }), emailInput]),
      el('div', { class: 'field' }, [
        el('label', { text: '验证码' }),
        el('div', { class: 'auth-code-row' }, [codeInput, sendBtn]),
      ]),
      nickInput ? el('div', { class: 'field' }, [el('label', { text: '昵称（新用户选填）' }), nickInput]) : null,
      statusMsg,
      errMsg,
      submitBtn,
    ]);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitBtn.disabled) return;
      errMsg.hidden = true;
      const email = emailInput.value.trim();
      const code = codeInput.value.trim();
      if (!email) {
        errMsg.hidden = false;
        errMsg.textContent = '请输入邮箱地址';
        return;
      }
      if (!/^\d{6}$/.test(code)) {
        errMsg.hidden = false;
        errMsg.textContent = '请输入 6 位数字验证码';
        codeInput.focus();
        return;
      }
      submitBtn.disabled = true;
      const oldText = submitBtn.textContent;
      submitBtn.textContent = '验证中…';
      try {
        const payload = { email, code, purpose };
        if (nickInput && nickInput.value.trim()) payload.nickname = nickInput.value.trim();
        const data = await request('/api/visitor/auth/email/verify', {
          method: 'POST',
          headers: purpose === 'bind' ? csrfHeader() : {},
          body: payload,
        });
        clearInterval(timer);
        if (typeof onSuccess === 'function') await onSuccess(data);
      } catch (err) {
        errMsg.hidden = false;
        errMsg.textContent = err.message || '验证失败，请检查验证码后重试';
        submitBtn.disabled = false;
        submitBtn.textContent = oldText;
      }
    });

    return { form, cleanup: () => clearInterval(timer) };
  }

  function openAuth() {
    let cleanupEmail = null;
    const ghSection = state.authMethods.github
      ? el('a', { class: 'auth-gh-btn', href: githubStartHref('login') }, [
          el('span', { class: 'auth-gh-mark', 'aria-hidden': 'true', text: 'GH' }),
          el('span', { text: '使用 GitHub 一键登录' }),
        ])
      : el('button', { type: 'button', class: 'auth-gh-btn is-disabled', disabled: true }, [
          el('span', { class: 'auth-gh-mark', 'aria-hidden': 'true', text: 'GH' }),
          el('span', { text: 'GitHub 登录（待服务端配置）' }),
        ]);

    const emailBlock = buildEmailOtpBlock({
      purpose: 'login',
      onSuccess: async (data) => {
        setGuestMode(false);
        dlg.close();
        await refresh();
        toast(data && data.isNew ? '邮箱验证成功，已创建拾用身份' : '邮箱登录成功');
        if (data && data.isNew) maybeWelcome();
      },
    });
    cleanupEmail = emailBlock.cleanup;

    const dlg = dialog(
      '登录 / 注册拾用',
      [
        el('p', { class: 'identity-text', text: '登录后可跨设备同步收藏、留言、反馈与拾用 AI 对话额度。' }),
        ghSection,
        el('div', { class: 'auth-divider' }, [el('span', { text: '或使用邮箱验证码' })]),
        emailBlock.form,
      ],
      [
        el('button', { type: 'button', class: 'btn-line sm', text: '免注册匿名身份', onclick: () => { dlg.close(); openCreate(); } }),
        el('button', { type: 'button', class: 'btn-line sm', text: '恢复凭证找回', onclick: () => { dlg.close(); openRestore(); } }),
        el('button', { type: 'button', class: 'btn-line sm', text: '取消', onclick: () => dlg.close() }),
      ],
      () => { if (cleanupEmail) cleanupEmail(); }
    );
  }

  function openBindings() {
    const visitor = current();
    if (!visitor) return;
    let cleanupEmail = null;
    const bound = state.authMethods.bound || [];
    const ghBound = bound.find((b) => b.provider === 'github');
    const emailBound = bound.find((b) => b.provider === 'email');

    const unbind = (provider, label) => {
      confirmDialog(
        `解除 ${label} 绑定？`,
        '解绑后将无法再通过该方式直接登录此身份；已保存的恢复凭证或其他已绑方式仍可使用。',
        '确认解绑',
        async () => {
          await request(`/api/visitor/auth/${provider}`, { method: 'DELETE', headers: csrfHeader(), body: {} });
          await refresh();
          toast(`已解除 ${label} 绑定`);
          dlg.close();
          openBindings();
        }
      );
    };

    const ghRow = el('div', { class: 'auth-bind-row' }, [
      el('div', { class: 'auth-bind-info' }, [
        el('strong', { text: 'GitHub 账号' }),
        el('span', { class: 'hint', text: ghBound ? `已绑定 ${ghBound.label}` : (state.authMethods.github ? '未绑定，绑定后可一键登录' : '服务端暂未配置 GitHub OAuth') }),
      ]),
      ghBound
        ? el('button', { type: 'button', class: 'btn-line sm', text: '解绑', onclick: () => unbind('github', 'GitHub') })
        : (state.authMethods.github
            ? el('a', { class: 'btn-solid sm', href: githubStartHref('bind'), text: '绑定 GitHub' })
            : el('button', { type: 'button', class: 'btn-line sm', disabled: true, text: '暂未配置' })),
    ]);

    const emailBody = el('div', { class: 'auth-bind-email-wrap' });
    const emailRow = el('div', { class: 'auth-bind-row' }, [
      el('div', { class: 'auth-bind-info' }, [
        el('strong', { text: '电子邮箱' }),
        el('span', { class: 'hint', text: emailBound ? `已绑定 ${emailBound.label}（库内仅存哈希，不公开显示）` : (state.authMethods.email ? '未绑定，绑定后可用验证码找回身份' : '服务端暂未配置发信通道') }),
      ]),
      emailBound
        ? el('button', { type: 'button', class: 'btn-line sm', text: '解绑', onclick: () => unbind('email', '邮箱') })
        : null,
    ]);

    if (!emailBound) {
      const block = buildEmailOtpBlock({
        purpose: 'bind',
        onSuccess: async () => {
          await refresh();
          toast('邮箱绑定成功');
          dlg.close();
          openBindings();
        },
      });
      cleanupEmail = block.cleanup;
      emailBody.append(block.form);
    }

    const dlg = dialog(
      '账号绑定管理',
      [
        el('p', { class: 'identity-text', text: `当前身份：${visitor.nickname}。绑定 GitHub 或邮箱后，换浏览器也能直接找回全部收藏与记录，无需记忆恢复凭证。` }),
        el('div', { class: 'auth-bind-card' }, [ghRow]),
        el('div', { class: 'auth-bind-card' }, [emailRow, emailBody]),
      ],
      [
        el('button', { type: 'button', class: 'btn-line', text: '备份恢复凭证', onclick: () => { dlg.close(); openBackup(); } }),
        el('button', { type: 'button', class: 'btn-solid', text: '完成', onclick: () => dlg.close() }),
      ],
      () => { if (cleanupEmail) cleanupEmail(); }
    );
  }

  function handleOAuthReturnNotice() {
    const params = new URLSearchParams(location.search);
    const ok = params.get('auth_ok');
    const err = params.get('auth_error');
    if (!ok && !err) return;
    const okMap = {
      github: '已通过 GitHub 登录',
      github_new: '已通过 GitHub 创建并登录拾用身份',
      github_bound: 'GitHub 账号绑定成功',
    };
    const errMap = {
      github_taken: '该 GitHub 账号已绑定其他身份，可直接用该账号登录',
      oauth_cancelled: '已取消 GitHub 授权',
      oauth_expired: '授权已超时，请重新点击 GitHub 登录',
      oauth_state: '授权校验失败，请重试',
      oauth_unavailable: 'GitHub 登录暂未配置',
      auth_required: '请先登录身份后再绑定',
      banned: '该身份已被封禁，无法登录',
      oauth_failed: 'GitHub 登录未完成，请稍后重试',
    };
    if (ok) toast(okMap[ok] || '登录成功');
    if (err) toast(errMap[err] || '认证失败，请重试', 'error');
    params.delete('auth_ok');
    params.delete('auth_error');
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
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
    openAuth,
    openBindings,
    openCreate,
    openRestore,
    openProfile,
    openMyComments,
    openBackup,
    logout: () => {
      confirmDialog('切换为游客？', '当前浏览器会退出这个身份，资料与已提交的留言都会保留。下次可通过已绑定的 GitHub、邮箱或恢复凭证回来。', '切换为游客', async () => {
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
        '登录后继续操作',
        [
          el('p', { class: 'identity-text', text: promptText || '可使用 GitHub 一键登录、邮箱验证码登录，或免注册创建匿名身份。' }),
        ],
        [
          el('button', { type: 'button', class: 'btn-line', text: '恢复凭证', onclick: () => { box.close(); openRestore(); } }),
          el('button', { type: 'button', class: 'btn-line', text: '匿名创建', onclick: () => { box.close(); openCreate(); } }),
          el('button', { type: 'button', class: 'btn-solid', text: 'GitHub / 邮箱登录', onclick: () => { box.close(); openAuth(); } }),
        ]
      );
      return false;
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      refresh().then(() => handleOAuthReturnNotice());
    });
  } else {
    refresh().then(() => handleOAuthReturnNotice());
  }
})();
