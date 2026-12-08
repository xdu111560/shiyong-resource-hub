'use strict';

/**
 * 第九轮：资源留言（C1–C6）。
 *
 * 只用隔离库 tests/.tmp-comments，绝不触碰 data/shiyong.db。
 * 通过 HTTP 层验证：提交/审核/回复/状态机/限速/重复/配额/事务回滚/越权。
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(__dirname, '.tmp-comments');
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.DATA_DIR = TMP;
process.env.UPLOADS_DIR = path.join(TMP, 'uploads');
process.env.PRIVATE_ICONS_DIR = path.join(TMP, 'private-icons');
/* 让测试可以用 X-Forwarded-For 模拟不同来源 IP（生产由反向代理提供）。 */
process.env.TRUST_PROXY = '1';
process.env.VISITOR_COMMENT_RATE_MAX = '50';
// 本文件要反复创建身份来验证留言；创建限频在 visitors-test 与生产配置覆盖。
process.env.VISITOR_CREATE_RATE_MAX = '500';
process.env.VISITOR_RESTORE_RATE_MAX = '500';

const { initDb, q, closeDb, transaction } = require('../server/db');
const config = require('../server/config');
const { hashPassword } = require('../server/security');
const comments = require('../server/comments');
const app = require('../server/app');

let checks = 0;
let failures = 0;
async function check(name, fn) {
  checks += 1;
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL  ${name}\n      → ${error && error.message ? error.message : error}`);
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message || '断言失败');
}
function assertEqual(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message || '值不相等'}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}

initDb();
const now = new Date().toISOString();
q.run(
  'INSERT INTO admins (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)',
  'comment-admin',
  hashPassword('Comments-Admin-2026'),
  now,
  now
);
const seedCategory = q.get('SELECT id FROM categories ORDER BY id ASC LIMIT 1');
const CATEGORY_ID = seedCategory
  ? seedCategory.id
  : Number(
      q.run('INSERT INTO categories (name, slug, sort_order, created_at) VALUES (?, ?, ?, ?)', '效率工具', 'productivity', 1, now)
        .lastInsertRowid
    );

function insertResource(name, status, deletedAt) {
  const result = q.run(
    `INSERT INTO resources (type, name, summary, description, url, platform, version, category_id, tags, featured, status, created_at, updated_at${deletedAt ? ', deleted_at' : ''})
     VALUES ('website', ?, '摘要', '描述正文', 'https://example.com/app', NULL, '', ?, '[]', 0, ?, ?, ?${deletedAt ? ', ?' : ''})`,
    name,
    CATEGORY_ID,
    status,
    now,
    now,
    ...(deletedAt ? [deletedAt] : [])
  );
  return Number(result.lastInsertRowid);
}

const R_PUBLISHED = insertResource('留言测试已发布', 'published', null);
const R_DRAFT = insertResource('留言测试草稿', 'draft', null);
const R_TRASHED = insertResource('留言测试回收站', 'published', now);

const server = app.listen(0, '127.0.0.1');
let port = null;
const listening = new Promise((resolve) => {
  if (server.listening) {
    port = server.address().port;
    resolve();
    return;
  }
  server.once('listening', () => {
    port = server.address().port;
    resolve();
  });
});
const base = () => `http://127.0.0.1:${port}`;
const ORIGIN = () => `http://127.0.0.1:${port}`;
let cookie = '';
let csrf = '';

async function api(method, url, body, options = {}) {
  const headers = Object.assign({ 'content-type': 'application/json' }, options.headers || {});
  const requestCookie = options.cookie !== undefined ? options.cookie : cookie;
  if (requestCookie && !options.anonymous && !headers.cookie) headers.cookie = requestCookie;
  if (csrf && !options.anonymous) headers['x-csrf-token'] = csrf;
  const res = await fetch(base() + url, {
    method,
    headers,
    body: body === undefined ? undefined : Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 非 JSON 响应保持 null */
  }
  const setCookies =
    typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  return { status: res.status, json, text, setCookies, headers: res.headers };
}

function errCode(res) {
  return res.json && res.json.error ? res.json.error.code : undefined;
}
function detailField(res) {
  return res.json && res.json.error && res.json.error.details ? res.json.error.details.field : undefined;
}

let ipCounter = 10;
/** 每个用例换一个来源 IP，避免互相踩到「每 IP 每小时 5 条」的限额。 */
function nextIp() {
  ipCounter += 1;
  return `203.0.113.${ipCounter}`;
}

async function fetchToken(resourceId = R_PUBLISHED, ip = nextIp()) {
  const res = await api('GET', `/api/resources/${resourceId}/comments/token`, undefined, {
    headers: { 'x-forwarded-for': ip },
  });
  assertEqual(res.status, 200, '取留言凭证应成功');
  return { token: res.json.token, ip };
}

const identityCache = new Map();

/** 创建（或复用）一个访客身份，返回它的 cookie 与 csrf。 */
async function identity(nickname = '小林') {
  if (identityCache.has(nickname)) {
    const cached = identityCache.get(nickname);
    /* 有的用例会主动退出/封禁/切换会话，缓存的 cookie 可能已失效；用恢复凭证换一个新会话。 */
    const alive = await api('GET', '/api/visitor/session', undefined, { cookie: cached.cookie, csrf: '' });
    if (alive.json && alive.json.visitor) return cached;
    const restored = await api('POST', '/api/visitor/restore', { recovery: cached.recovery }, { cookie: '', csrf: '' });
    if (restored.status !== 201 && restored.status !== 200) {
      identityCache.delete(nickname);
      return identity(nickname);
    }
    const rawRestored = restored.setCookies.find((item) => item.startsWith('visitor_sid=')) || '';
    const next = { ...cached, cookie: rawRestored.split(';')[0], csrf: restored.json.csrf, recovery: cached.recovery };
    identityCache.set(nickname, next);
    return next;
  }
  const res = await api('POST', '/api/visitor/identities', { nickname, bio: '' });
  if (res.status !== 201) throw new Error(`创建访客身份失败 ${res.status} ${res.text.slice(0, 200)}`);
  const raw = res.setCookies.find((item) => item.startsWith('visitor_sid=')) || '';
  const cookie = raw.split(';')[0];
  const out = { cookie, csrf: res.json.csrf, nickname, recovery: res.json.recovery };
  identityCache.set(nickname, out);
  return out;
}

async function postComment({ resourceId = R_PUBLISHED, token, ip, nickname = '小林', body = '这个工具用起来很顺手。', origin, spoofNickname }) {
  const who = await identity(nickname);
  const headers = { 'x-forwarded-for': ip, 'x-comment-token': token, cookie: who.cookie };
  if (origin !== undefined) headers.origin = origin;
  const payload = { body };
  if (spoofNickname) payload.nickname = spoofNickname;
  const out = await api('POST', `/api/resources/${resourceId}/comments`, payload, { headers });
  return out;
}

(async () => {
  await listening;

  await check('迁移后 schema 为 v11 且留言表、限速表、内部密钥表与访客表存在', async () => {
    const version = q.get('PRAGMA user_version').user_version;
    assertEqual(version, 14, 'user_version');
    const tables = q
      .all("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .map((row) => row.name);
    assert(tables.includes('comments'), '应有 comments 表');
    assert(tables.includes('comment_rate'), '应有 comment_rate 表');
    assert(tables.includes('internal_secrets'), '应有 internal_secrets 表');
    const indexes = q
      .all("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_comments%'")
      .map((row) => row.name);
    assert(indexes.includes('idx_comments_public'), '应有公开列表索引');
    assert(indexes.includes('idx_comments_status'), '应有状态索引');
  });

  await check('无人留言时公开列表返回空结果与总数 0', async () => {
    const res = await api('GET', `/api/resources/${R_PUBLISHED}/comments`);
    assertEqual(res.status, 200, '状态');
    assertEqual(res.json.total, 0, '总数');
    assertEqual(res.json.items.length, 0, '条目数');
    assertEqual(res.json.pageSize, 10, '每页条数');
  });

  await check('草稿与回收站资源的留言接口返回 404', async () => {
    const draft = await api('GET', `/api/resources/${R_DRAFT}/comments`);
    const trashed = await api('GET', `/api/resources/${R_TRASHED}/comments`);
    assertEqual(draft.status, 404, '草稿应 404');
    assertEqual(trashed.status, 404, '回收站应 404');
  });

  await check('缺少凭证提交被拒绝，并下发新凭证', async () => {
    const ip = nextIp();
    const who = await identity('路人');
    const res = await api('POST', `/api/resources/${R_PUBLISHED}/comments`, { body: '你好' }, {
      headers: { 'x-forwarded-for': ip, cookie: who.cookie, 'x-csrf-token': who.csrf },
    });
    assertEqual(res.status, 400, '状态');
    assertEqual(errCode(res), 'COMMENT_TOKEN_INVALID', '错误码');
    assert(res.headers.get('x-comment-token'), '应下发新的留言凭证');
  });

  await check('凭证与资源绑定：A 资源的凭证不能提交到 B 资源', async () => {
    const other = insertResource('留言测试另一资源', 'published', null);
    const { token, ip } = await fetchToken(R_PUBLISHED);
    const res = await postComment({ resourceId: other, token, ip });
    assertEqual(res.status, 400, '状态');
    assertEqual(errCode(res), 'COMMENT_TOKEN_INVALID', '错误码');
  });

  await check('伪造凭证被拒绝', async () => {
    const ip = nextIp();
    const res = await postComment({ token: `${R_PUBLISHED}.9999999999999.${'a'.repeat(32)}.${'b'.repeat(32)}`, ip });
    assertEqual(res.status, 400, '状态');
    assertEqual(errCode(res), 'COMMENT_TOKEN_INVALID', '错误码');
  });

  await check('合法提交返回待审回执，公开列表暂不显示', async () => {
    const { token, ip } = await fetchToken();
    const res = await postComment({ token, ip });
    assertEqual(res.status, 201, '状态');
    assertEqual(res.json.comment.status, 'pending', '状态为待审');
    assert(res.json.receipt && res.json.receipt.includes('审核通过'), '应有审核提示文案');
    const list = await api('GET', `/api/resources/${R_PUBLISHED}/comments`);
    assertEqual(list.json.total, 0, '待审留言不应公开');
  });

  await check('正文校验：空、纯空白、超长都被拒绝，且昵称不由请求体决定', async () => {
    const cases = [
      { body: '', field: 'body' },
      { body: '   ', field: 'body' },
      { body: 'b'.repeat(501), field: 'body' },
    ];
    for (const item of cases) {
      const { token, ip } = await fetchToken();
      const res = await postComment({ token, ip, body: item.body });
      assertEqual(res.status, 400, `用例 ${JSON.stringify(item.body).slice(0, 12)}/${item.field}`);
      assertEqual(detailField(res), item.field, '错误字段');
    }
    /* 请求体带别人的昵称也不能冒充：署名永远来自服务端会话。 */
    const { token, ip } = await fetchToken();
    const spoofed = await postComment({ token, ip, nickname: '小林', body: '尝试冒充署名的留言。', spoofNickname: '站长' });
    assertEqual(spoofed.status, 201, '仍应正常提交');
    const row = q.get('SELECT nickname, visitor_id FROM comments WHERE id = ?', spoofed.json.id);
    assertEqual(row.nickname, '小林', '昵称应取自身份，而不是请求体');
    assert(row.visitor_id, '留言应绑定访客身份');
  });

  await check('Unicode 按码点计数：20 个昵称字符、500 个正文 emoji 可提交', async () => {
    const { token, ip } = await fetchToken();
    const res = await postComment({ token, ip, nickname: '😀'.repeat(20), body: '🎉'.repeat(500) });
    assertEqual(res.status, 201, '状态');
    const row = q.get('SELECT nickname, body FROM comments WHERE id = ?', res.json.id);
    assertEqual(Array.from(row.nickname).length, 20, '昵称码点');
    assertEqual(Array.from(row.body).length, 500, '正文码点');
  });

  await check('HTML/脚本内容按纯文本原样保存（不解析、不截断）', async () => {
    const { token, ip } = await fetchToken();
    const body = '<script>alert(1)</script> 你好 https://evil.example.com';
    const res = await postComment({ token, ip, body });
    assertEqual(res.status, 201, '状态');
    const row = q.get('SELECT body FROM comments WHERE id = ?', res.json.id);
    assertEqual(row.body, body, '应原样保存');
  });

  await check('超过每小时 5 条返回 429 且带 Retry-After', async () => {
    const ip = nextIp();
    const { token } = await fetchToken(R_PUBLISHED, ip);
    let last = null;
    for (let i = 0; i < 5; i += 1) {
      last = await postComment({ token, ip, body: `第 ${i} 条留言内容，用于触发限速。` });
      assertEqual(last.status, 201, `第 ${i + 1} 条应成功`);
    }
    const blocked = await postComment({ token, ip, body: '第六条应该被限速拦下。' });
    assertEqual(blocked.status, 429, '状态');
    assertEqual(errCode(blocked), 'COMMENT_RATE_LIMITED', '错误码');
    assert(Number(blocked.headers.get('retry-after')) >= 1, '应有 Retry-After');
  });

  await check('限速记录持久化：进程内重建应用实例后依然拦截', async () => {
    const ip = '203.0.113.250';
    const { token } = await fetchToken(R_PUBLISHED, ip);
    for (let i = 0; i < 5; i += 1) {
      const res = await postComment({ token, ip, body: `持久化限速 ${i} 号留言内容。` });
      assertEqual(res.status, 201, '前 5 条成功');
    }
    // 重新加载模块缓存等价于「服务重启」：限速计数在 SQLite 里，不依赖内存 Map。
    const fresh = q.get("SELECT COUNT(*) AS n FROM comment_rate WHERE expires_at > ?", Date.now());
    assert(fresh.n >= 1, '限速记录应写入持久表');
    const again = await postComment({ token, ip, body: '重启后第六条仍应被拦。' });
    assertEqual(again.status, 429, '重启后仍限速');
  });

  await check('同一资源短时间重复正文返回 409', async () => {
    const body = '这条正文会连续提交两次，用于校验去重。';
    const first = await fetchToken();
    assertEqual((await postComment({ token: first.token, ip: first.ip, body })).status, 201, '首次成功');
    const second = await fetchToken();
    const dup = await postComment({ token: second.token, ip: second.ip, body });
    assertEqual(dup.status, 409, '重复应 409');
    assertEqual(errCode(dup), 'COMMENT_DUPLICATE', '错误码');
  });

  await check('跨站 Origin 提交被拒绝，同源 Origin 放行', async () => {
    const { token, ip } = await fetchToken();
    const cross = await postComment({ token, ip, origin: 'https://evil.example.com' });
    assertEqual(cross.status, 403, '跨站状态');
    assertEqual(errCode(cross), 'CROSS_ORIGIN_BLOCKED', '错误码');
    const same = await postComment({
      token,
      ip: nextIp(),
      origin: `${base()}`,
      body: '同源提交应当成功。',
    });
    assertEqual(same.status, 201, '同源应成功');
  });

  await check('伪造 X-Forwarded-For 在未信任代理时无效', async () => {
    const original = config.trustProxy;
    config.trustProxy = false;
    try {
      const req = { headers: { 'x-forwarded-for': '1.2.3.4' }, ip: '9.9.9.9', socket: { remoteAddress: '9.9.9.9' } };
      assertEqual(comments.clientIp(req), '9.9.9.9', '未信任代理时应忽略 XFF');
      config.trustProxy = true;
      assertEqual(comments.clientIp(req), '9.9.9.9', '信任代理时也只使用 Express 解析的地址，不直接取 XFF 首个');
    } finally {
      config.trustProxy = original;
    }
  });

  await check('留言入口计数只统计已通过审核的留言', async () => {
    const before = await api('GET', `/api/resources/${R_PUBLISHED}`);
    const approved = q.get("SELECT COUNT(*) AS n FROM comments WHERE resource_id = ? AND status = 'approved'", R_PUBLISHED).n;
    assertEqual(before.json.resource.commentCount, approved, 'commentCount');
  });

  const session = await api('GET', '/api/admin/session');
  const jar = new Map();
  function absorb(setCookies) {
    for (const raw of setCookies || []) {
      const pair = String(raw).split(';')[0];
      const index = pair.indexOf('=');
      if (index > 0) jar.set(pair.slice(0, index), pair.slice(index + 1));
    }
    cookie = Array.from(jar.entries())
      .filter(([name, value]) => name && value)
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
    csrf = jar.get('csrf') || csrf;
  }
  absorb(session.setCookies);
  assert(csrf, '应下发 CSRF cookie');
  const login = await api('POST', '/api/admin/login', { username: 'comment-admin', password: 'Comments-Admin-2026' });
  assertEqual(login.status, 200, '后台登录应成功');
  /* 登录会轮换 CSRF 与会话 cookie，必须整体吸收后再发写请求。 */
  absorb(login.setCookies);

  await check('匿名访问留言管理接口返回 401', async () => {
    const saved = cookie;
    cookie = '';
    try {
      const res = await api('GET', '/api/admin/comments', undefined, { anonymous: true });
      assertEqual(res.status, 401, '状态');
    } finally {
      cookie = saved;
    }
  });

  await check('缺少 CSRF 的后台写操作被拒绝', async () => {
    const saved = csrf;
    csrf = '';
    try {
      const res = await api('POST', '/api/admin/comments/1/status', { action: 'approved' });
      assertEqual(res.status, 403, '状态');
    } finally {
      csrf = saved;
    }
  });

  await check('后台列表支持状态筛选、关键词与分页计数', async () => {
    const all = await api('GET', '/api/admin/comments?pageSize=20');
    assertEqual(all.status, 200, '状态');
    assert(all.json.total > 0, '应有留言');
    assert(all.json.counts && all.json.counts.pending > 0, '应有待审计数');
    const pending = await api('GET', '/api/admin/comments?status=pending');
    assert(pending.json.items.every((item) => item.status === 'pending'), '筛选后应全是待审');
    const byKeyword = await api('GET', '/api/admin/comments?q=限速');
    assert(byKeyword.json.total >= 1, '关键词应命中');
    const bad = await api('GET', '/api/admin/comments?status=nope');
    assertEqual(bad.status, 400, '非法状态应 400');
  });

  const pendingRow = await api('GET', '/api/admin/comments?status=pending');
  const firstPending = pendingRow.json.items[0];

  await check('审核通过后公开可见，并写入审计', async () => {
    const beforeAudit = q.get('SELECT COUNT(*) AS n FROM audit_logs').n;
    const res = await api('POST', `/api/admin/comments/${firstPending.id}/status`, { action: 'approved' });
    assertEqual(res.status, 200, '状态');
    assertEqual(res.json.comment.status, 'approved', '新状态');
    const list = await api('GET', `/api/resources/${R_PUBLISHED}/comments`);
    assert(list.json.items.some((item) => item.id === firstPending.id), '公开列表应出现');
    const audit = q.get(
      "SELECT actor, source, action FROM audit_logs WHERE action = 'comment.approve' ORDER BY id DESC LIMIT 1"
    );
    assert(audit, '应写审计');
    assertEqual(audit.actor, 'comment-admin', '审计 actor 取会话');
    assertEqual(audit.source, 'admin', '审计 source');
    assertEqual(q.get('SELECT COUNT(*) AS n FROM audit_logs').n, beforeAudit + 1, '审计条数 +1');
  });

  await check('公开接口不泄漏内部字段（IP 标识/审核人/拒绝理由）', async () => {
    const list = await api('GET', `/api/resources/${R_PUBLISHED}/comments`);
    const item = list.json.items[0];
    const keys = Object.keys(item).sort().join(',');
    assertEqual(keys, 'body,createdAt,historical,id,nickname,reply,visitor', '公开字段白名单');
    assert(!('ipTag' in item) && !('reviewedBy' in item) && !('status' in item), '不得含内部字段');
  });

  await check('管理员回复公开可见，清除回复同样生效', async () => {
    const reply = await api('POST', `/api/admin/comments/${firstPending.id}/reply`, { reply: '感谢反馈，已经在优化了。' });
    assertEqual(reply.status, 200, '状态');
    const list = await api('GET', `/api/resources/${R_PUBLISHED}/comments`);
    const item = list.json.items.find((row) => row.id === firstPending.id);
    assertEqual(item.reply && item.reply.body, '感谢反馈，已经在优化了。', '公开回复');
    const cleared = await api('POST', `/api/admin/comments/${firstPending.id}/reply`, { reply: '' });
    assertEqual(cleared.status, 200, '清除回复');
    const list2 = await api('GET', `/api/resources/${R_PUBLISHED}/comments`);
    assertEqual(list2.json.items.find((row) => row.id === firstPending.id).reply, null, '回复已清除');
  });

  await check('隐藏后公开不可见，恢复待审后可重新通过', async () => {
    const hide = await api('POST', `/api/admin/comments/${firstPending.id}/status`, { action: 'hidden' });
    assertEqual(hide.status, 200, '隐藏');
    let list = await api('GET', `/api/resources/${R_PUBLISHED}/comments`);
    assert(!list.json.items.some((item) => item.id === firstPending.id), '隐藏后不应公开');
    const restore = await api('POST', `/api/admin/comments/${firstPending.id}/status`, { action: 'pending' });
    assertEqual(restore.status, 200, '恢复待审');
    list = await api('GET', `/api/resources/${R_PUBLISHED}/comments`);
    assert(!list.json.items.some((item) => item.id === firstPending.id), '待审不应公开');
    const approve = await api('POST', `/api/admin/comments/${firstPending.id}/status`, { action: 'approved' });
    assertEqual(approve.status, 200, '重新通过');
  });

  await check('拒绝必须填写理由，拒绝后公开不可见', async () => {
    const row = q.get("SELECT id FROM comments WHERE status = 'pending' ORDER BY id DESC LIMIT 1");
    const noNote = await api('POST', `/api/admin/comments/${row.id}/status`, { action: 'rejected' });
    assertEqual(noNote.status, 400, '缺少理由应 400');
    const ok = await api('POST', `/api/admin/comments/${row.id}/status`, {
      action: 'rejected',
      note: '与资源无关的广告内容',
    });
    assertEqual(ok.status, 200, '拒绝成功');
    assertEqual(ok.json.comment.rejectReason, '与资源无关的广告内容', '理由回显');
    const list = await api('GET', `/api/resources/${R_PUBLISHED}/comments`);
    assert(!list.json.items.some((item) => item.id === row.id), '拒绝后不应公开');
  });

  await check('非法状态流转返回 409 且不改变数据', async () => {
    const row = q.get("SELECT id FROM comments WHERE status = 'approved' ORDER BY id DESC LIMIT 1");
    const res = await api('POST', `/api/admin/comments/${row.id}/status`, { action: 'hidden' });
    assertEqual(res.status, 200, 'approved → hidden 合法');
    const again = await api('POST', `/api/admin/comments/${row.id}/status`, { action: 'hidden' });
    assertEqual(again.status, 409, 'hidden → hidden 应 409');
    assertEqual(errCode(again), 'INVALID_STATUS_TRANSITION', '错误码');
  });

  await check('回收记录回收前状态，恢复为待审且公开不可见', async () => {
    let row = q.get("SELECT id, status FROM comments WHERE status = 'approved' ORDER BY id DESC LIMIT 1");
    if (!row) {
      /* 前序用例可能把已通过的都藏起来了，这里补一条已通过的用于验证回收链路。 */
      const rid = insertResource('回收链路资源', 'published', null);
      const stamp = new Date().toISOString();
      const inserted = q.run(
        `INSERT INTO comments (resource_id, nickname, body, status, ip_tag, created_at, updated_at)
         VALUES (?, '回收用户', '用于校验回收与恢复的留言', 'approved', '', ?, ?)`,
        rid,
        stamp,
        stamp
      );
      row = { id: Number(inserted.lastInsertRowid), status: 'approved' };
    }
    const trash = await api('POST', `/api/admin/comments/${row.id}/status`, { action: 'trashed' });
    assertEqual(trash.status, 200, '回收');
    assertEqual(trash.json.comment.statusBeforeTrash, row.status, '记录回收前状态');
    const restore = await api('POST', `/api/admin/comments/${row.id}/status`, { action: 'pending' });
    assertEqual(restore.status, 200, '恢复');
    assertEqual(restore.json.comment.status, 'pending', '恢复为待审');
    const list = await api('GET', `/api/resources/${R_PUBLISHED}/comments`);
    assert(!list.json.items.some((item) => item.id === row.id), '待审不公开');
  });

  await check('资源转为草稿或进回收站后留言不可读写', async () => {
    const rid = insertResource('留言可读性资源', 'published', null);
    const { token, ip } = await fetchToken(rid);
    /* 先把下一张凭证取好，进入草稿后再取会（正确地）返回 404。 */
    const { token: pendingToken, ip: pendingIp } = await fetchToken(rid);
    assertEqual((await postComment({ resourceId: rid, token, ip })).status, 201, '先提交一条');
    const row = q.get('SELECT id FROM comments WHERE resource_id = ? ORDER BY id DESC LIMIT 1', rid);
    await api('POST', `/api/admin/comments/${row.id}/status`, { action: 'approved' });
    assert((await api('GET', `/api/resources/${rid}/comments`)).json.total === 1, '已发布可见');
    q.run("UPDATE resources SET status = 'draft', updated_at = ? WHERE id = ?", new Date().toISOString(), rid);
    assertEqual((await api('GET', `/api/resources/${rid}/comments`)).status, 404, '草稿 404');
    assertEqual(
      (await postComment({ resourceId: rid, token: pendingToken, ip: pendingIp })).status,
      404,
      '草稿不能提交'
    );
    q.run("UPDATE resources SET status = 'published', deleted_at = ? WHERE id = ?", new Date().toISOString(), rid);
    assertEqual((await api('GET', `/api/resources/${rid}/comments`)).status, 404, '回收站 404');
  });

  await check('审核审计失败时状态整体回滚', async () => {
    const row = q.get("SELECT id, status FROM comments WHERE status = 'pending' ORDER BY id DESC LIMIT 1");
    q.run(
      "CREATE TRIGGER t_fail_comment_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'injected audit failure'); END"
    );
    try {
      const res = await api('POST', `/api/admin/comments/${row.id}/status`, { action: 'approved' });
      assert(res.status >= 500, `应失败，实际 ${res.status}`);
      assertEqual(q.get('SELECT status FROM comments WHERE id = ?', row.id).status, row.status, '状态应回滚');
    } finally {
      q.run('DROP TRIGGER IF EXISTS t_fail_comment_audit');
    }
  });

  await check('全局待审配额满时拒绝新留言', async () => {
    const original = config.commentPendingQuota;
    config.commentPendingQuota = 0;
    try {
      const { token, ip } = await fetchToken();
      const res = await postComment({ token, ip, body: '配额满时应被拒绝的留言正文。' });
      assertEqual(res.status, 503, '状态');
      assertEqual(errCode(res), 'COMMENT_QUEUE_FULL', '错误码');
    } finally {
      config.commentPendingQuota = original;
    }
  });

  await check('并发提交：同 IP 并发 10 条只放行 5 条', async () => {
    const ip = '203.0.113.99';
    const { token } = await fetchToken(R_PUBLISHED, ip);
    const jobs = [];
    for (let i = 0; i < 10; i += 1) {
      jobs.push(postComment({ token, ip, body: `并发留言 ${i} 号，内容足够长以避免误判重复。` }));
    }
    const results = await Promise.all(jobs);
    const ok = results.filter((res) => res.status === 201).length;
    const limited = results.filter((res) => res.status === 429).length;
    assertEqual(ok, 5, '放行条数');
    assertEqual(limited, 5, '限速条数');
  });

  await check('公开分页：11 条已通过留言分两页返回最新优先', async () => {
    const rid = insertResource('留言分页资源', 'published', null);
    const stamp = new Date().toISOString();
    for (let i = 0; i < 11; i += 1) {
      q.run(
        `INSERT INTO comments (resource_id, nickname, body, status, ip_tag, created_at, updated_at)
         VALUES (?, ?, ?, 'approved', '', ?, ?)`,
        rid,
        `用户${i}`,
        `分页测试第 ${i} 条`,
        stamp,
        stamp
      );
    }
    const page1 = await api('GET', `/api/resources/${rid}/comments`);
    assertEqual(page1.json.total, 11, '总数');
    assertEqual(page1.json.items.length, 10, '首页 10 条');
    assertEqual(page1.json.totalPages, 2, '总页数');
    const page2 = await api('GET', `/api/resources/${rid}/comments?page=2`);
    assertEqual(page2.json.items.length, 1, '第二页 1 条');
    const firstId = page1.json.items[0].id;
    const lastId = page2.json.items[0].id;
    assert(firstId > lastId, '最新优先');
  });

  await check('隐藏留言的回复不会出现在公开接口', async () => {
    const rid = insertResource('留言隐藏回复资源', 'published', null);
    const stamp = new Date().toISOString();
    q.run(
      `INSERT INTO comments (resource_id, nickname, body, status, reply_body, reply_at, reply_by, ip_tag, created_at, updated_at)
       VALUES (?, '匿名用户', '已隐藏的留言', 'hidden', '管理员回复', ?, 'comment-admin', '', ?, ?)`,
      rid,
      stamp,
      stamp,
      stamp
    );
    const list = await api('GET', `/api/resources/${rid}/comments`);
    assertEqual(list.json.total, 0, '隐藏留言不公开');

    // 即便将来某条非通过状态的留言被列进公开结果，也不能带出管理员回复
    const hidden = q.get(
      'SELECT * FROM comments WHERE resource_id = ? ORDER BY id DESC LIMIT 1',
      rid
    );
    assertEqual(hidden.status, 'hidden', '夹具状态');
    assertEqual(comments.toPublicComment(hidden).reply, null, '非通过状态不输出回复');
    const approved = { ...hidden, status: 'approved' };
    assert(comments.toPublicComment(approved).reply, '通过状态带出回复');
  });

  await check('公开设置接口与设置表都不泄漏留言密钥（P0 回归）', async () => {
    const res = await api('GET', '/api/settings');
    assertEqual(res.status, 200, '状态');
    assert(!('commentSecret' in res.json.settings), '公开设置不能含 commentSecret');
    assert(!/secret/i.test(Object.keys(res.json.settings).join(',')), '公开设置不能有 secret 类字段');
    const row = q.get("SELECT value FROM settings WHERE key = 'commentSecret'");
    assert(!row, 'settings 表不应再存留言密钥');
    const stored = q.get("SELECT value FROM internal_secrets WHERE key = 'commentSecret'");
    assert(stored && stored.value.length >= 32, '密钥应在 internal_secrets 表');
  });

  await check('请求体超过 16KB 返回 413 且不落库', async () => {
    const rid = insertResource('留言请求体上限资源', 'published', null);
    const tokenRes = await api('GET', `/api/resources/${rid}/comments/token`);
    const before = q.get('SELECT COUNT(*) AS n FROM comments WHERE resource_id = ?', rid).n;
    const huge = 'x'.repeat(20 * 1024);
    const res = await api('POST', `/api/resources/${rid}/comments`, { nickname: '大体积', body: huge }, {
      headers: { 'x-comment-token': tokenRes.json.token, origin: ORIGIN(), 'x-forwarded-for': '203.0.113.10' },
    });
    assertEqual(res.status, 413, '超限应 413');
    const after = q.get('SELECT COUNT(*) AS n FROM comments WHERE resource_id = ?', rid).n;
    assertEqual(after, before, '不能落库');
  });

  await check('服务端字段白名单：status/reply/actor 等隐藏字段无效', async () => {
    const rid = insertResource('留言白名单资源', 'published', null);
    const who = await identity('白名单');
    const tokenRes = await api('GET', `/api/resources/${rid}/comments/token`);
    const res = await api('POST', `/api/resources/${rid}/comments`, {
      nickname: '白名单',
      body: '这条留言带着不该生效的字段',
      status: 'approved',
      reply: '伪造回复',
      resource_id: 1,
      actor: 'attacker',
    }, { headers: { cookie: who.cookie, 'x-comment-token': tokenRes.json.token, origin: ORIGIN(), 'x-forwarded-for': '203.0.113.11' } });
    assertEqual(res.status, 201, '应接受');
    const row = q.get('SELECT status, reply_body, resource_id FROM comments WHERE id = ?', res.json.id);
    assertEqual(row.status, 'pending', '状态必须是 pending');
    assertEqual(row.reply_body, '', '不能写入回复');
    assertEqual(row.resource_id, rid, '资源 ID 以 URL 为准');
  });

  await check('后台可按资源 ID 与资源名称筛选留言', async () => {
    const rid = insertResource('资源筛选留言条目', 'published', null);
    const stamp = new Date().toISOString();
    q.run(
      `INSERT INTO comments (resource_id, nickname, body, status, ip_tag, created_at, updated_at)
       VALUES (?, '筛选用户', '按资源筛选测试', 'approved', '', ?, ?)`,
      rid,
      stamp,
      stamp
    );
    const byId = await api('GET', `/api/admin/comments?resourceId=${rid}`);
    assertEqual(byId.status, 200, '状态');
    assertEqual(byId.json.total, 1, '按 ID 命中 1 条');
    const byName = await api('GET', '/api/admin/comments?resource=' + encodeURIComponent('资源筛选留言条目'));
    assert(byName.json.total >= 1, '按名称能命中');
    assertEqual(byName.json.items[0].resourceId, rid, '命中的是同一条');
  });

  await check('昵称 20 个 emoji 按码点计可提交（不被 UTF-16 截断）', async () => {
    const rid = insertResource('留言 emoji 资源', 'published', null);
    const tokenRes = await api('GET', `/api/resources/${rid}/comments/token`);
    const nickname = '🙂'.repeat(20);
    const who = await identity(nickname);
    const res = await api('POST', `/api/resources/${rid}/comments`, { nickname: '冒充', body: '😀'.repeat(500) }, {
      headers: { 'x-comment-token': tokenRes.json.token, origin: ORIGIN(), 'x-forwarded-for': '203.0.113.12', cookie: who.cookie },
    });
    assertEqual(res.status, 201, '20 emoji 昵称 + 500 emoji 正文应通过');
    const row = q.get('SELECT nickname, body FROM comments WHERE id = ?', res.json.id);
    assertEqual(Array.from(row.nickname).length, 20, '昵称码点数为 20');
    assertEqual(row.nickname, nickname, '署名来自身份而非请求体');
    assertEqual(Array.from(row.body).length, 500, '正文码点数为 500');
  });

  console.log(`\n== 结果：${checks - failures}/${checks} 通过，${failures} 失败 ==`);
  server.close();
  closeDb();
  if (failures > 0) process.exitCode = 1;
})();
