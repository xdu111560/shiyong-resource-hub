'use strict';

const crypto = require('node:crypto');
const { q, transaction } = require('./db');
const { intId } = require('./validate');
const { httpError } = require('./errors');

const DEFAULT_MIN_HITS = 2;

// Reject emails, phone numbers, tokens, API keys, URLs, credentials, or private phrases before touching DB.
const SENSITIVE_RE = [
  /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i,
  /(?:^|\D)1[3-9]\d{9}(?:\D|$)/,
  /\bsk-[a-z0-9_-]{8,}\b/i,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[a-zA-Z0-9]{12,}\b/,
  /\beyJ[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]{8,}/,
  /\b[a-f0-9]{20,}\b/i,
  /(?:https?:\/\/|www\.)/i,
  /(?:密码|口令|凭证|密钥|apikey|api_key|secret|bearer|cookie|password|token)/i,
  /\d{8,}/,
];

function beijingDay(nowMs = Date.now()) {
  return new Date(nowMs + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function sanitizeGapTerm(raw) {
  if (typeof raw !== 'string') return null;
  const display = raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (display.length < 2 || display.length > 36) return null;
  for (const re of SENSITIVE_RE) {
    if (re.test(display)) return null;
  }
  if (!/^[\p{L}\p{N} .+#()（）_-]{2,36}$/u.test(display)) return null;
  const termKey = display.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
  return { termKey, display };
}

function hashFingerprint(fp) {
  return crypto.createHash('sha256').update(String(fp || 'anon')).digest('hex').slice(0, 24);
}

function recordGap({ rawTerm, source = 'search_miss', fingerprint = 'anon', nowMs = Date.now() } = {}) {
  const clean = sanitizeGapTerm(rawTerm);
  if (!clean) return { recorded: false, reason: 'filtered' };
  const safeSource = source === 'feedback' ? 'feedback' : 'search_miss';
  const day = beijingDay(nowMs);
  const fpHash = hashFingerprint(fingerprint);
  const nowIso = new Date(nowMs).toISOString();

  return transaction(() => {
    let row = q.get('SELECT * FROM missing_resource_gaps WHERE term_key = ?', clean.termKey);
    if (!row) {
      const info = q.run(
        `INSERT INTO missing_resource_gaps (term_key, display_term, source, hit_count, status, first_seen_at, last_seen_at)
         VALUES (?, ?, ?, 0, 'open', ?, ?)`,
        clean.termKey,
        clean.display,
        safeSource,
        nowIso,
        nowIso
      );
      row = q.get('SELECT * FROM missing_resource_gaps WHERE id = ?', info.lastInsertRowid);
    }
    const targetId = row.status === 'merged' && row.merged_into_id ? Number(row.merged_into_id) : Number(row.id);
    const ins = q.run(
      `INSERT OR IGNORE INTO missing_resource_gap_hits (gap_id, fp_hash, hit_day)
       VALUES (?, ?, ?)`,
      targetId,
      fpHash,
      day
    );
    if (ins.changes > 0) {
      q.run(
        'UPDATE missing_resource_gaps SET hit_count = hit_count + 1, last_seen_at = ? WHERE id = ?',
        nowIso,
        targetId
      );
      return { recorded: true, deduplicated: false, gapId: targetId };
    }
    return { recorded: true, deduplicated: true, gapId: targetId };
  });
}

function listAdminGaps({ status = 'open', minHits = DEFAULT_MIN_HITS } = {}) {
  const safeStatus = ['open', 'ignored', 'merged', 'drafted', 'all'].includes(String(status)) ? String(status) : 'open';
  const threshold = Math.max(1, Math.min(100, Number.parseInt(String(minHits ?? DEFAULT_MIN_HITS), 10) || DEFAULT_MIN_HITS));
  const where = [];
  const params = [];
  if (safeStatus !== 'all') {
    where.push('status = ?');
    params.push(safeStatus);
  }
  if (safeStatus === 'open') {
    where.push('hit_count >= ?');
    params.push(threshold);
  }
  const sql = `SELECT id, display_term, source, hit_count, status, merged_into_id, draft_submission_id, first_seen_at, last_seen_at
                 FROM missing_resource_gaps
                 ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                 ORDER BY hit_count DESC, last_seen_at DESC, id DESC
                 LIMIT 60`;
  const rows = q.all(sql, ...params);
  return {
    status: safeStatus,
    minHits: threshold,
    items: rows.map((r) => ({
      id: Number(r.id),
      term: r.display_term,
      source: r.source,
      hitCount: Number(r.hit_count),
      status: r.status,
      mergedIntoId: r.merged_into_id ? Number(r.merged_into_id) : null,
      draftSubmissionId: r.draft_submission_id ? Number(r.draft_submission_id) : null,
      firstSeenAt: r.first_seen_at,
      lastSeenAt: r.last_seen_at,
    })),
  };
}

function updateAdminGap(rawId, payload = {}) {
  const id = intId(rawId);
  const action = String(payload.action || '');
  if (!['ignore', 'reopen', 'merge', 'draft'].includes(action)) {
    throw httpError(400, 'INVALID_ACTION', '不支持的操作类型');
  }
  return transaction(() => {
    const row = q.get('SELECT * FROM missing_resource_gaps WHERE id = ?', id);
    if (!row) throw httpError(404, 'GAP_NOT_FOUND', '待收录条目不存在');

    if (action === 'ignore') {
      q.run("UPDATE missing_resource_gaps SET status = 'ignored' WHERE id = ?", id);
      return { id, status: 'ignored' };
    }
    if (action === 'reopen') {
      q.run("UPDATE missing_resource_gaps SET status = 'open', merged_into_id = NULL WHERE id = ?", id);
      return { id, status: 'open' };
    }
    if (action === 'merge') {
      const targetId = intId(payload.targetId);
      if (targetId === id) throw httpError(400, 'INVALID_MERGE', '不能合并到自身');
      const target = q.get('SELECT * FROM missing_resource_gaps WHERE id = ?', targetId);
      if (!target || target.status === 'merged') throw httpError(404, 'TARGET_NOT_FOUND', '目标待收录条目不存在');
      const sourceHits = q.all('SELECT fp_hash, hit_day FROM missing_resource_gap_hits WHERE gap_id = ?', id);
      let added = 0;
      for (const h of sourceHits) {
        const ins = q.run(
          'INSERT OR IGNORE INTO missing_resource_gap_hits (gap_id, fp_hash, hit_day) VALUES (?, ?, ?)',
          targetId,
          h.fp_hash,
          h.hit_day
        );
        if (ins.changes > 0) added += 1;
      }
      if (added > 0) {
        q.run(
          'UPDATE missing_resource_gaps SET hit_count = hit_count + ?, last_seen_at = ? WHERE id = ?',
          added,
          new Date().toISOString(),
          targetId
        );
      }
      q.run("UPDATE missing_resource_gaps SET status = 'merged', merged_into_id = ? WHERE id = ?", targetId, id);
      return { id, status: 'merged', mergedIntoId: targetId, addedHits: added };
    }

    // action === 'draft': create a PENDING submission draft — NEVER auto-publish!
    const type = payload.type === 'website' ? 'website' : 'software';
    const receipt = 'GAP-' + crypto.randomBytes(4).toString('hex').toUpperCase();
    const now = new Date().toISOString();
    const safeUrl = typeof payload.url === 'string' && /^https?:\/\//i.test(payload.url.trim()) ? payload.url.trim().slice(0, 300) : '';
    const note = typeof payload.note === 'string' ? payload.note.trim().slice(0, 200) : '';
    const summary = note || `来自站内搜索零结果/缺口汇总（累计 ${row.hit_count} 次有效需求），待人工核验官方链接后审核发布。`;
    const info = q.run(
      `INSERT INTO submissions (public_code, type, name, summary, description, url, platform, category_slug, tags, status, review_note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      receipt,
      type,
      row.display_term,
      summary,
      '由后台待收录清单转为待审核草稿，须人工补全并核验官方来源后方可发布。',
      safeUrl,
      type === 'software' ? 'windows' : null,
      '',
      '[]',
      '待收录清单转草稿',
      now,
      now
    );
    const subId = Number(info.lastInsertRowid);
    q.run(
      "UPDATE missing_resource_gaps SET status = 'drafted', draft_submission_id = ? WHERE id = ?",
      subId,
      id
    );
    return { id, status: 'drafted', draftSubmissionId: subId, receiptCode: receipt };
  });
}

module.exports = {
  DEFAULT_MIN_HITS,
  sanitizeGapTerm,
  recordGap,
  listAdminGaps,
  updateAdminGap,
};
