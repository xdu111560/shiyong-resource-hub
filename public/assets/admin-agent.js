/* 后台运营 Agent 前端面板（DeepSeek Function Calling + SSE + Plan->Confirm 二次确认） */
(function () {
  'use strict';

  const { el } = window.SY;
  const panel = document.getElementById('admin-agent-panel');
  const main = document.getElementById('admin-main');
  if (!panel || !main) return;
  if (panel.parentElement !== main) main.append(panel);

  const badgeEl = document.getElementById('agent-status-badge');
  const guardsEl = document.getElementById('agent-guards');
  const presetsEl = document.getElementById('agent-presets');
  const streamEl = document.getElementById('agent-stream');
  const proposalListEl = document.getElementById('agent-proposals');
  const formEl = document.getElementById('agent-form');
  const inputEl = document.getElementById('agent-input');
  const sendBtn = document.getElementById('agent-send');
  const stopBtn = document.getElementById('agent-stop');
  const clearBtn = document.getElementById('agent-clear');
  const refreshBtn = document.getElementById('agent-refresh-status');

  const KIND_LABELS = {
    create_resource: '新增收录',
    batch_update_resources: '批量修改 Diff',
    review_submission: '投稿审核',
    review_comment: '留言审核/回复',
  };

  let history = [];
  let proposalsById = new Map();
  let activeAbort = null;
  let loaded = false;

  function csrfToken() {
    const m = /(?:^|;\s*)csrf=([^;]+)/.exec(document.cookie || '');
    return m ? decodeURIComponent(m[1]) : '';
  }

  async function apiJson(path, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (opts.method && opts.method !== 'GET') {
      headers['x-csrf-token'] = csrfToken();
    }
    if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    const resp = await fetch('/api/admin/agent' + path, {
      method: opts.method || 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const msg = data?.error?.message || (resp.status === 401 ? '管理员登录已过期，请刷新重新登录' : `请求失败（HTTP ${resp.status}）`);
      throw new Error(msg);
    }
    return data;
  }

  function scrollStream() {
    if (streamEl) streamEl.scrollTop = streamEl.scrollHeight;
  }

  function renderEmptyStreamIfNeeded() {
    if (!streamEl) return;
    if (!streamEl.children.length) {
      streamEl.append(
        el('div', { class: 'agent-empty' }, [
          el('strong', { text: '拾用后台运营 Agent（DeepSeek 驱动）' }),
          el('br'),
          el('span', { text: '支持一句话收录官网与真实图标、全库健康与死链体检、投稿/留言智能初审、站内缺口洞察与批量整理。' }),
          el('br'),
          el('span', { text: '所有写库操作均先生成右侧「待确认卡片」，由你人工核对点击确认后才生效并写入审计日志。' }),
        ])
      );
    }
  }

  function renderProposals() {
    if (!proposalListEl) return;
    proposalListEl.textContent = '';
    const items = [...proposalsById.values()];
    if (!items.length) {
      proposalListEl.append(
        el('p', { class: 'agent-empty', text: '暂无待确认的写操作。Agent 生成的入库草稿、批量 Diff 或审核建议会出现在这里。' })
      );
      return;
    }
    for (const prop of items) {
      proposalListEl.append(buildProposalCard(prop));
    }
  }

  function buildProposalCard(prop) {
    const card = el('article', {
      class: 'prop-card' + (prop.status === 'confirmed' ? ' is-confirmed' : ''),
      dataset: { proposalId: prop.id },
    });
    card.append(
      el('div', { class: 'prop-head' }, [
        el('h4', { text: prop.title || '待确认操作' }),
        el('span', { class: 'prop-kind', text: KIND_LABELS[prop.kind] || prop.kind }),
      ]),
      el('p', { class: 'prop-summary', text: prop.summary || '' })
    );

    const p = prop.preview || {};
    const editControls = {};

    if (prop.kind === 'create_resource') {
      if (p.iconPreviewUrl) {
        card.append(
          el('div', { class: 'prop-icon-row' }, [
            el('img', { src: p.iconPreviewUrl, alt: '待绑定官方图标预览', width: '36', height: '36' }),
            el('div', {}, [
              el('strong', { text: '已抓取真实官方图标' }),
              el('div', { class: 'prop-summary', text: p.url || '' }),
            ]),
          ])
        );
      } else if (p.url) {
        card.append(el('p', { class: 'prop-summary', text: '官网：' + p.url }));
      }
      const nameIn = el('input', { type: 'text', value: p.name || '', maxlength: '80' });
      const sumIn = el('textarea', { rows: '2', maxlength: '200' });
      sumIn.value = p.summary || '';
      const statusSel = el('select', {}, [
        el('option', { value: 'draft', text: '保存为草稿（推荐先复核）' }),
        el('option', { value: 'published', text: '确认并立即发布公开' }),
      ]);
      statusSel.value = p.status === 'published' ? 'published' : 'draft';
      editControls.getEdits = () => ({
        name: nameIn.value.trim(),
        summary: sumIn.value.trim(),
        status: statusSel.value,
      });
      card.append(
        el('label', { class: 'prop-field' }, [el('span', { text: '名称' }), nameIn]),
        el('label', { class: 'prop-field' }, [el('span', { text: '一句话简介' }), sumIn]),
        el('label', { class: 'prop-field' }, [el('span', { text: '入库状态' }), statusSel])
      );
      if (Array.isArray(p.tags) && p.tags.length) {
        card.append(el('p', { class: 'prop-summary', text: '标签：' + p.tags.join(' / ') }));
      }
    } else if (prop.kind === 'batch_update_resources') {
      const diffBox = el('div', { class: 'prop-diff-list' });
      for (const d of (p.diffs || [])) {
        const row = el('div', { class: 'prop-diff-item' });
        row.append(el('strong', { text: `#${d.id} ${d.name}` }));
        if (d.iconPreviewUrl) {
          row.append(
            el('div', { class: 'prop-icon-row' }, [
              el('img', { src: d.iconPreviewUrl, alt: '待绑定图标', width: '32', height: '32' }),
              el('span', { text: '将绑定新抓取的官方图标' }),
            ])
          );
        }
        for (const ch of (d.changes || [])) {
          row.append(el('div', { class: 'prop-diff-line', text: `${ch.field}：${ch.before} → ${ch.after}` }));
        }
        diffBox.append(row);
      }
      card.append(diffBox);
    } else if (prop.kind === 'review_submission') {
      if (p.url) card.append(el('p', { class: 'prop-summary', text: '投稿链接：' + p.url }));
      if (p.riskNotes) card.append(el('p', { class: 'prop-risk', text: '初筛提示：' + p.riskNotes }));
      if (Array.isArray(p.duplicates) && p.duplicates.length) {
        card.append(el('p', { class: 'prop-risk', text: '疑似重复：' + p.duplicates.map((x) => `#${x.id} ${x.name}`).join('、') }));
      }
      const noteIn = el('textarea', { rows: '2', maxlength: '300' });
      noteIn.value = p.reviewNote || '';
      editControls.getEdits = () => ({ reviewNote: noteIn.value.trim() });
      card.append(el('label', { class: 'prop-field' }, [el('span', { text: p.decision === 'approve' ? '审核备注' : '拒绝理由' }), noteIn]));
    } else if (prop.kind === 'review_comment') {
      card.append(el('p', { class: 'prop-summary', text: `${p.nickname || '访客'}：${p.content || ''}` }));
      if (p.riskNotes) card.append(el('p', { class: 'prop-risk', text: '初筛提示：' + p.riskNotes }));
      const replyIn = el('textarea', { rows: '2', maxlength: '600', placeholder: '可选：公开管理员回复' });
      replyIn.value = p.reply || '';
      editControls.getEdits = () => ({ reply: replyIn.value.trim() });
      card.append(el('label', { class: 'prop-field' }, [el('span', { text: '管理员回复草稿（留空则不回复）' }), replyIn]));
    }

    const errEl = el('p', { class: 'prop-error', hidden: true });
    if (prop.status === 'confirmed') {
      const r = prop.result || {};
      const msg = r.resourceId
        ? `已确认执行并写入审计日志（资源 #${r.resourceId}）`
        : r.count
          ? `已确认批量更新 ${r.count} 条资源并写入审计日志`
          : '已确认执行并写入审计日志';
      const resultNode = el('p', { class: 'prop-result', text: msg });
      if (r.url) {
        resultNode.append(' · ', el('a', { href: r.url, target: '_blank', rel: 'noopener', text: '查看前台页面' }));
      }
      card.append(resultNode);
    } else {
      const confirmBtn = el('button', { type: 'button', class: 'btn-solid', text: '确认执行' });
      const cancelBtn = el('button', { type: 'button', class: 'btn-line', text: '取消丢弃' });
      confirmBtn.addEventListener('click', async () => {
        errEl.hidden = true;
        confirmBtn.disabled = true;
        cancelBtn.disabled = true;
        confirmBtn.textContent = '执行中…';
        try {
          const edits = editControls.getEdits ? editControls.getEdits() : undefined;
          const res = await apiJson(`/proposals/${encodeURIComponent(prop.id)}/confirm`, {
            method: 'POST',
            body: edits ? { edits } : {},
          });
          proposalsById.set(prop.id, res.proposal);
          renderProposals();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
          confirmBtn.disabled = false;
          cancelBtn.disabled = false;
          confirmBtn.textContent = '确认执行';
        }
      });
      cancelBtn.addEventListener('click', async () => {
        errEl.hidden = true;
        confirmBtn.disabled = true;
        cancelBtn.disabled = true;
        try {
          await apiJson(`/proposals/${encodeURIComponent(prop.id)}/cancel`, { method: 'POST' });
          proposalsById.delete(prop.id);
          renderProposals();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
          confirmBtn.disabled = false;
          cancelBtn.disabled = false;
        }
      });
      card.append(el('div', { class: 'prop-actions' }, [confirmBtn, cancelBtn]), errEl);
    }

    return card;
  }

  async function loadStatus() {
    if (badgeEl) {
      badgeEl.textContent = '检查 DeepSeek 状态…';
      badgeEl.className = 'agent-badge';
    }
    try {
      const data = await apiJson('/status');
      loaded = true;
      if (badgeEl) {
        badgeEl.textContent = data.configured
          ? `${data.provider} · ${data.model} 已就绪`
          : '未配置 SHIYONG_DEEPSEEK_KEY';
        badgeEl.className = 'agent-badge ' + (data.configured ? 'is-ok' : 'is-warn');
      }
      if (guardsEl) {
        guardsEl.textContent = '';
        for (const b of (data.boundaries || [])) {
          guardsEl.append(el('span', { class: 'agent-guard-pill', text: '✓ ' + b }));
        }
      }
      if (presetsEl) {
        presetsEl.textContent = '';
        for (const item of (data.quickPrompts || [])) {
          const btn = el('button', { type: 'button', class: 'agent-preset-btn', text: item.label });
          btn.addEventListener('click', () => {
            if (!inputEl) return;
            inputEl.value = item.prompt;
            inputEl.focus();
            if (!item.prompt.endsWith('https://')) {
              runPrompt(item.prompt);
            }
          });
          presetsEl.append(btn);
        }
      }
      for (const p of (data.pendingProposals || [])) {
        if (!proposalsById.has(p.id)) proposalsById.set(p.id, p);
      }
      renderProposals();
      renderEmptyStreamIfNeeded();
    } catch (err) {
      if (badgeEl) {
        badgeEl.textContent = err.message;
        badgeEl.className = 'agent-badge is-warn';
      }
    }
  }

  function setBusy(busy) {
    if (sendBtn) sendBtn.disabled = busy;
    if (stopBtn) stopBtn.hidden = !busy;
    if (inputEl) inputEl.disabled = busy;
    for (const btn of presetsEl ? presetsEl.querySelectorAll('button') : []) {
      btn.disabled = busy;
    }
  }

  async function runPrompt(rawText) {
    const prompt = String(rawText || '').trim();
    if (!prompt || activeAbort) return;

    const empty = streamEl.querySelector('.agent-empty');
    if (empty) empty.remove();

    streamEl.append(el('div', { class: 'agent-msg is-user' }, [el('p', { class: 'agent-msg-body', text: prompt })]));

    const stepsBox = el('div', { class: 'agent-steps' });
    const bodyEl = el('p', { class: 'agent-msg-body', text: '正在连接 DeepSeek 运营 Agent…' });
    const usageEl = el('div', { class: 'agent-usage', hidden: true });
    const assistantMsg = el('div', { class: 'agent-msg is-assistant' }, [stepsBox, bodyEl, usageEl]);
    streamEl.append(assistantMsg);
    scrollStream();

    if (inputEl) inputEl.value = '';
    const controller = new AbortController();
    activeAbort = controller;
    setBusy(true);

    let answerText = '';
    try {
      const resp = await fetch('/api/admin/agent/chat', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          'x-csrf-token': csrfToken(),
        },
        body: JSON.stringify({ message: prompt, history: history.slice(-10) }),
      });
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData?.error?.message || `请求失败（HTTP ${resp.status}）`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = 'message';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        for (const line of lines) {
          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            const raw = line.slice(5).trim();
            if (!raw) continue;
            let payload;
            try { payload = JSON.parse(raw); } catch { continue; }
            if (currentEvent === 'step') {
              if (payload.phase === 'tool_start') {
                stepsBox.append(el('div', { class: 'agent-step-item', text: '⏳ ' + payload.label }));
              } else if (payload.phase === 'tool_done') {
                const last = stepsBox.lastElementChild;
                if (last) {
                  last.textContent = (payload.ok ? '✓ ' : '⚠ ') + payload.label;
                  if (!payload.ok) last.classList.add('is-fail');
                }
              } else if (payload.phase === 'thinking' && !stepsBox.children.length) {
                bodyEl.textContent = payload.label;
              }
              scrollStream();
            } else if (currentEvent === 'proposal' && payload.proposal) {
              proposalsById.set(payload.proposal.id, payload.proposal);
              renderProposals();
            } else if (currentEvent === 'answer') {
              answerText = payload.content || '';
              bodyEl.textContent = answerText;
              if (payload.usage && (payload.usage.promptTokens || payload.usage.completionTokens)) {
                usageEl.textContent = `DeepSeek 用量：输入 ${payload.usage.promptTokens} / 输出 ${payload.usage.completionTokens} tokens`;
                usageEl.hidden = false;
              }
              if (!stepsBox.children.length) stepsBox.hidden = true;
              scrollStream();
            } else if (currentEvent === 'error') {
              throw new Error(payload.message || '执行出错');
            }
          }
        }
      }

      if (answerText) {
        history.push({ role: 'user', content: prompt }, { role: 'assistant', content: answerText });
        if (history.length > 16) history = history.slice(-16);
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        bodyEl.textContent = '已手动停止本次 Agent 任务。';
      } else {
        assistantMsg.classList.add('is-error');
        bodyEl.textContent = err.message || '请求失败';
      }
    } finally {
      activeAbort = null;
      setBusy(false);
      scrollStream();
    }
  }

  if (formEl) {
    formEl.addEventListener('submit', (e) => {
      e.preventDefault();
      if (inputEl) runPrompt(inputEl.value);
    });
  }
  if (inputEl) {
    inputEl.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        runPrompt(inputEl.value);
      }
    });
  }
  if (stopBtn) {
    stopBtn.addEventListener('click', () => {
      if (activeAbort) activeAbort.abort();
    });
  }
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      if (activeAbort) activeAbort.abort();
      history = [];
      streamEl.textContent = '';
      renderEmptyStreamIfNeeded();
    });
  }
  if (refreshBtn) {
    refreshBtn.addEventListener('click', loadStatus);
  }

  const tabBtn = document.querySelector('[data-tab="agent"]');
  if (tabBtn) {
    tabBtn.addEventListener('click', () => {
      if (!loaded) loadStatus();
    });
  }
})();
