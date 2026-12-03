'use strict';

const crypto = require('node:crypto');
const config = require('./config');
const { q, transaction, getSecret, setSecret } = require('./db');
const { httpError, notFound } = require('./errors');
const { intId, positiveInt } = require('./validate');
const { recordAudit } = require('./audit');
const { rateByIdentity, avatarUrlFor } = require('./visitors');

/**
 * 资源留言（第九轮 C1–C6 的服务端实现）。
 *
 * 设计要点：
 * - 公开侧只认 nickname/body 两个字段，其余键一律忽略；状态、回复、actor 永远由服务端决定。
 * - 状态机集中在 TRANSITIONS，非法流转返回 409，不静默改写。
 * - 审核/回复动作与 audit_logs 在同一事务里写；任一步失败整体回滚。
 * - 限速用持久表 comment_rate，键是「服务端秘密 + IP + 时间片」的 HMAC，不保存明文 IP；
 *   行带 expires_at，写入时顺手清理过期行，重启后限速依然有效。
 */

const STATUSES = new Set(['pending', 'approved', 'rejected', 'hidden', 'trashed']);

// 允许的状态流转：target → 允许的来源状态。
const TRANSITIONS = {
  approved: new Set(['pending', 'rejected', 'hidden', 'trashed']),
  rejected: new Set(['pending', 'approved']),
  hidden: new Set(['approved']),
  trashed: new Set(['pending', 'approved', 'rejected', 'hidden']),
  pending: new Set(['trashed', 'hidden', 'rejected']),
};

const AUDIT_ACTIONS = {
  approved: 'comment.approve',
  rejected: 'comment.reject',
  hidden: 'comment.hide',
  trashed: 'comment.trash',
  pending: 'comment.restore',
};

const NICKNAME_MAX = 20;
const BODY_MAX = 500;
const REPLY_MAX = 1000;
const PAGE_SIZE_PUBLIC = 10;

function codePointLength(text) {
  return Array.from(text).length;
}

// ---------------------------------------------------------------------------
// 服务端秘密与 IP 标识
// ---------------------------------------------------------------------------

let cachedSecret = null;

/**
 * 留言签名密钥（C5 秘密隔离）。
 *
 * 只存在 internal_secrets 表，不进 settings：settings 会被设置接口整表返回，
 * 早期版本把密钥写在 settings.commentSecret，曾被公开接口泄漏。
 * 这里顺手删掉旧副本并重新生成（旧 token / 旧限速键随之作废，属预期轮换）。
 */
function commentSecret() {
  if (cachedSecret) return cachedSecret;
  const stored = getSecret('commentSecret');
  if (stored) {
    cachedSecret = stored;
    q.run("DELETE FROM settings WHERE key = 'commentSecret'");
    return cachedSecret;
  }
  const secret = crypto.randomBytes(32).toString('hex');
  setSecret('commentSecret', secret);
  q.run("DELETE FROM settings WHERE key = 'commentSecret'");
  cachedSecret = secret;
  return secret;
}

function clientIp(req) {
  if (config.trustProxy) {
    const raw = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (raw) return raw;
  }
  return req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
}

function hmac(label) {
  return crypto.createHmac('sha256', commentSecret()).update(label).digest('hex').slice(0, 32);
}

/** 有期标识：同一时间片内稳定，片外自然轮换；不保存明文 IP。 */
function rateKey(req, now = Date.now()) {
  const bucket = Math.floor(now / Math.max(60 * 1000, config.commentRateWindowMs));
  return `comment|${hmac(`${clientIp(req)}|${bucket}`)}`;
}

function ipTag(req) {
  return hmac(`comment-ip|${clientIp(req)}`).slice(0, 24);
}

function purgeRateRows(now = Date.now()) {
  // 有界清理：每次最多删 200 行过期记录，避免一次长事务。
  q.run(
    'DELETE FROM comment_rate WHERE key IN (SELECT key FROM comment_rate WHERE expires_at < ? LIMIT 200)',
    now
  );
}

function checkCommentRate(req, now = Date.now()) {
  const key = rateKey(req, now);
  const row = q.get('SELECT count, first_at, expires_at FROM comment_rate WHERE key = ?', key);
  if (!row) return { blocked: false, remaining: config.commentRateMax };
  if (Number(row.expires_at) <= now) return { blocked: false, remaining: config.commentRateMax };
  if (Number(row.count) >= config.commentRateMax) {
    return { blocked: true, retryAfterMs: Number(row.expires_at) - now, remaining: 0 };
  }
  return { blocked: false, remaining: config.commentRateMax - Number(row.count) };
}

function recordCommentHit(req, now = Date.now()) {
  purgeRateRows(now);
  const key = rateKey(req, now);
  const expiresAt = now + config.commentRateWindowMs;
  const row = q.get('SELECT expires_at FROM comment_rate WHERE key = ?', key);
  if (!row || Number(row.expires_at) <= now) {
    q.run(
      'INSERT INTO comment_rate (key, count, first_at, expires_at) VALUES (?, 1, ?, ?) ' +
        'ON CONFLICT(key) DO UPDATE SET count = 1, first_at = excluded.first_at, expires_at = excluded.expires_at',
      key,
      now,
      expiresAt
    );
    return;
  }
  q.run('UPDATE comment_rate SET count = count + 1 WHERE key = ?', key);
}

// ---------------------------------------------------------------------------
// 一次性表单凭证（不可预测、限时、绑定资源）
// ---------------------------------------------------------------------------

function signPayload(resourceId, expiresAt, nonce) {
  return hmac(`comment-token|${resourceId}|${expiresAt}|${nonce}`);
}

function createCommentToken(rawResourceId, now = Date.now()) {
  const resourceId = intId(rawResourceId);
  const expiresAt = now + config.commentTokenTtlMs;
  const nonce = crypto.randomBytes(16).toString('hex');
  const signature = signPayload(resourceId, expiresAt, nonce);
  return { token: `${resourceId}.${expiresAt}.${nonce}.${signature}`, expiresAt };
}

function verifyCommentToken(raw, rawResourceId, now = Date.now()) {
  const text = String(raw || '');
  const parts = text.split('.');
  if (parts.length !== 4) return false;
  const [idPart, expPart, nonce, signature] = parts;
  if (!/^[0-9]{1,12}$/.test(idPart) || !/^[0-9]{10,16}$/.test(expPart) || !/^[a-f0-9]{16,64}$/.test(nonce)) return false;
  if (!/^[a-f0-9]{32}$/.test(signature)) return false;
  const resourceId = Number(idPart);
  const expectedId = intId(rawResourceId);
  if (resourceId !== expectedId) return false;
  const expiresAt = Number(expPart);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return false;
  const expected = signPayload(resourceId, expiresAt, nonce);
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}

// ---------------------------------------------------------------------------
// 输入规范化（字段白名单）
// ---------------------------------------------------------------------------

function normalizeNickname(raw) {
  if (typeof raw !== 'string') throw httpError(400, 'VALIDATION_ERROR', '昵称必须是文本', { field: 'nickname' });
  const text = raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  const length = codePointLength(text);
  if (length < 1) throw httpError(400, 'VALIDATION_ERROR', '请填写昵称', { field: 'nickname' });
  if (length > NICKNAME_MAX) {
    throw httpError(400, 'VALIDATION_ERROR', `昵称最多 ${NICKNAME_MAX} 个字符`, { field: 'nickname' });
  }
  return text;
}

function normalizeBody(raw) {
  if (typeof raw !== 'string') throw httpError(400, 'VALIDATION_ERROR', '留言内容必须是文本', { field: 'body' });
  const text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  const length = codePointLength(text);
  if (length < 1) throw httpError(400, 'VALIDATION_ERROR', '请填写留言内容', { field: 'body' });
  if (length > BODY_MAX) throw httpError(400, 'VALIDATION_ERROR', `留言最多 ${BODY_MAX} 个字符`, { field: 'body' });
  return text;
}

function normalizeReply(raw) {
  if (typeof raw !== 'string') throw httpError(400, 'VALIDATION_ERROR', '回复必须是文本', { field: 'reply' });
  const text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  if (codePointLength(text) > REPLY_MAX) {
    throw httpError(400, 'VALIDATION_ERROR', `回复最多 ${REPLY_MAX} 个字符`, { field: 'reply' });
  }
  return text;
}

// ---------------------------------------------------------------------------
// 读写
// ---------------------------------------------------------------------------

/** 只有已发布且未进回收站的资源才允许读写留言。 */
function assertCommentableResource(rawResourceId) {
  const resourceId = intId(rawResourceId);
  const row = q.get(
    "SELECT id, name, type, status, deleted_at FROM resources WHERE id = ?",
    resourceId
  );
  if (!row || row.status !== 'published' || row.deleted_at) {
    throw notFound('资源不存在或尚未发布');
  }
  return row;
}

function toPublicComment(row) {
  const hasIdentity = Boolean(row.visitor_id);
  return {
    id: row.id,
    // 有身份的留言展示「当前昵称/头像/简介」；旧匿名留言保留原署名并标记为历史访客
    nickname: hasIdentity && row.visitor_nickname ? row.visitor_nickname : row.nickname,
    body: row.body,
    createdAt: row.created_at,
    historical: !hasIdentity,
    visitor: hasIdentity
      ? {
          publicId: row.visitor_public_id || '',
          nickname: row.visitor_nickname || row.nickname,
          bio: row.visitor_bio || '',
          avatarUrl: avatarUrlFor(
            row.visitor_avatar_kind,
            row.visitor_avatar_key,
            row.visitor_avatar_file,
            row.visitor_public_id
          ),
        }
      : null,
    // 只有已通过审核的留言才带管理员回复；隐藏/删除/待审状态的回复不对外输出
    reply:
      row.status === 'approved' && row.reply_body
        ? { body: row.reply_body, at: row.reply_at || '' }
        : null,
  };
}

function toAdminComment(row) {
  return {
    id: row.id,
    resourceId: row.resource_id,
    resourceName: row.resource_name || '',
    resourceType: row.resource_type || '',
    nickname: row.nickname,
    body: row.body,
    status: row.status,
    rejectReason: row.reject_reason || '',
    statusBeforeTrash: row.status_before_trash || '',
    reply: row.reply_body ? { body: row.reply_body, at: row.reply_at || '', by: row.reply_by || '' } : null,
    reviewedAt: row.reviewed_at || null,
    reviewedBy: row.reviewed_by || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function listPublicComments(rawResourceId, params = {}) {
  const resource = assertCommentableResource(rawResourceId);
  const page = Math.max(1, Number.parseInt(String(params.page || '1'), 10) || 1);
  const total = q.get(
    "SELECT COUNT(*) AS n FROM comments WHERE resource_id = ? AND status = 'approved'",
    resource.id
  ).n;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE_PUBLIC));
  const rows = q.all(
    `SELECT c.*, v.public_id AS visitor_public_id, v.nickname AS visitor_nickname,
            v.bio AS visitor_bio, v.avatar_kind AS visitor_avatar_kind,
            v.avatar_key AS visitor_avatar_key, v.avatar_file AS visitor_avatar_file
       FROM comments c LEFT JOIN visitors v ON v.id = c.visitor_id
      WHERE c.resource_id = ? AND c.status = 'approved' ORDER BY c.id DESC LIMIT ? OFFSET ?`,
    resource.id,
    PAGE_SIZE_PUBLIC,
    (page - 1) * PAGE_SIZE_PUBLIC
  );
  return {
    items: rows.map(toPublicComment),
    total,
    page,
    pageSize: PAGE_SIZE_PUBLIC,
    totalPages,
  };
}

// Private history: the owner ID comes only from the authenticated visitor session.
function listVisitorComments(visitorId, params = {}) {
  const owner = positiveInt(visitorId, 'visitorId');
  const pageSize = 10;
  const total = q.get('SELECT COUNT(*) AS n FROM comments WHERE visitor_id = ?', owner).n;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const parsed = Number.parseInt(String(params.page || '1'), 10);
  const page = Math.min(totalPages, Number.isFinite(parsed) ? Math.max(1, parsed) : 1);
  const rows = q.all(
    `SELECT c.id, c.body, c.status, c.created_at, c.updated_at, c.reply_body, c.reply_at,
            CASE WHEN r.status = 'published' AND r.deleted_at IS NULL THEN r.id END AS resource_id,
            CASE WHEN r.status = 'published' AND r.deleted_at IS NULL THEN r.name END AS resource_name
       FROM comments c LEFT JOIN resources r ON r.id = c.resource_id
      WHERE c.visitor_id = ? ORDER BY c.id DESC LIMIT ? OFFSET ?`,
    owner, pageSize, (page - 1) * pageSize
  );
  return {
    items: rows.map((row) => ({
      id: row.id, body: row.body, status: row.status,
      createdAt: row.created_at, updatedAt: row.updated_at,
      resource: row.resource_id ? { id: row.resource_id, name: row.resource_name, url: `/resources/${row.resource_id}` } : null,
      reply: row.reply_body ? { body: row.reply_body, createdAt: row.reply_at } : null,
    })),
    total, page, pageSize, totalPages,
  };
}

function pendingCount() {
  return q.get("SELECT COUNT(*) AS n FROM comments WHERE status = 'pending'").n;
}

function duplicateExists(resourceId, body, now = Date.now()) {
  const since = new Date(now - config.commentDuplicateWindowMs).toISOString();
  const row = q.get(
    "SELECT id FROM comments WHERE resource_id = ? AND body = ? AND created_at >= ? AND status <> 'trashed' LIMIT 1",
    resourceId,
    body,
    since
  );
  return Boolean(row);
}

/**
 * 提交留言：身份只能来自服务端会话。
 * - 没有会话 → 401 AUTH_REQUIRED（游客/未进入）
 * - 被封禁 → 403 VISITOR_BANNED
 * - nickname 一律取身份当前昵称，请求体里的 nickname/visitorId 全部忽略
 */
function createComment(rawResourceId, payload, req, visitor) {
  const resource = assertCommentableResource(rawResourceId);
  if (!visitor) {
    throw httpError(401, 'AUTH_REQUIRED', '创建昵称身份后即可参与交流');
  }
  if (visitor.status === 'banned') {
    throw httpError(403, 'VISITOR_BANNED', '该身份已被限制留言');
  }
  const body = normalizeBody(payload && payload.body);
  const now = Date.now();
  const iso = new Date(now).toISOString();
  const tag = ipTag(req);

  // 每身份限频：换 IP 也不能绕过（按 visitor_id 计数，重启后依然有效）
  const identityLimit = rateByIdentity(
    visitor.id,
    'comment',
    config.visitorCommentRateMax,
    config.visitorCommentRateWindowMs
  );
  if (identityLimit.blocked) {
    throw httpError(429, 'VISITOR_RATE_LIMITED', '留言太频繁了，请稍后再试', {
      retryAfterMs: identityLimit.retryAfterMs,
    });
  }

  return transaction(() => {
    const pending = pendingCount();
    if (pending >= config.commentPendingQuota) {
      throw httpError(503, 'COMMENT_QUEUE_FULL', '留言待审核队列已满，请稍后再试');
    }
    if (duplicateExists(resource.id, body, now)) {
      throw httpError(409, 'COMMENT_DUPLICATE', '这条留言刚刚提交过，请等待审核');
    }
    const result = q.run(
      `INSERT INTO comments (resource_id, visitor_id, nickname, body, status, ip_tag, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
      resource.id,
      visitor.id,
      visitor.nickname,
      body,
      tag,
      iso,
      iso
    );
    return { id: Number(result.lastInsertRowid), createdAt: iso };
  });
}

// ---------------------------------------------------------------------------
// 后台：列表、计数、审核、回复
// ---------------------------------------------------------------------------

function parseStatusFilter(raw) {
  const text = String(raw || '');
  if (!text || text === 'all') return '';
  if (!STATUSES.has(text)) throw httpError(400, 'VALIDATION_ERROR', '状态筛选无效', { field: 'status' });
  return text;
}

function listAdminComments(params = {}) {
  const where = [];
  const args = [];
  const status = parseStatusFilter(params.status);
  if (status) {
    where.push('c.status = ?');
    args.push(status);
  }
  if (params.resourceId !== undefined && params.resourceId !== '') {
    where.push('c.resource_id = ?');
    args.push(positiveInt(params.resourceId, 'resourceId'));
  }
  const resourceQuery = String(params.resource || '').trim();
  if (resourceQuery) {
    where.push("r.name LIKE ? ESCAPE '\\'");
    args.push(`%${resourceQuery.replace(/[\\%_]/g, (ch) => `\\${ch}`).slice(0, 80)}%`);
  }
  const keyword = String(params.q || '').trim();
  if (keyword) {
    const like = `%${keyword.replace(/[\\%_]/g, (ch) => `\\${ch}`).slice(0, 80)}%`;
    where.push("(c.nickname LIKE ? ESCAPE '\\' OR c.body LIKE ? ESCAPE '\\' OR c.reply_body LIKE ? ESCAPE '\\')");
    args.push(like, like, like);
  }
  const rawSize = Number.parseInt(String(params.pageSize || '20'), 10) || 20;
  const pageSize = [10, 20, 50].includes(rawSize) ? rawSize : 20;
  const page = Math.max(1, Number.parseInt(String(params.page || '1'), 10) || 1);
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = q.get(
    `SELECT COUNT(*) AS n FROM comments c LEFT JOIN resources r ON r.id = c.resource_id ${whereSql}`,
    ...args
  ).n;
  const rows = q.all(
    `SELECT c.*, r.name AS resource_name, r.type AS resource_type
       FROM comments c LEFT JOIN resources r ON r.id = c.resource_id
       ${whereSql} ORDER BY c.id DESC LIMIT ? OFFSET ?`,
    ...args,
    pageSize,
    (page - 1) * pageSize
  );
  return {
    items: rows.map(toAdminComment),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    counts: commentCounts(),
  };
}

function commentCounts() {
  const rows = q.all('SELECT status, COUNT(*) AS n FROM comments GROUP BY status');
  const counts = { all: 0, pending: 0, approved: 0, rejected: 0, hidden: 0, trashed: 0 };
  for (const row of rows) {
    counts[row.status] = row.n;
    counts.all += row.n;
  }
  return counts;
}

function getCommentRow(rawId) {
  const id = intId(rawId);
  const row = q.get(
    `SELECT c.*, r.name AS resource_name, r.type AS resource_type
       FROM comments c LEFT JOIN resources r ON r.id = c.resource_id WHERE c.id = ?`,
    id
  );
  if (!row) throw notFound('留言不存在');
  return row;
}

/**
 * 审核动作。actor 只能来自会话，前端传什么都不会被采用。
 * 审计与状态更新同一事务：审计失败即回滚，不出现「状态改了但没记录」。
 */
function reviewComment(rawId, action, { actor, note } = {}) {
  const target = String(action || '');
  if (!AUDIT_ACTIONS[target]) {
    throw httpError(400, 'VALIDATION_ERROR', '审核动作无效', { field: 'action' });
  }
  const row = getCommentRow(rawId);
  const allowedFrom = TRANSITIONS[target];
  if (!allowedFrom.has(row.status)) {
    throw httpError(409, 'INVALID_STATUS_TRANSITION', `留言当前状态为 ${row.status}，不能执行该操作`);
  }
  const iso = new Date().toISOString();
  const safeActor = String(actor || 'admin').slice(0, 80);
  let rejectReason = row.reject_reason || '';
  if (target === 'rejected') {
    rejectReason = String(note || '').trim().slice(0, 200);
    if (!rejectReason) {
      throw httpError(400, 'VALIDATION_ERROR', '拒绝留言需要填写理由', { field: 'note' });
    }
  }
  if (target === 'approved' || target === 'pending') rejectReason = '';

  return transaction(() => {
    const before = { status: row.status, reply: row.reply_body ? 'reply' : '' };
    const beforeTrash = target === 'trashed' ? row.status : row.status_before_trash || '';
    q.run(
      `UPDATE comments SET status = ?, reject_reason = ?, status_before_trash = ?, reviewed_at = ?, reviewed_by = ?,
         updated_at = ? WHERE id = ?`,
      target,
      rejectReason,
      target === 'trashed' ? row.status : target === 'pending' ? '' : row.status_before_trash || '',
      iso,
      safeActor,
      iso,
      row.id
    );
    recordAudit({
      resourceId: row.resource_id,
      actor: safeActor,
      actorType: 'admin',
      source: 'admin',
      action: AUDIT_ACTIONS[target],
      changes: {
        commentId: row.id,
        status: { before: before.status, after: target },
        ...(target === 'rejected' ? { rejectReason } : {}),
        ...(target === 'trashed' ? { statusBeforeTrash: beforeTrash } : {}),
      },
    });
    return toAdminComment(getCommentRow(row.id));
  });
}

/** 管理员回复：公开可见（仅对已通过留言生效）；传空字符串即清除回复。 */
function setCommentReply(rawId, rawReply, { actor } = {}) {
  const row = getCommentRow(rawId);
  const body = normalizeReply(rawReply);
  const iso = new Date().toISOString();
  const safeActor = String(actor || 'admin').slice(0, 80);
  return transaction(() => {
    q.run(
      'UPDATE comments SET reply_body = ?, reply_at = ?, reply_by = ?, updated_at = ? WHERE id = ?',
      body,
      body ? iso : null,
      body ? safeActor : '',
      iso,
      row.id
    );
    recordAudit({
      resourceId: row.resource_id,
      actor: safeActor,
      actorType: 'admin',
      source: 'admin',
      action: body ? 'comment.reply' : 'comment.unreply',
      changes: {
        commentId: row.id,
        reply: { before: row.reply_body ? 'present' : '', after: body ? 'present' : '' },
      },
    });
    return toAdminComment(getCommentRow(row.id));
  });
}

module.exports = {
  STATUSES,
  NICKNAME_MAX,
  BODY_MAX,
  REPLY_MAX,
  PAGE_SIZE_PUBLIC,
  clientIp,
  ipTag,
  rateKey,
  checkCommentRate,
  recordCommentHit,
  createCommentToken,
  verifyCommentToken,
  normalizeNickname,
  normalizeBody,
  normalizeReply,
  assertCommentableResource,
  listPublicComments,
  listVisitorComments,
  listAdminComments,
  commentCounts,
  pendingCount,
  createComment,
  reviewComment,
  setCommentReply,
  toPublicComment,
  toAdminComment,
  getCommentRow,
};
