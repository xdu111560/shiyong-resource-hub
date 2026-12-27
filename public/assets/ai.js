(function () {
  'use strict';

  const DEFAULT_PRESETS = [
    '电脑和手机之间怎么传文件？',
    '有哪些画流程图的工具？',
    'Ollama 和 Chatbox 有什么区别？',
    '新电脑适合安装哪些工具？',
  ];
  const RESOURCE_PRESETS = [
    '适合什么人使用？',
    '怎么开始使用？',
    '有哪些收费或平台限制？',
    '有类似工具吗？',
  ];
  const PRICING_LABELS = {
    free: '免费',
    freemium: '部分免费',
    paid: '付费',
    unknown: '',
  };

  function mountAI(root, options = {}) {
    if (!root || !window.SY) return null;
    const { el, visitor, library } = window.SY;
    const q = (attr) => root.querySelector(`[data-ai-${attr}]`);

    const rail = q('rail');
    const railBackdrop = q('rail-backdrop');
    const railToggle = q('rail-toggle') || options.railToggle || null;
    const railClose = q('rail-close');
    const newBtn = q('new');
    const newMobileBtn = q('new-mobile');
    const clearBtn = q('clear');
    const historyBox = q('history');
    const quotaBox = q('quota');
    const introBox = q('intro');
    const presetsBox = q('presets');
    const messages = q('messages');
    const statusBox = q('status');
    const composeForm = q('compose');
    const text = q('text');
    const deviceToggle = q('device-toggle');
    const deviceInput = q('device');
    const lenBox = q('len');
    const stopBtn = q('stop');
    const sendBtn = q('send');

    const resourceId = Number(options.resourceId) || null;
    const isDrawer = Boolean(options.drawer);

    let active = null;
    let owner = '';
    let epoch = 0;
    let pending = false;
    let request = null;
    let cancelledByUser = false;
    let seq = 0;
    let composing = false;
    let threadsCache = [];

    const button = (label, onclick, cls) => {
      const attrs = { type: 'button', text: label, onclick };
      if (cls) attrs.class = cls;
      return el('button', attrs);
    };

    function setStatus(msg, isError = false) {
      statusBox.textContent = msg || '';
      statusBox.classList.toggle('is-error', Boolean(isError && msg));
    }

    function setRailOpen(open) {
      if (!rail) return;
      const next = Boolean(open);
      rail.classList.toggle('is-open', next);
      if (railBackdrop) railBackdrop.classList.toggle('is-open', next);
      if (railToggle) railToggle.setAttribute('aria-expanded', String(next));
    }

    function showQuota(info) {
      if (!quotaBox) return;
      if (!info) {
        quotaBox.textContent = '登录后可提问 · 每天有 5 次备用额度';
        return;
      }
      if (info.blocked) {
        quotaBox.textContent = '当前身份暂不可用 AI，普通搜索正常使用';
        return;
      }
      if (!info.enabled) {
        quotaBox.textContent = 'AI 助手当前已暂停 · 普通搜索正常使用';
        return;
      }
      quotaBox.textContent =
        '备用额度 · 今日剩余 ' + info.left + ' / ' + info.daily + ' 次 · 月剩余 ' + Math.max(0, info.monthly - info.month) + ' 次';
    }

    function count() {
      lenBox.textContent = text.value.length + ' / 1000';
    }

    function renderHistory() {
      if (!historyBox) return;
      historyBox.replaceChildren();
      if (!threadsCache.length) {
        historyBox.append(el('p', { class: 'ai-history-empty', text: owner ? '近 7 天暂无对话记录' : '登录后自动保留近 7 天对话' }));
        return;
      }
      for (const row of threadsCache) {
        const title = row.title || '未命名对话';
        const openBtn = button(title, () => {
          setRailOpen(false);
          loadThread(row.thread);
        });
        openBtn.title = title;
        const delBtn = button('×', () => remove(row.thread));
        delBtn.setAttribute('aria-label', '删除对话 ' + title);
        const wrap = el('div', { class: 'ai-history-row' + (row.thread === active ? ' is-active' : '') }, [openBtn, delBtn]);
        historyBox.append(wrap);
      }
    }

    function reset(opts = {}) {
      ++seq;
      active = null;
      messages.replaceChildren();
      introBox.hidden = false;
      setStatus('');
      if (!opts.keepDraft) {
        text.value = '';
        count();
      }
      if (opts.clearDevice && deviceInput) {
        deviceInput.value = '';
      }
      renderHistory();
    }

    function busy(value) {
      pending = value;
      sendBtn.disabled = value;
      if (newBtn) newBtn.disabled = value;
      if (newMobileBtn) newMobileBtn.disabled = value;
      if (clearBtn) clearBtn.disabled = value;
      text.readOnly = value;
      sendBtn.textContent = value ? '生成中…' : '发送 ↑';
      if (stopBtn) stopBtn.hidden = !value;
    }

    function bubble(who, value) {
      const entry = el('article', { class: 'ai-entry ' + who });
      const answer = el('p', { text: value });
      entry.append(el('strong', { text: who === 'user' ? '你' : '拾用 AI' }), answer);
      messages.append(entry);
      introBox.hidden = true;
      return { entry, answer };
    }

    function choices(entry, options) {
      if (!Array.isArray(options) || !options.length) return;
      const group = el('div', { class: 'ai-choices' });
      for (const label of options) {
        group.append(button(label, () => {
          if (pending || messages.lastElementChild !== entry) return;
          if (text.value.trim()) { text.focus(); return; }
          text.value = label;
          count();
          composeForm.requestSubmit();
        }));
      }
      entry.append(group);
    }

    function attach(entry, cards) {
      if (!Array.isArray(cards) || !cards.length) return;
      const validCards = cards.filter((item) => item && Number.isSafeInteger(Number(item.id)) && Number(item.id) > 0);
      if (!validCards.length) return;
      const grid = el('div', { class: 'ai-cards' });
      for (const item of validCards) {
        const id = Number(item.id);
        const head = el('div', { class: 'ai-tool-head' }, [
          el('strong', { text: item.name || '' }),
          el('span', { class: 'ai-tool-go', text: '查看详情 ↗' }),
        ]);
        const bodyParts = [head];
        if (item.summary) {
          bodyParts.push(el('span', { class: 'ai-tool-sum', text: item.summary }));
        }
        const priceLabel = PRICING_LABELS[item.pricing] || '';
        const typeLabel = item.type === 'website' ? '网站' : '软件';
        const badges = [el('span', { class: 'ai-tool-badge', text: typeLabel })];
        if (priceLabel) badges.push(el('span', { class: 'ai-tool-badge', text: priceLabel }));
        bodyParts.push(el('div', { class: 'ai-tool-meta' }, badges));

        const link = el('a', { class: 'ai-tool', href: '/resources/' + id }, [
          window.SY.iconImage(item, 'ai-icon', 38),
          el('div', { class: 'ai-tool-body' }, bodyParts),
        ]);
        grid.append(link);
      }
      entry.append(grid);

      const save = button(validCards.length > 1 ? '收藏以上工具' : '收藏工具', async () => {
        if (!visitor.requireIdentity('创建或恢复身份后即可收藏工具')) return;
        const token = epoch;
        save.disabled = true;
        save.textContent = '收藏中…';
        try {
          for (const card of validCards) {
            if (token !== epoch) return;
            await library.call('/resources/' + Number(card.id) + '/favorite', { method: 'POST' });
          }
          if (token === epoch) save.textContent = '已收藏 ✓';
        } catch {
          if (token === epoch) {
            save.disabled = false;
            save.textContent = '收藏未完成，点击重试';
          }
        }
      }, 'ai-save-btn');
      entry.append(save);
    }

    async function loadThread(id) {
      if (pending) return;
      reset();
      const ticket = seq;
      const ep = epoch;
      setStatus('正在加载对话…');
      try {
        const data = await library.call('/ai/threads/' + encodeURIComponent(id));
        if (ticket !== seq || ep !== epoch) return;
        if (!data.turns || !data.turns.length) {
          setStatus('该对话已过期或不存在', true);
          return;
        }
        active = id;
        setStatus('');
        for (const t of data.turns) {
          bubble('user', t.question);
          const reply = bubble('assistant', t.answer);
          attach(reply.entry, t.cards);
          choices(reply.entry, t.choices);
        }
        renderHistory();
        if (messages.lastElementChild) messages.lastElementChild.scrollIntoView({ block: 'nearest' });
      } catch (e) {
        if (ticket === seq && ep === epoch) setStatus(e.message || '加载失败，请稍后重试', true);
      }
    }

    async function remove(id) {
      if (pending) return;
      if (!confirm(id ? '删除这段对话？' : '清空本账号的全部 AI 对话？')) return;
      const ticket = epoch;
      try {
        await library.call('/ai/threads' + (id ? '/' + encodeURIComponent(id) : ''), { method: 'DELETE' });
        if (ticket !== epoch) return;
        if (!id || active === id) reset();
        refresh();
      } catch (e) {
        if (ticket === epoch) setStatus(e.message || '删除失败，请重试', true);
      }
    }

    async function refresh() {
      const current = visitor.current()?.publicId || '';
      if (owner !== current) {
        const hadSignedInOwner = Boolean(owner);
        owner = current;
        ++epoch;
        if (request) {
          cancelledByUser = true;
          request.abort();
          request = null;
        }
        busy(false);
        threadsCache = [];
        if (hadSignedInOwner) {
          // 退出登录或切换账号：彻底清空对话、草稿、偏好、历史与在途状态
          reset({ keepDraft: false, clearDevice: true });
        } else {
          // 首次会话加载或游客登录发问：保留用户刚带入/输入的草稿与偏好
          reset({ keepDraft: true, clearDevice: false });
        }
      }
      if (!current) {
        showQuota(null);
        renderHistory();
        return;
      }
      const ticket = epoch;
      try {
        const data = await library.call('/ai/me');
        if (ticket !== epoch) return;
        showQuota(data.quota);
        if (!data.configured || !data.quota.enabled) {
          setStatus('助手暂未开放，可先用普通搜索');
        }
        threadsCache = Array.isArray(data.threads) ? data.threads : [];
        renderHistory();
      } catch (e) {
        if (ticket === epoch) setStatus(e.message || '状态获取失败', true);
      }
    }

    async function ask(event) {
      event.preventDefault();
      const question = text.value.trim();
      if (pending || !question) return;
      if (!visitor.requireIdentity('创建或恢复身份后即可使用拾用 AI，仅使用备用额度成功回答时扣 1 次')) return;
      const csrf = visitor.state && visitor.state.session ? visitor.state.session.csrf : '';
      const ticket = epoch;
      ++seq;
      cancelledByUser = false;
      busy(true);
      setStatus('正在查找站内工具…');
      request = new AbortController();
      const mine = bubble('user', question);
      const reply = bubble('assistant', '');
      text.value = '';
      count();
      let finished = false;
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        if (request) request.abort();
      }, 55000);
      try {
        const res = await fetch('/api/ai/chat', {
          method: 'POST',
          credentials: 'same-origin',
          signal: request.signal,
          headers: {
            'Content-Type': 'application/json',
            'x-csrf-token': csrf,
          },
          body: JSON.stringify({
            question,
            thread: active,
            device: deviceInput ? deviceInput.value : '',
            resourceId,
          }),
        });
        if (!res.ok) {
          let errMsg = '请求失败，请稍后重试';
          try {
            const parsed = await res.json();
            if (parsed && parsed.error && parsed.error.message) errMsg = parsed.error.message;
          } catch {
            if (res.status === 401) errMsg = '身份状态已失效，请重新登录';
            else if (res.status === 429) errMsg = '请求过于频繁，请稍后再试';
          }
          throw new Error(errMsg);
        }
        if (!res.body) throw new Error('浏览器不支持流式响应，请稍后重试');
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let raw = '';
        while (true) {
          const { value, done } = await reader.read();
          if (ticket !== epoch) return;
          if (done) break;
          raw += value;
          const parts = raw.split('\n');
          raw = parts.pop();
          for (const line of parts) {
            if (!line.startsWith('data: ')) continue;
            let item;
            try {
              item = JSON.parse(line.slice(6));
            } catch {
              continue;
            }
            if (item.error) throw new Error(item.error);
            if (item.status) setStatus(item.status);
            if (item.delta) {
              reply.answer.textContent += item.delta;
              messages.scrollTop = messages.scrollHeight;
            }
            if (item.done) {
              active = item.thread;
              reply.answer.textContent = item.answer;
              attach(reply.entry, item.cards);
              choices(reply.entry, item.choices);
              showQuota(item.quota);
              finished = true;
              setStatus(item.charged ? '本次消耗 1 次' : '本次未扣次数');
            }
          }
        }
        if (!finished) throw new Error('连接中断，未扣个人额度，请重试');
        reply.entry.scrollIntoView({ block: 'nearest' });
      } catch (e) {
        if (ticket !== epoch) return;
        if (!finished) {
          mine.entry.remove();
          reply.entry.remove();
          text.value = question;
          count();
          introBox.hidden = Boolean(messages.childElementCount);
          if (cancelledByUser) {
            setStatus('已停止生成，未扣个人额度，可修改后重试');
          } else if (timedOut || e.name === 'AbortError') {
            setStatus('等待超时，未扣个人额度，请稍后重试', true);
          } else if (e instanceof TypeError) {
            setStatus('网络连接异常，请检查网络后重试', true);
          } else {
            setStatus(e.message || '生成失败，请稍后重试', true);
          }
        }
      } finally {
        clearTimeout(timeout);
        request = null;
        if (ticket === epoch) {
          busy(false);
          refresh();
        }
      }
    }

    if (newBtn) newBtn.addEventListener('click', () => { reset(); setRailOpen(false); text.focus(); });
    if (newMobileBtn) newMobileBtn.addEventListener('click', () => { reset(); setRailOpen(false); text.focus(); });
    if (clearBtn) clearBtn.addEventListener('click', () => remove(null));
    if (railToggle) {
      railToggle.addEventListener('click', () => setRailOpen(!rail.classList.contains('is-open')));
    }
    if (railClose) railClose.addEventListener('click', () => setRailOpen(false));
    if (railBackdrop) railBackdrop.addEventListener('click', () => setRailOpen(false));

    if (stopBtn) {
      stopBtn.addEventListener('click', () => {
        if (request) {
          cancelledByUser = true;
          request.abort();
        }
      });
    }

    if (deviceToggle && deviceInput) {
      deviceToggle.addEventListener('click', () => {
        deviceInput.hidden = !deviceInput.hidden;
        deviceToggle.setAttribute('aria-expanded', String(!deviceInput.hidden));
        if (!deviceInput.hidden) deviceInput.focus();
      });
    }

    composeForm.addEventListener('submit', ask);
    text.addEventListener('input', count);
    text.addEventListener('compositionstart', () => { composing = true; });
    text.addEventListener('compositionend', () => { composing = false; });
    text.addEventListener('blur', () => { composing = false; });
    text.addEventListener('keydown', (e) => {
      if (
        e.key === 'Enter' &&
        !e.shiftKey &&
        !composing &&
        !e.isComposing &&
        !window.matchMedia('(pointer: coarse)').matches
      ) {
        e.preventDefault();
        composeForm.requestSubmit();
      }
    });

    const prompts = resourceId ? RESOURCE_PRESETS : DEFAULT_PRESETS;
    if (presetsBox) {
      presetsBox.replaceChildren();
      for (const prompt of prompts) {
        presetsBox.append(
          button(prompt, () => {
            if (!pending) {
              text.value = prompt;
              count();
              text.focus();
            }
          })
        );
      }
    }

    if (resourceId) {
      window.SY.api('/api/resources/' + resourceId)
        .then(({ resource }) => {
          const heading = introBox.querySelector('h1, h2');
          if (heading) heading.textContent = '关于 ' + resource.name;
        })
        .catch(() => {
          setStatus('资源不可用，请从目录重新进入', true);
        });
    }

    // 读取首页带入草稿（必须在绑定 onChange 之前写入，且首次 refresh 不会清空）
    if (!isDrawer && !resourceId) {
      try {
        const draft = sessionStorage.getItem('sy:ai-draft');
        if (draft) {
          text.value = draft.slice(0, 1000);
          count();
        }
        sessionStorage.removeItem('sy:ai-draft');
      } catch {
        /* ignore storage errors */
      }
    }

    const unsubscribe = visitor.onChange(refresh);
    refresh();

    return {
      focusInput() { text.focus(); },
      closeRail() { setRailOpen(false); },
      isRailOpen() { return Boolean(rail && rail.classList.contains('is-open')); },
      refresh,
      destroy() {
        if (typeof unsubscribe === 'function') unsubscribe();
        if (request) {
          cancelledByUser = true;
          request.abort();
        }
      },
    };
  }

  window.SY = window.SY || {};
  window.SY.mountAI = mountAI;

  if (document.body && document.body.dataset.page === 'ai') {
    const main = document.getElementById('main');
    const resourceId = Number(new URLSearchParams(location.search).get('resource')) || null;
    const instance = mountAI(main, { resourceId, drawer: false });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && instance && instance.isRailOpen()) {
        instance.closeRail();
      }
    });
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) location.reload();
    });
  }
})();
