'use strict';

const { q } = require('./db');
const { positiveInt } = require('./validate');

/**
 * 审计字段白名单：只记录可公开审计的资源内容字段，
 * 永不包含密码、hash、session、投稿联系方式或私有路径。
 */
const AUDIT_FIELDS = [
  'type',
  'name',
  'summary',
  'description',
  'url',
  'platform',
  'platformLinks',
  'version',
  'categoryId',
  'tags',
  'featured',
  'status',
  'officialUrl',
  'tutorialUrl',
  'tutorialTitle',
  'tutorialAuthor',
  'tutorialLikes',
  'tutorialCheckedAt',
  'tutorialKind',
  'audience',
  'recommendation',
  'pricingType',
  'pricingNote',
  'limitations',
  'verifiedAt',
  'verificationState',
  'sources',
  'deletedAt',
];

const ACTIONS = new Set([
  'create',
  'update',
  'publish',
  'unpublish',
  'trash',
  'restore',
  'sync',
  'report.review',
  // 第九轮：留言审核与回复（见 server/comments.js）
  'comment.approve',
  'comment.reject',
  'comment.hide',
  'comment.trash',
  'comment.restore',
  'comment.reply',
  'comment.unreply',
  // 第十一轮：访客身份（见 server/visitors.js）
  'visitor.create',
  'visitor.profile',
  'visitor.recovery',
  // 管理员后台补发恢复凭证（与用户自助再生成的 visitor.recovery 区分）
  'visitor.recoveryReissue',
  'visitor.logout',
  'visitor.ban',
  'visitor.unban',
  'visitor.rename',
  'visitor.resetBio',
  'visitor.resetAvatar',
  // 后台运营 Agent 经管理员确认执行的变更
  'agent.create',
  'agent.batchUpdate',
  'agent.reviewSubmission',
  'agent.reviewComment',
  // 总管理员（admin）多管理员账号管理
  'admin.create',
  'admin.update',
  'admin.delete',
]);
const SOURCES = new Set(['admin', 'submission', 'cli', 'system']);

function clip(value) {
  // 审计保存完整的前后值，不做截断；超长正文也必须可追溯。
  return value === undefined ? undefined : value;
}

function fieldValue(item, field) {
  if (field === 'categoryId') return item.categoryId ?? item.category_id ?? null;
  if (field === 'deletedAt') return item.deletedAt ?? item.deleted_at ?? null;
  if (field in item) return item[field];
  return undefined;
}

/** 只保留白名单字段的前后差异。 */
function diffFields(before, after) {
  const changes = {};
  for (const field of AUDIT_FIELDS) {
    const b = fieldValue(before || {}, field);
    const a = fieldValue(after || {}, field);
    if (a === undefined) continue;
    const bj = b === undefined ? null : b;
    if (JSON.stringify(bj) === JSON.stringify(a)) continue;
    changes[field] = { before: clip(bj), after: clip(a) };
  }
  return changes;
}

function recordAudit({ resourceId, actor, actorType = 'admin', source = 'admin', action, changes }) {
  if (!ACTIONS.has(action)) throw new Error(`unknown audit action: ${action}`);
  if (!SOURCES.has(source)) throw new Error(`unknown audit source: ${source}`);
  const safeActor = String(actor || 'system').slice(0, 80);
  const payload = JSON.stringify(changes || {});
  return q.run(
    `INSERT INTO audit_logs (resource_id, actor, actor_type, source, action, changes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    resourceId ? Number(resourceId) : null,
    safeActor,
    actorType,
    source,
    action,
    payload.length > 20000 ? JSON.stringify({ truncated: true }) : payload,
    new Date().toISOString()
  ).lastInsertRowid;
}

function listAudit(params = {}) {
  const where = [];
  const args = [];
  if (params.resourceId !== undefined && params.resourceId !== '') {
    where.push('a.resource_id = ?');
    args.push(positiveInt(params.resourceId, 'resourceId'));
  }
  if (params.action) {
    if (!ACTIONS.has(params.action)) throw new Error('invalid action');
    where.push('a.action = ?');
    args.push(params.action);
  }
  if (params.source) {
    if (!SOURCES.has(params.source)) throw new Error('invalid source');
    where.push('a.source = ?');
    args.push(params.source);
  }
  const pageSize = Math.min(50, Math.max(1, Number.parseInt(String(params.pageSize || '20'), 10) || 20));
  const page = Math.max(1, Number.parseInt(String(params.page || '1'), 10) || 1);
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = q.get(`SELECT COUNT(*) AS n FROM audit_logs a ${whereSql}`, ...args).n;
  const rows = q.all(
    `SELECT a.id, a.resource_id AS resourceId, a.actor, a.actor_type AS actorType, a.source, a.action, a.changes, a.created_at AS createdAt,
            r.name AS resourceName
       FROM audit_logs a LEFT JOIN resources r ON r.id = a.resource_id
       ${whereSql} ORDER BY a.id DESC LIMIT ? OFFSET ?`,
    ...args,
    pageSize,
    (page - 1) * pageSize
  );
  return {
    items: rows.map((row) => {
      let changes = {};
      try {
        changes = JSON.parse(row.changes || '{}');
      } catch {
        changes = {};
      }
      return { ...row, changes };
    }),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

module.exports = { AUDIT_FIELDS, ACTIONS, SOURCES, diffFields, recordAudit, listAudit };
