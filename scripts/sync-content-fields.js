'use strict';

/**
 * 第二轮内容字段同步：只更新 audience / recommendation / pricing / limitations /
 * verifiedAt / verificationState / sources，不触碰名称、简介、正文、状态、分类、教程与附件。
 *
 * 用法（在 resource-hub 下）：
 *   node scripts/sync-content-fields.js --dry-run
 *   node scripts/sync-content-fields.js --apply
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

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const DRY = args.includes('--dry-run') || !APPLY;
const sourcePath = path.join(__dirname, '..', 'content', 'content-research.json');
const reportPath = path.join(__dirname, '..', 'content', 'round2-sync-report.json');
const planPath = path.join(__dirname, '..', 'content', 'round3-sync-plan.json');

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
    .map((row) => [row.id, row.updated_at, row.deleted_at, row.audience, row.recommendation, row.pricing_type, row.pricing_note, row.limitations, row.verified_at, row.verification_state, row.sources].join('|'))
    .sort()
    .join('\n');
  return crypto.createHash('sha256').update(material).digest('hex');
}

function main() {
  initDb();
  const content = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
  const items = content.items || [];
  const rows = q.all('SELECT * FROM resources ORDER BY id ASC');
  const baseFingerprint = fingerprint(rows);
  let plan = null;
  if (APPLY && fs.existsSync(planPath)) {
    plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
    if (plan.baseFingerprint !== baseFingerprint) {
      console.error('BASELINE_CONFLICT：dry-run 之后数据库内容已变化，拒绝 apply；请重新执行 --dry-run。');
      closeDb();
      process.exitCode = 2;
      return;
    }
  }
  if (APPLY && !plan) {
    console.error('BASELINE_CONFLICT：缺少 dry-run 计划文件，拒绝 apply；请先执行 --dry-run。');
    closeDb();
    process.exitCode = 2;
    return;
  }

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

  const report = {
    mode: DRY ? 'dry-run' : 'apply',
    generatedAt: new Date().toISOString(),
    source: sourcePath,
    counts: { source: items.length, matched: 0, unmatched: 0, ambiguous: 0, duplicateSources: 0, changed: 0, unchanged: 0 },
    items: [],
  };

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
      report.counts.ambiguous += 1;
      report.items.push(entry);
      continue;
    }
    if (candidates.length === 1 && candidates[0].deleted_at) {
      entry.status = 'trashed-skip';
      report.counts.trashed = (report.counts.trashed || 0) + 1;
      report.items.push(entry);
      continue;
    }
    if (candidates.length === 0) {
      report.counts.unmatched += 1;
      report.items.push(entry);
      continue;
    }

    const row = candidates[0];
    if (claimed.has(row.id)) {
      entry.status = 'duplicate-source';
      entry.conflictWith = claimed.get(row.id);
      report.counts.duplicateSources += 1;
      report.items.push(entry);
      continue;
    }
    claimed.set(row.id, item.slug);

    const want = desired(item);
    const diff = {};
    for (const [field, column] of FIELD_MAP) {
      const before = row[column] === null || row[column] === undefined ? '' : String(row[column]);
      if (afterEquals(field, before, want[field])) continue;
      diff[field] = { before: before.slice(0, 160), after: want[field].slice(0, 160) };
    }
    entry.matchedId = row.id;
    entry.matchedName = row.name;
    entry.changes = diff;
    if (Object.keys(diff).length === 0) {
      entry.status = 'unchanged';
      report.counts.unchanged += 1;
    } else {
      entry.status = 'changed';
      report.counts.changed += 1;
      if (!DRY) {
        const auditChanges = {};
        for (const field of Object.keys(diff)) auditChanges[field] = diff[field];
        const fields = [];
        const values = [];
        for (const [field, column] of FIELD_MAP) {
          if (!(field in diff)) continue;
          fields.push(`${column} = ?`);
          values.push(want[field]);
        }
        transaction(() => {
          q.run(`UPDATE resources SET ${fields.join(', ')} WHERE id = ?`, ...values, row.id);
          recordAudit({ resourceId: row.id, actor: 'sync-content-fields', actorType: 'cli', source: 'cli', action: 'sync', changes: auditChanges });
        });
      }
    }
    report.counts.matched += 1;
    report.items.push(entry);
  }

  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`${DRY ? 'dry-run' : 'apply'}：源 ${report.counts.source} 条，匹配 ${report.counts.matched}，未匹配 ${report.counts.unmatched}，歧义 ${report.counts.ambiguous}，重复源 ${report.counts.duplicateSources}，需更新 ${report.counts.changed}，无变化 ${report.counts.unchanged}`);
  for (const entry of report.items) {
    if (entry.status === 'changed') console.log(`  更新 #${entry.matchedId} ${entry.matchedName}：${Object.keys(entry.changes).join(',')}`);
    if (entry.status === 'unmatched') console.log(`  未匹配 ${entry.slug} (${entry.keys.join(' , ')})`);
    if (entry.status === 'ambiguous') console.log(`  歧义 ${entry.slug} -> ${entry.candidates.map((c) => `#${c.id}`).join(',')}`);
    if (entry.status === 'duplicate-source') console.log(`  重复源 ${entry.slug} 与 ${entry.conflictWith} 指向 #${entry.matchedId}`);
  }
  plan = { baseFingerprint, generatedAt: report.generatedAt, counts: report.counts, items: report.items.map((item) => ({ slug: item.slug, matchedId: item.matchedId, status: item.status, changes: item.changes })) };
  fs.writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`);
  console.log(`报告：${path.relative(process.cwd(), reportPath)}`);
  console.log(`计划：${path.relative(process.cwd(), planPath)} planHash=${baseFingerprint.slice(0, 12)}`);
  closeDb();
}

function afterEquals(field, before, after) {
  if (field === 'audience' || field === 'sources') {
    return JSON.stringify(parseArray(before)) === JSON.stringify(parseArray(after));
  }
  return before === after;
}

if (require.main === module) main();

module.exports = { canonicalUrl, keysFor };
