'use strict';

const crypto = require('node:crypto');
const { clientIp } = require('./client-ip');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const config = require('./config');
const { q, transaction } = require('./db');
const { httpError, notFound } = require('./errors');
const { recordAudit } = require('./audit');
const {
  verifyPassword,
  checkLoginRate,
  recordLoginFailure,
  clearLoginFailures,
} = require('./security');

/**
 * 免注册访客身份（第十轮 V1–V9）。
 *
 * 设计要点：
 * - 身份 = 唯一昵称 + 头像 + 简介，没有密码/邮箱；浏览器里只有 256 位随机会话值，
 *   服务端存 sha256，cookie HttpOnly + SameSite=Lax + 固定 Path，与管理员 cookie 完全隔离。
 * - 昵称唯一键 = NFKC + 大小写折叠 + 空白压缩；展示名保留原样（只做必要去空白）。
 * - 恢复凭证只在创建/再生成时返回一次明文，库里只存带域分隔的 sha256。
 * - 头像走独立目录与独立配额，不复用资源图标上传权限。
 * - 游客模式不建数据库身份；留言必须由服务端会话判定 visitor_id，客户端传什么都不采信。
 */

const NICKNAME_MIN = 2;
const NICKNAME_MAX = 20;
const BIO_MAX = 100;
const REISSUE_NOTE_MAX = 200;
const AVATAR_MAX_BYTES = config.visitorAvatarMaxBytes;
const AVATAR_MAX_SIDE = 4096;
const AVATAR_MAX_PIXELS = 4096 * 4096;
const AVATAR_MIMES = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpeg'],
  ['image/webp', 'webp'],
]);
const BUILTIN_AVATARS = [
  'orbit',
  'grid',
  'wave',
  'prism',
  'leaf',
  'spark',
  'ring',
  'stack',
];

// 冒名与官方保留名（比较用规范化键，含空格/大小写/全角变体）。
const RESERVED_NICKNAMES = [
  '游客',
  '游客身份',
  '管理员',
  '站长',
  '官方',
  '拾用',
  '拾用官方',
  '拾用团队',
  '系统',
  '客服',
  'admin',
  'administrator',
  'moderator',
  'root',
  'system',
  'support',
  'shiyong',
  'official',
];

const VISITOR_COOKIE = 'visitor_sid';
const VISITOR_SESSION_DAYS = Math.max(1, Math.round(config.visitorSessionTtlMs / (24 * 60 * 60 * 1000)));

// ---------------------------------------------------------------------------
// 目录与文件
// ---------------------------------------------------------------------------

const avatarRoot = () => config.visitorAvatarDir;
const avatarStagingDir = () => path.join(avatarRoot(), 'staging');

function ensureAvatarDirs() {
  fs.mkdirSync(avatarRoot(), { recursive: true });
  fs.mkdirSync(avatarStagingDir(), { recursive: true });
}

function safeAvatarFile(name) {
  return typeof name === 'string' && /^[a-f0-9]{32}\.(webp|png|jpe?g)$/i.test(name);
}

// ---------------------------------------------------------------------------
// 昵称、简介
// ---------------------------------------------------------------------------

function codePointLength(text) {
  return Array.from(text).length;
}

/** 控制字符、零宽字符、方向控制符一律拒绝（不是静默删除）。 */
const FORBIDDEN_CHARS = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/;

function foldNickname(text) {
  return text
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeNickname(raw) {
  if (typeof raw !== 'string') {
    throw httpError(400, 'VALIDATION_ERROR', '昵称必须是文本', { field: 'nickname' });
  }
  if (FORBIDDEN_CHARS.test(raw)) {
    throw httpError(400, 'NICKNAME_INVALID_CHARS', '昵称不能包含控制字符或零宽字符', { field: 'nickname' });
  }
  const display = raw.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const length = codePointLength(display);
  if (length < NICKNAME_MIN) {
    throw httpError(400, 'VALIDATION_ERROR', `昵称至少 ${NICKNAME_MIN} 个字符`, { field: 'nickname' });
  }
  if (length > NICKNAME_MAX) {
    throw httpError(400, 'VALIDATION_ERROR', `昵称最多 ${NICKNAME_MAX} 个字符`, { field: 'nickname' });
  }
  const key = foldNickname(raw);
  if (!key) {
    throw httpError(400, 'VALIDATION_ERROR', '请填写昵称', { field: 'nickname' });
  }
  if (RESERVED_NICKNAMES.includes(key)) {
    throw httpError(400, 'NICKNAME_RESERVED', '这个昵称是保留名，请换一个', { field: 'nickname' });
  }
  return { display, key };
}

function normalizeBio(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw httpError(400, 'VALIDATION_ERROR', '简介必须是文本', { field: 'bio' });
  }
  const text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  if (codePointLength(text) > BIO_MAX) {
    throw httpError(400, 'VALIDATION_ERROR', `简介最多 ${BIO_MAX} 个字符`, { field: 'bio' });
  }
  return text;
}

function nicknameKeyOf(nickname) {
  return foldNickname(String(nickname || ''));
}

// ---------------------------------------------------------------------------
// 头像：默认几何（客户端按 publicId 生成）、站内原创、上传
// ---------------------------------------------------------------------------

function normalizeAvatarChoice(payload = {}) {
  const kind = String(payload.avatarKind || payload.kind || 'auto');
  if (kind === 'auto') return { kind: 'auto', key: '', token: '' };
  if (kind === 'builtin') {
    const key = String(payload.avatarKey || payload.key || '');
    if (!BUILTIN_AVATARS.includes(key)) {
      throw httpError(400, 'AVATAR_INVALID', '站内头像无效', { field: 'avatarKey' });
    }
    return { kind: 'builtin', key, token: '' };
  }
  if (kind === 'upload') {
    const token = String(payload.avatarToken || payload.token || '');
    if (!/^[a-f0-9]{32}$/.test(token)) {
      throw httpError(400, 'INVALID_AVATAR_TOKEN', '头像凭证无效，请重新选择图片', { field: 'avatarToken' });
    }
    return { kind: 'upload', key: '', token };
  }
  throw httpError(400, 'AVATAR_INVALID', '头像类型无效', { field: 'avatarKind' });
}

function avatarUrlFor(kind, key, file, publicId) {
  if (kind === 'upload' && file) return `/media/visitors/${file}`;
  if (kind === 'builtin' && key) return `/assets/visitor-avatars/${key}.svg`;
  // 默认几何头像：按 public_id 稳定选择，同一个身份永远得到同一张
  if (publicId) {
    const digest = crypto.createHash('sha256').update(String(publicId)).digest();
    return `/assets/visitor-avatars/${BUILTIN_AVATARS[digest[0] % BUILTIN_AVATARS.length]}.svg`;
  }
  return '';
}

function publicAvatarUrl(visitor) {
  if (!visitor) return '';
  return avatarUrlFor(visitor.avatar_kind, visitor.avatar_key, visitor.avatar_file, visitor.public_id);
}

function ensureActive(visitor) {
  if (!visitor || visitor.status !== 'active') {
    throw httpError(403, 'VISITOR_BANNED', '该身份已被封禁，无法继续操作');
  }
  return visitor;
}

function visitorPublicCard(row) {
  return {
    publicId: row.public_id,
    nickname: row.nickname,
    bio: row.bio || '',
    avatarUrl: publicAvatarUrl(row),
    createdAt: row.created_at,
  };
}

function visitorSelf(row) {
  return {
    ...visitorPublicCard(row),
    status: row.status,
    // 第十二轮：新身份首次欢迎是否仍待展示。老身份恒为 false。
    welcomePending: Number(row.welcome_pending || 0) === 1,
  };
}

function memberCard(row) {
  return { publicId: row.public_id, nickname: row.nickname, avatarUrl: publicAvatarUrl(row), bio: row.bio || '' };
}

function listMemberDirectory(params = {}) {
  const query = String(params.q || '').trim().normalize('NFKC').slice(0, 80);
  const where = query ? "status = 'active' AND nickname LIKE ? ESCAPE ?" : "status = 'active'";
  const args = query ? ['%' + query.replace(/[\\%_]/g, '\\$&') + '%', '\\'] : [];
  const pageSize = 12;
  const total = q.get(`SELECT COUNT(*) AS n FROM visitors WHERE ${where}`, ...args).n;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const parsed = Number.parseInt(String(params.page || '1'), 10);
  const page = Math.min(totalPages, Number.isFinite(parsed) ? Math.max(1, parsed) : 1);
  const rows = q.all(
    `SELECT public_id, nickname, bio, avatar_kind, avatar_key, avatar_file
       FROM visitors WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
    ...args, pageSize, (page - 1) * pageSize
  );
  return { items: rows.map(memberCard), total, page, pageSize, totalPages };
}

// ---------------------------------------------------------------------------
// 会话与 CSRF
// ---------------------------------------------------------------------------

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

function purgeVisitorSessions(now = Date.now()) {
  q.run('DELETE FROM visitor_sessions WHERE expires_at <= ?', now);
}

function createVisitorSession(visitorId, req) {
  purgeVisitorSessions();
  const token = randomToken(32);
  const csrf = randomToken(24);
  const now = Date.now();
  const expiresAt = now + config.visitorSessionTtlMs;
  q.run(
    'INSERT INTO visitor_sessions (id, visitor_id, csrf, created_at, expires_at, ip_tag) VALUES (?, ?, ?, ?, ?, ?)',
    sha256(`visitor-session|${token}`),
    visitorId,
    csrf,
    now,
    expiresAt,
    ipTag(req)
  );
  return { token, csrf, expiresAt };
}

function getVisitorSession(req) {
  const cookies = parseCookies(req);
  const token = cookies[VISITOR_COOKIE];
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const row = q.get(
    `SELECT s.id AS session_id, s.csrf, s.expires_at, v.*
       FROM visitor_sessions s JOIN visitors v ON v.id = s.visitor_id
      WHERE s.id = ?`,
    sha256(`visitor-session|${token}`)
  );
  if (!row) return null;
  if (Number(row.expires_at) <= Date.now()) {
    q.run('DELETE FROM visitor_sessions WHERE id = ?', row.session_id);
    return null;
  }
  return { session: { id: row.session_id, csrf: row.csrf, expiresAt: Number(row.expires_at) }, visitor: row };
}

function destroyVisitorSession(req) {
  const cookies = parseCookies(req);
  const token = cookies[VISITOR_COOKIE];
  if (!token) return 0;
  const result = q.run('DELETE FROM visitor_sessions WHERE id = ?', sha256(`visitor-session|${token}`));
  return result.changes || 0;
}

function parseCookies(req) {
  const header = String((req.headers && req.headers.cookie) || '');
  const out = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    out[key] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function visitorCookie(token, maxAgeSeconds) {
  const parts = [
    `${VISITOR_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (config.cookieSecure || config.production) parts.push('Secure');
  return parts.join('; ');
}

function clearVisitorCookie() {
  const parts = [`${VISITOR_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (config.cookieSecure || config.production) parts.push('Secure');
  return parts.join('; ');
}

/** 同源校验：与后台留言一致的 Origin/Referer 判断。 */
function requireSameOrigin(req) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
  const host = String(req.headers.host || '');
  const candidates = [req.headers.origin, req.headers.referer].filter(Boolean);
  if (!host || !candidates.length) return;
  const ok = candidates.every((raw) => {
    try {
      return new URL(String(raw)).host === host;
    } catch {
      return false;
    }
  });
  if (!ok) throw httpError(403, 'CROSS_ORIGIN_BLOCKED', '跨站请求被拒绝');
}

function requireVisitorCsrf(req, session) {
  const header = String(req.headers['x-csrf-token'] || '');
  const body = req.body && typeof req.body === 'object' ? String(req.body.csrfToken || '') : '';
  const given = header || body;
  if (!given || !session || !safeEqual(given, session.csrf)) {
    throw httpError(403, 'CSRF_FAILED', '安全校验失败，请刷新页面后重试');
  }
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// ---------------------------------------------------------------------------
// 限速（持久、重启不丢；不保存明文 IP）
// ---------------------------------------------------------------------------

function visitorIpTag(req) {
  return ipTag(req).slice(0, 24);
}

let cachedTagSecret = null;

function tagSecret() {
  if (cachedTagSecret) return cachedTagSecret;
  const row = q.get("SELECT value FROM internal_secrets WHERE key = 'visitorTagSecret'");
  if (row && row.value) {
    cachedTagSecret = row.value;
    return cachedTagSecret;
  }
  const secret = randomToken(32);
  const now = new Date().toISOString();
  q.run(
    'INSERT INTO internal_secrets (key, value, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    'visitorTagSecret',
    secret,
    now,
    now
  );
  cachedTagSecret = secret;
  return secret;
}

function hmacTag(label) {
  return crypto.createHmac('sha256', tagSecret()).update(label).digest('hex').slice(0, 32);
}

function ipTag(req) {
  return hmacTag(`visitor-ip|${clientIp(req)}`);
}

function takeRate({ key, max, windowMs, now = Date.now() }) {
  q.run(
    'DELETE FROM comment_rate WHERE key IN (SELECT key FROM comment_rate WHERE expires_at < ? LIMIT 200)',
    now
  );
  const row = q.get('SELECT count, expires_at FROM comment_rate WHERE key = ?', key);
  if (row && Number(row.expires_at) > now && Number(row.count) >= max) {
    return { blocked: true, retryAfterMs: Number(row.expires_at) - now };
  }
  const expiresAt = row && Number(row.expires_at) > now ? Number(row.expires_at) : now + windowMs;
  q.run(
    `INSERT INTO comment_rate (key, count, first_at, expires_at) VALUES (?, 1, ?, ?)
     ON CONFLICT(key) DO UPDATE SET count = count + 1, expires_at = excluded.expires_at`,
    key,
    now,
    expiresAt
  );
  return { blocked: false };
}

function rateByIp(req, scope, max, windowMs) {
  const bucket = Math.floor(Date.now() / Math.max(60 * 1000, windowMs));
  return takeRate({ key: `visitor-${scope}|${hmacTag(`${clientIp(req)}|${bucket}`)}`, max, windowMs });
}

function rateByIdentity(visitorId, scope, max, windowMs) {
  const bucket = Math.floor(Date.now() / Math.max(60 * 1000, windowMs));
  return takeRate({ key: `visitor-${scope}-id|${hmacTag(`${visitorId}|${bucket}`)}`, max, windowMs });
}

// ---------------------------------------------------------------------------
// 恢复凭证
// ---------------------------------------------------------------------------

function formatRecovery(raw) {
  // 便于抄写：8 段 8 位十六进制，去掉分隔符后仍是完整随机值。
  return raw.match(/.{1,8}/g).join('-');
}

function normalizeRecoveryInput(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '');
}

function recoveryHash(raw) {
  return sha256(`visitor-recovery|${normalizeRecoveryInput(raw)}`);
}

function issueRecovery(visitorId) {
  const raw = randomToken(32); // 256 位
  const now = new Date().toISOString();
  q.run(
    `INSERT INTO visitor_credentials (visitor_id, hash, created_at, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(visitor_id) DO UPDATE SET hash = excluded.hash, updated_at = excluded.updated_at`,
    visitorId,
    recoveryHash(raw),
    now,
    now
  );
  return formatRecovery(raw);
}

// ---------------------------------------------------------------------------
// 创建身份
// ---------------------------------------------------------------------------

const AVATAR_STAGE_QUOTA = {
  maxRows: config.visitorAvatarMaxStaged,
};

function sweepAvatarStaging(now = Date.now()) {
  // 先按过期时间清文件与行：过期暂存既占磁盘也会让 token 失效
  const expired = q.all('SELECT token FROM visitor_avatar_stage WHERE expires_at <= ?', now);
  for (const row of expired) {
    removeAvatarStageFiles(row.token);
    q.run('DELETE FROM visitor_avatar_stage WHERE token = ?', row.token);
  }
  const rows = q.all('SELECT token FROM visitor_avatar_stage ORDER BY created_at DESC');
  for (const row of rows.slice(AVATAR_STAGE_QUOTA.maxRows)) {
    removeAvatarStageFiles(row.token);
    q.run('DELETE FROM visitor_avatar_stage WHERE token = ?', row.token);
  }
}

function isRealFile(file) {
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile();
  } catch {
    return false;
  }
}

function removeAvatarStageFiles(token) {
  try {
    const dir = avatarStagingDir();
    for (const suffix of ['', '.json', '.part']) {
      const file = path.join(dir, `${token}${suffix}`);
      if (isRealFile(file)) fs.rmSync(file, { force: true });
    }
    // 实际暂存文件是 <token>.<ext>（webp/png/jpeg），不能只按后缀白名单删
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith(`${token}.`) && !name.startsWith(token)) continue;
      if (!/^[a-f0-9]{32}.[a-z0-9]+$/.test(name) && name !== token) continue;
      const file = path.join(dir, name);
      if (isRealFile(file)) fs.rmSync(file, { force: true });
    }
  } catch {
    /* 清理失败不影响主流程 */
  }
}

async function validateAvatarBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw httpError(400, 'EMPTY_AVATAR', '没有收到图片内容');
  if (buffer.length > AVATAR_MAX_BYTES) {
    throw httpError(413, 'AVATAR_TOO_LARGE', '头像不能超过 2MB');
  }
  let meta;
  try {
    meta = await sharp(buffer, { limitInputPixels: AVATAR_MAX_PIXELS }).metadata();
  } catch {
    throw httpError(415, 'UNSUPPORTED_AVATAR', '无法识别的图片格式，请上传 PNG、JPEG 或 WebP');
  }
  if (!meta.width || !meta.height) throw httpError(415, 'UNSUPPORTED_AVATAR', '无法读取图片尺寸');
  if ((meta.pages || 1) > 1) throw httpError(415, 'ANIMATED_AVATAR', '不支持动画图片，请上传单帧图片');
  if (!['png', 'jpeg', 'webp'].includes(String(meta.format || ''))) {
    throw httpError(415, 'UNSUPPORTED_AVATAR', '只支持 PNG、JPEG 或 WebP 图片');
  }
  if (meta.width > AVATAR_MAX_SIDE || meta.height > AVATAR_MAX_SIDE) {
    throw httpError(413, 'AVATAR_DIMENSIONS', '图片单边不能超过 4096 像素');
  }
  if (meta.width * meta.height > AVATAR_MAX_PIXELS) {
    throw httpError(413, 'AVATAR_DIMENSIONS', '图片像素过大');
  }
  const encoded = await sharp(buffer, { limitInputPixels: AVATAR_MAX_PIXELS })
    .rotate()
    .resize(256, 256, { fit: 'cover', withoutEnlargement: false })
    .webp({ quality: 88 })
    .toBuffer();
  return {
    bytes: encoded,
    width: 256,
    height: 256,
    mime: 'image/webp',
    sha256: crypto.createHash('sha256').update(encoded).digest('hex'),
  };
}

async function stageAvatar(rawBuffer, { scope, owner }) {
  ensureAvatarDirs();
  sweepAvatarStaging();
  const encoded = await validateAvatarBuffer(rawBuffer);
  const token = randomToken(16);
  const fileName = `${token}.webp`;
  const now = Date.now();
  fs.writeFileSync(path.join(avatarStagingDir(), fileName), encoded.bytes);
  q.run(
    `INSERT INTO visitor_avatar_stage (token, scope, owner, file_name, mime, bytes, width, height, sha256, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    token,
    scope,
    owner,
    fileName,
    encoded.mime,
    encoded.bytes.length,
    encoded.width,
    encoded.height,
    encoded.sha256,
    now,
    now + config.visitorAvatarStageTtlMs
  );
  return { token, bytes: encoded.bytes.length, width: encoded.width, height: encoded.height, previewUrl: `/api/visitor/avatar/stage/${token}/preview` };
}

function readAvatarStage(token, scope, owner) {
  if (!/^[a-f0-9]{32}$/.test(String(token || ''))) {
    throw httpError(400, 'INVALID_AVATAR_TOKEN', '头像凭证无效', { field: 'avatarToken' });
  }
  const row = q.get('SELECT * FROM visitor_avatar_stage WHERE token = ?', token);
  if (!row) throw httpError(400, 'AVATAR_TOKEN_EXPIRED', '头像临时文件已过期，请重新选择');
  if (Number(row.expires_at) <= Date.now()) {
    q.run('DELETE FROM visitor_avatar_stage WHERE token = ?', token);
    removeAvatarStageFiles(token);
    throw httpError(400, 'AVATAR_TOKEN_EXPIRED', '头像临时文件已过期，请重新选择');
  }
  if (row.scope !== scope || row.owner !== String(owner)) {
    // 跨会话/跨身份复用一律拒绝，且不透露归属信息
    throw httpError(403, 'AVATAR_TOKEN_INVALID', '头像凭证无效', { field: 'avatarToken' });
  }
  return row;
}

function stagedAvatarFile(token) {
  const row = q.get('SELECT file_name FROM visitor_avatar_stage WHERE token = ?', token);
  if (!row) return null;
  const file = path.join(avatarStagingDir(), row.file_name);
  return isRealFile(file) ? { file, mime: 'image/webp' } : null;
}

function consumeAvatarStage(token) {
  q.run('DELETE FROM visitor_avatar_stage WHERE token = ?', token);
}

function avatarForVisitor(row) {
  if (row.avatar_kind === 'upload' && row.avatar_file) {
    const file = path.join(avatarRoot(), row.avatar_file);
    if (isRealFile(file)) return { file, mime: row.avatar_mime || 'image/webp' };
  }
  return null;
}

// 头像目录的磁盘占用（文件数 + 总字节），用于配额判断
function avatarUsage() {
  ensureAvatarDirs();
  let count = 0;
  let bytes = 0;
  const roots = [avatarRoot(), avatarStagingDir()];
  for (const root of roots) {
    let names = [];
    try {
      names = fs.readdirSync(root);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!/^[a-z0-9]+(.[a-z0-9]+)?$/i.test(name)) continue;
      const file = path.join(root, name);
      try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile()) continue;
        count += 1;
        bytes += stat.size;
      } catch {
        /* 忽略读不到的文件 */
      }
    }
  }
  return { count, bytes };
}

// 磁盘配额：文件数与总字节都受配置约束，超限拒绝而不是继续写入
function assertAvatarQuota(incomingBytes) {
  const usage = avatarUsage();
  const maxFiles = config.visitorAvatarMaxFiles;
  const maxBytes = config.visitorAvatarMaxStorageMb * 1024 * 1024;
  if (usage.count >= maxFiles || usage.bytes + incomingBytes > maxBytes) {
    throw httpError(507, 'AVATAR_STORAGE_FULL', '头像存储空间已满，请稍后再试或联系站长', {
      files: usage.count,
      maxFiles,
      bytes: usage.bytes,
      maxBytes,
    });
  }
}

function bindUploadedAvatar(visitorId, token, scope, owner) {
  const stage = readAvatarStage(token, scope, owner);
  const stagedFile = path.join(avatarStagingDir(), stage.file_name);
  if (!isRealFile(stagedFile)) {
    throw httpError(400, 'AVATAR_TOKEN_EXPIRED', '头像临时文件已过期，请重新选择');
  }
  const targetName = `${randomToken(16)}.webp`;
  const target = path.join(avatarRoot(), targetName);
  ensureAvatarDirs();
  assertAvatarQuota(Number(stage.bytes || 0));
  fs.copyFileSync(stagedFile, target);
  const previous = q.get('SELECT avatar_file FROM visitors WHERE id = ?', visitorId);
  try {
  q.run(
    `UPDATE visitors SET avatar_kind = 'upload', avatar_key = '', avatar_file = ?, avatar_mime = ?,
       avatar_sha256 = ?, avatar_updated_at = ?, updated_at = ? WHERE id = ?`,
    targetName,
    stage.mime,
    stage.sha256,
    new Date().toISOString(),
    new Date().toISOString(),
    visitorId
  );
  } catch (err) {
    // 写库失败：回收刚复制的文件，保留旧头像
    try {
      if (fs.existsSync(target)) fs.rmSync(target, { force: true });
    } catch {
      /* 忽略 */
    }
    throw err;
  }
  removeAvatarStageFiles(token);
  consumeAvatarStage(token);
  return { file: targetName, previousFile: previous && previous.avatar_file ? previous.avatar_file : '' };
}

function removeAvatarFileIfUnused(fileName) {
  if (!safeAvatarFile(fileName)) return;
  const used = q.get('SELECT 1 AS used FROM visitors WHERE avatar_file = ? LIMIT 1', fileName);
  if (used) return;
  const file = path.join(avatarRoot(), fileName);
  try {
    if (fs.existsSync(file)) fs.rmSync(file, { force: true });
  } catch {
    /* 忽略 */
  }
}

function createVisitor(payload = {}, req) {
  const { display, key } = normalizeNickname(payload.nickname);
  const bio = normalizeBio(payload.bio);
  const avatar = normalizeAvatarChoice(payload);
  const limit = rateByIp(req, 'create', config.visitorCreateRateMax, config.visitorCommentRateWindowMs);
  if (limit.blocked) {
    throw httpError(429, 'VISITOR_RATE_LIMITED', '操作过于频繁，请稍后再试', {
      retryAfterMs: limit.retryAfterMs,
    });
  }
  const publicId = randomToken(16);
  const nowIso = new Date().toISOString();

  let createdAvatarFile = '';
  let created;
  try {
    created = transaction(() => {
    const clash = q.get('SELECT id FROM visitors WHERE nickname_key = ?', key);
    if (clash) {
      throw httpError(409, 'NICKNAME_TAKEN', '这个昵称已经被使用了，请换一个');
    }
    const result = q.run(
      `INSERT INTO visitors (public_id, nickname, nickname_key, bio, avatar_kind, avatar_key, welcome_pending, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      publicId,
      display,
      key,
      bio,
      avatar.kind,
      avatar.kind === 'builtin' ? avatar.key : '',
      nowIso,
      nowIso
    );
    const visitorId = Number(result.lastInsertRowid);
    if (avatar.kind === 'upload') {
      // 创建流程的头像暂存归属「创建票据」，令牌无法被其他身份复用
      const ticket = avatarTicketOf(req);
      if (!ticket) throw httpError(400, 'INVALID_AVATAR_TOKEN', '头像凭证无效，请重新选择图片', { field: 'avatarToken' });
      const bound = bindUploadedAvatar(visitorId, avatar.token, 'create', ticket);
      createdAvatarFile = bound.file;
    }
    const recovery = issueRecovery(visitorId);
    recordAudit({
      resourceId: null,
      actor: display,
      actorType: 'visitor',
      source: 'system',
      action: 'visitor.create',
      changes: { publicId, nickname: display },
    });
      return { visitorId, recovery };
    });
  } catch (err) {
    // 事务回滚后 DB 不再引用刚复制的头像，回收避免孤儿文件
    if (createdAvatarFile) {
      try {
        const file = path.join(avatarRoot(), createdAvatarFile);
        if (isRealFile(file)) fs.rmSync(file, { force: true });
      } catch {
        /* 忽略 */
      }
    }
    throw err;
  }

  const session = createVisitorSession(created.visitorId, req);
  const row = q.get('SELECT * FROM visitors WHERE id = ?', created.visitorId);
  return {
    visitor: visitorSelf(row),
    recovery: created.recovery,
    session: { csrf: session.csrf, expiresAt: session.expiresAt },
    cookie: visitorCookie(session.token, config.visitorSessionTtlMs / 1000),
  };
}

function restoreVisitor(rawRecovery, req) {
  const limit = rateByIp(req, 'restore', config.visitorRestoreRateMax, config.visitorCommentRateWindowMs);
  if (limit.blocked) {
    throw httpError(429, 'VISITOR_RATE_LIMITED', '尝试过于频繁，请稍后再试', {
      retryAfterMs: limit.retryAfterMs,
    });
  }
  const input = normalizeRecoveryInput(rawRecovery);
  if (!/^[a-f0-9]{64}$/.test(input)) {
    throw httpError(401, 'VISITOR_RESTORE_FAILED', '恢复凭证无效或已失效');
  }
  const hash = recoveryHash(input);
  // 统一错误：不区分「凭证不存在」「身份已删除」等细节，避免枚举。
  let matched = null;
  const rows = q.all(
    `SELECT v.*, c.hash AS credential_hash
       FROM visitors v JOIN visitor_credentials c ON c.visitor_id = v.id`
  );
  for (const candidate of rows) {
    if (safeEqual(candidate.credential_hash, hash)) {
      matched = candidate;
      break;
    }
  }
  if (!matched) throw httpError(401, 'VISITOR_RESTORE_FAILED', '恢复凭证无效或已失效');
  if (matched.status !== 'active') throw httpError(403, 'VISITOR_BANNED', '该身份已被封禁，无法恢复');
  const session = createVisitorSession(matched.id, req);
  return {
    visitor: visitorSelf(matched),
    session: { csrf: session.csrf, expiresAt: session.expiresAt },
    cookie: visitorCookie(session.token, config.visitorSessionTtlMs / 1000),
  };
}

function regenerateRecovery(req, session, visitor) {
  ensureActive(visitor);
  requireVisitorCsrf(req, session);
  const limit = rateByIdentity(visitor.id, 'recovery', config.visitorCreateRateMax, config.visitorCommentRateWindowMs);
  if (limit.blocked) {
    throw httpError(429, 'VISITOR_RATE_LIMITED', '操作过于频繁，请稍后再试', {
      retryAfterMs: limit.retryAfterMs,
    });
  }
  const recovery = transaction(() => {
    const value = issueRecovery(visitor.id);
    recordAudit({
      resourceId: null,
      actor: visitor.nickname,
      actorType: 'visitor',
      source: 'system',
      action: 'visitor.recovery',
      changes: { publicId: visitor.public_id },
    });
    return value;
  });
  return { recovery };
}

function updateProfile(req, session, visitor, payload = {}) {
  ensureActive(visitor);
  requireVisitorCsrf(req, session);
  const bio = payload.bio === undefined ? visitor.bio || '' : normalizeBio(payload.bio);
  const hasAvatarChange = payload.avatarKind !== undefined || payload.kind !== undefined;
  const avatar = !hasAvatarChange || payload.avatarKind === 'keep' ? { kind: 'keep' } : normalizeAvatarChoice(payload);
  const nowIso = new Date().toISOString();

  let previousFile = '';
  let createdFile = '';
  try {
    transaction(() => {
    if (avatar.kind === 'keep') {
      if (payload.bio !== undefined) q.run('UPDATE visitors SET bio = ?, updated_at = ? WHERE id = ?', bio, nowIso, visitor.id);
    } else if (avatar.kind === 'upload') {
      const bound = bindUploadedAvatar(visitor.id, avatar.token, 'session', visitor.public_id);
      createdFile = bound.file || '';
      if (bound.previousFile) previousFile = bound.previousFile;
      if (payload.bio !== undefined) {
        q.run('UPDATE visitors SET bio = ?, updated_at = ? WHERE id = ?', bio, nowIso, visitor.id);
      }
    } else {
      const previous = visitor.avatar_file || '';
      previousFile = previous;
      q.run(
        `UPDATE visitors SET bio = ?, avatar_kind = ?, avatar_key = ?, avatar_file = '',
           avatar_mime = '', avatar_sha256 = '', avatar_updated_at = ?, updated_at = ? WHERE id = ?`,
        bio,
        avatar.kind,
        avatar.kind === 'builtin' ? avatar.key : '',
        nowIso,
        nowIso,
        visitor.id
      );
      /* 旧文件在事务提交后统一清理，避免审计失败回滚后 DB 指向已删文件 */
    }
    recordAudit({
      resourceId: null,
      actor: visitor.nickname,
      actorType: 'visitor',
      source: 'system',
      action: 'visitor.profile',
      changes: { publicId: visitor.public_id, avatar: avatar.kind, bioLength: codePointLength(bio) },
    });
    });
  } catch (err) {
    // 事务回滚：DB 仍指向旧图，这次复制进来的新文件无人引用，直接清掉
    if (createdFile) removeAvatarFileIfUnused(createdFile);
    throw err;
  }

  if (previousFile) removeAvatarFileIfUnused(previousFile);
  const row = q.get('SELECT * FROM visitors WHERE id = ?', visitor.id);
  return visitorSelf(row);
}

/**
 * 第十二轮：原子领取「新身份首次欢迎」。
 *
 * UPDATE ... WHERE welcome_pending = 1 让同一身份的多标签页并发请求里只有一个
 * 拿到 changes = 1（真正的幂等领取），其余请求直接得到 granted = false，
 * 因此同一账号最多少一次播放机会，不会因刷新而重复。
 * 只写 welcome_pending / welcome_claimed_at，不动资料与 updated_at。
 */
function claimWelcome(req, session, visitor) {
  ensureActive(visitor);
  if (!session) throw httpError(401, 'AUTH_REQUIRED', '会话已失效，请先恢复身份');
  requireVisitorCsrf(req, session);
  const nowIso = new Date().toISOString();
  const result = q.run(
    'UPDATE visitors SET welcome_pending = 0, welcome_claimed_at = ? WHERE id = ? AND welcome_pending = 1',
    nowIso,
    visitor.id
  );
  const granted = Number(result.changes) === 1;
  const row = q.get('SELECT * FROM visitors WHERE id = ?', visitor.id);
  return { granted, welcomedAt: granted ? nowIso : row.welcome_claimed_at || null, visitor: visitorSelf(row) };
}

function switchToGuest(req, session, visitor) {
  // 封禁身份也允许退出本机会话
  requireVisitorCsrf(req, session);
  destroyVisitorSession(req);
  recordAudit({
    resourceId: null,
    actor: visitor.nickname,
    actorType: 'visitor',
    source: 'system',
    action: 'visitor.logout',
    changes: { publicId: visitor.public_id },
  });
  return { ok: true, cookie: clearVisitorCookie() };
}

// ---------------------------------------------------------------------------
// 后台：访客管理
// ---------------------------------------------------------------------------

function toAdminVisitor(row) {
  return {
    id: row.id,
    publicId: row.public_id,
    nickname: row.nickname,
    bio: row.bio || '',
    avatarUrl: publicAvatarUrl(row),
    avatarKind: row.avatar_kind,
    status: row.status,
    banReason: row.ban_reason || '',
    bannedAt: row.banned_at || null,
    createdAt: row.created_at,
    commentCount: Number(row.comment_count || 0),
  };
}

function listAdminVisitors(params = {}) {
  const where = [];
  const args = [];
  const keyword = String(params.q || '').trim();
  if (keyword) {
    const like = `%${keyword.replace(/[\\%_]/g, (ch) => `\\${ch}`).slice(0, 80)}%`;
    where.push("(v.nickname LIKE ? ESCAPE '\\' OR v.bio LIKE ? ESCAPE '\\' OR v.public_id LIKE ? ESCAPE '\\')");
    args.push(like, like, like);
  }
  const status = String(params.status || 'all');
  if (status === 'banned' || status === 'active') {
    where.push('v.status = ?');
    args.push(status);
  }
  const rawSize = Number.parseInt(String(params.pageSize || '20'), 10) || 20;
  const pageSize = [10, 20, 50].includes(rawSize) ? rawSize : 20;
  const page = Math.max(1, Number.parseInt(String(params.page || '1'), 10) || 1);
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = q.get(`SELECT COUNT(*) AS n FROM visitors v ${whereSql}`, ...args).n;
  const rows = q.all(
    `SELECT v.*, (SELECT COUNT(*) FROM comments c WHERE c.visitor_id = v.id) AS comment_count
       FROM visitors v ${whereSql} ORDER BY v.id DESC LIMIT ? OFFSET ?`,
    ...args,
    pageSize,
    (page - 1) * pageSize
  );
  const counts = q.get(
    "SELECT SUM(CASE WHEN status = 'banned' THEN 1 ELSE 0 END) AS banned, COUNT(*) AS all_count FROM visitors"
  );
  return {
    items: rows.map(toAdminVisitor),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    counts: { all: Number(counts.all_count || 0), banned: Number(counts.banned || 0) },
  };
}

function adminLoadVisitor(rawId) {
  const id = Number.parseInt(String(rawId), 10);
  if (!Number.isInteger(id) || id <= 0) throw httpError(400, 'VALIDATION_ERROR', '访客 ID 无效');
  const row = q.get('SELECT * FROM visitors WHERE id = ?', id);
  if (!row) throw notFound('访客不存在');
  return row;
}

function setVisitorStatus(rawId, action, { actor, reason, note } = {}) {
  const row = adminLoadVisitor(rawId);
  const ban = action === 'ban';
  if (!ban && action !== 'unban') {
    throw httpError(400, 'VALIDATION_ERROR', '操作无效', { field: 'action' });
  }
  if (ban && row.status === 'banned') throw httpError(409, 'ALREADY_BANNED', '该访客已被封禁');
  if (!ban && row.status !== 'banned') throw httpError(409, 'NOT_BANNED', '该访客当前没有被封禁');
  const nowIso = new Date().toISOString();
  const safeActor = String(actor || 'admin').slice(0, 80);
  const banReason = ban ? String(reason || note || '').trim().slice(0, 200) : '';
  return transaction(() => {
    q.run(
      'UPDATE visitors SET status = ?, ban_reason = ?, banned_at = ?, updated_at = ? WHERE id = ?',
      ban ? 'banned' : 'active',
      banReason,
      ban ? nowIso : null,
      nowIso,
      row.id
    );
    if (ban) {
      // 封禁即时生效：清掉该身份的所有会话，避免旧标签页继续持有权限
      // 保留会话：封禁后由各写接口返回 403 VISITOR_BANNED，比伪装成「未登录」更准确
    }
    recordAudit({
      resourceId: null,
      actor: safeActor,
      actorType: 'admin',
      source: 'admin',
      action: ban ? 'visitor.ban' : 'visitor.unban',
      changes: { visitorId: row.id, publicId: row.public_id, nickname: row.nickname, ...(banReason ? { reason: banReason } : {}) },
    });
    return toAdminVisitor(q.get('SELECT * FROM visitors WHERE id = ?', row.id));
  });
}

function resetVisitorProfile(rawId, action, { actor } = {}) {
  const row = adminLoadVisitor(rawId);
  if (action !== 'avatar' && action !== 'bio') {
    throw httpError(400, 'VALIDATION_ERROR', '操作无效', { field: 'action' });
  }
  const nowIso = new Date().toISOString();
  const safeActor = String(actor || 'admin').slice(0, 80);
  const oldAvatarFile = action === 'avatar' ? row.avatar_file : '';
  const updated = transaction(() => {
    if (action === 'avatar') {
      q.run(
        `UPDATE visitors SET avatar_kind = 'auto', avatar_key = '', avatar_file = '', avatar_mime = '',
           avatar_sha256 = '', avatar_updated_at = ?, updated_at = ? WHERE id = ?`,
        nowIso,
        nowIso,
        row.id
      );
    } else {
      q.run('UPDATE visitors SET bio = ?, updated_at = ? WHERE id = ?', '', nowIso, row.id);
    }
    recordAudit({
      resourceId: null,
      actor: safeActor,
      actorType: 'admin',
      source: 'admin',
      action: action === 'avatar' ? 'visitor.resetAvatar' : 'visitor.resetBio',
      changes: { visitorId: row.id, publicId: row.public_id, nickname: row.nickname },
    });
    return toAdminVisitor(q.get('SELECT * FROM visitors WHERE id = ?', row.id));
  });
  // 旧头像文件在事务提交后再删：提交失败时保留旧图
  if (action === 'avatar' && oldAvatarFile) removeAvatarFileIfUnused(oldAvatarFile);
  return updated;
}

function renameVisitor(rawId, rawNickname, { actor } = {}) {
  const row = adminLoadVisitor(rawId);
  const { display, key } = normalizeNickname(rawNickname);
  const nowIso = new Date().toISOString();
  const safeActor = String(actor || 'admin').slice(0, 80);
  return transaction(() => {
    const clash = q.get('SELECT id FROM visitors WHERE nickname_key = ? AND id <> ?', key, row.id);
    if (clash) throw httpError(409, 'NICKNAME_TAKEN', '这个昵称已经被使用了，请换一个');
    q.run('UPDATE visitors SET nickname = ?, nickname_key = ?, updated_at = ? WHERE id = ?', display, key, nowIso, row.id);
    recordAudit({
      resourceId: null,
      actor: safeActor,
      actorType: 'admin',
      source: 'admin',
      action: 'visitor.rename',
      changes: { visitorId: row.id, publicId: row.public_id, before: row.nickname, after: display },
    });
    return toAdminVisitor(q.get('SELECT * FROM visitors WHERE id = ?', row.id));
  });
}

// 管理员补发恢复凭证：口令错误限流键与管理员登录分离，互不耗尽对方配额。
function reissuePasswordKey(admin) {
  return `reissue|${admin && admin.username ? admin.username : ''}`;
}

/**
 * 后台补发恢复凭证（V7 扩展）。
 *
 * - 只有已登录管理员调到这里；同源/CSRF 由路由层保证。
 * - 先做接口级限流（每次调用都计数），再做口令错误限流，再校验当前管理员密码，
 *   密码通过后才载入目标并校验状态，避免错误口令者用 400/404 探测访客。
 * - 事务内「替换凭证 hash + 写专用审计」，任一失败整体回滚；不触碰资料/留言/会话。
 * - 明文只作为返回值交给调用方，绝不落库、写审计或进日志。
 */
function reissueVisitorRecovery(req, admin, rawId, input = {}) {
  if (!admin || !admin.adminId) throw httpError(401, 'UNAUTHORIZED', '请先登录');
  const now = Date.now();
  const bucket = Math.floor(now / Math.max(60 * 1000, config.visitorReissueRateWindowMs));
  const callRate = takeRate({
    key: `admin-reissue|${admin.adminId}|${bucket}`,
    max: config.visitorReissueRateMax,
    windowMs: config.visitorReissueRateWindowMs,
  });
  if (callRate.blocked) {
    const error = httpError(429, 'TOO_MANY_REQUESTS', '补发恢复凭证过于频繁，请稍后再试');
    error.retryAfterMs = callRate.retryAfterMs;
    throw error;
  }
  const passwordKey = reissuePasswordKey(admin);
  const passwordRate = checkLoginRate(req, passwordKey);
  if (passwordRate.blocked) {
    const error = httpError(429, 'TOO_MANY_ATTEMPTS', '管理员密码错误次数过多，请稍后再试');
    error.retryAfterMs = passwordRate.retryAfterMs;
    throw error;
  }
  const currentPassword = typeof input.currentPassword === 'string' ? input.currentPassword : '';
  if (!currentPassword) {
    throw httpError(400, 'VALIDATION_ERROR', '请输入当前管理员密码', { field: 'currentPassword' });
  }
  // 先校验口令、后载入目标：错误口令者无法通过 400/404 探测目标是否存在或封禁。
  const adminRow = currentPassword.length <= 200 ? q.get('SELECT id, password_hash FROM admins WHERE id = ?', admin.adminId) : null;
  if (!adminRow || !verifyPassword(currentPassword, adminRow.password_hash)) {
    recordLoginFailure(req, passwordKey);
    // 用 403 而非 401：管理员会话仍然有效，只是本次敏感操作的口令不对；
    // 后台前端把 401 视为“登录失效”，会误清掉弹窗里的凭证与密码。
    throw httpError(403, 'INVALID_CREDENTIALS', '管理员密码不正确');
  }
  clearLoginFailures(req, passwordKey);
  const row = adminLoadVisitor(rawId);
  const note = String(input.note == null ? '' : input.note).trim();
  if (!note) throw httpError(400, 'VALIDATION_ERROR', '请填写补发原因', { field: 'note' });
  if (note.length > REISSUE_NOTE_MAX) {
    throw httpError(400, 'VALIDATION_ERROR', `补发原因最多 ${REISSUE_NOTE_MAX} 字`, { field: 'note' });
  }
  if (row.status !== 'active') throw httpError(403, 'VISITOR_BANNED', '已封禁身份不能补发恢复凭证');
  const recovery = transaction(() => {
    const value = issueRecovery(row.id);
    recordAudit({
      resourceId: null,
      actor: admin.username,
      actorType: 'admin',
      source: 'admin',
      action: 'visitor.recoveryReissue',
      changes: { visitorId: row.id, publicId: row.public_id, nickname: row.nickname, note },
    });
    return value;
  });
  return { recovery, visitor: toAdminVisitor(q.get('SELECT * FROM visitors WHERE id = ?', row.id)) };
}

function visitorStats() {
  const row = q.get("SELECT COUNT(*) AS all_count, SUM(CASE WHEN status = 'banned' THEN 1 ELSE 0 END) AS banned FROM visitors");
  return { all: Number(row.all_count || 0), banned: Number(row.banned || 0) };
}

function avatarFileFor(publicId) {
  const row = q.get('SELECT avatar_file, avatar_mime FROM visitors WHERE public_id = ?', publicId);
  if (!row || !row.avatar_file) return null;
  const file = path.join(avatarRoot(), row.avatar_file);
  if (!fs.existsSync(file)) return null;
  return { file, mime: row.avatar_mime || 'image/webp' };
}

function uploadAvatarFor(req, session, visitor, rawBuffer, kind) {
  if (kind === 'create') {
    // 创建流程还没有身份；已有身份（已登录但走 create 分支）不允许绕过封禁
    if (visitor) ensureActive(visitor);
    // 还没有身份：归属创建票据（cookie），不能由请求体指定 owner
    const ticket = avatarTicketOf(req);
    if (!ticket) throw httpError(403, 'AVATAR_TICKET_REQUIRED', '请先刷新页面再选择头像');
    ensureAvatarDirs();
    return stageAvatar(rawBuffer, { scope: 'create', owner: ticket });
  }
  ensureActive(visitor);
  requireVisitorCsrf(req, session);
  ensureAvatarDirs();
  return stageAvatar(rawBuffer, { scope: 'session', owner: visitor.public_id });
}

// 创建流程还没有身份：头像暂存用一次性创建票据（cookie 绑定），避免跨身份盗用。
function createAvatarTicket(req) {
  const ticket = randomToken(16);
  const now = Date.now();
  q.run(
    `INSERT INTO comment_rate (key, count, first_at, expires_at) VALUES (?, 1, ?, ?)
     ON CONFLICT(key) DO UPDATE SET count = 1, first_at = excluded.first_at, expires_at = excluded.expires_at`,
    `visitor-avatar-ticket|${sha256(ticket)}`,
    now,
    now + config.visitorAvatarStageTtlMs
  );
  return { ticket, cookie: `visitor_avatar_ticket=${ticket}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(
    config.visitorAvatarStageTtlMs / 1000
  )}${config.cookieSecure || config.production ? '; Secure' : ''}` };
}

function avatarTicketOf(req) {
  return parseCookies(req).visitor_avatar_ticket || '';
}

async function loadAvatarForAdminPublic(publicId) {
  const file = avatarFileFor(publicId);
  if (!file) return null;
  return { buffer: await fsp.readFile(file.file), mime: file.mime };
}

module.exports = {
  avatarUrlFor,
  NICKNAME_MIN,
  NICKNAME_MAX,
  BIO_MAX,
  BUILTIN_AVATARS,
  VISITOR_COOKIE,
  VISITOR_SESSION_DAYS,
  normalizeNickname,
  nicknameKeyOf,
  normalizeBio,
  normalizeAvatarChoice,
  publicAvatarUrl,
  visitorPublicCard,
  visitorSelf,
  memberCard,
  listMemberDirectory,
  getVisitorSession,
  createVisitorSession,
  destroyVisitorSession,
  visitorCookie,
  clearVisitorCookie,
  requireSameOrigin,
  requireVisitorCsrf,
  createVisitor,
  claimWelcome,
  restoreVisitor,
  regenerateRecovery,
  updateProfile,
  switchToGuest,
  stageAvatar,
  readAvatarStage,
  stagedAvatarFile,
  removeAvatarStageFiles,
  avatarForVisitor,
  avatarFileFor,
  loadAvatarForAdminPublic,
  uploadAvatarFor,
  createAvatarTicket,
  avatarTicketOf,
  listAdminVisitors,
  setVisitorStatus,
  resetVisitorProfile,
  reissueVisitorRecovery,
  renameVisitor,
  visitorStats,
  adminLoadVisitor,
  rateByIdentity,
  rateByIp,
  ensureAvatarDirs,
  sweepAvatarStaging,
  clientIp,
  visitorIpTag,
};
