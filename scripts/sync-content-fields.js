'use strict';

/**
 * 第二轮内容字段同步：只更新 audience / recommendation / pricing / limitations /
 * verifiedAt / verificationState / sources，不触碰名称、简介、正文、状态、分类、教程与附件。
 *
 * 用法（在 resource-hub 下）：
 *   node scripts/sync-content-fields.js --dry-run
 *   node scripts/sync-content-fields.js --apply
 *
 * 计划绑定：dry-run 写入 tmp/sync-content-plan.json，记录源文件完整 SHA-256、
 * 数据库内容基线指纹与逐字段完整前后值；apply 只执行该计划，并在同一事务内
 * 复核源、基线与每个 before 值，任何变化都零写入拒绝。
 *
 * 身份匹配：type + 完整规范化 URL（协议/hostname 小写；path 大小写、query 原样保留）+ platform。
 * 源映射可用 aliases 显式列出额外允许的 URL（仅白名单，不做模糊匹配）。
 * 同一 URL 指向多条资源视为歧义；两条源映射指向同一资源视为重复，均拒绝写入。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { initDb, q, closeDb, transaction } = require('../server/db');
const { recordAudit } = require('../server/audit');

const root = path.join(__dirname, '..');
const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const DRY = args.includes('--dry-run') || !APPLY;
const sourcePath = path.join(root, 'content', 'content-research.json');
const planPath = process.env.SYNC_PLAN_PATH || path.join(root, 'tmp', 'sync-content-plan.json');
const reportPath = process.env.SYNC_REPORT_PATH || path.join(root, 'tmp', 'sync-content-report.json');

const FIELD_MAP = [
  ['audience', 'audience'],
  ['recommendation', 'recommendation'],
  ['pricingType', 'pricing_type'],
  ['pricingNote', 'pricing_note'],
  ['limitations', 'limitations'],
  ['verifiedAt', 'verified_at'],
  ['verificationState', 'verification_state'],
  ['sources', 'sources'],
];

function canonicalUrl(raw) {
  try {
    const url = new URL(String(raw || '').trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    const host = url.hostname.toLowerCase();
    const port = url.port ? `:${url.port}` : '';
    const pathname = url.pathname || '/';
    return `${url.protocol}//${host}${port}${pathname}${url.search}`;
  } catch {
    return '';
  }
}

function parseArray(raw, fallback = []) {
  try {
    const value = JSON.parse(raw || '[]');
    return Array.isArray(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function desired(item) {
  return {
    audience: JSON.stringify(item.audience || []),
    recommendation: item.recommendation || '',
    pricingType: (item.pricing && item.pricing.type) || 'unknown',
    pricingNote: (item.pricing && item.pricing.note) || '',
    limitations: item.limitations || '',
    verifiedAt: item.checkedAt || '',
    verificationState: item.state || 'pending',
    sources: JSON.stringify(item.sources || []),
  };
}

function keysFor(item) {
  const list = [item.url, ...(Array.isArray(item.aliases) ? item.aliases : [])];
  return [...new Set(list.map(canonicalUrl).filter(Boolean))];
}

function fingerprint(rows) {
  const material = rows
    .map((row) =>
      [
        row.id,
        row.updated_at,
        row.deleted_at,
        row.audience,
        row.recommendation,
        row.pricing_type,
        row.pricing_note,
        row.limitations,
        row.verified_at,
        row.verification_state,
        row.sources,
      ].join('|')
    )
    .sort()
    .join('\n');
  return crypto.createHash('sha256').update(material).digest('hex');
}

function sourceHash() {
  return crypto.createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');
}

function loadSource() {
  return JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
}

function buildPlan(items, rows, baseFingerprint) {
  const index = new Map();
  for (const row of rows) {
    for (const raw of [row.url, row.official_url]) {
      const key = canonicalUrl(raw);
      if (!key) continue;
      const composite = `${row.type}|${key}|${row.platform || ''}`;
      const list = index.get(composite) || [];
      list.push(row);
      index.set(composite, list);
    }
  }

  const counts = { source: items.length, matched: 0, unmatched: 0, ambiguous: 0, duplicateSources: 0, changed: 0, unchanged: 0, trashed: 0 };
  const planned = [];
  const reportItems = [];
  const claimed = new Map();

  for (const item of items) {
    const keys = keysFor(item);
    const entry = { slug: item.slug, type: item.type, keys, matchedId: null, status: 'unmatched', changes: {} };
    const candidateRows = new Map();
    for (const key of keys) {
      const composite = `${item.type}|${key}|${item.platform || ''}`;
      for (const row of index.get(composite) || []) candidateRows.set(row.id, row);
    }
    const candidates = [...candidateRows.values()];

    if (candidates.length > 1) {
      entry.status = 'ambiguous';
      entry.candidates = candidates.map((row) => ({ id: row.id, name: row.name }));
      counts.ambiguous += 1;
      reportItems.push(entry);
      continue;
    }
    if (candidates.length === 1 && candidates[0].deleted_at) {
      entry.status = 'trashed-skip';
      counts.trashed += 1;
      reportItems.push(entry);
      continue;
    }
    if (candidates.length === 0) {
      counts.unmatched += 1;
      reportItems.push(entry);
      continue;
    }

    const row = candidates[0];
    if (claimed.has(row.id)) {
      entry.status = 'duplicate-source';
      entry.conflictWith = claimed.get(row.id);
      counts.duplicateSources += 1;
      reportItems.push(entry);
      continue;
    }
    claimed.set(row.id, item.slug);

    const want = desired(item);
    const changes = {};
    for (const [field, column] of FIELD_MAP) {
      const before = row[column] === null || row[column] === undefined ? '' : String(row[column]);
      if (afterEquals(field, before, want[field])) continue;
      changes[field] = { before, after: want[field] };
    }
    entry.matchedId = row.id;
    entry.matchedName = row.name;
    entry.changes = changes;
    counts.matched += 1;
    if (Object.keys(changes).length === 0) {
      entry.status = 'unchanged';
      counts.unchanged += 1;
    } else {
      entry.status = 'changed';
      counts.changed += 1;
      planned.push({ slug: item.slug, matchedId: row.id, changes });
    }
    reportItems.push(entry);
  }

  return { counts, planned, reportItems, baseFingerprint };
}

function afterEquals(field, before, after) {
  if (field === 'audience' || field === 'sources') {
    return JSON.stringify(parseArray(before)) === JSON.stringify(parseArray(after));
  }
  return before === after;
}

function main() {
  initDb();
  const rows = q.all('SELECT * FROM resources ORDER BY id ASC');
  const baseFingerprint = fingerprint(rows);
  const content = loadSource();
  const items = content.items || [];
  const hash = sourceHash();

  if (DRY) {
    const { counts, planned, reportItems } = buildPlan(items, rows, baseFingerprint);
    const report = {
      mode: 'dry-run',
      generatedAt: new Date().toISOString(),
      source: path.relative(root, sourcePath),
      sourceHash: hash,
      baseFingerprint,
      counts,
      items: reportItems,
    };
    const plan = {
      version: 2,
      generatedAt: report.generatedAt,
      sourceHash: hash,
      baseFingerprint,
      counts,
      items: planned,
    };
    fs.mkdirSync(path.dirname(planPath), { recursive: true });
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`);
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(
      `dry-run：源 ${counts.source} 条，匹配 ${counts.matched}，未匹配 ${counts.unmatched}，歧义 ${counts.ambiguous}，重复源 ${counts.duplicateSources}，需更新 ${counts.changed}，无变化 ${counts.unchanged}`
    );
    console.log(`计划：${path.relative(process.cwd(), planPath)} sourceHash=${hash.slice(0, 12)} base=${baseFingerprint.slice(0, 12)}`);
    closeDb();
    return;
  }

  if (!fs.existsSync(planPath)) {
    console.error('BASELINE_CONFLICT：缺少 dry-run 计划，先执行 --dry-run。');
    closeDb();
    process.exitCode = 2;
    return;
  }
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  if (plan.version !== 2 || plan.sourceHash !== hash) {
    console.error('SOURCE_CONFLICT：dry-run 后源文件已变化，拒绝 apply；请重新 --dry-run。');
    closeDb();
    process.exitCode = 2;
    return;
  }
  if (plan.baseFingerprint !== baseFingerprint) {
    console.error('BASELINE_CONFLICT：dry-run 后数据库内容已变化，拒绝 apply；请重新 --dry-run。');
    closeDb();
    process.exitCode = 2;
    return;
  }

  try {
    transaction(() => {
      const currentRows = q.all('SELECT * FROM resources ORDER BY id ASC');
      if (fingerprint(currentRows) !== plan.baseFingerprint) {
        throw new Error('BASELINE_CONFLICT：事务内基线已变化');
      }
      for (const item of plan.items) {
        const row = q.get('SELECT * FROM resources WHERE id = ?', item.matchedId);
        if (!row || row.deleted_at) throw new Error(`PLAN_STALE：资源 #${item.matchedId} 不存在或已删除`);
        const auditChanges = {};
        const fields = [];
        const values = [];
        for (const [field, column] of FIELD_MAP) {
          const change = item.changes[field];
          if (!change) continue;
          const current = row[column] === null || row[column] === undefined ? '' : String(row[column]);
          if (current !== change.before) throw new Error(`PLAN_STALE：#${item.matchedId} 字段 ${field} 已变化`);
          fields.push(`${column} = ?`);
          values.push(change.after);
          auditChanges[field] = change;
        }
        if (!fields.length) continue;
        q.run(`UPDATE resources SET ${fields.join(', ')} WHERE id = ?`, ...values, item.matchedId);
        recordAudit({
          resourceId: item.matchedId,
          actor: 'sync-content-fields',
          actorType: 'cli',
          source: 'cli',
          action: 'sync',
          changes: auditChanges,
        });
      }
    });
    console.log(`apply 完成：按 dry-run 计划更新 ${plan.items.length} 条，计划与报告未重写。`);
  } catch (error) {
    console.error(`${error.message || 'SYNC_FAILED'}：已回滚，未写入任何字段。`);
    process.exitCode = 2;
  } finally {
    closeDb();
  }
}

if (require.main === module) main();

module.exports = { canonicalUrl, keysFor, desired, fingerprint };
