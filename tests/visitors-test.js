'use strict';

/**
 * 第十一轮：免注册访客身份（V1–V7 服务端）。
 *
 * 只用隔离库 tests/.tmp-visitors，绝不触碰 data/shiyong.db。
 * 通过 HTTP 层验证：身份创建/唯一昵称/恢复凭证/会话与 CSRF/封禁/头像/
 * 留言权限（游客拒绝、身份署名）/后台访客管理/审计与隐私。
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(__dirname, '.tmp-visitors');
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.DATA_DIR = TMP;
process.env.UPLOADS_DIR = path.join(TMP, 'uploads');
process.env.PRIVATE_ICONS_DIR = path.join(TMP, 'private-icons');
process.env.VISITOR_AVATAR_DIR = path.join(TMP, 'visitor-avatars');
process.env.TRUST_PROXY = '1';
// 创建/恢复的每 IP 限频由 comments-test 与生产配置覆盖；本文件要大量创建身份，
// 放宽后仍验证每身份留言限频（VISITOR_COMMENT_RATE_MAX 保持默认 3）。
process.env.VISITOR_CREATE_RATE_MAX = '500';
process.env.VISITOR_RESTORE_RATE_MAX = '500';

const { initDb, q, closeDb } = require('../server/db');
const config = require('../server/config');
const { hashPassword } = require('../server/security');
const app = require('../server/app');
const sharp = require('sharp');
const visitors = require('../server/visitors');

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
  'visitor-admin',
  hashPassword('Visitor-Admin-2026'),
  now,
  now
);
const seedCategory = q.get('SELECT id FROM categories ORDER BY id ASC LIMIT 1');
const CATEGORY_ID = seedCategory ? seedCategory.id : 1;

function insertResource(name) {
  const result = q.run(
    `INSERT INTO resources (type, name, summary, description, url, platform, version, category_id, tags, featured, status, created_at, updated_at)
     VALUES ('website', ?, '摘要', '描述正文', 'https://example.com/app', NULL, '', ?, '[]', 0, 'published', ?, ?)`,
    name,
    CATEGORY_ID,
    now,
    now
  );
  return Number(result.lastInsertRowid);
}
const RESOURCE_ID = insertResource('访客身份测试资源');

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

let adminCookie = '';
let adminCsrf = '';

async function api(method, url, body, options = {}) {
  const headers = Object.assign({ 'content-type': 'application/json' }, options.headers || {});
  const cookies = options.cookie !== undefined ? options.cookie : adminCookie;
  const csrf = options.csrf !== undefined ? options.csrf : adminCsrf;
  if (cookies) headers.cookie = cookies;
  if (csrf && method !== 'GET') headers['x-csrf-token'] = csrf;
  const res = await fetch(base() + url, {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 非 JSON 保留 null */
  }
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  return { status: res.status, json, text, setCookies, headers: res.headers };
}

function cookieOf(response, name) {
  const raw = response.setCookies.find((item) => item.startsWith(`${name}=`)) || '';
  return raw.split(';')[0];
}
function errCode(res) {
  return res.json && res.json.error ? res.json.error.code : undefined;
}
function detailField(res) {
  return res.json && res.json.error && res.json.error.details ? res.json.error.details.field : undefined;
}

async function loginAdmin() {
  await listening;
  const jar = new Map();
  const boot = await fetch(`${base()}/api/admin/session`);
  const bootCookies = typeof boot.headers.getSetCookie === 'function' ? boot.headers.getSetCookie() : [boot.headers.get('set-cookie') || ''];
  for (const raw of bootCookies) {
    const pair = String(raw).split(';')[0];
    const index = pair.indexOf('=');
    if (index > 0) jar.set(pair.slice(0, index), pair.slice(index + 1));
  }
  const anonCsrf = jar.get('csrf') || '';
  assert(anonCsrf, '应下发匿名 CSRF cookie');
  const cookieHeader = Array.from(jar.entries()).map(([name, value]) => `${name}=${value}`).join('; ');
  const res = await fetch(`${base()}/api/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-csrf-token': anonCsrf, cookie: cookieHeader },
    body: JSON.stringify({ username: 'visitor-admin', password: 'Visitor-Admin-2026' }),
  });
  const loginCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  for (const raw of loginCookies) {
    const pair = String(raw).split(';')[0];
    const index = pair.indexOf('=');
    if (index > 0) jar.set(pair.slice(0, index), pair.slice(index + 1));
  }
  adminCookie = Array.from(jar.entries()).filter(([name, value]) => name && value).map(([name, value]) => `${name}=${value}`).join('; ');
  adminCsrf = jar.get('csrf') || '';
  const data = await res.json();
  assert(res.status === 200, `管理员登录失败 ${res.status} ${JSON.stringify(data).slice(0, 160)}`);
}

let nicknameCounter = 0;
function uniqueNick(prefix = '访客') {
  nicknameCounter += 1;
  return `${prefix}${String(nicknameCounter).padStart(3, '0')}`;
}

async function createIdentity(overrides = {}) {
  const payload = Object.assign({ nickname: uniqueNick(), bio: '这是一句介绍。' }, overrides);
  const res = await api('POST', '/api/visitor/identities', payload, { cookie: '', csrf: '' });
  return { res, cookie: cookieOf(res, 'visitor_sid'), visitor: res.json && res.json.visitor, recovery: res.json && res.json.recovery };
}

async function pngFile(size = 64) {
  return sharp({ create: { width: size, height: size, channels: 3, background: { r: 30, g: 80, b: 200 } } })
    .png()
    .toBuffer();
}

(async () => {
  await loginAdmin();
  await listening;

  await check('迁移后 schema 为 v11，访客三表、暂存表与留言 visitor_id 列存在', async () => {
    assertEqual(q.get('PRAGMA user_version').user_version, 12, 'user_version');
    const tables = q.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row.name);
    for (const name of ['visitors', 'visitor_sessions', 'visitor_credentials', 'visitor_avatar_stage']) {
      assert(tables.includes(name), `应有 ${name} 表`);
    }
    const columns = q.all('PRAGMA table_info(comments)').map((row) => row.name);
    assert(columns.includes('visitor_id'), 'comments 应有 visitor_id');
    const indexes = q.all("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_visitors%'").map((row) => row.name);
    assert(indexes.length >= 1, '应有访客索引');
  });

  await check('创建身份：201、返回一次恢复凭证、Cookie 为 HttpOnly 且 DB 只存 hash', async () => {
    const { res, cookie, visitor, recovery } = await createIdentity({ nickname: '夜航船' });
    assertEqual(res.status, 201, '状态');
    assert(visitor && visitor.publicId && visitor.publicId.length >= 32, '公开 ID 至少 32 位');
    assert(!visitor.id && !visitor.visitorId, '不返回内部自增 ID');
    assert(recovery && recovery.length >= 64, '恢复凭证应足够长');
    assert(cookie.startsWith('visitor_sid='), '应下发访客会话 cookie');
    const raw = res.setCookies.find((item) => item.startsWith('visitor_sid=')) || '';
    assert(/HttpOnly/i.test(raw), 'cookie 应 HttpOnly');
    assert(/SameSite=Lax/i.test(raw), 'cookie 应 SameSite=Lax');
    assert(!/(Secure)/i.test(raw), '本地 http 下不应强制 Secure');
    const row = q.get('SELECT * FROM visitors WHERE nickname = ?', '夜航船');
    assert(row, '应写入 visitors');
    const cred = q.get('SELECT * FROM visitor_credentials WHERE visitor_id = ?', row.id);
    assert(cred && cred.hash && cred.hash.length === 64, '凭证表应存 sha256');
    assert(!JSON.stringify(cred).includes(recovery.replace(/-/g, '').toLowerCase()), '不得明文存恢复凭证');
    const session = q.get('SELECT * FROM visitor_sessions LIMIT 1');
    assert(session && session.id.length === 64, 'session 只存 hash');
    assert(!('id' in (res.json.visitor || {})), '响应不应含内部自增 ID 字段');
    assert(!JSON.stringify(res.json).includes(session.id), '响应不应含 session hash');
  });

  await check('会话接口只返回身份与 CSRF，不含恢复凭证或内部 ID', async () => {
    const { cookie } = await createIdentity();
    const res = await api('GET', '/api/visitor/session', undefined, { cookie, csrf: '' });
    assertEqual(res.status, 200, '状态');
    assertEqual(res.headers.get('cache-control'), 'no-store', '应 no-store');
    assert(res.json.visitor && res.json.visitor.nickname, '应返回昵称');
    assert(res.json.csrf && res.json.csrf.length >= 32, '应返回 CSRF');
    assert(!('recovery' in res.json), '不得回传恢复凭证');
    assert(!('id' in res.json.visitor), '不得回传内部 ID');
  });

  await check('昵称规则：过短、过长、纯空白、控制字符与零宽字符都被拒绝', async () => {
    const cases = [
      { nickname: 'a' },
      { nickname: 'a'.repeat(21) },
      { nickname: '   ' },
      { nickname: '昵称\u0000注入' },
      { nickname: '昵称\u200b零宽' },
    ];
    for (const item of cases) {
      const res = await api('POST', '/api/visitor/identities', item, { cookie: '', csrf: '' });
      assertEqual(res.status, 400, `用例 ${JSON.stringify(item.nickname)}`);
      assertEqual(detailField(res), 'nickname', '错误字段');
    }
  });

  await check('昵称唯一：全角/大小写/多余空白视为同一个，重复返回 409', async () => {
    const first = await createIdentity({ nickname: 'Unique Name' });
    assertEqual(first.res.status, 201, '首次创建');
    const variants = ['ｕｎｉｑｕｅ ｎａｍｅ', 'unique   name', 'UNIQUE NAME'];
    for (const nickname of variants) {
      const res = await api('POST', '/api/visitor/identities', { nickname }, { cookie: '', csrf: '' });
      assertEqual(res.status, 409, `变体 ${nickname}`);
      assertEqual(errCode(res), 'NICKNAME_TAKEN', '错误码');
    }
  });

  await check('保留昵称（游客/管理员/官方等）不能注册', async () => {
    const reserved = ['游客', '管理员', '拾用官方', 'admin', '系统'];
    for (const nickname of reserved) {
      const res = await api('POST', '/api/visitor/identities', { nickname }, { cookie: '', csrf: '' });
      assertEqual(res.status, 400, `保留名 ${nickname}`);
      assertEqual(errCode(res), 'NICKNAME_RESERVED', '错误码');
    }
  });

  await check('并发抢同一昵称：一个 201、一个 409，且不留下孤儿头像文件', async () => {
    const name = '并发抢名测试';
    const results = await Promise.all([
      api('POST', '/api/visitor/identities', { nickname: name, avatarKind: 'builtin', avatarKey: 'orbit' }, { cookie: '', csrf: '' }),
      api('POST', '/api/visitor/identities', { nickname: name, avatarKind: 'builtin', avatarKey: 'grid' }, { cookie: '', csrf: '' }),
    ]);
    const codes = results.map((item) => item.status).sort();
    assertEqual(codes.join(','), '201,409', '状态组合');
    assertEqual(q.all('SELECT id FROM visitors WHERE nickname = ?', name).length, 1, '只应有一个身份');
  });

  await check('简介：超过 100 码点被拒绝，等于 100 可保存；HTML 原样保存', async () => {
    const tooLong = await api('POST', '/api/visitor/identities', { nickname: uniqueNick('长简介'), bio: 'a'.repeat(101) }, { cookie: '', csrf: '' });
    assertEqual(tooLong.status, 400, '超长简介');
    assertEqual(detailField(tooLong), 'bio', '错误字段');
    const html = await createIdentity({ bio: '<b>粗体</b> 与 https://example.com' });
    assertEqual(html.res.status, 201, 'HTML 简介应可保存（纯文本）');
    assertEqual(html.visitor.bio, '<b>粗体</b> 与 https://example.com', '原样保存');
  });

  await check('写接口缺少 CSRF 返回 403，跨站 Origin 也被拒绝', async () => {
    const { cookie } = await createIdentity();
    const noCsrf = await api('PATCH', '/api/visitor/profile', { bio: '改简介' }, { cookie, csrf: '' });
    assertEqual(noCsrf.status, 403, '缺 CSRF');
    assertEqual(errCode(noCsrf), 'CSRF_FAILED', '错误码');
    const cross = await api('PATCH', '/api/visitor/profile', { bio: '改简介' }, {
      cookie,
      csrf: 'x'.repeat(32),
      headers: { origin: 'https://evil.example.com' },
    });
    assertEqual(cross.status, 403, '跨站应拒绝');
    assertEqual(errCode(cross), 'CROSS_ORIGIN_BLOCKED', '错误码');
  });

  await check('资料更新：昵称不可改（请求体忽略），简介与内置头像可改', async () => {
    const { res, cookie } = await createIdentity({ nickname: '资料测试' });
    const csrf = res.json.csrf;
    const updated = await api('PATCH', '/api/visitor/profile', { nickname: '想改名', bio: '新的简介', avatarKind: 'builtin', avatarKey: 'wave' }, { cookie, csrf });
    assertEqual(updated.status, 200, '状态');
    assertEqual(updated.json.visitor.nickname, '资料测试', '昵称不应被改');
    assertEqual(updated.json.visitor.bio, '新的简介', '简介应更新');
    assertEqual(updated.json.visitor.avatarUrl, '/assets/visitor-avatars/wave.svg', '内置头像 URL');
    const row = q.get('SELECT nickname FROM visitors WHERE nickname = ?', '资料测试');
    assert(row, '昵称仍应是原值');
  });

  await check('头像上传：暂存→预览→保存，替换后 URL 变化且旧文件被清理', async () => {
    const { res, cookie } = await createIdentity({ nickname: '头像测试' });
    const csrf = res.json.csrf;
    const buf = await pngFile(96);
    const staged = await api('POST', '/api/visitor/avatar', buf, {
      cookie,
      csrf,
      headers: { 'content-type': 'image/png' },
    });
    assertEqual(staged.status, 201, '暂存状态');
    assert(staged.json.token && staged.json.previewUrl, '应返回暂存 token 与预览');
    const preview = await fetch(base() + staged.json.previewUrl, { headers: { cookie } });
    assertEqual(preview.status, 200, '预览应可读');
    const saved = await api('PATCH', '/api/visitor/profile', { avatarKind: 'upload', avatarToken: staged.json.token, bio: '带头像' }, { cookie, csrf });
    assertEqual(saved.status, 200, '保存状态');
    const firstUrl = saved.json.visitor.avatarUrl;
    assert(/^\/media\/visitors\/[0-9a-f]{32}\.webp$/.test(firstUrl), '头像 URL 应为随机文件名');
    const firstFile = firstUrl.split('/').pop();
    const staged2 = await api('POST', '/api/visitor/avatar', await pngFile(120), { cookie, csrf, headers: { 'content-type': 'image/png' } });
    const saved2 = await api('PATCH', '/api/visitor/profile', { avatarKind: 'upload', avatarToken: staged2.json.token }, { cookie, csrf });
    assertEqual(saved2.status, 200, '第二次保存');
    assert(saved2.json.visitor.avatarUrl !== firstUrl, '替换后 URL 应变化');
    assert(!fs.existsSync(path.join(config.visitorAvatarDir, firstFile)), '旧头像文件应被清理');
    const img = await fetch(base() + saved2.json.visitor.avatarUrl);
    assertEqual(img.status, 200, '新头像应可公开读取');
    assertEqual(img.headers.get('content-type'), 'image/webp', '重编码为 webp');
  });

  await check('头像磁盘配额：文件数达到上限时保存被拒，旧头像保留且不落新文件', async () => {
    const { res, cookie } = await createIdentity({ nickname: '配额测试' });
    const csrf = res.json.csrf;
    const staged = await api('POST', '/api/visitor/avatar', await pngFile(64), { cookie, csrf, headers: { 'content-type': 'image/png' } });
    const first = await api('PATCH', '/api/visitor/profile', { avatarKind: 'upload', avatarToken: staged.json.token }, { cookie, csrf });
    assertEqual(first.status, 200, '先保存一张头像');
    const before = fs.readdirSync(config.visitorAvatarDir).filter((name) => /\.webp$/.test(name));

    const originalMax = config.visitorAvatarMaxFiles;
    config.visitorAvatarMaxFiles = before.length;
    try {
      const staged2 = await api('POST', '/api/visitor/avatar', await pngFile(72), { cookie, csrf, headers: { 'content-type': 'image/png' } });
      const blocked = await api('PATCH', '/api/visitor/profile', { avatarKind: 'upload', avatarToken: staged2.json.token }, { cookie, csrf });
      assertEqual(blocked.status, 507, '配额已满应 507');
      assertEqual(errCode(blocked), 'AVATAR_STORAGE_FULL', '错误码');
      const session = await api('GET', '/api/visitor/session', undefined, { cookie, csrf: '' });
      assertEqual(session.json.visitor.avatarUrl, first.json.visitor.avatarUrl, '被拒后仍是旧头像');
      const after = fs.readdirSync(config.visitorAvatarDir).filter((name) => /\.webp$/.test(name));
      assertEqual(after.length, before.length, '被拒后不应多出文件');
    } finally {
      config.visitorAvatarMaxFiles = originalMax;
    }
  });

  await check('暂存头像过期后 sweep 会同时清掉文件与记录', async () => {
    const { res, cookie } = await createIdentity({ nickname: '过期测试' });
    const csrf = res.json.csrf;
    const staged = await api('POST', '/api/visitor/avatar', await pngFile(88), { cookie, csrf, headers: { 'content-type': 'image/png' } });
    assertEqual(staged.status, 201, '暂存状态');
    const token = staged.json.token;
    const stagingDir = path.join(config.visitorAvatarDir, 'staging');
    const file = path.join(stagingDir, `${token}.webp`);
    assert(fs.existsSync(file), '暂存文件应存在');
    // 人为把过期时间调到过去，再触发真实 sweep
    q.run('UPDATE visitor_avatar_stage SET expires_at = ? WHERE token = ?', Date.now() - 1000, token);
    visitors.sweepAvatarStaging();
    assert(!fs.existsSync(file), '过期暂存文件应被删除');
    assert(!q.get('SELECT 1 AS x FROM visitor_avatar_stage WHERE token = ?', token), '过期暂存记录应被删除');
  });

  await check('资料更新审计失败时旧头像与 DB 都保持原样（文件提交后才删）', async () => {
    const { res, cookie } = await createIdentity({ nickname: '资料回滚' });
    const csrf = res.json.csrf;
    const staged = await api('POST', '/api/visitor/avatar', await pngFile(100), { cookie, csrf, headers: { 'content-type': 'image/png' } });
    const saved = await api('PATCH', '/api/visitor/profile', { avatarKind: 'upload', avatarToken: staged.json.token }, { cookie, csrf });
    assertEqual(saved.status, 200, '先保存头像');
    const oldFile = saved.json.visitor.avatarUrl.split('/').pop();
    const row = q.get('SELECT id FROM visitors WHERE nickname = ?', '资料回滚');

    const audit = require('../server/audit');
    audit.ACTIONS.delete('visitor.profile');
    try {
      const failed = await api('PATCH', '/api/visitor/profile', { avatarKind: 'builtin', avatarKey: 'grid' }, { cookie, csrf });
      assert(failed.status >= 500, `审计失败应整体报错（实际 ${failed.status}）`);
      assert(fs.existsSync(path.join(config.visitorAvatarDir, oldFile)), '失败时旧头像文件不能被删');
      assertEqual(q.get('SELECT avatar_file FROM visitors WHERE id = ?', row.id).avatar_file, oldFile, '失败时数据库仍指向旧图');
    } finally {
      audit.ACTIONS.add('visitor.profile');
    }
  });

  await check('创建身份时可上传自定义头像（创建票据绑定，保存后生效）', async () => {
    const ticketRes = await api('POST', '/api/visitor/avatar-ticket', {}, { cookie: '', csrf: '' });
    assertEqual(ticketRes.status, 200, '票据状态');
    const ticket = cookieOf(ticketRes, 'visitor_avatar_ticket');
    assert(ticket, '应下发创建票据');
    const staged = await api('POST', '/api/visitor/avatar', await pngFile(110), {
      cookie: ticket,
      csrf: '',
      headers: { 'content-type': 'image/png' },
    });
    assertEqual(staged.status, 201, '暂存状态');
    const created = await api(
      'POST',
      '/api/visitor/identities',
      { nickname: '创建头像', avatarKind: 'upload', avatarToken: staged.json.token, bio: '带头像创建' },
      { cookie: ticket, csrf: '' }
    );
    assertEqual(created.status, 201, '创建状态');
    assert(/^\/media\/visitors\/[0-9a-f]{32}\.webp$/.test(created.json.visitor.avatarUrl), '创建时即可带上上传头像');
    const img = await fetch(base() + created.json.visitor.avatarUrl);
    assertEqual(img.status, 200, '头像应可公开读取');
    assertEqual(img.headers.get('content-type'), 'image/webp', '重编码为 webp');
  });

  await check('头像上传保存时审计失败：不留孤儿文件、旧图与 DB 都保持', async () => {
    const { res, cookie } = await createIdentity({ nickname: '头像回滚' });
    const csrf = res.json.csrf;
    const staged = await api('POST', '/api/visitor/avatar', await pngFile(96), {
      cookie,
      csrf,
      headers: { 'content-type': 'image/png' },
    });
    assertEqual(staged.status, 201, '暂存状态');
    const beforeFiles = fs.readdirSync(config.visitorAvatarDir).filter((name) => /\.webp$/.test(name));
    const audit = require('../server/audit');
    audit.ACTIONS.delete('visitor.profile');
    try {
      const failed = await api('PATCH', '/api/visitor/profile', { avatarKind: 'upload', avatarToken: staged.json.token }, { cookie, csrf });
      assert(failed.status >= 500, `审计失败应整体报错（实际 ${failed.status}）`);
      const afterFiles = fs.readdirSync(config.visitorAvatarDir).filter((name) => /\.webp$/.test(name));
      assertEqual(afterFiles.length, beforeFiles.length, '事务回滚后不应遗留新复制文件');
      const row = q.get('SELECT avatar_file FROM visitors WHERE nickname = ?', '头像回滚');
      assertEqual(row.avatar_file, '', '数据库不应指向新文件');
    } finally {
      audit.ACTIONS.add('visitor.profile');
      q.run('UPDATE visitor_avatar_stage SET expires_at = ? WHERE token = ?', Date.now() - 1000, staged.json.token);
      visitors.sweepAvatarStaging();
    }
  });

  await check('重置头像的事务失败时保留旧图（文件在提交后才删）', async () => {
    const { res, cookie } = await createIdentity({ nickname: '回滚测试' });
    const csrf = res.json.csrf;
    const staged = await api('POST', '/api/visitor/avatar', await pngFile(80), { cookie, csrf, headers: { 'content-type': 'image/png' } });
    const saved = await api('PATCH', '/api/visitor/profile', { avatarKind: 'upload', avatarToken: staged.json.token }, { cookie, csrf });
    assertEqual(saved.status, 200, '先保存头像');
    const file = saved.json.visitor.avatarUrl.split('/').pop();
    const row = q.get('SELECT id FROM visitors WHERE nickname = ?', '回滚测试');

    const audit = require('../server/audit');
    audit.ACTIONS.delete('visitor.resetAvatar');
    try {
      const failed = await api('POST', `/api/admin/visitors/${row.id}/reset`, { field: 'avatar' }, {});
      assert(failed.status >= 500, `审计失败应整体报错（实际 ${failed.status}）`);
      assert(fs.existsSync(path.join(config.visitorAvatarDir, file)), '失败时旧头像文件不能被删');
      assertEqual(q.get('SELECT avatar_file FROM visitors WHERE id = ?', row.id).avatar_file, file, '失败时数据库仍指向旧图');
    } finally {
      audit.ACTIONS.add('visitor.resetAvatar');
    }

    const ok = await api('POST', `/api/admin/visitors/${row.id}/reset`, { field: 'avatar' }, {});
    assertEqual(ok.status, 200, '恢复后可以重置');
    assert(!fs.existsSync(path.join(config.visitorAvatarDir, file)), '成功后旧文件才删除');
  });

  await check('头像安全：SVG/GIF/EXE、动画 WebP、超大与伪 MIME 都被拒绝', async () => {
    const { res, cookie } = await createIdentity();
    const csrf = res.json.csrf;
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
    const gif = Buffer.from('GIF89a' + '\u0000'.repeat(32), 'binary');
    const cases = [
      { body: svg, type: 'image/png' },
      { body: gif, type: 'image/gif' },
      { body: Buffer.from('MZ fake exe'), type: 'image/png' },
      { body: Buffer.alloc(2 * 1024 * 1024 + 32, 1), type: 'image/png' },
    ];
    for (const item of cases) {
      const out = await api('POST', '/api/visitor/avatar', item.body, { cookie, csrf, headers: { 'content-type': item.type } });
      assert([400, 413, 415].includes(out.status), `应拒绝（实际 ${out.status}）`);
    }
    const animated = await animatedWebp();
    const out = await api('POST', '/api/visitor/avatar', animated, { cookie, csrf, headers: { 'content-type': 'image/webp' } });
    assertEqual(out.status, 415, '动画 WebP 应 415');
    assertEqual(errCode(out), 'ANIMATED_AVATAR', '错误码');
  });

  await check('头像暂存 token 绑定归属：别的身份不能拿来保存', async () => {
    const a = await createIdentity();
    const b = await createIdentity();
    const staged = await api('POST', '/api/visitor/avatar', await pngFile(64), {
      cookie: a.cookie,
      csrf: a.res.json.csrf,
      headers: { 'content-type': 'image/png' },
    });
    assertEqual(staged.status, 201, '暂存');
    const stolen = await api('PATCH', '/api/visitor/profile', { avatarKind: 'upload', avatarToken: staged.json.token }, {
      cookie: b.cookie,
      csrf: b.res.json.csrf,
    });
    assertEqual(stolen.status, 403, '别人的暂存 token 应拒绝');
    assertEqual(errCode(stolen), 'AVATAR_TOKEN_INVALID', '错误码');
  });

  await check('游客/未进入提交留言返回 401 AUTH_REQUIRED，且不写库', async () => {
    const tokenRes = await api('GET', `/api/resources/${RESOURCE_ID}/comments/token`, undefined, { cookie: '', csrf: '' });
    const before = q.get('SELECT COUNT(*) AS n FROM comments').n;
    const res = await api('POST', `/api/resources/${RESOURCE_ID}/comments`, { body: '游客不该能留言' }, {
      cookie: '',
      csrf: '',
      headers: { 'x-comment-token': tokenRes.json.token },
    });
    assertEqual(res.status, 401, '状态');
    assertEqual(errCode(res), 'AUTH_REQUIRED', '错误码');
    assertEqual(q.get('SELECT COUNT(*) AS n FROM comments').n, before, '不应写库');
  });

  await check('有效身份留言署名取自身份，公开列表带头像与简介，历史匿名留言标记', async () => {
    const { res: idRes, cookie } = await createIdentity({ nickname: '留言身份' });
    const tokenRes = await api('GET', `/api/resources/${RESOURCE_ID}/comments/token`, undefined, { cookie, csrf: '' });
    const posted = await api('POST', `/api/resources/${RESOURCE_ID}/comments`, { body: '身份留言正文', nickname: '冒充昵称' }, {
      cookie,
      csrf: idRes.json.csrf,
      headers: { 'x-comment-token': tokenRes.json.token },
    });
    assertEqual(posted.status, 201, '提交状态');
    q.run("UPDATE comments SET status = 'approved' WHERE id = ?", posted.json.id);
    /* 再插一条历史匿名留言，模拟迁移前的数据 */
    q.run(
      `INSERT INTO comments (resource_id, nickname, body, status, created_at, updated_at)
       VALUES (?, '旧昵称', '历史匿名留言', 'approved', ?, ?)`,
      RESOURCE_ID,
      now,
      now
    );
    const list = await api('GET', `/api/resources/${RESOURCE_ID}/comments`, undefined, { cookie: '', csrf: '' });
    const mine = list.json.items.find((item) => item.id === posted.json.id);
    const legacy = list.json.items.find((item) => item.nickname === '旧昵称');
    assertEqual(mine.nickname, '留言身份', '署名来自身份');
    assertEqual(mine.historical, false, '有身份不是历史访客');
    assert(mine.visitor && mine.visitor.avatarUrl, '应带头像');
    assertEqual(mine.visitor.bio, '', '游客不应读取个人简介');
    const memberComments = await api('GET', '/api/resources/' + RESOURCE_ID + '/comments', undefined, { cookie, csrf: '' });
    assertEqual(memberComments.json.items.find(item => item.id === posted.json.id).visitor.bio, '这是一句介绍。', '登录后可读简介');
    assertEqual(legacy.historical, true, '匿名留言标记为历史访客');
    assertEqual(legacy.visitor, null, '历史留言不关联身份');
    const keys = Object.keys(mine).sort().join(',');
    assertEqual(keys, 'body,createdAt,historical,id,nickname,reply,visitor', '公开字段白名单');
  });

  await check('历史匿名留言不会被同名身份认领', async () => {
    const row = q.get("SELECT id, visitor_id FROM comments WHERE nickname = '旧昵称'");
    assertEqual(row.visitor_id, null, '匿名留言 visitor_id 必须为空');
    const res = await api('GET', `/api/resources/${RESOURCE_ID}/comments`, undefined, { cookie: '', csrf: '' });
    const legacy = res.json.items.find((item) => item.id === row.id);
    assertEqual(legacy.visitor, null, '公开响应也不应关联身份');
  });

  await check('每身份限频：同一身份 3 条后用尽，换 IP 也不能绕过', async () => {
    const { res: idRes, cookie } = await createIdentity({ nickname: '限频身份' });
    const send = async (ip) => {
      const tokenRes = await api('GET', `/api/resources/${RESOURCE_ID}/comments/token`, undefined, { cookie, csrf: '' });
      return api('POST', `/api/resources/${RESOURCE_ID}/comments`, { body: `限频留言 ${ip} ${Math.random()}` }, {
        cookie,
        csrf: idRes.json.csrf,
        headers: { 'x-comment-token': tokenRes.json.token, 'x-forwarded-for': ip },
      });
    };
    for (let i = 0; i < 3; i += 1) {
      const out = await send(`198.51.100.${i + 1}`);
      assertEqual(out.status, 201, `第 ${i + 1} 条应成功`);
    }
    const blocked = await send('198.51.100.99');
    assertEqual(blocked.status, 429, '第四条应被身份限频拦下');
    assertEqual(errCode(blocked), 'VISITOR_RATE_LIMITED', '错误码');
  });

  await check('恢复凭证：再生成后旧的失效、新的可用，并建立新会话（多设备并存）', async () => {
    const first = await createIdentity({ nickname: '恢复测试' });
    const firstSession = first.cookie;
    const session = await api('GET', '/api/visitor/session', undefined, { cookie: first.cookie, csrf: '' });
    const regenerated = await api('POST', '/api/visitor/recovery', {}, { cookie: first.cookie, csrf: session.json.csrf });
    assertEqual(regenerated.status, 200, '再生成状态');
    const newRecovery = regenerated.json.recovery;
    assert(newRecovery, '应返回新凭证');

    const oldTry = await api('POST', '/api/visitor/restore', { recovery: first.recovery }, { cookie: '', csrf: '' });
    assertEqual(oldTry.status, 401, '旧凭证应失效');
    assertEqual(errCode(oldTry), 'VISITOR_RESTORE_FAILED', '统一错误码');

    const restored = await api('POST', '/api/visitor/restore', { recovery: newRecovery }, { cookie: '', csrf: '' });
    assertEqual(restored.status, 201, '新凭证应可恢复');
    assertEqual(restored.json.visitor.nickname, '恢复测试', '恢复同一身份');
    const deviceCookie = cookieOf(restored, 'visitor_sid');
    assert(deviceCookie && deviceCookie !== firstSession, '应建立独立会话');

    const both = await Promise.all([
      api('GET', '/api/visitor/session', undefined, { cookie: firstSession, csrf: '' }),
      api('GET', '/api/visitor/session', undefined, { cookie: deviceCookie, csrf: '' }),
    ]);
    assertEqual(both[0].json.visitor.nickname, both[1].json.visitor.nickname, '两台设备同一身份');
  });

  await check('切换为游客只撤销当前会话，另一台设备仍有效', async () => {
    const first = await createIdentity({ nickname: '退出测试' });
    const secondTry = await api('POST', '/api/visitor/restore', { recovery: first.recovery }, { cookie: '', csrf: '' });
    const deviceCookie = cookieOf(secondTry, 'visitor_sid');
    const session = await api('GET', '/api/visitor/session', undefined, { cookie: first.cookie, csrf: '' });
    const out = await api('POST', '/api/visitor/logout', {}, { cookie: first.cookie, csrf: session.json.csrf });
    assertEqual(out.status, 200, '退出状态');
    const after = await api('GET', '/api/visitor/session', undefined, { cookie: first.cookie, csrf: '' });
    assertEqual(after.json.visitor, null, '当前会话应失效');
    const other = await api('GET', '/api/visitor/session', undefined, { cookie: deviceCookie, csrf: '' });
    assert(other.json.visitor, '另一台设备应仍有效');
  });

  await check('封禁：写操作 403 VISITOR_BANNED、凭证不能解封，解封后恢复', async () => {
    const { cookie, visitor, recovery } = await createIdentity({ nickname: '封禁测试' });
    const row = q.get('SELECT id FROM visitors WHERE nickname = ?', '封禁测试');
    const ban = await api('POST', `/api/admin/visitors/${row.id}/status`, { action: 'ban', reason: '测试封禁' }, {});
    assertEqual(ban.status, 200, '封禁状态');
    assertEqual(ban.json.visitor.status, 'banned', '应标记封禁');

    // 会话保留：请求能拿到明确的 403，而不是伪装成「未登录」
    const after = await api('GET', '/api/visitor/session', undefined, { cookie, csrf: '' });
    assert(after.json.visitor && after.json.visitor.status === 'banned', '封禁后会话仍在且状态为 banned');

    const tokenRes = await api('GET', `/api/resources/${RESOURCE_ID}/comments/token`, undefined, { cookie: '', csrf: '' });
    const post = await api('POST', `/api/resources/${RESOURCE_ID}/comments`, { body: '封禁后不该能留言' }, {
      cookie,
      headers: { 'x-comment-token': tokenRes.json.token, origin: ORIGIN() },
    });
    assertEqual(post.status, 403, '封禁后留言状态');
    assertEqual(errCode(post), 'VISITOR_BANNED', '封禁后留言错误码');

    const profile = await api('PATCH', '/api/visitor/profile', { bio: '试图改简介' }, {
      cookie,
      headers: { 'x-csrf-token': visitor.csrf },
    });
    assertEqual(profile.status, 403, '封禁后改资料应 403');

    const restore = await api('POST', '/api/visitor/restore', { recovery }, { cookie: '', csrf: '' });
    assertEqual(restore.status, 403, '封禁后恢复凭证应被拒绝');
    assertEqual(errCode(restore), 'VISITOR_BANNED', '恢复错误码');

    const unban = await api('POST', `/api/admin/visitors/${row.id}/status`, { action: 'unban' }, {});
    assertEqual(unban.status, 200, '解封状态');
    assertEqual(unban.json.visitor.status, 'active', '应恢复 active');
    const back = await api('GET', '/api/visitor/session', undefined, { cookie, csrf: '' });
    assertEqual(back.json.visitor.status, 'active', '解封后同一会话可用');
  });

  await check('后台访客管理：关键词/状态筛选、分页与计数；匿名访问 401', async () => {
    const list = await api('GET', '/api/admin/visitors?pageSize=10', undefined, {});
    assertEqual(list.status, 200, '状态');
    assert(list.json.items.length > 0, '应有访客');
    assert(list.json.counts && typeof list.json.counts.all === 'number', '应有计数');
    const banned = await api('GET', '/api/admin/visitors?status=banned', undefined, {});
    assert(banned.json.items.every((item) => item.status === 'banned'), '状态筛选生效');
    const search = await api('GET', '/api/admin/visitors?q=夜航船', undefined, {});
    assert(search.json.items.some((item) => item.nickname === '夜航船'), '关键词筛选生效');
    const anon = await api('GET', '/api/admin/visitors', undefined, { cookie: '', csrf: '' });
    assertEqual(anon.status, 401, '匿名应 401');
  });

  await check('后台更正昵称：重复 409、保留名 400、成功则审计记录真实 actor', async () => {
    const { visitor } = await createIdentity({ nickname: '待改名' });
    const row = q.get('SELECT id FROM visitors WHERE nickname = ?', '待改名');
    const dup = await api('POST', `/api/admin/visitors/${row.id}/rename`, { nickname: '资料测试' }, {});
    assertEqual(dup.status, 409, '重复昵称应 409');
    const reserved = await api('POST', `/api/admin/visitors/${row.id}/rename`, { nickname: '管理员' }, {});
    assertEqual(reserved.status, 400, '保留名应 400');
    const ok = await api('POST', `/api/admin/visitors/${row.id}/rename`, { nickname: '已改名访客' }, {});
    assertEqual(ok.status, 200, '成功状态');
    assertEqual(ok.json.visitor.nickname, '已改名访客', '昵称已改');
    const audit = q.get(
      "SELECT * FROM audit_logs WHERE action = 'visitor.rename' ORDER BY id DESC LIMIT 1"
    );
    assert(audit && audit.actor === 'visitor-admin', '应记录真实管理员');
    const change = JSON.parse(audit.changes);
    assertEqual(change.after, '已改名访客', '审计记录改后昵称');
    assertEqual(change.before, '待改名', '审计记录改前昵称（公开信息）');
    assert(!JSON.stringify(change).includes('recovery') && !JSON.stringify(change).includes('session'), '审计不含敏感字段');
    assertEqual(visitor.nickname, '待改名', '旧对象不变');
  });

  await check('重置违规头像与简介走后台接口并写审计', async () => {
    const { res: idRes } = await createIdentity({ nickname: '重置测试', bio: '违规简介' });
    const row = q.get('SELECT id FROM visitors WHERE nickname = ?', '重置测试');
    const resetBio = await api('POST', `/api/admin/visitors/${row.id}/reset`, { field: 'bio' }, {});
    assertEqual(resetBio.status, 200, '清空简介');
    assertEqual(resetBio.json.visitor.bio, '', '简介应为空');
    const resetAvatar = await api('POST', `/api/admin/visitors/${row.id}/reset`, { field: 'avatar' }, {});
    assertEqual(resetAvatar.status, 200, '重置头像');
    assert(!resetAvatar.json.visitor.avatarUrl.includes('/media/visitors/'), '应回退到内置头像');
    const audits = q.all("SELECT action FROM audit_logs WHERE action LIKE 'visitor.%'");
    const names = audits.map((item) => item.action);
    assert(names.includes('visitor.resetBio'), '应有 resetBio 审计');
    assert(names.includes('visitor.resetAvatar'), '应有 resetAvatar 审计');
  });

  await check('审计与响应不泄露恢复凭证、会话明文或密码 hash', async () => {
    const rows = q.all('SELECT * FROM audit_logs');
    const dump = JSON.stringify(rows).toLowerCase();
    // 审计可以记「动作名」visitor.recovery，但不能出现凭证值、会话明文、密码 hash 或字段名。
    const { recovery: liveRecovery } = await createIdentity({ nickname: '隐私测试' });
    const normalized = String(liveRecovery).replace(/-/g, '').toLowerCase();
    assert(!dump.includes(normalized), '审计不应包含恢复凭证原文');
    for (const needle of ['password', 'credential', 'session_id', 'visitor_sid', '"hash"']) {
      assert(!dump.includes(needle), `审计不应包含 ${needle}`);
    }
    for (const row of rows) {
      const changes = JSON.parse(row.changes || '{}');
      for (const key of Object.keys(changes || {})) {
        assert(
          ['publicId', 'nickname', 'bio', 'bioLength', 'avatar', 'avatarKind', 'avatarKey', 'status', 'reason', 'field', 'from', 'to', 'before', 'after', 'visitorId', 'resourceId', 'action'].includes(key),
          `审计字段未在白名单：${key}`
        );
      }
    }
    const viewer = await createIdentity({ nickname: '名片查看者' });
    const target = q.get("SELECT public_id FROM visitors WHERE status='active' LIMIT 1").public_id;
    const guestCard = await api('GET', '/api/visitors/' + target + '/card', undefined, { cookie: '', csrf: '' });
    assertEqual(guestCard.status, 401, '游客不能查看完整名片');
    const publicCard = await api('GET', '/api/visitors/' + target + '/card', undefined, { cookie: viewer.cookie, csrf: '' });
    assertEqual(publicCard.status, 200, '登录名片状态');
    const keys = Object.keys(publicCard.json.visitor).sort().join(',');
    assertEqual(keys, 'avatarUrl,bio,nickname,publicId', '名片仅包含展示字段');

  });

  await check('CSRF 与会话隔离：管理员 cookie 不能当访客 cookie 用', async () => {
    const res = await api('GET', '/api/visitor/session', undefined, { cookie: adminCookie, csrf: '' });
    assertEqual(res.status, 200, '状态');
    assertEqual(res.json.visitor, null, '管理员 session 不是访客身份');
  });

  await check('头像静态目录不通过 /media 暴露未绑定文件', async () => {
    const orphan = 'f'.repeat(32) + '.webp';
    fs.mkdirSync(config.visitorAvatarDir, { recursive: true });
    fs.writeFileSync(path.join(config.visitorAvatarDir, orphan), await pngFile(16));
    const res = await fetch(`${base()}/media/visitors/${orphan}`);
    assertEqual(res.status, 404, '未绑定文件应 404');
    fs.rmSync(path.join(config.visitorAvatarDir, orphan), { force: true });
    const traversal = await fetch(`${base()}/media/visitors/..%2F..%2Fetc%2Fpasswd`);
    assertEqual(traversal.status, 404, '路径穿越应 404');
  });

  await check('新身份带 welcomePending=true，游客领取欢迎返回 401', async () => {
    const created = await createIdentity({ nickname: '欢迎首播' });
    assertEqual(created.res.status, 201, '创建身份');
    assertEqual(created.visitor.welcomePending, true, '新身份 welcomePending');
    const columns = q.all('PRAGMA table_info(visitors)').map((row) => row.name);
    assert(columns.includes('welcome_pending'), 'visitors 需要 welcome_pending 列');
    assert(columns.includes('welcome_claimed_at'), 'visitors 需要 welcome_claimed_at 列');
    const guest = await api('POST', '/api/visitor/welcome/claim', {}, { cookie: '', csrf: '' });
    assertEqual(guest.status, 401, '游客不能领取欢迎');
  });

  await check('欢迎领取必须带 CSRF，且只能成功一次（原子幂等）', async () => {
    const created = await createIdentity({ nickname: '欢迎幂等' });
    const cookie = created.cookie;
    const csrf = created.res.json.csrf;
    const noCsrf = await api('POST', '/api/visitor/welcome/claim', {}, { cookie, csrf: '' });
    assertEqual(noCsrf.status, 403, '无 CSRF 应拒绝');
    const first = await api('POST', '/api/visitor/welcome/claim', {}, { cookie, csrf });
    assertEqual(first.status, 200, '首次领取');
    assertEqual(first.json.granted, true, '首次应授予');
    assertEqual(first.json.visitor.welcomePending, false, '领取后 welcomePending 应为 false');
    const second = await api('POST', '/api/visitor/welcome/claim', {}, { cookie, csrf });
    assertEqual(second.status, 200, '重复领取接口仍可用');
    assertEqual(second.json.granted, false, '重复领取不应再授予');
    const session = await api('GET', '/api/visitor/session', undefined, { cookie, csrf: '' });
    assertEqual(session.json.visitor.welcomePending, false, '会话里 welcomePending 应为 false');
    const row = q.get('SELECT welcome_pending, welcome_claimed_at FROM visitors WHERE nickname = ?', '欢迎幂等');
    assertEqual(row.welcome_pending, 0, '库内标记应清零');
    assert(row.welcome_claimed_at, '应记录领取时间');
  });

  await check('老身份（welcome_pending=0）不会被补播欢迎', async () => {
    const created = await createIdentity({ nickname: '老身份不播' });
    q.run('UPDATE visitors SET welcome_pending = 0 WHERE nickname = ?', '老身份不播');
    const session = await api('GET', '/api/visitor/session', undefined, { cookie: created.cookie, csrf: '' });
    assertEqual(session.json.visitor.welcomePending, false, '老身份 welcomePending 应为 false');
    const claim = await api('POST', '/api/visitor/welcome/claim', {}, { cookie: created.cookie, csrf: created.res.json.csrf });
    assertEqual(claim.json.granted, false, '老身份不应被授予欢迎');
  });

  await check('恢复凭证找回的老账号不触发欢迎', async () => {
    const created = await createIdentity({ nickname: '恢复不播' });
    q.run('UPDATE visitors SET welcome_pending = 0 WHERE nickname = ?', '恢复不播');
    const restored = await api('POST', '/api/visitor/restore', { recovery: created.recovery }, { cookie: '', csrf: '' });
    assertEqual(restored.status, 201, '恢复身份');
    assertEqual(restored.json.visitor.welcomePending, false, '恢复后不应 welcomePending');
  });


  await check('我的留言：游客和管理员会话不能访问私有历史', async () => {
    for (const cookie of ['', adminCookie]) {
      const res = await api('GET', '/api/visitor/comments?visitorId=1', undefined, { cookie, csrf: '' });
      assertEqual(res.status, 401);
      assertEqual(res.headers.get('cache-control'), 'no-store');
    }
  });

  await check('我的留言：严格按会话归属，包含全部状态且不认领同名匿名留言', async () => {
    const a = await createIdentity({ nickname: '历史甲' });
    const b = await createIdentity({ nickname: '历史乙' });
    const aId = q.get('SELECT id FROM visitors WHERE public_id = ?', a.visitor.publicId).id;
    const bId = q.get('SELECT id FROM visitors WHERE public_id = ?', b.visitor.publicId).id;
    const draftId = insertResource('不可泄漏的草稿名称');
    q.run("UPDATE resources SET status='draft' WHERE id=?", draftId);
    const statuses = ['pending', 'approved', 'rejected', 'hidden', 'trashed'];
    for (let i = 0; i < 12; i++) q.run(
      'INSERT INTO comments(resource_id,nickname,body,status,visitor_id,reply_body,reply_at,reply_by,reject_reason,ip_tag,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      i === 11 ? draftId : RESOURCE_ID, '历史甲', '甲的留言' + i, statuses[i % 5], aId, i === 11 ? '公开回复' : '', i === 11 ? now : null, 'private-moderator', 'private-reason', 'private-ip-tag', now, now
    );
    q.run('INSERT INTO comments(resource_id,nickname,body,status,visitor_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?)', RESOURCE_ID, '历史乙', '乙的私有留言', 'pending', bId, now, now);
    q.run('INSERT INTO comments(resource_id,nickname,body,status,created_at,updated_at) VALUES(?,?,?,?,?,?)', RESOURCE_ID, '历史甲', '同名旧匿名留言', 'approved', now, now);
    const first = await api('GET', '/api/visitor/comments?visitorId=' + bId + '&pageSize=999', undefined, { cookie: a.cookie, csrf: '' });
    assertEqual(first.status, 200); assertEqual(first.json.total, 12); assertEqual(first.json.items.length, 10); assertEqual(first.json.pageSize, 10);
    assert(first.headers.get('vary').includes('Cookie'));
    const serialized = JSON.stringify(first.json);
    for (const secret of ['private-moderator', 'private-reason', 'private-ip-tag', '乙的私有留言', '同名旧匿名留言', '不可泄漏的草稿名称']) assert(!serialized.includes(secret), secret + ' 泄漏');
    assertEqual(first.json.items[0].resource, null); assertEqual(first.json.items[0].reply.body, '公开回复');
    assertEqual(new Set(first.json.items.map(item => item.status)).size, 5);
    for (const item of first.json.items) assertEqual(Object.keys(item).sort().join(','), 'body,createdAt,id,reply,resource,status,updatedAt');
    const second = await api('GET', '/api/visitor/comments?page=2', undefined, { cookie: a.cookie, csrf: '' });
    assertEqual(second.json.items.length, 2); assert(first.json.items.at(-1).id > second.json.items[0].id);
    const other = await api('GET', '/api/visitor/comments', undefined, { cookie: b.cookie, csrf: '' });
    assertEqual(other.json.total, 1); assertEqual(other.json.items[0].body, '乙的私有留言');
    for (const [value, expected] of [['-1', 1], ['invalid', 1], ['9'.repeat(400), 1], ['99999', 2]]) {
      const bounds = await api('GET', '/api/visitor/comments?page=' + value, undefined, { cookie: a.cookie, csrf: '' });
      assertEqual(bounds.status, 200); assertEqual(bounds.json.page, expected);
    }
  });

  await check('仅修改简介时保持上传头像，显式更换头像仍生效', async () => {
    const own = await createIdentity({ nickname: '简介头像保持', bio: '原简介🙂' });
    const staged = await api('POST', '/api/visitor/avatar', await pngFile(), { cookie: own.cookie, csrf: own.res.json.csrf, headers: { 'content-type': 'image/png' } });
    assertEqual(staged.status, 201);
    const uploaded = await api('PATCH', '/api/visitor/profile', { avatarKind: 'upload', avatarToken: staged.json.token, bio: '原简介🙂' }, { cookie: own.cookie, csrf: own.res.json.csrf });
    assertEqual(uploaded.status, 200);
    const originalUrl = uploaded.json.visitor.avatarUrl;
    const disk = path.join(config.visitorAvatarDir, path.basename(originalUrl));
    const updated = await api('PATCH', '/api/visitor/profile', { bio: '更新简介🙂' }, { cookie: own.cookie, csrf: own.res.json.csrf });
    assertEqual(updated.status, 200); assertEqual(updated.json.visitor.avatarUrl, originalUrl); assert(fs.existsSync(disk));
    const unchanged = await api('PATCH', '/api/visitor/profile', {}, { cookie: own.cookie, csrf: own.res.json.csrf });
    assertEqual(unchanged.json.visitor.bio, '更新简介🙂'); assertEqual(unchanged.json.visitor.avatarUrl, originalUrl);
    const keep = await api('PATCH', '/api/visitor/profile', { avatarKind: 'keep', bio: '更新简介🙂' }, { cookie: own.cookie, csrf: own.res.json.csrf });
    assertEqual(keep.status, 200); assertEqual(keep.json.visitor.avatarUrl, originalUrl); assert(fs.existsSync(disk));
    const clear = await api('PATCH', '/api/visitor/profile', { bio: '' }, { cookie: own.cookie, csrf: own.res.json.csrf });
    assertEqual(clear.json.visitor.bio, ''); assertEqual(clear.json.visitor.avatarUrl, originalUrl);
    const builtin = await api('PATCH', '/api/visitor/profile', { avatarKind: 'builtin', avatarKey: 'grid', bio: '站内头像保留' }, { cookie: own.cookie, csrf: own.res.json.csrf });
    assertEqual(builtin.status, 200);
    const bioOnly = await api('PATCH', '/api/visitor/profile', { bio: '只更新文字' }, { cookie: own.cookie, csrf: own.res.json.csrf });
    assertEqual(bioOnly.json.visitor.avatarUrl, builtin.json.visitor.avatarUrl);
  });


  await check('拾友目录：游客/管理员会话拒绝，登录分页只含活跃用户与允许字段', async () => {
    for (const cookie of ['', adminCookie]) {
      const response = await api('GET', '/api/visitors', undefined, { cookie, csrf: '' });
      assertEqual(response.status, 401); assertEqual(response.headers.get('cache-control'), 'no-store');
    }
    const people = [];
    for (let i = 0; i < 13; i++) people.push(await createIdentity({ nickname: i === 0 ? '目录测试%拾友' : i === 1 ? '目录测试_拾友' : '目录测试成员' + i, bio: i === 0 ? '<b>按文本展示</b>' : '' }));
    const banned = await createIdentity({ nickname: '目录测试封禁' });
    q.run("UPDATE visitors SET status='banned' WHERE public_id=?", banned.visitor.publicId);
    const request = (suffix) => api('GET', '/api/visitors?q=' + encodeURIComponent('目录测试') + suffix, undefined, { cookie: people[0].cookie, csrf: '' });
    const first = await request('&pageSize=999');
    assertEqual(first.status, 200); assertEqual(first.json.total, 13); assertEqual(first.json.pageSize, 12); assertEqual(first.json.items.length, 12);
    assertEqual(first.headers.get('cache-control'), 'no-store'); assert(first.headers.get('vary').includes('Cookie'));
    for (const person of first.json.items) {
      assertEqual(Object.keys(person).sort().join(','), 'avatarUrl,bio,nickname,publicId');
      assert(person.nickname !== '目录测试封禁');
    }
    const last = await request('&page=2');assertEqual(last.json.items.length, 1);assertEqual(last.json.items[0].publicId, people[0].visitor.publicId);
    for (const [raw, expected] of [['9999999',2],['-4',1],['x',1]]) {const response=await request('&page='+raw);assertEqual(response.json.page,expected);}
    const denied = await api('GET', '/api/visitors', undefined, { cookie: banned.cookie, csrf: '' });assertEqual(denied.status,403);
    const targetHidden = await api('GET', '/api/visitors/' + banned.visitor.publicId + '/card', undefined, { cookie: people[0].cookie, csrf: '' });assertEqual(targetHidden.status,404);
    for (const term of ['目录测试%', '目录测试_']) {const response=await api('GET','/api/visitors?q='+encodeURIComponent(term),undefined,{cookie:people[0].cookie,csrf:''});assertEqual(response.json.total,1);}
  });

  await check('拾友页仅输出登录壳，不在HTML/站点地图嵌入个人资料', async () => {
    const page = await api('GET', '/friends', undefined, { cookie:'',csrf:'' });assertEqual(page.status,200);
    assert(page.text.includes('noindex, nofollow'));assert(!page.text.includes('目录测试%拾友'));
    assert(page.text.includes('friends-gate'));assert(page.text.includes('href="/friends" aria-current="page"'));
    const sitemap = await api('GET','/sitemap.xml',undefined,{cookie:'',csrf:''});assert(!sitemap.text.includes('/friends'));
  });

  console.log(`\n== 结果：${checks - failures}/${checks} 通过，${failures} 失败 ==`);
  server.close();
  closeDb();
  if (failures > 0) process.exitCode = 1;
})().catch((error) => {
  console.error('测试运行失败', error);
  process.exitCode = 1;
});

/* 手工拼一个两帧动画 WebP：sharp 0.33 不能直接输出动画 WebP。 */
async function animatedWebp() {
  const SIZE = 32;
  function chunk(fourcc, data) {
    const pad = data.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0);
    const head = Buffer.alloc(8);
    head.write(fourcc, 0, 'ascii');
    head.writeUInt32LE(data.length, 4);
    return Buffer.concat([head, data, pad]);
  }
  function frameBits() {
    return sharp({ create: { width: SIZE, height: SIZE, channels: 4, background: { r: 200, g: 40, b: 40, alpha: 1 } } })
      .webp({ lossless: true })
      .toBuffer();
  }
  function frameChunk(still) {
    /* 取静态 WebP 里的 VP8L 块（跳过 12 字节 RIFF 头），直接嵌进 ANMF。 */
    return still.slice(12);
  }
  const u24 = (value) => Buffer.from([value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff]);
  const still = await frameBits();
  const vp8x = chunk('VP8X', Buffer.concat([Buffer.from([0x02, 0, 0, 0]), u24(SIZE - 1), u24(SIZE - 1)]));
  const anim = chunk('ANIM', Buffer.concat([Buffer.from([0, 0, 0, 0]), Buffer.from([0, 0])]));
  const anmf = (durationMs) =>
    chunk(
      'ANMF',
      Buffer.concat([
        u24(0), u24(0), u24(SIZE - 1), u24(SIZE - 1), u24(durationMs), Buffer.from([0]),
        frameChunk(still),
      ])
    );
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), vp8x, anim, anmf(100), anmf(100)]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}
