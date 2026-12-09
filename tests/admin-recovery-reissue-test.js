'use strict';

/**
 * R1–R7：管理员后台「补发访客恢复凭证」安全边界集成测试。
 *
 * 只用隔离库 tests/.tmp-admin-reissue，绝不触碰 data/shiyong.db。
 * 覆盖：管理员登录 / 同源 / CSRF / 当前管理员密码 / 双重重限流 / 正整数 ID /
 * 未知与封禁身份 / 事务与审计 / 旧凭证失效、新凭证生效、旧会话保留 / 其他身份不受影响 /
 * 明文不落库（审计、列表接口、日志、回复）/ GET·HEAD 不补发 / 恢复文件格式兼容 / 前端静态守卫。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(__dirname, '.tmp-admin-reissue');
// 收尾必须删除隔离库；SQLite 句柄关闭后再删，失败要可见（不许静默留下数据）。
function cleanupTmp() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.rmSync(TMP, { recursive: true, force: true });
    } catch {
      /* 句柄尚未释放时重试 */
    }
    if (!fs.existsSync(TMP)) return true;
  }
  console.log(`WARN  临时目录未能完全清理：${TMP}`);
  return false;
}
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.DATA_DIR = TMP;
process.env.UPLOADS_DIR = path.join(TMP, 'uploads');
process.env.PRIVATE_ICONS_DIR = path.join(TMP, 'private-icons');
process.env.VISITOR_AVATAR_DIR = path.join(TMP, 'visitor-avatars');
process.env.TRUST_PROXY = '1';
process.env.VISITOR_CREATE_RATE_MAX = '500';
process.env.VISITOR_RESTORE_RATE_MAX = '500';
// 本文件重点验证「补发」的两道限流：接口调用上限 6 次/窗口，口令错误沿用登录阈值 5 次。
process.env.ADMIN_REISSUE_RATE_MAX = '6';
process.env.ADMIN_REISSUE_RATE_WINDOW_MINUTES = '60';
process.env.LOGIN_MAX_FAILURES = '5';

const { initDb, q, closeDb } = require('../server/db');
const { hashPassword } = require('../server/security');
const audit = require('../server/audit');
const app = require('../server/app');
const recoveryFile = require('../public/assets/recovery-file.js');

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
const ADMIN_A = 'reissue-admin-a';
const ADMIN_B = 'reissue-admin-b';
const ADMIN_PASSWORD = 'Reissue-Admin-2026';
for (const username of [ADMIN_A, ADMIN_B]) {
  q.run(
    'INSERT INTO admins (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)',
    username,
    hashPassword(ADMIN_PASSWORD),
    now,
    now
  );
}
const seedCategory = q.get('SELECT id FROM categories ORDER BY id ASC LIMIT 1');
const CATEGORY_ID = seedCategory ? seedCategory.id : 1;
const resourceRow = q.run(
  `INSERT INTO resources (type, name, summary, description, url, platform, version, category_id, tags, featured, status, created_at, updated_at)
   VALUES ('website', ?, '摘要', '描述正文', 'https://example.com/reissue', NULL, '', ?, '[]', 0, 'published', ?, ?)`,
  '补发凭证测试资源',
  CATEGORY_ID,
  now,
  now
);
const RESOURCE_ID = Number(resourceRow.lastInsertRowid);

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

function cookieHeader(jar) {
  return Array.from(jar.entries())
    .filter(([name, value]) => name && value)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
}
function absorbCookies(jar, headers) {
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [headers.get('set-cookie') || ''];
  for (const raw of list) {
    const pair = String(raw).split(';')[0];
    const index = pair.indexOf('=');
    if (index > 0) jar.set(pair.slice(0, index), pair.slice(index + 1));
  }
}

async function adminLogin(username) {
  await listening;
  const jar = new Map();
  const boot = await fetch(`${base()}/api/admin/session`);
  absorbCookies(jar, boot.headers);
  const anonCsrf = jar.get('csrf') || '';
  assert(anonCsrf, '应下发匿名 CSRF cookie');
  const res = await fetch(`${base()}/api/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-csrf-token': anonCsrf, cookie: cookieHeader(jar) },
    body: JSON.stringify({ username, password: ADMIN_PASSWORD }),
  });
  absorbCookies(jar, res.headers);
  const body = await res.json();
  assert(res.status === 200, `管理员登录失败 ${res.status} ${JSON.stringify(body).slice(0, 160)}`);
  return { jar, cookie: cookieHeader(jar), csrf: jar.get('csrf') };
}

async function request(session, method, url, body, options = {}) {
  const headers = Object.assign(
    { 'content-type': 'application/json', cookie: session.cookie, 'x-csrf-token': session.csrf },
    options.headers || {}
  );
  if (options.cookie !== undefined) headers.cookie = options.cookie;
  if (options.csrf !== undefined) headers['x-csrf-token'] = options.csrf;
  const res = await fetch(base() + url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 非 JSON 保留 null */
  }
  return { status: res.status, json, text, headers: res.headers, setCookies: res.headers.getSetCookie() };
}
const errCode = (res) => (res.json && res.json.error ? res.json.error.code : undefined);

let identityCounter = 0;
async function createIdentity(nicknamePrefix = '补发测试') {
  identityCounter += 1;
  const res = await request(
    { cookie: '', csrf: '' },
    'POST',
    '/api/visitor/identities',
    { nickname: `${nicknamePrefix}${String(identityCounter).padStart(2, '0')}`, bio: '补发前已有简介' }
  );
  assertEqual(res.status, 201, '创建身份状态');
  const raw = res.setCookies.find((item) => item.startsWith('visitor_sid=')) || '';
  const row = q.get('SELECT id FROM visitors WHERE public_id = ?', res.json.visitor.publicId);
  assert(row, '访客身份应已入库');
  return {
    id: row.id,
    publicId: res.json.visitor.publicId,
    nickname: res.json.visitor.nickname,
    recovery: res.json.recovery,
    cookie: raw.split(';')[0],
  };
}

async function restore(code) {
  return request({ cookie: '', csrf: '' }, 'POST', '/api/visitor/restore', { recovery: code });
}
async function visitorSession(cookie) {
  return request({ cookie: '', csrf: '' }, 'GET', '/api/visitor/session', undefined, { cookie });
}
const REISSUE_URL = (id) => `/api/admin/visitors/${id}/recovery`;
const FORMATTED = /^([a-f0-9]{8}-){7}[a-f0-9]{8}$/;
const normalized = (value) => String(value || '').replace(/-/g, '').toLowerCase();

function clearReissueRate() {
  q.run("DELETE FROM comment_rate WHERE key LIKE 'admin-reissue|%'");
}
function clearPasswordRate() {
  q.run("DELETE FROM login_attempts WHERE key LIKE '%|reissue|%'");
}
function credentialHash(visitorId) {
  const row = q.get('SELECT hash FROM visitor_credentials WHERE visitor_id = ?', visitorId);
  return row ? row.hash : null;
}
function successAuditCount() {
  return q.get("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'visitor.recoveryReissue'").n;
}

let adminA = null;
let adminB = null;

(async () => {
  await listening;
  adminA = await adminLogin(ADMIN_A);
  adminB = await adminLogin(ADMIN_B);

  const target = await createIdentity('补发目标');
  const other = await createIdentity('旁观身份');
  const banned = await createIdentity('封禁身份');
  q.run("UPDATE visitors SET status = 'banned', banned_at = ? WHERE id = ?", now, banned.id);
  // 补发前先放一条收藏，验证凭证替换不会波及身份资料与关联数据。
  q.run(
    'INSERT INTO visitor_favorites (visitor_id, resource_id, saved_name, created_at) VALUES (?, ?, ?, ?)',
    target.id,
    RESOURCE_ID,
    '补发前收藏',
    now
  );
  const targetRowBefore = q.get('SELECT * FROM visitors WHERE id = ?', target.id);
  const targetSessionCountBefore = q.get('SELECT COUNT(*) AS n FROM visitor_sessions WHERE visitor_id = ?', target.id).n;
  const hashBefore = credentialHash(target.id);

  await check('R2 未登录 401、缺 CSRF 403、跨源 403：凭证 hash 均不变', async () => {
    clearReissueRate();
    clearPasswordRate();
    const noLogin = await request({ cookie: '', csrf: '' }, 'POST', REISSUE_URL(target.id), {
      currentPassword: ADMIN_PASSWORD,
      note: '未登录尝试',
    });
    assertEqual(noLogin.status, 401, '未登录状态');
    const noCsrf = await request(adminA, 'POST', REISSUE_URL(target.id), { currentPassword: ADMIN_PASSWORD, note: '缺 CSRF' }, { csrf: '' });
    assertEqual(noCsrf.status, 403, '缺 CSRF 状态');
    assertEqual(errCode(noCsrf), 'CSRF_FAILED', 'CSRF 错误码');
    const cross = await request(adminA, 'POST', REISSUE_URL(target.id), { currentPassword: ADMIN_PASSWORD, note: '跨源' }, {
      headers: { origin: 'https://evil.example' },
    });
    assertEqual(cross.status, 403, '跨源状态');
    assertEqual(errCode(cross), 'CROSS_ORIGIN_BLOCKED', '跨源错误码');
    assertEqual(credentialHash(target.id), hashBefore, '被拒绝的请求不得改凭证');
    assertEqual(successAuditCount(), 0, '被拒绝的请求不得写成功审计');
  });

  await check('R2 管理员密码错误 403（会话仍有效，前端不会误退出）、不回显密码、不写成功审计、凭证不变', async () => {
    clearReissueRate();
    clearPasswordRate();
    const res = await request(adminA, 'POST', REISSUE_URL(target.id), { currentPassword: 'Wrong-Admin-Pass-2026', note: '密码错误' });
    assertEqual(res.status, 403, '状态');
    assertEqual(errCode(res), 'INVALID_CREDENTIALS', '错误码');
    assert(!res.text.includes('Wrong-Admin-Pass-2026'), '回复不得回显管理员密码');
    assertEqual(credentialHash(target.id), hashBefore, '密码错误不得改凭证');
    assertEqual(successAuditCount(), 0, '密码错误不得写成功审计');
    clearPasswordRate();
  });

  await check('R2 参数校验：缺原因/原因超长/缺密码 400、非法 ID 400、未知 ID 404', async () => {
    clearReissueRate();
    clearPasswordRate();
    const missingNote = await request(adminA, 'POST', REISSUE_URL(target.id), { currentPassword: ADMIN_PASSWORD });
    assertEqual(missingNote.status, 400, '缺原因状态');
    assertEqual(missingNote.json.error.details.field, 'note', '缺原因字段');
    const longNote = await request(adminA, 'POST', REISSUE_URL(target.id), { currentPassword: ADMIN_PASSWORD, note: 'x'.repeat(201) });
    assertEqual(longNote.status, 400, '原因超长状态');
    const missingPassword = await request(adminA, 'POST', REISSUE_URL(target.id), { note: '缺密码' });
    assertEqual(missingPassword.status, 400, '缺密码状态');
    assertEqual(missingPassword.json.error.details.field, 'currentPassword', '缺密码字段');
    const invalidId = await request(adminA, 'POST', REISSUE_URL('0'), { currentPassword: ADMIN_PASSWORD, note: '非法 ID' });
    assertEqual(invalidId.status, 400, '非法 ID 状态');
    const unknownId = await request(adminA, 'POST', REISSUE_URL('999999'), { currentPassword: ADMIN_PASSWORD, note: '未知 ID' });
    assertEqual(unknownId.status, 404, '未知 ID 状态');
    assertEqual(credentialHash(target.id), hashBefore, '校验失败不得改凭证');
  });

  await check('R2 先校验口令再载入目标：错误密码 + 不存在/非法 ID 返回 403，不泄漏目标存在性', async () => {
    clearReissueRate();
    clearPasswordRate();
    const missingTarget = await request(adminA, 'POST', REISSUE_URL('999999'), {
      currentPassword: 'Wrong-Admin-Pass-2026',
      note: '错误口令探测不存在目标',
    });
    clearPasswordRate();
    const invalidTarget = await request(adminA, 'POST', REISSUE_URL('0'), {
      currentPassword: 'Wrong-Admin-Pass-2026',
      note: '错误口令探测非法目标',
    });
    clearPasswordRate();
    assertEqual(missingTarget.status, 403, '错误密码 + 不存在 ID 应为 403（而非 404）');
    assertEqual(invalidTarget.status, 403, '错误密码 + 非法 ID 应为 403（而非 400）');
    assertEqual(errCode(missingTarget), 'INVALID_CREDENTIALS', '错误码');
    assertEqual(errCode(invalidTarget), 'INVALID_CREDENTIALS', '错误码');
    assert(!missingTarget.text.includes('999999'), '错误不得回显目标 ID');
  });

  await check('R2 封禁身份 403 安全拒绝，凭证不变', async () => {
    clearReissueRate();
    clearPasswordRate();
    const bannedHash = credentialHash(banned.id);
    const res = await request(adminA, 'POST', REISSUE_URL(banned.id), { currentPassword: ADMIN_PASSWORD, note: '封禁身份' });
    assertEqual(res.status, 403, '状态');
    assertEqual(errCode(res), 'VISITOR_BANNED', '错误码');
    assertEqual(credentialHash(banned.id), bannedHash, '封禁身份不得改凭证');
  });

  let firstNew = null;
  await check('R3+R4 成功补发：200、no-store、格式合法、旧凭证失效、新凭证恢复同一身份、旧会话保留、资料/收藏/其他身份不受影响、库内只有 hash', async () => {
    clearReissueRate();
    clearPasswordRate();
    const res = await request(adminA, 'POST', REISSUE_URL(target.id), { currentPassword: ADMIN_PASSWORD, note: '对方换手机，已核对昵称与公开 ID' });
    assertEqual(res.status, 200, `状态：${res.text.slice(0, 200)}`);
    const cache = String(res.headers.get('cache-control') || '');
    assert(/no-store/.test(cache), `应 Cache-Control: no-store，实际 ${cache}`);
    const recovery = res.json && res.json.recovery;
    assert(typeof recovery === 'string' && FORMATTED.test(recovery), '应返回 8×8 恢复凭证');
    assertEqual(res.json.visitor.publicId, target.publicId, '应回传同一身份的公开 ID');
    firstNew = recovery;
    const sessionsBeforeRestore = q.get('SELECT COUNT(*) AS n FROM visitor_sessions WHERE visitor_id = ?', target.id).n;

    const oldTry = await restore(target.recovery);
    assertEqual(oldTry.status, 401, '旧凭证应失效');
    const newTry = await restore(recovery);
    assertEqual(newTry.status, 201, '新凭证应可恢复');
    assertEqual(newTry.json.visitor.publicId, target.publicId, '新凭证应恢复同一身份');

    const stillLoggedIn = await visitorSession(target.cookie);
    assertEqual(stillLoggedIn.status, 200, '原设备会话状态');
    assertEqual(stillLoggedIn.json.visitor && stillLoggedIn.json.visitor.publicId, target.publicId, '原设备会话应保持登录');

    const rowAfter = q.get('SELECT * FROM visitors WHERE id = ?', target.id);
    const stripTime = (row) => {
      const copy = { ...row };
      delete copy.updated_at;
      return copy;
    };
    assertEqual(JSON.stringify(stripTime(rowAfter)), JSON.stringify(stripTime(targetRowBefore)), '身份资料不得被补发改动');
    assertEqual(
      q.get('SELECT COUNT(*) AS n FROM visitor_favorites WHERE visitor_id = ?', target.id).n,
      1,
      '收藏应保留'
    );
    assertEqual(
      q.get('SELECT COUNT(*) AS n FROM visitor_sessions WHERE visitor_id = ?', target.id).n,
      sessionsBeforeRestore + 1,
      '只应新增“新凭证恢复”这一条会话，既有会话全部保留'
    );
    assert(targetSessionCountBefore >= 1, '补发前应已有登录会话');
    assertEqual(q.get('SELECT COUNT(*) AS n FROM visitor_credentials WHERE visitor_id = ?', target.id).n, 1, '凭证表应只有一行');

    const hashAfter = credentialHash(target.id);
    prettyAssertHash(hashAfter, recovery);

    const otherTry = await restore(other.recovery);
    assertEqual(otherTry.status, 201, '其他身份凭证不应受影响');
    assertEqual(otherTry.json.visitor.publicId, other.publicId, '其他身份应恢复为自身');
  });

  function prettyAssertHash(hashAfter, recovery) {
    assert(hashAfter && hashAfter !== normalized(recovery), '库内不得明文存凭证');
    const expected = crypto.createHash('sha256').update(`visitor-recovery|${normalized(recovery)}`).digest('hex');
    assertEqual(hashAfter, expected, '库内应为带域分隔的 sha256');
    const dump = JSON.stringify(q.all('SELECT * FROM visitor_credentials WHERE visitor_id = ?', target.id));
    assert(!dump.includes(normalized(recovery)), '凭证明文不得出现在凭证表');
  }

  await check('R3+R6 专用审计：记录管理员、公开 ID、原因与动作，后台修改记录可读，且不含凭证/密码', async () => {
    const rows = q.all("SELECT * FROM audit_logs WHERE action = 'visitor.recoveryReissue' ORDER BY id ASC");
    assertEqual(rows.length, 1, '应只有一条成功补发审计');
    const row = rows[0];
    assertEqual(row.actor, ADMIN_A, '应记录真实管理员');
    assertEqual(row.actor_type, 'admin', 'actor_type');
    assertEqual(row.source, 'admin', 'source');
    const changes = JSON.parse(row.changes);
    assertEqual(changes.publicId, target.publicId, '应记录目标公开 ID');
    assertEqual(changes.visitorId, target.id, '应记录目标内部 ID');
    assertEqual(changes.note, '对方换手机，已核对昵称与公开 ID', '应记录补发原因');
    const text = row.changes;
    assert(!text.includes(normalized(firstNew)), '审计不得含凭证');
    assert(!text.includes(ADMIN_PASSWORD), '审计不得含管理员密码');
    assert(!text.includes('currentPassword'), '审计不得回声密码字段');

    const listed = await request(adminA, 'GET', '/api/admin/audit?action=visitor.recoveryReissue&pageSize=20', undefined);
    assertEqual(listed.status, 200, '审计列表状态');
    const serialized = JSON.stringify(listed.json);
    assert(!serialized.includes(normalized(firstNew)), '审计接口不得返回凭证');
    assert(serialized.includes(target.publicId), '审计接口应能读到目标公开 ID');
    assertEqual(
      q.get("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'visitor.recovery'").n,
      0,
      '管理员补发不得复用用户自助的 visitor.recovery'
    );
  });

  await check('R3 重复补发：第二次后第一次新凭证失效，只保留最新有效；旧会话仍不受影响', async () => {
    clearReissueRate();
    clearPasswordRate();
    const res = await request(adminA, 'POST', REISSUE_URL(target.id), { currentPassword: ADMIN_PASSWORD, note: '第二次补发（对方又换了设备）' });
    assertEqual(res.status, 200, '第二次补发状态');
    const second = res.json.recovery;
    assert(FORMATTED.test(second), '第二次凭证格式');
    assert(second !== firstNew, '每次补发都应生成新凭证');
    assertEqual((await restore(firstNew)).status, 401, '第一次补发的新凭证应失效');
    const latest = await restore(second);
    assertEqual(latest.status, 201, '最新凭证应可恢复');
    assertEqual(latest.json.visitor.publicId, target.publicId, '最新凭证恢复同一身份');
    const still = await visitorSession(target.cookie);
    assertEqual(still.json.visitor && still.json.visitor.publicId, target.publicId, '既有登录设备仍保持登录');
    assertEqual(successAuditCount(), 2, '每次成功补发都应有审计');
    firstNew = second;
  });

  await check('R4 GET/HEAD 不生成凭证、不改 hash，只接受 POST', async () => {
    clearReissueRate();
    const hashNow = credentialHash(target.id);
    for (const method of ['GET', 'HEAD']) {
      const res = await request(adminA, method, REISSUE_URL(target.id), undefined);
      assertEqual(res.status, 404, `${method} 应 404`);
    }
    assertEqual(credentialHash(target.id), hashNow, 'GET/HEAD 不得改凭证');
    assertEqual(successAuditCount(), 2, 'GET/HEAD 不得写审计');
  });

  await check('R3 事务失败整体回滚：审计写入失败时凭证 hash 不变', async () => {
    clearReissueRate();
    clearPasswordRate();
    const hashNow = credentialHash(target.id);
    const auditsNow = successAuditCount();
    audit.ACTIONS.delete('visitor.recoveryReissue');
    try {
      const res = await request(adminA, 'POST', REISSUE_URL(target.id), { currentPassword: ADMIN_PASSWORD, note: '回滚测试' });
      assertEqual(res.status, 500, '审计失败应返回 500');
    } finally {
      audit.ACTIONS.add('visitor.recoveryReissue');
    }
    assertEqual(credentialHash(target.id), hashNow, '事务失败必须回滚凭证替换');
    assertEqual(successAuditCount(), auditsNow, '事务失败不得留下审计');
  });

  await check('R2 管理员密码错误限流：连续错误后 429 + Retry-After，且不生成凭证', async () => {
    clearReissueRate();
    clearPasswordRate();
    const hashNow = credentialHash(target.id);
    for (let i = 0; i < 5; i += 1) {
      clearReissueRate();
      const res = await request(adminA, 'POST', REISSUE_URL(target.id), { currentPassword: `Wrong-${i}-2026`, note: `错误尝试 ${i}` });
      assertEqual(res.status, 403, `第 ${i + 1} 次错误应是 403`);
      assertEqual(credentialHash(target.id), hashNow, '密码错误不得改凭证');
    }
    clearReissueRate();
    const blocked = await request(adminA, 'POST', REISSUE_URL(target.id), { currentPassword: 'Wrong-5-2026', note: '第 6 次错误' });
    assertEqual(blocked.status, 429, '超限状态');
    assertEqual(errCode(blocked), 'TOO_MANY_ATTEMPTS', '应命中口令错误限流');
    assert(Number(blocked.headers.get('retry-after')) > 0, '应带 Retry-After');
    assertEqual(credentialHash(target.id), hashNow, '限流期间不得改凭证');
    clearPasswordRate();
  });

  await check('R2 接口调用限流：同一管理员超限后 429 + Retry-After，且不生成新凭证', async () => {
    clearReissueRate();
    clearPasswordRate();
    let latest = null;
    for (let i = 1; i <= 6; i += 1) {
      const res = await request(adminB, 'POST', REISSUE_URL(target.id), { currentPassword: ADMIN_PASSWORD, note: `接口限流测试 ${i}` });
      assertEqual(res.status, 200, `第 ${i} 次应成功（上限 6）`);
      latest = res.json.recovery;
    }
    const auditsNow = successAuditCount();
    const blocked = await request(adminB, 'POST', REISSUE_URL(target.id), { currentPassword: ADMIN_PASSWORD, note: '超限尝试' });
    assertEqual(blocked.status, 429, '超限状态');
    assertEqual(errCode(blocked), 'TOO_MANY_REQUESTS', '应命中接口限流');
    assert(Number(blocked.headers.get('retry-after')) > 0, '应带 Retry-After');
    assertEqual(successAuditCount(), auditsNow, '被限流的请求不得写审计');
    const still = await restore(latest);
    assertEqual(still.status, 201, '被限流不应使最新凭证失效');
    assertEqual(still.json.visitor.publicId, target.publicId, '最新凭证仍对应同一身份');
    firstNew = latest;
    clearReissueRate();
  });

  await check('R4 列表接口与回复不含凭证明文；下载文件可被 recovery-file.js 解析回同一凭证', async () => {
    clearReissueRate();
    clearPasswordRate();
    const res = await request(adminA, 'POST', REISSUE_URL(target.id), { currentPassword: ADMIN_PASSWORD, note: '下载格式兼容测试' });
    assertEqual(res.status, 200, '状态');
    const recovery = res.json.recovery;
    const list = await request(adminA, 'GET', '/api/admin/visitors?pageSize=50', undefined);
    assertEqual(list.status, 200, '列表状态');
    assert(!JSON.stringify(list.json).includes(normalized(recovery)), '访客列表不得返回凭证');
    const displayed = recovery.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/(.{8})(?=.)/g, '$1-');
    // 与后台「下载 .txt」同模板，验证 public/assets/recovery-file.js 能解析回同一凭证。
    const fileText =
      `拾用 · 访客身份恢复凭证（管理员补发）\n网站：http://127.0.0.1\n昵称：${target.nickname}\n\n` +
      `${displayed}\n\n在网站右上角选择“恢复身份”，可导入本文件或粘贴凭证。\n`;
    assertEqual(recoveryFile.parse(fileText), displayed, '恢复文件应可解析回同一凭证');
    const restored = await restore(recovery);
    assertEqual(restored.status, 201, '凭证应可恢复');
  });

  await check('R5 前端静态守卫：确认弹窗、结果弹窗、密码框、只读凭证、关闭清理与文件兼容', async () => {
    const html = fs.readFileSync(path.join(ROOT, 'public/admin.html'), 'utf8');
    const js = fs.readFileSync(path.join(ROOT, 'public/assets/admin.js'), 'utf8');
    assert(html.includes('id="visitor-reissue-modal"'), '应有确认弹窗');
    assert(html.includes('id="visitor-reissue-result-modal"'), '应有结果弹窗');
    assert(html.includes('id="visitor-reissue-password" type="password"'), '应要求管理员密码');
    assert(html.includes('id="visitor-reissue-note"'), '应要求补发原因');
    assert(/id="visitor-reissue-credential"[^>]*readonly/.test(html), '凭证应只读');
    assert(html.includes('下载 .txt'), '应提供下载恢复文件');
    assert(js.includes('revokeObjectURL'), '应撤销 object URL');
    assert(js.includes('reissueAttemptSeq'), '应有请求代次以丢弃迟到响应');
    assert(js.includes('reissueState.suppressCloseClear'), '成功接力应使用显式标记而非其它弹窗 open 状态');
    const visitorsSrc = fs.readFileSync(path.join(ROOT, 'server/visitors.js'), 'utf8');
    assert(visitorsSrc.includes("action: 'visitor.recoveryReissue'"), '管理员补发应使用独立审计动作');
    assert(visitorsSrc.includes("action: 'visitor.recovery'"), '用户自助再生成仍保留原审计动作');
    assert(!/localStorage[^\n]{0,120}(recovery|凭)/i.test(js), '凭证不得写入 localStorage');
    assert(!/sessionStorage[^\n]{0,120}(recovery|凭)/i.test(js), '凭证不得写入 sessionStorage');
    assert(!/console\.(log|info|warn|debug)\([^\n]{0,120}recovery/i.test(js), '控制台不得输出凭证');
    assert(js.includes("button.disabled = true"), '封禁身份的补发按钮应禁用');
    assert(js.includes("button.title = '已封禁身份不可补发恢复凭证'"), '禁用时应说明原因');
    assert(js.includes('请勿重复提交'), '网络不确定时应提示勿重试');
    assert(js.includes("submit.disabled = true"), '提交应防重复');
    const routes = fs.readFileSync(path.join(ROOT, 'server/routes/admin.js'), 'utf8');
    assert(routes.includes("'/visitors/:id/recovery'"), '应注册 POST 补发路由');
    assert(routes.includes("Cache-Control', 'no-store"), '成功响应应 no-store');
  });

  await listening;
  server.close();
  closeDb();
  cleanupTmp();
  console.log(`\n${checks - failures}/${checks} 项通过`);
  if (failures > 0) process.exitCode = 1;
})().catch((error) => {
  console.error('测试运行失败', error);
  try {
    server.close();
    closeDb();
  } catch {
    /* 收尾失败忽略 */
  }
  cleanupTmp();
  process.exit(1);
});