#!/usr/bin/env node
'use strict';

/**
 * GitHub 开源实用软件清单受控导入（幂等、事务、可干跑）。
 *
 *   node scripts/import-github-pc-software.js --dry-run
 *   node scripts/import-github-pc-software.js --apply
 *
 * 安全边界：
 *   - 按规范化 officialUrl / GitHub 仓库来源精确匹配已有软件，不覆盖、不删除任何无关资源；
 *   - 软删除条目跳过且不复活；
 *   - 整批创建/更新在同一 SQLite 事务内提交，任意校验失败全部回滚；
 *   - 不触碰网站条目、管理员、访客、收藏、留言、投稿与现有私密图标。
 */

const fs = require('node:fs');
const path = require('node:path');

process.env.DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
process.env.UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(__dirname, '..', 'uploads');

const ROOT = path.join(__dirname, '..');
const SOURCE_FILE = path.resolve(
  process.env.GITHUB_SOFTWARE_SOURCE || path.join(ROOT, 'content', 'github-pc-software.json')
);

const config = require('../server/config');
const { initDb, closeDb, q, transaction } = require('../server/db');
const { createResource, updateResource, mapResource } = require('../server/resources');

function parseArgs(argv) {
  const options = { apply: false, json: false };
  for (const arg of argv) {
    if (arg === '--apply') options.apply = true;
    else if (arg === '--dry-run') options.apply = false;
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('用法：node scripts/import-github-pc-software.js --dry-run | --apply [--json]');
      process.exit(0);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

function normalizeUrlKey(raw) {
  if (!raw || typeof raw !== 'string') return '';
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    u.protocol = u.protocol.toLowerCase();
    u.hostname = u.hostname.toLowerCase();
    u.hash = '';
    const pathname = u.pathname.replace(/\/+$/, '') || '/';
    return `${u.protocol}//${u.hostname}${u.port ? ':' + u.port : ''}${pathname}${u.search}`;
  } catch {
    return '';
  }
}

function githubRepoKey(raw) {
  if (!raw || typeof raw !== 'string') return '';
  try {
    const u = new URL(raw.trim());
    if (u.hostname.toLowerCase() !== 'github.com') return '';
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length < 2) return '';
    return `github:${parts[0].toLowerCase()}/${parts[1].toLowerCase()}`;
  } catch {
    return '';
  }
}

function loadSource() {
  if (!fs.existsSync(SOURCE_FILE)) throw new Error(`缺少清单文件：${SOURCE_FILE}`);
  const data = JSON.parse(fs.readFileSync(SOURCE_FILE, 'utf8'));
  if (!Array.isArray(data.items) || data.items.length === 0) {
    throw new Error('清单 items 必须是非空数组');
  }
  const verifiedAt = data.verifiedAt || '2026-12-26';
  const seenSlugs = new Set();
  const seenUrls = new Set();
  for (const item of data.items) {
    if (!item.slug || seenSlugs.has(item.slug)) throw new Error(`slug 缺失或重复：${item.slug}`);
    seenSlugs.add(item.slug);
    const key = normalizeUrlKey(item.officialUrl);
    if (!key) throw new Error(`[${item.slug}] officialUrl 无效：${item.officialUrl}`);
    if (seenUrls.has(key)) throw new Error(`[${item.slug}] 重复 officialUrl：${item.officialUrl}`);
    seenUrls.add(key);
  }
  return { verifiedAt, items: data.items };
}

function categoryIdFor(slug) {
  const row = q.get('SELECT id FROM categories WHERE slug = ?', slug);
  if (!row) throw new Error(`分类不存在：${slug}`);
  return row.id;
}

function buildExistingIndex() {
  const rows = q.all("SELECT * FROM resources WHERE type = 'software' ORDER BY id ASC");
  const byUrl = new Map();
  const byRepo = new Map();
  const byName = new Map();
  for (const row of rows) {
    const urlKey = normalizeUrlKey(row.official_url);
    if (urlKey && !byUrl.has(urlKey)) byUrl.set(urlKey, row);
    const repoKey = githubRepoKey(row.official_url);
    if (repoKey && !byRepo.has(repoKey)) byRepo.set(repoKey, row);
    try {
      const sources = JSON.parse(row.sources || '[]');
      if (Array.isArray(sources)) {
        for (const s of sources) {
          const rKey = githubRepoKey(s && s.url);
          if (rKey && !byRepo.has(rKey)) byRepo.set(rKey, row);
        }
      }
    } catch {
      /* ignore malformed sources */
    }
    const nameKey = String(row.name || '').trim().toLowerCase();
    if (nameKey && !byName.has(nameKey)) byName.set(nameKey, row);
  }
  return { byUrl, byRepo, byName };
}

function findMatch(item, index) {
  const urlKey = normalizeUrlKey(item.officialUrl);
  if (urlKey && index.byUrl.has(urlKey)) return index.byUrl.get(urlKey);
  const directRepo = githubRepoKey(item.officialUrl);
  if (directRepo && index.byRepo.has(directRepo)) return index.byRepo.get(directRepo);
  for (const s of item.sources || []) {
    const rKey = githubRepoKey(s && s.url);
    if (rKey && index.byRepo.has(rKey)) return index.byRepo.get(rKey);
  }
  const nameKey = String(item.name || '').trim().toLowerCase();
  if (nameKey && index.byName.has(nameKey)) return index.byName.get(nameKey);
  return null;
}

function desiredFor(item, verifiedAt) {
  return {
    type: 'software',
    name: item.name,
    summary: item.summary,
    description: item.description,
    url: '',
    officialUrl: item.officialUrl,
    platform: item.platform || 'windows',
    platformLinks: item.platformLinks,
    version: item.version || '',
    versionSource: item.versionSource || '',
    categoryId: categoryIdFor(item.categorySlug),
    tags: item.tags || [],
    audience: item.audience || [],
    recommendation: item.recommendation || '',
    pricingType: item.pricingType || 'free',
    pricingNote: item.pricingNote || '',
    limitations: item.limitations || '',
    verificationState: 'verified',
    verifiedAt: item.verifiedAt || verifiedAt,
    sources: item.sources || [],
    featured: false,
    status: 'published',
  };
}

function diffFields(existingRow, desired) {
  const cur = mapResource(existingRow, { admin: true, detail: true });
  const changed = [];
  const scalars = [
    ['name', cur.name, desired.name],
    ['summary', cur.summary, desired.summary],
    ['description', cur.description, desired.description],
    ['officialUrl', normalizeUrlKey(cur.officialUrl), normalizeUrlKey(desired.officialUrl)],
    ['platform', cur.platform, desired.platform],
    ['categoryId', cur.categoryId, desired.categoryId],
    ['recommendation', cur.recommendation, desired.recommendation],
    ['pricingType', cur.pricing ? cur.pricing.type : 'unknown', desired.pricingType],
    ['pricingNote', cur.pricing ? cur.pricing.note : '', desired.pricingNote],
    ['limitations', cur.limitations, desired.limitations],
    ['verificationState', cur.verificationState, desired.verificationState],
    ['verifiedAt', cur.verifiedAt, desired.verifiedAt],
    ['status', cur.status, desired.status],
  ];
  for (const [field, before, after] of scalars) {
    if (String(before ?? '') !== String(after ?? '')) changed.push(field);
  }
  if (JSON.stringify(cur.tags || []) !== JSON.stringify(desired.tags || [])) changed.push('tags');
  if (JSON.stringify(cur.audience || []) !== JSON.stringify(desired.audience || [])) changed.push('audience');
  const normLinks = (arr) => (arr || []).map((l) => ({ platform: l.platform, url: normalizeUrlKey(l.url) }));
  if (JSON.stringify(normLinks(cur.platformLinks)) !== JSON.stringify(normLinks(desired.platformLinks))) {
    changed.push('platformLinks');
  }
  const normSources = (arr) => (arr || []).map((s) => ({ url: normalizeUrlKey(s.url), label: s.label || '' }));
  if (JSON.stringify(normSources(cur.sources)) !== JSON.stringify(normSources(desired.sources))) {
    changed.push('sources');
  }
  return changed;
}

function countSnapshot() {
  return {
    total: q.get('SELECT COUNT(*) AS n FROM resources WHERE deleted_at IS NULL').n,
    software: q.get("SELECT COUNT(*) AS n FROM resources WHERE type = 'software' AND deleted_at IS NULL").n,
    websites: q.get("SELECT COUNT(*) AS n FROM resources WHERE type = 'website' AND deleted_at IS NULL").n,
    admins: q.get('SELECT COUNT(*) AS n FROM admins').n,
    submissions: q.get('SELECT COUNT(*) AS n FROM submissions').n,
    comments: q.get('SELECT COUNT(*) AS n FROM comments').n,
  };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  initDb({ dbPath: config.dbPath });

  const { verifiedAt, items } = loadSource();
  const before = countSnapshot();
  const index = buildExistingIndex();

  const plan = items.map((item) => {
    const desired = desiredFor(item, verifiedAt);
    const existing = findMatch(item, index);
    if (!existing) {
      return { slug: item.slug, name: item.name, categorySlug: item.categorySlug, action: 'create', existingId: null, changed: [], desired };
    }
    if (existing.deleted_at) {
      return { slug: item.slug, name: item.name, categorySlug: item.categorySlug, action: 'skip-trashed', existingId: existing.id, changed: [], desired };
    }
    const changed = diffFields(existing, desired);
    return {
      slug: item.slug,
      name: item.name,
      categorySlug: item.categorySlug,
      action: changed.length ? 'update' : 'unchanged',
      existingId: existing.id,
      changed,
      desired,
    };
  });

  const summary = {
    total: plan.length,
    create: plan.filter((p) => p.action === 'create').length,
    update: plan.filter((p) => p.action === 'update').length,
    unchanged: plan.filter((p) => p.action === 'unchanged').length,
    skipTrashed: plan.filter((p) => p.action === 'skip-trashed').length,
  };

  if (!options.apply) {
    if (options.json) {
      console.log(JSON.stringify({ mode: 'dry-run', before, summary, items: plan.map(({ desired, ...rest }) => rest) }, null, 2));
    } else {
      console.log(`dry-run：清单 ${summary.total} 条 → 待新增 ${summary.create}、待更新 ${summary.update}、无变化 ${summary.unchanged}、跳过回收站 ${summary.skipTrashed}`);
      console.log(`当前库：总计 ${before.total}（软件 ${before.software}，网站 ${before.websites}）`);
      for (const p of plan) {
        if (p.action !== 'unchanged') {
          console.log(`  - [${p.categorySlug}] ${p.name} → ${p.action}${p.changed.length ? ` (${p.changed.join(', ')})` : ''}`);
        }
      }
    }
    closeDb();
    return;
  }

  const applied = { created: 0, updated: 0, unchanged: 0, skipped: 0, createdIds: [] };
  transaction(() => {
    for (const p of plan) {
      if (p.action === 'create') {
        const res = createResource(p.desired, { actor: 'import-github-pc-software', source: 'cli' });
        applied.created += 1;
        applied.createdIds.push(res.id);
      } else if (p.action === 'update') {
        updateResource(p.existingId, p.desired, { actor: 'import-github-pc-software', source: 'cli' });
        applied.updated += 1;
      } else if (p.action === 'skip-trashed') {
        applied.skipped += 1;
      } else {
        applied.unchanged += 1;
      }
    }
  });

  const after = countSnapshot();
  if (options.json) {
    console.log(JSON.stringify({ mode: 'apply', before, after, applied }, null, 2));
  } else {
    console.log(`apply 完成：新增 ${applied.created}、更新 ${applied.updated}、无变化 ${applied.unchanged}、跳过回收站 ${applied.skipped}`);
    console.log(`资源总数：${before.total} → ${after.total}（软件 ${before.software} → ${after.software}，网站 ${before.websites} → ${after.websites}）`);
    console.log(`管理员 ${before.admins} → ${after.admins}，投稿 ${before.submissions} → ${after.submissions}，留言 ${before.comments} → ${after.comments}`);
  }
  closeDb();
}

try {
  main();
} catch (error) {
  console.error(`导入失败：${error.message}`);
  try {
    closeDb();
  } catch {
    /* ignore */
  }
  process.exitCode = 1;
}
