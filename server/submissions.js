'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const config = require('./config');
const { q, handle } = require('./db');
const { httpError } = require('./errors');
const { LIMITS, cleanText, normalizeUrl, normalizeTags, intId, positiveInt } = require('./validate');
const { ALLOWED, inspectName, verifyMagic, publicFileMeta } = require('./files');
const { createResource } = require('./resources');

const SUBMISSION_STATUSES = new Set(['pending', 'approved', 'rejected']);

// ---------------------------------------------------------------------------
// 限速：投稿用独立前缀复用 login_attempts 表，避免和登录互锁。
// ---------------------------------------------------------------------------

function clientIp(req) {
  if (config.trustProxy) {
    const raw = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (raw) return raw;
  }
  return req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
}

function rateKey(req) {
  return `submission|${clientIp(req).slice(0, 80)}`;
}

function checkSubmitRate(req) {
  const row = q.get('SELECT count, first_at FROM login_attempts WHERE key = ?', rateKey(req));
  if (!row) return { blocked: false, remaining: config.submitRateMax };
  const age = Date.now() - Number(row.first_at);
  if (age > config.submitRateWindowMs) return { blocked: false, remaining: config.submitRateMax };
  if (Number(row.count) >= config.submitRateMax) {
    return {
      blocked: true,
      retryAfterMs: config.submitRateWindowMs - age,
      remaining: 0,
    };
  }
  return { blocked: false, remaining: config.submitRateMax - Number(row.count) };
}

function recordSubmitHit(req) {
  const key = rateKey(req);
  const now = Date.now();
  const row = q.get('SELECT count, first_at FROM login_attempts WHERE key = ?', key);
  if (!row || now - Number(row.first_at) > config.submitRateWindowMs) {
    q.run(
      'INSERT INTO login_attempts (key, count, first_at, blocked_until) VALUES (?, 1, ?, 0) ' +
        'ON CONFLICT(key) DO UPDATE SET count = 1, first_at = excluded.first_at, blocked_until = 0',
      key,
      now
    );
    return;
  }
  q.run('UPDATE login_attempts SET count = count + 1 WHERE key = ?', key);
}

// ---------------------------------------------------------------------------
// 配额与并发：Node 单线程，同步预留即可保证并发请求不会超卖配额。
// ---------------------------------------------------------------------------

const inflight = { count: 0, reservedBytes: 0 };

function pendingBytes() {
  return Number(
    q.get("SELECT COALESCE(SUM(file_size), 0) AS n FROM submissions WHERE status = 'pending' AND file_size > 0").n
  );
}

function reserveSlot(bytes) {
  if (inflight.count >= config.submitConcurrency) {
    throw httpError(429, 'SUBMISSION_BUSY', '当前投稿较多，请稍后重试');
  }
  const pending = pendingBytes();
  if (pending + inflight.reservedBytes + bytes > config.submitQuotaBytes) {
    throw httpError(413, 'SUBMISSION_QUOTA_EXCEEDED', '待审核投稿的存储配额已满，请稍后再投稿');
  }
  inflight.count += 1;
  inflight.reservedBytes += bytes;
  let released = false;
  return function release() {
    if (released) return;
    released = true;
    inflight.count -= 1;
    inflight.reservedBytes = Math.max(0, inflight.reservedBytes - bytes);
  };
}

// ---------------------------------------------------------------------------
// 字段校验
// ---------------------------------------------------------------------------

const CONTROL_FIELDS = ['status', 'featured', 'fileId', 'file_id', 'resourceId', 'resource_id', 'reviewer', 'reviewedBy', 'reviewedAt', 'reviewNote', 'id'];

function rejectControlFields(payload) {
  for (const key of CONTROL_FIELDS) {
    if (payload[key] !== undefined) {
      throw httpError(400, 'FORBIDDEN_FIELD', `投稿不接受控制字段 ${key}`, { field: key });
    }
  }
}

function normalizeSubmission(payload, { partial = false, existing = null } = {}) {
  const base = existing || {};
  const out = {};
  const has = (key) => payload[key] !== undefined;

  if (!partial || has('type')) {
    const type = String(payload.type || base.type || '').trim();
    if (type !== 'website' && type !== 'software') {
      throw httpError(400, 'VALIDATION_ERROR', '投稿类型只能是 website 或 software', { field: 'type' });
    }
    out.type = type;
  }
  const type = out.type || base.type;

  if (!partial || has('name')) {
    out.name = cleanText(payload.name, { max: LIMITS.name, field: 'name', required: true });
  }
  if (!partial || has('summary')) {
    out.summary = cleanText(payload.summary, { max: LIMITS.summary, field: 'summary', required: true });
  }
  if (!partial || has('description')) {
    out.description = cleanText(payload.description, {
      max: LIMITS.description,
      field: 'description',
      required: false,
      multiline: true,
    });
  }
  if (!partial || has('categorySlug')) {
    const slug = cleanText(payload.categorySlug ?? '', { max: 40, field: 'categorySlug' });
    if (slug) {
      const found = q.get('SELECT slug FROM categories WHERE slug = ?', slug);
      if (!found) throw httpError(400, 'VALIDATION_ERROR', '建议分类不存在', { field: 'categorySlug' });
      out.category_slug = slug;
    } else {
      out.category_slug = '';
    }
  }
  if (!partial || has('tags')) {
    out.tags = JSON.stringify(normalizeTags(payload.tags));
  }

  if (type === 'website') {
    if (!partial || has('url')) {
      const url = normalizeUrl(payload.url ?? base.url, { required: true, field: 'url' });
      out.url = url;
    }
    if (!partial) {
      out.platform = null;
      out.version = '';
    }
  } else {
    if (!partial || has('platform')) {
      const platform = String(payload.platform || base.platform || '').trim();
      /* O5：软件投稿只收官方链接，平台可留空（由维护者审核时补充）。 */
      if (platform && platform !== 'android' && platform !== 'windows') {
        throw httpError(400, 'VALIDATION_ERROR', '平台只能是 Android 或 Windows', { field: 'platform' });
      }
      out.platform = platform || null;
    }
    if (!partial || has('version')) {
      out.version = cleanText(payload.version, { max: LIMITS.version, field: 'version', required: true });
    }
    if (!partial || has('url')) {
      const url = normalizeUrl(payload.url ?? base.url, { required: true, field: 'url' });
      out.url = url;
    }
  }

  if (!partial || has('contactName')) {
    out.contact_name = cleanText(payload.contactName ?? '', { max: 40, field: 'contactName' });
  }
  if (!partial || has('contactEmail')) {
    const email = cleanText(payload.contactEmail ?? '', { max: 120, field: 'contactEmail' });
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      throw httpError(400, 'VALIDATION_ERROR', '联系邮箱格式不正确', { field: 'contactEmail' });
    }
    out.contact_email = email;
  }
  if (!partial) {
    out.consent = payload.consent === true || payload.consent === 'true' || payload.consent === '1' ? 1 : 0;
    if (!out.consent) {
      throw httpError(400, 'VALIDATION_ERROR', '请先确认你有权分享该内容并同意审核', { field: 'consent' });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 私有附件
// ---------------------------------------------------------------------------

function privatePathFor(submission) {
  if (!submission || !submission.file_path) return null;
  return path.join(config.privateUploadsDir, submission.file_path);
}

/** 私有附件的落盘名：随机 32 位 hex + 原扩展名，便于审核通过后原样移交。 */
function newPrivateName(ext) {
  return `sub-${crypto.randomBytes(16).toString('hex')}${ext}`;
}

async function removePrivateFile(submission) {
  const full = privatePathFor(submission);
  if (!full) return;
  try {
    await fsp.unlink(full);
  } catch {
    /* already gone */
  }
}

// ---------------------------------------------------------------------------
// 审核动作
// ---------------------------------------------------------------------------

function publicReceipt(row) {
  return {
    code: row.public_code,
    status: row.status,
    type: row.type,
    createdAt: row.created_at,
    message: '投稿已收到，等待管理员审核。审核通过后会出现在对应的网站或软件栏目。',
  };
}

function adminSubmission(row) {
  if (!row) return null;
  const category = row.category_slug
    ? q.get('SELECT id, name, slug FROM categories WHERE slug = ?', row.category_slug)
    : null;
  return {
    id: row.id,
    code: row.public_code,
    type: row.type,
    name: row.name,
    summary: row.summary,
    description: row.description,
    url: row.url,
    platform: row.platform,
    version: row.version,
    categorySlug: row.category_slug,
    category: category || null,
    tags: safeTags(row.tags),
    contactName: row.contact_name,
    contactEmail: row.contact_email,
    contact: { name: row.contact_name || '', email: row.contact_email || '' },
    consent: !!row.consent,
    status: row.status,
    reviewNote: row.review_note,
    reviewedAt: row.reviewed_at,
    reviewedBy: row.reviewed_by,
    resourceId: row.resource_id,
    file: row.file_path
      ? {
          name: row.file_name,
          size: Number(row.file_size),
          sha256: row.file_sha256,
          ext: row.file_ext,
          mime: (ALLOWED.get(row.file_ext) || {}).mime || 'application/octet-stream',
          available: fs.existsSync(privatePathFor(row)),
          transferred: !!row.file_id,
        }
      : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function safeTags(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function createSubmission({ fields, file, ipHash }) {
  const now = new Date().toISOString();
  const code = crypto.randomBytes(9).toString('hex').toUpperCase();
  const info = q.run(
    `INSERT INTO submissions
      (public_code, type, name, summary, description, url, platform, version, category_slug, tags,
       contact_name, contact_email, consent, status, file_path, file_name, file_size, file_sha256, file_ext,
       ip_hash, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?)`,
    code,
    fields.type,
    fields.name,
    fields.summary,
    fields.description,
    fields.url || '',
    fields.platform || null,
    fields.version || '',
    fields.category_slug || '',
    fields.tags || '[]',
    fields.contact_name || '',
    fields.contact_email || '',
    fields.consent ? 1 : 0,
    file ? file.storedName : '',
    file ? file.originalName : '',
    file ? file.size : 0,
    file ? file.sha256 : '',
    file ? file.ext : '',
    ipHash,
    now,
    now
  );
  return getSubmissionById(Number(info.lastInsertRowid));
}

function getSubmissionById(id) {
  const row = q.get('SELECT * FROM submissions WHERE id = ?', intId(id, 'id'));
  if (!row) throw httpError(404, 'NOT_FOUND', '投稿不存在');
  return row;
}

function listSubmissions(params = {}) {
  const status = params.status === undefined || params.status === 'all' ? 'all' : String(params.status);
  if (status !== 'all' && !SUBMISSION_STATUSES.has(status)) {
    throw httpError(400, 'VALIDATION_ERROR', '状态只能是 pending、approved 或 rejected', { field: 'status' });
  }
  const page = params.page === undefined ? 1 : positiveInt(params.page, 'page', { min: 1, max: 100000 });
  const pageSize = params.pageSize === undefined ? 20 : positiveInt(params.pageSize, 'pageSize', { min: 1, max: 50 });
  const where = [];
  const args = [];
  if (status !== 'all') {
    where.push('status = ?');
    args.push(status);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = Number(q.get(`SELECT COUNT(*) AS n FROM submissions ${clause}`, ...args).n);
  const rows = q.all(
    `SELECT * FROM submissions ${clause} ORDER BY (status = 'pending') DESC, created_at DESC, id DESC LIMIT ? OFFSET ?`,
    ...args,
    pageSize,
    (page - 1) * pageSize
  );
  return {
    items: rows.map(adminSubmission),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    counts: countSubmissions(),
  };
}

function countSubmissions() {
  const rows = q.all('SELECT status, COUNT(*) AS n FROM submissions GROUP BY status');
  const counts = { pending: 0, approved: 0, rejected: 0, total: 0 };
  for (const row of rows) {
    counts[row.status] = Number(row.n);
    counts.total += Number(row.n);
  }
  return counts;
}

function updateSubmissionContent(id, payload) {
  const row = getSubmissionById(id);
  if (row.status !== 'pending') {
    throw httpError(409, 'SUBMISSION_NOT_PENDING', '只有待审核投稿可以编辑');
  }
  rejectControlFields(payload);
  const patch = normalizeSubmission(payload, { partial: true, existing: row });
  const sets = [];
  const args = [];
  for (const [column, value] of Object.entries(patch)) {
    sets.push(`${column} = ?`);
    args.push(value);
  }
  if (!sets.length) return adminSubmission(row);
  sets.push('updated_at = ?');
  args.push(new Date().toISOString(), row.id);
  q.run(`UPDATE submissions SET ${sets.join(', ')} WHERE id = ? AND status = 'pending'`, ...args);
  return adminSubmission(getSubmissionById(row.id));
}

/**
 * 批准：只创建一个 published 资源，并把私有附件移交给正式附件目录。
 * 用 `WHERE status = 'pending'` 的更新做幂等闸门，重复/并发请求只会有一个成功。
 */
async function approveSubmission(id, { reviewer, overrides = {} }) {
  const row = getSubmissionById(id);
  // reviewNote 是管理员专用字段，不参与投稿内容校验
  const reviewNote = overrides.reviewNote;
  const content = { ...overrides };
  delete content.reviewNote;
  if (row.status === 'approved') throw httpError(409, 'SUBMISSION_ALREADY_APPROVED', '该投稿已经批准过了');
  if (row.status === 'rejected') throw httpError(409, 'SUBMISSION_REJECTED', '已拒绝的投稿不能再批准');
  rejectControlFields(content);

  const patch = normalizeSubmission(content, { partial: true, existing: row });
  const merged = { ...row, ...patch };
  if (merged.type === 'website' && !merged.url) {
    throw httpError(400, 'VALIDATION_ERROR', '网站投稿缺少访问地址', { field: 'url' });
  }
  if (merged.type === 'software') {
    if (!merged.platform) throw httpError(400, 'VALIDATION_ERROR', '软件投稿缺少平台', { field: 'platform' });
    if (!merged.url) throw httpError(400, 'VALIDATION_ERROR', '软件投稿缺少官方下载地址', { field: 'url' });
  }
  // 历史投稿可能带私有附件；新投稿只收链接，没有附件也能批准。
  const source = privatePathFor(row);
  const hasPrivateFile = Boolean(merged.type === 'software' && source && fs.existsSync(source));
  let categoryId = null;
  const slug = merged.category_slug || '';
  if (slug) {
    const cat = q.get('SELECT id FROM categories WHERE slug = ?', slug);
    categoryId = cat ? cat.id : null;
  }

  let movedTo = null;
  let formalFileId = null;
  const db = handle();
  db.exec('BEGIN IMMEDIATE');
  try {
    const gate = q.run(
      "UPDATE submissions SET status = 'approved', reviewed_at = ?, reviewed_by = ?, review_note = ?, updated_at = ? " +
        "WHERE id = ? AND status = 'pending'",
      new Date().toISOString(),
      reviewer || 'admin',
      cleanText(reviewNote ?? row.review_note ?? '', { max: 500, field: 'reviewNote', multiline: true }),
      new Date().toISOString(),
      row.id
    );
    if (Number(gate.changes) === 0) {
      db.exec('ROLLBACK');
      throw httpError(409, 'SUBMISSION_ALREADY_REVIEWED', '该投稿已被处理，请刷新列表');
    }
    if (merged.type === 'software' && hasPrivateFile) {
      formalFileId = crypto.randomBytes(16).toString('hex');
      movedTo = path.join(config.uploadsDir, `${formalFileId}${row.file_ext}`);
      fs.copyFileSync(source, movedTo);
      q.run(
        'INSERT INTO files (id, original_name, size, sha256, ext, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        formalFileId,
        row.file_name,
        Number(row.file_size),
        row.file_sha256,
        row.file_ext,
        new Date().toISOString()
      );
    }
    const resource = createResource({
      type: merged.type,
      name: merged.name,
      summary: merged.summary,
      description: merged.description,
      url: merged.type === 'website' ? merged.url : merged.url,
      platform: merged.type === 'software' ? merged.platform : null,
      version: merged.version || '',
      categoryId,
      tags: safeTags(merged.tags),
      featured: false,
      status: 'published',
      fileId: formalFileId,
      officialUrl: merged.type === 'software' ? merged.url : null,
    }, { actor: reviewer || 'submission', actorType: 'admin', source: 'submission' });
    q.run('UPDATE submissions SET resource_id = ?, file_id = ?, updated_at = ? WHERE id = ?', resource.id, formalFileId, new Date().toISOString(), row.id);
    db.exec('COMMIT');
    if (hasPrivateFile) {
      try {
        fs.unlinkSync(source);
      } catch {
        /* 私有副本删除失败不影响已移交的正式文件 */
      }
    }
    return { submission: adminSubmission(getSubmissionById(row.id)), resource };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* already rolled back */
    }
    if (movedTo) {
      try {
        fs.unlinkSync(movedTo);
      } catch {
        /* ignore */
      }
    }
    throw err;
  }
}

async function rejectSubmission(id, { reviewer, note }) {
  const row = getSubmissionById(id);
  if (row.status === 'approved') throw httpError(409, 'SUBMISSION_ALREADY_APPROVED', '已批准的投稿不能拒绝');
  if (row.status === 'rejected') throw httpError(409, 'SUBMISSION_ALREADY_REJECTED', '该投稿已经被拒绝过');
  const reason = cleanText(note, { max: 500, field: 'note', required: true, multiline: true });
  const now = new Date().toISOString();
  const gate = q.run(
    "UPDATE submissions SET status = 'rejected', review_note = ?, reviewed_at = ?, reviewed_by = ?, updated_at = ? " +
      "WHERE id = ? AND status = 'pending'",
    reason,
    now,
    reviewer || 'admin',
    now,
    row.id
  );
  if (Number(gate.changes) === 0) throw httpError(409, 'SUBMISSION_ALREADY_REVIEWED', '该投稿已被处理，请刷新列表');
  await removePrivateFile(row);
  return adminSubmission(getSubmissionById(row.id));
}

async function deleteRejectedSubmission(id) {
  const row = getSubmissionById(id);
  if (row.status !== 'rejected') {
    throw httpError(409, 'SUBMISSION_NOT_REJECTED', '只能删除已拒绝的投稿');
  }
  q.run('DELETE FROM submissions WHERE id = ?', row.id);
  await removePrivateFile(row);
  return { ok: true, id: row.id };
}

module.exports = {
  SUBMISSION_STATUSES,
  checkSubmitRate,
  recordSubmitHit,
  clientIp,
  pendingBytes,
  reserveSlot,
  normalizeSubmission,
  rejectControlFields,
  newPrivateName,
  privatePathFor,
  removePrivateFile,
  createSubmission,
  getSubmissionById,
  listSubmissions,
  adminSubmission,
  publicReceipt,
  updateSubmissionContent,
  approveSubmission,
  rejectSubmission,
  deleteRejectedSubmission,
  countSubmissions,
  safeTags,
  inspectName,
  verifyMagic,
  publicFileMeta,
};
