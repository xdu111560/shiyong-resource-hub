'use strict';
const { q, transaction } = require('./db');
const { getPublicResource } = require('./resources');
const { recordAudit } = require('./audit');
const { cleanText, intId } = require('./validate');
const { httpError } = require('./errors');
const KINDS = { link: '链接打不开', content: '介绍有误', platform: '平台或版本有误', other: '其他问题' };
function pageInfo(params, total) {
  const pages = Math.max(1, Math.ceil(total / 12));
  const requested = Number(params.page || 1);
  if (!Number.isSafeInteger(requested) || requested < 1) throw httpError(400, 'INVALID_PAGE', '页码无效');
  const page = Math.min(pages, requested);
  return { total, page, pageSize: 12, totalPages: pages, offset: (page - 1) * 12 };
}
function favorite(visitor, resourceId, enabled) {
  const id = intId(resourceId);
  return transaction(() => {
    if (!enabled) { q.run('DELETE FROM visitor_favorites WHERE visitor_id=? AND resource_id=?', visitor.id, id); return { favorite: false }; }
    const resource = getPublicResource(id);
    if (q.get('SELECT 1 FROM visitor_favorites WHERE visitor_id=? AND resource_id=?', visitor.id, id)) return { favorite: true };
    if (q.get('SELECT COUNT(*) n FROM visitor_favorites WHERE visitor_id=?', visitor.id).n >= 500) throw httpError(429, 'FAVORITES_LIMIT', '最多收藏500条，请先整理已有收藏');
    q.run('INSERT INTO visitor_favorites(visitor_id,resource_id,saved_name,created_at) VALUES(?,?,?,?)', visitor.id, id, resource.name, new Date().toISOString());
    return { favorite: true };
  });
}
function listFavoriteIds(visitorId) {
  const rows = q.all('SELECT resource_id FROM visitor_favorites WHERE visitor_id=?', visitorId);
  return { ids: rows.map((row) => row.resource_id) };
}
function listFavorites(visitorId, params) {
  const info = pageInfo(params, q.get('SELECT COUNT(*) n FROM visitor_favorites WHERE visitor_id=?', visitorId).n);
  const rows = q.all('SELECT f.*,r.status,r.deleted_at FROM visitor_favorites f JOIN resources r ON r.id=f.resource_id WHERE f.visitor_id=? ORDER BY f.created_at DESC,f.resource_id DESC LIMIT 12 OFFSET ?', visitorId, info.offset);
  return { ...info, items: rows.map(row => row.status === 'published' && !row.deleted_at ? { ...getPublicResource(row.resource_id), available: true } : { id: row.resource_id, name: row.saved_name, available: false }) };
}
function createReport(visitor, resourceId, payload) {
  const resource = getPublicResource(resourceId);
  if (typeof payload.kind !== 'string' || !Object.hasOwn(KINDS, payload.kind)) throw httpError(400, 'REPORT_KIND', '请选择问题类型');
  const body = cleanText(payload.body, { required: true, max: 1000, multiline: true, field: 'body' });
  if (body.length < 5) throw httpError(400, 'REPORT_BODY', '请至少填写5个字，帮助我们定位问题');
  return transaction(() => {
    if (q.get("SELECT id FROM resource_reports WHERE visitor_id=? AND resource_id=? AND status IN ('pending','working')", visitor.id, resource.id)) throw httpError(409, 'REPORT_PENDING', '这个资源已有你的待处理反馈，可到“我的反馈”查看进度');
    if (q.get('SELECT COUNT(*) n FROM resource_reports WHERE visitor_id=? AND created_at>=?', visitor.id, new Date(Date.now() - 3600000).toISOString()).n >= 5) throw httpError(429, 'REPORT_RATE', '每小时最多提交5条反馈，请稍后再试');
    if (q.get("SELECT COUNT(*) n FROM resource_reports WHERE status IN ('pending','working')").n >= 1000) throw httpError(503, 'REPORT_QUEUE', '反馈队列暂满，请稍后再试');
    const now = new Date().toISOString();
    const result = q.run('INSERT INTO resource_reports(visitor_id,resource_id,saved_name,kind,body,created_at,updated_at) VALUES(?,?,?,?,?,?,?)', visitor.id, resource.id, resource.name, payload.kind, body, now, now);
    return { id: Number(result.lastInsertRowid), status: 'pending' };
  });
}
function listReports(params, visitorId) {
  const clauses = [], args = [];
  if (visitorId) { clauses.push('visitor_id=?'); args.push(visitorId); }
  if (params.status) {
    if (!['pending','working','resolved','declined'].includes(params.status)) throw httpError(400, 'REPORT_STATUS', '处理状态无效');
    clauses.push('status=?');args.push(params.status);
  }
  const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
  const info = pageInfo(params, q.get('SELECT COUNT(*) n FROM resource_reports' + where, ...args).n);
  const rows = q.all('SELECT id,resource_id,saved_name,kind,body,status,reply,created_at,updated_at FROM resource_reports' + where + ' ORDER BY id DESC LIMIT 12 OFFSET ?', ...args, info.offset);
  return { ...info, items: rows.map(row => {
    const publicRow = q.get("SELECT id FROM resources WHERE id=? AND status='published' AND deleted_at IS NULL", row.resource_id);
    return { id: row.id, resourceId: publicRow ? row.resource_id : null, name: row.saved_name, kind: row.kind, body: row.body, status: row.status, reply: row.reply, createdAt: row.created_at, version: row.updated_at };
  }) };
}
function reviewReport(id, payload, actor) {
  id = intId(id);
  return transaction(() => {
    const old = q.get('SELECT * FROM resource_reports WHERE id=?', id);
    if (!old) throw httpError(404, 'REPORT_NOT_FOUND', '反馈不存在');
    if (!['pending','working','resolved','declined'].includes(payload.status)) throw httpError(400, 'REPORT_STATUS', '处理状态无效');
    if (payload.version !== old.updated_at) throw httpError(409, 'REPORT_CONFLICT', '反馈已被其他操作更新，请刷新后重试');
    const reply = cleanText(payload.reply, { max: 500, multiline: true, field: 'reply' });
    if (['resolved','declined'].includes(payload.status) && !reply) throw httpError(400, 'REPORT_REPLY', '完成处理时请填写结果说明');
    const now = new Date(Math.max(Date.now(), Date.parse(old.updated_at) + 1)).toISOString();
    q.run('UPDATE resource_reports SET status=?,reply=?,updated_at=? WHERE id=?', payload.status, reply, now, id);
    recordAudit({ resourceId: old.resource_id, actor, source: 'admin', action: 'report.review', changes: { reportId: id, status: { before: old.status, after: payload.status }, reply: { before: old.reply, after: reply } } });
    return { ok: true };
  });
}
module.exports = { KINDS, favorite, listFavoriteIds, listFavorites, createReport, listReports, reviewReport };
