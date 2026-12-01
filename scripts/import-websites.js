#!/usr/bin/env node
'use strict';

/**
 * 网站收录导入（受控、幂等、可清理）。
 *
 *   node scripts/import-websites.js --dry-run
 *   node scripts/import-websites.js --apply
 *
 * 行为：
 *   - 只处理 content/websites.json 里的 8 条在册站点，按「规范化完整 URL」去重；
 *   - 已存在的同 URL 网站条目只做字段同步，不会新建第二条；
 *   - content/websites.json 的 removed[] 记录已下线条目：--apply 时只删除 URL 精确匹配的
 *     那一条网站记录（先备份、先记录 ID），不清库、不批量删除其他资源；
 *   - 已下线 URL 不允许再次出现在 sites[]，否则直接报错，防止重新导入；
 *   - 不动 Windows/Android 软件、不动管理员、不动投稿；
 *   - --apply 前备份数据库到 backups/<时间戳>-websites/；
 *   - 结果写 content/website-import-report.json。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

process.env.DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
process.env.UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(__dirname, '..', 'uploads');

const ROOT = path.join(__dirname, '..');
const CONTENT_DIR = path.join(ROOT, 'content');
const SOURCE_FILE = path.join(CONTENT_DIR, 'websites.json');
const REPORT_FILE = path.resolve(
  process.env.WEBSITE_IMPORT_REPORT || path.join(CONTENT_DIR, 'website-import-report.json')
);
const BACKUP_ROOT = path.join(ROOT, 'backups');
const EXPECTED_SITES = 8;
const BLOCKED_HOSTS = new Set(['wymp3.com', 'www.wymp3.com']);

const config = require('../server/config');
const { initDb, closeDb, q } = require('../server/db');
const { createResource, updateResource, mapResource, deleteResource } = require('../server/resources');

function parseArgs(argv) {
  const options = { apply: false, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--apply') options.apply = true;
    else if (arg === '--dry-run') options.apply = false;
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('用法：node scripts/import-websites.js --dry-run | --apply [--json]');
      process.exit(0);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

/** 规范化完整 URL：协议与主机小写，路径与查询参数原样保留。 */
function normalizeUrl(raw, slug) {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    throw new Error(`[${slug}] URL 不合法：${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`[${slug}] 只接受 http/https：${raw}`);
  }
  url.protocol = url.protocol.toLowerCase();
  url.hostname = url.hostname.toLowerCase();
  return url.href;
}

function loadSource() {
  if (!fs.existsSync(SOURCE_FILE)) throw new Error(`缺少 ${SOURCE_FILE}`);
  const data = JSON.parse(fs.readFileSync(SOURCE_FILE, 'utf8'));
  if (!Array.isArray(data.sites) || data.sites.length !== EXPECTED_SITES) {
    throw new Error(`websites.json 必须包含 ${EXPECTED_SITES} 条在册站点`);
  }
  if (data.removed !== undefined && !Array.isArray(data.removed)) {
    throw new Error('websites.json 的 removed 必须是数组');
  }
  const removed = data.removed || [];
  for (const item of removed) {
    if (!item || typeof item.url !== 'string') throw new Error('removed[] 每项必须有 url');
  }
  const removedUrls = new Set(removed.map((item) => normalizeUrl(item.url, 'removed')));
  const siteUrls = new Set();
  for (const site of data.sites) {
    const normalized = normalizeUrl(site.url, site.slug);
    const host = new URL(normalized).hostname;
    if (removedUrls.has(normalized) || BLOCKED_HOSTS.has(host)) {
      throw new Error(`[${site.slug}] 已下线的站点不允许重新收录：${site.url}`);
    }
    if (siteUrls.has(normalized)) throw new Error(`[${site.slug}] 重复 URL：${site.url}`);
    siteUrls.add(normalized);
  }
  return { sites: data.sites, removed };
}

function buildDescription(site) {
  const steps = site.steps.map((step, index) => `${index + 1}. ${step}`).join('\n');
  const research = site.research || {};
  const lines = [`使用步骤：`, steps, '', `核对记录（${research.label || research.state || '未标注'}）：`, research.note || '无'];
  return lines.join('\n');
}

function categoryIdFor(slug) {
  if (!slug) return null;
  const row = q.get('SELECT id FROM categories WHERE slug = ?', slug);
  if (!row) throw new Error(`分类不存在：${slug}`);
  return row.id;
}

function findExisting(normalizedUrl) {
  const rows = q.all("SELECT id, url, type, status, name, deleted_at FROM resources WHERE type = 'website'");
  for (const row of rows) {
    let candidate = null;
    try {
      candidate = normalizeUrl(row.url, `db-${row.id}`);
    } catch {
      continue;
    }
    if (candidate === normalizedUrl) return row;
  }
  return null;
}

function sameValue(left, right) {
  if (left === right) return true;
  if (left === null || left === undefined || left === '') return right === null || right === undefined || right === '';
  if (typeof left === 'number' || typeof right === 'number') return Number(left) === Number(right);
  return String(left) === String(right);
}

function planSite(site) {
  const url = normalizeUrl(site.url, site.slug);
  const categoryId = categoryIdFor(site.categorySlug);
  const desired = {
    type: 'website',
    name: site.name,
    summary: site.summary,
    description: buildDescription(site),
    url,
    platform: null,
    version: null,
    categoryId,
    tags: site.tags,
    featured: false,
    status: site.status || 'published',
    fileId: null
  };

  const existing = findExisting(url);
  if (!existing) {
    return { slug: site.slug, action: 'create', url, desired, existingId: null, changed: [] };
  }
  if (existing.deleted_at) {
    return { slug: site.slug, action: 'skip-trashed', url, desired, existingId: existing.id, changed: [] };
  }

  const current = mapResource(q.get('SELECT * FROM resources WHERE id = ?', existing.id), { admin: true, detail: true });
  const changed = [];
  const compare = {
    name: current.name,
    summary: current.summary,
    description: current.description,
    url: current.url,
    categoryId: current.categoryId,
    status: current.status
  };
  for (const key of Object.keys(compare)) {
    if (!sameValue(compare[key], desired[key])) changed.push(key);
  }
  const currentTags = JSON.stringify(current.tags || []);
  if (currentTags !== JSON.stringify(site.tags)) changed.push('tags');

  return { slug: site.slug, action: changed.length ? 'update' : 'unchanged', url, desired, existingId: existing.id, changed };
}

/** removed[] 只按规范化 URL 精确匹配，返回将被删除的网站记录。 */
function planRemoval(item) {
  const url = normalizeUrl(item.url, item.slug || 'removed');
  const row = findExisting(url);
  return {
    slug: item.slug || null,
    url,
    action: row && !row.deleted_at ? 'remove' : 'absent',
    resourceId: row ? row.id : null,
    name: row ? row.name : null
  };
}

async function backupBeforeApply() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(BACKUP_ROOT, `${stamp}-websites`);
  await fsp.mkdir(dir, { recursive: true });
  if (fs.existsSync(config.dbPath)) {
    await fsp.copyFile(config.dbPath, path.join(dir, 'shiyong.db'));
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(`${config.dbPath}${suffix}`)) {
        await fsp.copyFile(`${config.dbPath}${suffix}`, path.join(dir, `shiyong.db${suffix}`));
      }
    }
  }
  await fsp.writeFile(
    path.join(dir, 'README.txt'),
    `网站收录导入/清理前备份\n时间：${new Date().toISOString()}\n数据库：${config.dbPath}\n恢复：停服务后把 shiyong.db* 拷回数据目录；本脚本只新增/同步/删除网站条目。\n`
  );
  return path.relative(ROOT, dir);
}

function countResources() {
  return {
    total: q.get('SELECT COUNT(*) AS n FROM resources WHERE deleted_at IS NULL').n,
    websites: q.get("SELECT COUNT(*) AS n FROM resources WHERE type = 'website' AND deleted_at IS NULL").n,
    software: q.get("SELECT COUNT(*) AS n FROM resources WHERE type = 'software' AND deleted_at IS NULL").n,
    admins: q.get('SELECT COUNT(*) AS n FROM admins').n,
    submissions: q.get('SELECT COUNT(*) AS n FROM submissions').n
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const { sites, removed } = loadSource();
  initDb({ dbPath: config.dbPath });

  const before = countResources();
  const softwareHashBefore = q.all("SELECT id, name FROM resources WHERE type = 'software' ORDER BY id").map((row) => `${row.id}:${row.name}`).join('|');

  const plans = sites.map((site) => planSite(site));
  const removals = removed.map((item) => planRemoval(item));
  const creates = plans.filter((plan) => plan.action === 'create');
  const updates = plans.filter((plan) => plan.action === 'update');
  const unchanged = plans.filter((plan) => plan.action === 'unchanged');
  const toRemove = removals.filter((item) => item.action === 'remove');

  const report = {
    generatedAt: new Date().toISOString(),
    mode: options.apply ? 'apply' : 'dry-run',
    source: path.relative(ROOT, SOURCE_FILE),
    before,
    plans: plans.map((plan) => ({ slug: plan.slug, url: plan.url, action: plan.action, changed: plan.changed })),
    removals: removals.map((item) => ({ slug: item.slug, url: item.url, action: item.action, resourceId: item.resourceId, name: item.name })),
    summary: { total: plans.length, created: 0, updated: 0, unchanged: unchanged.length, removed: 0 },
    backup: null,
    after: null,
    softwareUnchanged: null
  };

  if (!options.apply) {
    report.after = before;
    report.softwareUnchanged = true;
    await fsp.writeFile(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`dry-run：在册 ${plans.length} 条中待新增 ${creates.length}、待更新 ${updates.length}、无变化 ${unchanged.length}`);
    for (const plan of plans) {
      console.log(`  - ${plan.slug} → ${plan.action}${plan.changed.length ? `（${plan.changed.join(', ')}）` : ''}`);
    }
    for (const item of removals) {
      console.log(`  - 下线 ${item.url} → ${item.action}${item.resourceId ? `（ID ${item.resourceId} ${item.name}）` : ''}`);
    }
    console.log(`当前资源：总数 ${before.total}（网站 ${before.websites} / 软件 ${before.software}）`);
    closeDb();
    return;
  }

  if (creates.length || updates.length || toRemove.length) {
    report.backup = await backupBeforeApply();
  }

  for (const plan of plans) {
    if (plan.action === 'create') {
      const created = createResource(plan.desired, { actor: 'import-websites', source: 'cli' });
      report.summary.created += 1;
      report.plans.find((item) => item.slug === plan.slug).resourceId = created.id;
    } else if (plan.action === 'update') {
      updateResource(plan.existingId, plan.desired, { actor: 'import-websites', source: 'cli' });
      report.summary.updated += 1;
    }
  }

  for (const item of removals) {
    if (item.action !== 'remove') continue;
    const guard = q.get("SELECT id, type, url FROM resources WHERE id = ?", item.resourceId);
    if (!guard || guard.type !== 'website' || normalizeUrl(guard.url, `db-${guard.id}`) !== item.url) {
      throw new Error(`拒绝删除 ID ${item.resourceId}：类型或 URL 与记录不符`);
    }
    deleteResource(item.resourceId, { actor: 'import-websites', source: 'cli' });
    report.summary.removed += 1;
    report.removals.find((entry) => entry.url === item.url).deleted = true;
  }

  const after = countResources();
  const softwareHashAfter = q.all("SELECT id, name FROM resources WHERE type = 'software' ORDER BY id").map((row) => `${row.id}:${row.name}`).join('|');

  report.after = after;
  report.softwareUnchanged = softwareHashBefore === softwareHashAfter;
  await fsp.writeFile(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`);

  console.log(`apply 完成：新增 ${report.summary.created}、更新 ${report.summary.updated}、删除 ${report.summary.removed}、无变化 ${report.summary.unchanged}`);
  if (report.backup) console.log(`备份：${report.backup}`);
  console.log(`资源总数 ${before.total} → ${after.total}（网站 ${before.websites} → ${after.websites}，软件 ${before.software} → ${after.software}）`);
  console.log(`管理员 ${before.admins} → ${after.admins}，投稿 ${before.submissions} → ${after.submissions}`);
  console.log(`软件未变化：${report.softwareUnchanged ? '是' : '否'}`);
  closeDb();
}

main().catch((error) => {
  console.error(`导入失败：${error.message}`);
  try {
    closeDb();
  } catch {
    /* ignore */
  }
  process.exitCode = 1;
});
