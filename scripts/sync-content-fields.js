'use strict';

/**
 * 第二轮内容字段同步：只更新 audience / recommendation / pricing / limitations /
 * verifiedAt / verificationState / sources，不触碰名称、简介、正文、状态、分类、教程与附件。
 *
 * 用法（在 resource-hub 下）：
 *   node scripts/sync-content-fields.js --dry-run
 *   node scripts/sync-content-fields.js --apply
 *
 * 身份匹配：type + 规范化 URL（站点用 url，软件用 official_url）+ platform。
 * 只有唯一匹配才写入；未匹配或匹配到多条会报告并跳过，绝不批量新建/全库覆盖。
 */

const fs = require('node:fs');
const path = require('node:path');
const { initDb, q, closeDb } = require('../server/db');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const DRY = args.includes('--dry-run') || !APPLY;
const sourcePath = path.join(__dirname, '..', 'content', 'content-research.json');
const reportPath = path.join(__dirname, '..', 'content', 'round2-sync-report.json');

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

function normalizeKey(raw) {
  try {
    const url = new URL(String(raw || '').trim());
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    return `${host}${pathname}`.toLowerCase();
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

function main() {
  initDb();
  const content = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
  const items = content.items || [];
  const rows = q.all('SELECT * FROM resources ORDER BY id ASC');
  const byType = new Map();
  for (const row of rows) {
    for (const raw of [row.url, row.official_url]) {
      const key = normalizeKey(raw);
      if (!key) continue;
      const composite = `${row.type}|${key}|${row.platform || ''}`;
      const list = byType.get(composite) || [];
      list.push(row);
      byType.set(composite, list);
    }
  }

  const report = { mode: DRY ? 'dry-run' : 'apply', generatedAt: new Date().toISOString(), source: sourcePath, counts: { source: items.length, matched: 0, unmatched: 0, ambiguous: 0, changed: 0, unchanged: 0 }, items: [] };

  for (const item of items) {
    const key = normalizeKey(item.url);
    const composite = `${item.type}|${key}|${item.platform || ''}`;
    const candidates = [...new Map((byType.get(composite) || []).map((row) => [row.id, row])).values()];
    const entry = { slug: item.slug, type: item.type, key, matchedId: null, status: 'unmatched', changes: {} };
    if (candidates.length > 1) {
      entry.status = 'ambiguous';
      entry.candidates = candidates.map((row) => ({ id: row.id, name: row.name }));
      report.counts.ambiguous += 1;
      report.items.push(entry);
      continue;
    }
    if (candidates.length === 0) {
      report.counts.unmatched += 1;
      report.items.push(entry);
      continue;
    }
    const row = candidates[0];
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
        const fields = [];
        const values = [];
        for (const [field, column] of FIELD_MAP) {
          if (!(field in diff)) continue;
          fields.push(`${column} = ?`);
          values.push(want[field]);
        }
        q.run(`UPDATE resources SET ${fields.join(', ')} WHERE id = ?`, ...values, row.id);
      }
    }
    report.counts.matched += 1;
    report.items.push(entry);
  }

  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`${DRY ? 'dry-run' : 'apply'}：源 ${report.counts.source} 条，匹配 ${report.counts.matched}，未匹配 ${report.counts.unmatched}，歧义 ${report.counts.ambiguous}，需更新 ${report.counts.changed}，无变化 ${report.counts.unchanged}`);
  for (const entry of report.items) {
    if (entry.status === 'changed') console.log(`  更新 #${entry.matchedId} ${entry.matchedName}：${Object.keys(entry.changes).join(',')}`);
    if (entry.status === 'unmatched') console.log(`  未匹配 ${entry.slug} (${entry.key})`);
    if (entry.status === 'ambiguous') console.log(`  歧义 ${entry.slug} -> ${entry.candidates.map((c) => `#${c.id}`).join(',')}`);
  }
  console.log(`报告：${path.relative(process.cwd(), reportPath)}`);
  closeDb();
}

function afterEquals(field, before, after) {
  if (field === 'audience' || field === 'sources') {
    return JSON.stringify(parseArray(before)) === JSON.stringify(parseArray(after));
  }
  return before === after;
}

main();
