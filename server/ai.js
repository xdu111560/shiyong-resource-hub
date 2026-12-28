'use strict';
const crypto = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const express = require('express');
const { q, transaction, getSecret, setSecret } = require('./db');
const visitors = require('./visitors');
const budget = require('./ai-budget');
const search = require('./ai-search');
const { httpError } = require('./errors');
const config = require('./config');

const router = express.Router();
const admin = express.Router();
const week = 7 * 86400000;
const cache = new Map();
const clearedAt = new Map();
const presets = [
  '电脑和手机之间怎么传文件？',
  '有哪些画流程图的工具？',
  'Ollama 和 Chatbox 有什么区别？',
  '新电脑适合安装哪些工具？',
];
const secret = () => process.env.SHIYONG_ZHIPU_KEY?.trim();

const fallbackKey = () => process.env.SHIYONG_DEEPSEEK_KEY?.trim();

function cleanup() {
  const now = Date.now();
  q.run('DELETE FROM ai_turns WHERE at<?', now - week);
  q.run('DELETE FROM ai_usage WHERE at<?', now - 40 * 86400000);
  q.run("UPDATE ai_usage SET state='unknown',units=0 WHERE state='pending' AND at<?", now - 90000);
  for (const [k, v] of cache) {
    if (!v || v.expires <= now) cache.delete(k);
  }
  for (const [uid, ts] of clearedAt) {
    if (now - ts > 120000) clearedAt.delete(uid);
  }
}

function deviceTag(req, res) {
  let key = getSecret('ai-device');
  if (!key) {
    key = crypto.randomBytes(32).toString('hex');
    setSecret('ai-device', key);
  }
  const sign = (id) => crypto.createHmac('sha256', key).update(id).digest('hex');
  const found = /(?:^|;\s*)sy_ai=([a-f0-9]{32})\.([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '');
  if (found && sign(found[1]) === found[2]) return found[1];
  const id = crypto.randomBytes(16).toString('hex');
  res.cookie('sy_ai', id + '.' + sign(id), {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: 'lax',
    maxAge: 90 * 86400000,
    path: '/api/ai',
  });
  return id;
}

function noStore(req, res, next) {
  res.set('Cache-Control', 'private, no-store');
  res.vary('Cookie');
  next();
}

router.use(noStore, express.json({ limit: '10kb' }), (req, res, next) => {
  const current = visitors.getVisitorSession(req);
  if (!current) throw httpError(401, 'AUTH_REQUIRED', '请先创建或恢复身份');
  if (current.visitor.status !== 'active') throw httpError(403, 'AI_DISABLED', '当前身份暂不可用');
  if (!['GET', 'HEAD'].includes(req.method)) {
    visitors.requireSameOrigin(req);
    visitors.requireVisitorCsrf(req, current.session);
  }
  req.viewer = current.visitor;
  req.device = deviceTag(req, res);
  next();
});

function past(uid, thread, n = 40) {
  return q
    .all(
      'SELECT question,answer,ids FROM ai_turns WHERE uid=? AND thread=? AND at>=? ORDER BY id DESC LIMIT ?',
      uid,
      thread,
      Date.now() - week,
      n
    )
    .reverse()
    .map((turn) => search.echoesInstructions(turn.answer)
      ? { ...turn, answer: search.route(turn.question).answer || '这条旧回答包含内部说明，已隐藏。请重新提问。', ids: '[]' }
      : turn);
}

router.get('/me', (req, res) => {
  const threads = q.all(
    'SELECT thread,max(at) AS at FROM ai_turns WHERE uid=? AND at>=? GROUP BY thread ORDER BY at DESC LIMIT 30',
    req.viewer.id,
    Date.now() - week
  );
  for (const t of threads) {
    t.title = q.get(
      'SELECT substr(question,1,32) title FROM ai_turns WHERE uid=? AND thread=? AND at>=? ORDER BY id LIMIT 1',
      req.viewer.id,
      t.thread,
      Date.now() - week
    )?.title;
  }
  res.json({ quota: budget.quota(req.viewer), configured: !!secret(), threads, presets });
});

router.get('/threads/:thread', (req, res) =>
  res.json({
    turns: past(req.viewer.id, req.params.thread).map((x) => ({
      question: x.question,
      answer: x.answer,
      choices: search.choicesFor(x.answer),
      cards: search.cards(JSON.parse(x.ids)),
    })),
  })
);

router.delete('/threads/:thread', (req, res) => {
  q.run('DELETE FROM ai_turns WHERE uid=? AND thread=?', req.viewer.id, req.params.thread);
  res.json({ ok: true });
});

router.delete('/threads', (req, res) => {
  clearedAt.set(req.viewer.id, Date.now());
  q.run('DELETE FROM ai_turns WHERE uid=?', req.viewer.id);
  res.json({ ok: true });
});

// Split SSE frames across arbitrary network chunk boundaries. Never forward provider errors or reasoning.
async function complete(messages, job, signal, emit, usage, paid = false) {
  const request = {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: { authorization: 'Bearer ' + (paid ? fallbackKey() : secret()), 'content-type': 'application/json' },
    body: JSON.stringify({
      model: paid ? 'deepseek-flash' : 'glm-4.7-flash',
      ...(paid ? { stream_options: { include_usage: true } } : {}),
      thinking: { type: 'disabled' },
      messages,
      max_tokens: job.maxTokens,
      stream: true,
    }),
  };
  const url = paid ? 'https://api.deepseek.com/chat/completions' : 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, request);
    if (response.ok) return readStream(response, emit, usage);
    let unavailable = response.status >= 500 || response.status === 408;
    if (!paid && response.status === 429) {
      const rejection = await response.json().catch(() => null);
      unavailable = String(rejection?.error?.code) === '1305';
      const wait = Number(response.headers.get('retry-after') || 2);
      if (unavailable && !attempt && wait >= 0 && wait <= 8) {
        await delay(Math.max(2, wait) * 1000, undefined, { signal });
        continue;
      }
    }
    throw Object.assign(Error('provider ' + response.status), { unavailable });
  }
}

async function readStream(response, emit, usage) {
  let pending = '';
  let done = false;
  for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
    pending += part;
    if (pending.length > 131072) throw Error('frame limit');
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const raw = line.slice(5).trim();
      if (raw === '[DONE]') {
        done = true;
        break;
      }
      const frame = JSON.parse(raw);
      if (frame.error || ['sensitive', 'network_error', 'error'].includes(frame.choices?.[0]?.finish_reason)) {
        throw Error('provider interrupted');
      }
      if (frame.usage) Object.assign(usage, frame.usage);
      const piece = frame.choices?.[0]?.delta?.content;
      if (typeof piece === 'string') emit(piece);
    }
    if (done) break;
  }
  if (!done) throw Object.assign(Error('incomplete'), { unavailable: true });
}

function answerStream(data) {
  let ids = null;
  let buffer = '';
  let answer = '';
  const validIds = new Set((data.items || []).map((r) => r.id));

  const line = (text) => {
    let content = text;
    if (ids === null) {
      const trimmed = text.trim();
      if (!trimmed || /^```(?:json)?$/i.test(trimmed)) return;
      const match = trimmed.match(/^\[([\d,\s]*)\](.*)$/);
      if (match) {
        try {
          const parsed = JSON.parse('[' + match[1] + ']');
          ids = [...new Set(parsed)].filter((id) => validIds.has(id)).slice(0, 5);
        } catch {
          ids = [];
        }
        const rest = match[2].trim();
        if (!rest) return;
        content = rest;
      } else {
        ids = [];
      }
    }
    if (/^```$/.test(content.trim())) return;
    const cleaned = content.replace(/(?:https?:\/\/|www\.)[^\s]+/gi, '（请查看下方站内详情）').trimEnd();
    if (!cleaned && !answer) return;
    const delta = (answer ? '\n' : '') + cleaned;
    answer += delta;
    // Do not expose incomplete output before checking the entire reply.
  };

  return {
    add(piece) {
      buffer += piece;
      if (buffer.length + answer.length > 12000) throw Error('output limit');
      const parts = buffer.split('\n');
      buffer = parts.pop();
      parts.forEach(line);
    },
    finish() {
      line(buffer);
      if (!answer.trim()) throw Error('empty');
      if (search.echoesInstructions(answer)) throw Error('internal instructions');
      return { answer: answer.trim(), ids: ids || [] };
    },
  };
}

async function chat(req, res) {
  const { question, thread, device = '', resourceId = null } = req.body || {};
  if (
    typeof question !== 'string' ||
    !question.trim() ||
    question.length > 1000 ||
    typeof device !== 'string' ||
    device.length > 120 ||
    (resourceId !== null && !Number.isSafeInteger(resourceId)) ||
    (thread != null && (typeof thread !== 'string' || !/^[a-f0-9]{32}$/.test(thread)))
  ) {
    throw httpError(400, 'AI_INPUT', '请输入 1–1000 字的问题');
  }
  if (/sk-[a-z0-9_-]{16,}|\b[a-f0-9]{32}\.[a-z0-9_-]{12,}\b|恢复凭证[：:]\s*\S+|-----BEGIN .*PRIVATE KEY/i.test(question + device)) {
    throw httpError(400, 'AI_PRIVATE', '请移除密钥或恢复凭证后重试');
  }
  const user = req.viewer;
  const uid = user.id;
  const prior = thread ? past(uid, thread, 6) : [];
  if (thread && !prior.length) throw httpError(404, 'AI_THREAD', '会话已过期，请新建对话');

  const id = thread || crypto.randomBytes(16).toString('hex');
  let route = search.route(question);
  const context = prior.filter((turn) => !search.route(turn.question).answer);
  if (!route.answer && route.intent !== '教程' && route.intent !== '比较') {
    route = search.clarify(question, context, resourceId, device) || route;
  }
  const data = route.answer ? route : { ...search.retrieve(question, context, resourceId, device), intent: route.intent };
  if (data.changing && !data.items.length) {
    route = { answer: '符合刚才条件的工具已经推荐完了。要不要放宽平台或费用限制？' };
  }
  const messages = route.answer ? [] : search.messages(data, context, question, device);
  const key = !thread && !device && !resourceId && presets.includes(question) ? JSON.stringify(messages) : null;
  const hit = key && cache.get(question);
  const cached = Boolean(hit && hit.key === key && hit.expires > Date.now());
  const status = budget.quota(user);
  if (status.blocked || !status.enabled || (!route.answer && !secret())) {
    throw httpError(503, 'AI_DISABLED', '助手暂未开放，普通搜索可正常使用');
  }

  const ipTag = visitors.visitorIpTag(req);
  let job = budget.reserve(user, ipTag, req.device, data.topic);

  res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
  const send = (obj) => {
    if (!res.destroyed) res.write('data: ' + JSON.stringify(obj) + '\n\n');
  };
  const controller = new AbortController();
  const usage = {};
  const startedAt = Date.now();
  const timer = setTimeout(() => controller.abort(), 45000);
  res.on('close', () => controller.abort());
  try {
    if (!route.answer) send({ status: data.items.length ? '正在核对 ' + data.items.length + ' 条站内资料' : '正在整理回答…' });
    let result;
    if (route.answer) {
      result = { answer: route.answer, ids: [] };
    } else if (cached) {
      result = hit.result;
    } else {
      const out = answerStream(data);
      const primary = new AbortController();
      const timeout = setTimeout(() => primary.abort(), 16000);
      let started = false;
      try {
        await complete(messages, job, AbortSignal.any([controller.signal, primary.signal]), (piece) => {
          if (piece) {
            started = true;
            clearTimeout(timeout);
          }
          out.add(piece);
        }, usage);
      } catch (err) {
        const unavailable = err.unavailable || primary.signal.aborted || (err instanceof TypeError && err.cause?.code);
        if (!unavailable || started || controller.signal.aborted || res.destroyed || !fallbackKey()) throw err;
        const session = visitors.getVisitorSession(req);
        if (!session || session.visitor.id !== uid || session.visitor.status !== 'active' ||
            (clearedAt.get(uid) || 0) >= startedAt || (thread && !past(uid, thread, 1).length)) throw err;
        const paid = budget.reserveFallback(job, user, Buffer.byteLength(JSON.stringify(messages)));
        if (!paid) throw Object.assign(Error('fallback unavailable'), { noFallback: true });
        job = paid;
        send({ status: '服务繁忙，正在尝试备用服务…' });
        await complete(messages, job, controller.signal, out.add, usage, true);
      } finally {
        clearTimeout(timeout);
      }
      result = out.finish();
    }
    const current = visitors.getVisitorSession(req);
    if (!current || current.visitor.status !== 'active' || res.destroyed) throw Error('session ended');
    const cards = search.cards(result.ids);
    transaction(() => {
      if (thread && !past(uid, thread, 1).length) throw Error('deleted');
      if ((clearedAt.get(uid) || 0) >= startedAt) throw Error('cleared');
      budget.settle(job, true, usage);
      q.run(
        'INSERT INTO ai_turns(uid,thread,at,question,answer,ids) VALUES(?,?,?,?,?,?)',
        uid,
        id,
        Date.now(),
        question,
        result.answer,
        JSON.stringify(result.ids)
      );
      q.run(
        'DELETE FROM ai_turns WHERE uid=? AND id NOT IN (SELECT id FROM ai_turns WHERE uid=? ORDER BY id DESC LIMIT 150)',
        uid,
        uid
      );
    });
    if (key && !cached) cache.set(question, { key, result, expires: Date.now() + 3600000 });
    send({ done: true, thread: id, answer: result.answer, choices: route.choices, cards, cached, charged: Boolean(job.maxCost), quota: budget.quota(user) });
  } catch (err) {
    budget.settle(job, false, usage);
    send({ error: err.noFallback ? '暂时繁忙，备用额度不可用。未扣次数，请稍后重试。' : '生成中断，未扣个人额度。请稍后重试，或使用普通搜索。' });
  } finally {
    clearTimeout(timer);
    res.end();
  }
}

const tools = require('./ai-tools');
function tagTool(req, res, next) {
  req.ipTag = visitors.visitorIpTag(req);
  next();
}
router.post('/discover', tagTool, tools.run('web'));
router.post('/identify', tagTool, express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '950kb' }), tools.run('image'));
router.post('/analyze-screenshot', tagTool, express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '950kb' }), tools.run('analyze'));
router.post('/recommend-spec', (req, res) => res.json(tools.recommendBySpec(req.body || {})));
router.get('/setup-kit', (req, res) => res.json(tools.buildSetupKit(req.query || {})));

router.post('/chat', (req, res, next) => chat(req, res).catch(next));

admin.use(noStore);
admin.get('/', (req, res) => {
  const term = String(req.query.q || '').slice(0, 32);
  const users = q.all(
    'SELECT id,nickname,created_at FROM visitors WHERE instr(nickname,?)>0 ORDER BY id DESC LIMIT 40',
    term
  );
  res.json({
    configured: !!secret(),
    fallbackConfigured: !!fallbackKey(),
    settings: budget.settings(),
    totals: budget.totals(),
    topics: q.all('SELECT topic,count(*) n FROM ai_usage WHERE at>=? GROUP BY topic ORDER BY n DESC', Date.now() - week),
    users: users.map((u) => ({
      id: u.id,
      name: u.nickname,
      limits: budget.settings(u.id),
      quota: budget.quota(u),
    })),
  });
});

admin.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 0) throw httpError(400, 'AI_CONFIG', '编号无效');
  budget.set(id, req.body, req.admin.adminId);
  res.json({ ok: true });
});

module.exports = { router, admin, cleanup, answerStream };
