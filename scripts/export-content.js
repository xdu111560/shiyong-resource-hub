'use strict';

/**
 * 受控内容导出：只导出资源与分类的公开维护字段，不含管理员、投稿联系方式、
 * 私有附件路径或修改记录。供「后台改 → 导出 → 审查回写清单 → Git」流程使用。
 *
 * 用法（在 resource-hub 下）：
 *   node scripts/export-content.js --out content/export-2026-12-01.json
 */

const fs = require('node:fs');
const path = require('node:path');
const { initDb, q, closeDb } = require('../server/db');

const args = process.argv.slice(2);
const outIndex = args.indexOf('--out');
const outPath = outIndex >= 0 ? path.resolve(process.cwd(), args[outIndex + 1] || '') : '';

if (!outPath) {
  console.error('用法：node scripts/export-content.js --out <文件路径>');
  process.exit(1);
}

const RESOURCE_FIELDS = [
  'id', 'name', 'url', 'type', 'platform', 'version', 'version_source', 'featured', 'category_id', 'summary', 'description',
  'tags', 'tutorial_url', 'tutorial_title', 'tutorial_author', 'tutorial_likes', 'tutorial_checked_at', 'tutorial_kind', 'official_url', 'status',
  'created_at', 'updated_at', 'audience', 'recommendation', 'pricing_type', 'pricing_note',
  'limitations', 'verified_at', 'verification_state', 'sources',
];

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value || '');
    return parsed == null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

initDb();

const categories = q.all('SELECT id, slug, name, sort_order FROM categories ORDER BY sort_order ASC, id ASC');
const rows = q.all(
  `SELECT ${RESOURCE_FIELDS.join(', ')} FROM resources WHERE deleted_at IS NULL ORDER BY type ASC, id ASC`
);

const resources = rows.map((row) => ({
  id: row.id,
  name: row.name,
  url: row.url,
  type: row.type,
  platform: row.platform,
  version: row.version,
  versionSource: row.version_source,
  featured: Boolean(row.featured),
  tutorialTitle: row.tutorial_title,
  tutorialAuthor: row.tutorial_author,
  tutorialLikes: row.tutorial_likes,
  tutorialCheckedAt: row.tutorial_checked_at,
  tutorialKind: row.tutorial_kind,
  categorySlug: (categories.find((item) => item.id === row.category_id) || {}).slug || '',
  summary: row.summary,
  description: row.description,
  tags: parseJson(row.tags, []),
  tutorialUrl: row.tutorial_url,
  officialUrl: row.official_url,
  status: row.status,
  audience: parseJson(row.audience, []),
  recommendation: row.recommendation,
  pricing: { type: row.pricing_type, note: row.pricing_note },
  limitations: row.limitations,
  verifiedAt: row.verified_at,
  verificationState: row.verification_state,
  sources: parseJson(row.sources, []),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
}));

const payload = {
  exportedAt: new Date().toISOString(),
  schemaVersion: 6,
  counts: {
    resources: resources.length,
    websites: resources.filter((item) => item.type === 'website').length,
    software: resources.filter((item) => item.type === 'software').length,
    categories: categories.length,
  },
  categories,
  resources,
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`);
console.log(`已导出 ${resources.length} 条资源、${categories.length} 个分类 → ${path.relative(process.cwd(), outPath)}`);
closeDb();
