#!/usr/bin/env node
'use strict';

/**
 * 网站收录导入（受控、可审查、原子）。
 *
 *   node scripts/import-websites.js --dry-run
 *   node scripts/import-websites.js --apply
 *
 * 安全边界：
 *   - dry-run 写完整计划到 tmp/website-import-plan.json（sourceHash + 数据库基线 + 逐条前后差异）；
 *   - apply 只读取该计划，源文件或数据库基线变化即 exit 2 且零写入；
 *   - 整批创建/更新/删除与审计在同一事务内提交，任何一项失败全部回滚；
 *   - 软删除条目跳过且不复活；removed[] 只按规范化完整 URL 精确匹配；
 *   - 不动软件、管理员、投稿；不提供永久删除。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

process.env.DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
process.env.UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(__dirname, '..', 'uploads');

const ROOT = path.join(__dirname, '..');
const CONTENT_DIR = path.join(ROOT, 'content');
const SOURCE_FILE = path.resolve(process.env.WEBSITES_SOURCE || path.join(CONTENT_DIR, 'websites.json'));
const PLAN_FILE = path.resolve(
  process.env.WEBSITE_IMPORT_PLAN || path.join(ROOT, 'tmp', 'website-import-plan.json')
);
const REPORT_FILE = path.resolve(
  process.env.WEBSITE_IMPORT_REPORT || path.join(CONTENT_DIR, 'website-import-report.json')
);
const BACKUP_ROOT = path.join(ROOT, 'backups');
const EXPECTED_SITES = 8;
const BLOCKED_HOSTS = new Set(['wymp3.com', 'www.wymp3.com']);
const PLAN_VERSION = 2;

const config = require('../server/config');
const { initDb, closeDb, q, transaction } = require('../server/db');
const { createResource, updateResource, mapResource, deleteResource } = require('../server/resources');

class PlanConflict extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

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

function sourceHash() {
  return crypto.createHash('sha256').update(fs.readFileSync(SOURCE_FILE)).digest('hex');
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

function desiredFor(site) {
  return {
    type: 'website',
    name: site.name,
    summary: site.summary,
    description: buildDescription(site),
    url: normalizeUrl(site.url, site.slug),
    platform: null,
    version: null,
    categoryId: categoryIdFor(site.categorySlug),
    tags: site.tags,
    featured: false,
    status: site.status || 'published',
    fileId: null
  };
}

function rowSnapshot(row) {
  const mapped = mapResource(row, { admin: true, detail: true });
  return {
    name: mapped.name,
    summary: mapped.summary,
    description: mapped.description,
    url: mapped.url,
    categoryId: mapped.categoryId,
    status: mapped.status,
    tags: mapped.tags || []
  };
}

function hashRow(row) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({
      id: row.id,
      url: row.url,
      name: row.name,
      summary: row.summary,
      description: row.description,
      category_id: row.category_id,
      tags: row.tags,
      status: row.status,
      updated_at: row.updated_at,
      deleted_at: row.deleted_at
    }))
    .digest('hex');
}

const FINGERPRINT_SQL = `
  SELECT id, url, name, summary, description, category_id, tags, status, updated_at, deleted_at
  FROM resources WHERE type = 'website' ORDER BY id ASC
`;

function websiteFingerprint() {
  return crypto.createHash('sha256').update(JSON.stringify(q.all(FINGERPRINT_SQL))).digest('hex');
}

function planSite(site, desired) {
  const url = desired.url;
  const existing = findExisting(url);
  if (!existing) {
    return { slug: site.slug, url, action: 'create', existingId: null, beforeHash: null, desired, changed: [] };
  }
  if (existing.deleted_at) {
    return { slug: site.slug, url, action: 'skip-trashed', existingId: existing.id, beforeHash: hashRow(existing), desired, changed: [] };
  }

  const row = q.get('SELECT * FROM resources WHERE id = ?', existing.id);
  const current = rowSnapshot(row);
  const changed = [];
  for (const key of ['name', 'summary', 'description', 'url', 'categoryId', 'status']) {
    if (!sameValue(current[key], desired[key])) changed.push({ field: key, before: current[key], after: desired[key] });
  }
  if (JSON.stringify(current.tags) !== JSON.stringify(site.tags)) {
    changed.push({ field: 'tags', before: current.tags, after: site.tags });
  }

  return {
    slug: site.slug,
    url,
    action: changed.length ? 'update' : 'unchanged',
    existingId: existing.id,
    beforeHash: hashRow(row),
    desired,
    changed
  };
}

function planRemoval(item) {
  const url = normalizeUrl(item.url, item.slug || 'removed');
  const found = findExisting(url);
  const row = found ? q.get('SELECT * FROM resources WHERE id = ?', found.id) : null;
  return {
    slug: item.slug || null,
    url,
    action: row && !row.deleted_at ? 'remove' : 'absent',
    resourceId: row ? row.id : null,
    beforeHash: row ? hashRow(row) : null,
    name: row ? row.name : null
  };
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

function softwareHash() {
  return q.all("SELECT id, name FROM resources WHERE type = 'software' ORDER BY id").map((row) => `${row.id}:${row.name}`).join('|');
}

function buildPlan() {
  const { sites, removed } = loadSource();
  const plans = sites.map((site) => planSite(site, desiredFor(site)));
  const removals = removed.map((item) => planRemoval(item));
  return {
    version: PLAN_VERSION,
    generatedAt: new Date().toISOString(),
    source: path.relative(ROOT, SOURCE_FILE),
    sourceHash: sourceHash(),
    baseFingerprint: websiteFingerprint(),
    before: countResources(),
    plans,
    removals,
    summary: {
      total: plans.length,
      create: plans.filter((plan) => plan.action === 'create').length,
      update: plans.filter((plan) => plan.action === 'update').length,
      unchanged: plans.filter((plan) => plan.action === 'unchanged').length,
      skipTrashed: plans.filter((plan) => plan.action === 'skip-trashed').length,
      remove: removals.filter((item) => item.action === 'remove').length
    }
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

function reportPathForPlan(plan, mode) {
  return {
    generatedAt: new Date().toISOString(),
    mode,
    source: plan.source,
    before: plan.before,
    plans: plan.plans.map((item) => ({
      slug: item.slug,
      url: item.url,
      action: item.action,
      changed: item.changed
    })),
    removals: plan.removals.map((item) => ({
      slug: item.slug,
      url: item.url,
      action: item.action,
      resourceId: item.resourceId,
      name: item.name
    })),
    summary: { total: plan.plans.length, created: 0, updated: 0, unchanged: 0, removed: 0, skipped: 0 },
    backup: null,
    after: null,
    softwareUnchanged: null
  };
}

async function writeReport(report) {
  await fsp.mkdir(path.dirname(REPORT_FILE), { recursive: true });
  await fsp.writeFile(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`);
}

function verifyPlan(plan) {
  if (!plan || plan.version !== PLAN_VERSION || !Array.isArray(plan.plans)) {
    throw new PlanConflict('PLAN_MISSING', `缺少可用计划：${path.relative(ROOT, PLAN_FILE)}，请先 --dry-run`);
  }
  if (plan.sourceHash !== sourceHash()) {
    throw new PlanConflict('SOURCE_CONFLICT', 'dry-run 后源文件已变化，拒绝 apply；请重新 --dry-run');
  }
  if (plan.baseFingerprint !== websiteFingerprint()) {
    throw new PlanConflict('BASELINE_CONFLICT', 'dry-run 后数据库内容已变化（后台编辑或导入），拒绝 apply；请重新 --dry-run');
  }
}

function verifyRowUnchanged(item) {
  if (item.action === 'create') {
    const found = findExisting(item.url);
    if (found && !found.deleted_at) throw new PlanConflict('BASELINE_CONFLICT', `[${item.slug}] 计划后已出现同 URL 记录`);
    if (found && found.deleted_at) throw new PlanConflict('BASELINE_CONFLICT', `[${item.slug}] 计划后出现回收站同 URL 记录`);
    return;
  }
  if (item.action === 'skip-trashed' || item.action === 'unchanged') return;
  const row = q.get('SELECT * FROM resources WHERE id = ?', item.existingId);
  if (!row || hashRow(row) !== item.beforeHash) {
    throw new PlanConflict('BASELINE_CONFLICT', `[${item.slug}] 资源已被修改，计划失效`);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  initDb({ dbPath: config.dbPath });

  if (!options.apply) {
    const plan = buildPlan();
    await fsp.mkdir(path.dirname(PLAN_FILE), { recursive: true });
    await fsp.writeFile(PLAN_FILE, `${JSON.stringify(plan, null, 2)}\n`);
    const report = reportPathForPlan(plan, 'dry-run');
    report.after = plan.before;
    report.softwareUnchanged = true;
    await writeReport(report);
    console.log(`dry-run：在册 ${plan.plans.length} 条中待新增 ${plan.summary.create}、待更新 ${plan.summary.update}、无变化 ${plan.summary.unchanged}、跳过回收站 ${plan.summary.skipTrashed}`);
    for (const item of plan.plans) {
      console.log(`  - ${item.slug} → ${item.action}${item.changed.length ? `（${item.changed.map((change) => change.field).join(', ')}）` : ''}`);
    }
    for (const item of plan.removals) {
      console.log(`  - 下线 ${item.url} → ${item.action}${item.resourceId ? `（ID ${item.resourceId} ${item.name}）` : ''}`);
    }
    console.log(`计划：${path.relative(ROOT, PLAN_FILE)} source=${plan.sourceHash.slice(0, 12)} base=${plan.baseFingerprint.slice(0, 12)}`);
    closeDb();
    return;
  }

  if (!fs.existsSync(PLAN_FILE)) {
    throw new PlanConflict('PLAN_MISSING', `缺少计划 ${path.relative(ROOT, PLAN_FILE)}，请先 --dry-run`);
  }
  const plan = JSON.parse(fs.readFileSync(PLAN_FILE, 'utf8'));
  verifyPlan(plan);

  const actionable = plan.plans.filter((item) => item.action === 'create' || item.action === 'update');
  const removals = plan.removals.filter((item) => item.action === 'remove');
  const report = reportPathForPlan(plan, 'apply');
  const softwareBefore = softwareHash();

  // 备份在事务外完成；事务内会再次校验基线，避免备份期间的后台修改被覆盖。
  if (actionable.length || removals.length) {
    report.backup = await backupBeforeApply();
  }

  const created = [];
  transaction(() => {
    if (plan.sourceHash !== sourceHash()) {
      throw new PlanConflict('SOURCE_CONFLICT', '源文件在备份期间变化，拒绝 apply');
    }
    if (plan.baseFingerprint !== websiteFingerprint()) {
      throw new PlanConflict('BASELINE_CONFLICT', '数据库在备份期间变化，拒绝 apply');
    }
    for (const item of plan.plans) {
      verifyRowUnchanged(item);
      if (item.action === 'create') {
        const resource = createResource(item.desired, { actor: 'import-websites', source: 'cli' });
        created.push(resource.id);
        report.summary.created += 1;
      } else if (item.action === 'update') {
        updateResource(item.existingId, item.desired, { actor: 'import-websites', source: 'cli' });
        report.summary.updated += 1;
      } else if (item.action === 'skip-trashed') {
        report.summary.skipped += 1;
      } else {
        report.summary.unchanged += 1;
      }
    }
    for (const item of removals) {
      const guard = q.get('SELECT * FROM resources WHERE id = ?', item.resourceId);
      if (!guard || guard.type !== 'website' || normalizeUrl(guard.url, `db-${guard.id}`) !== item.url) {
        throw new PlanConflict('BASELINE_CONFLICT', `拒绝删除 ID ${item.resourceId}：类型或 URL 与记录不符`);
      }
      if (item.beforeHash && hashRow(guard) !== item.beforeHash) {
        throw new PlanConflict('BASELINE_CONFLICT', `拒绝删除 ID ${item.resourceId}：记录已变化`);
      }
      deleteResource(item.resourceId, { actor: 'import-websites', source: 'cli' });
      report.summary.removed += 1;
      const entry = report.removals.find((row) => row.url === item.url);
      if (entry) entry.deleted = true;
    }
  });

  report.after = countResources();
  report.softwareUnchanged = softwareBefore === softwareHash();
  await writeReport(report);

  console.log(`apply 完成：新增 ${report.summary.created}、更新 ${report.summary.updated}、删除 ${report.summary.removed}、无变化 ${report.summary.unchanged}、跳过回收站 ${report.summary.skipped}`);
  if (report.backup) console.log(`备份：${report.backup}`);
  console.log(`资源总数 ${plan.before.total} → ${report.after.total}（网站 ${plan.before.websites} → ${report.after.websites}，软件 ${plan.before.software} → ${report.after.software}）`);
  console.log(`管理员 ${plan.before.admins} → ${report.after.admins}，投稿 ${plan.before.submissions} → ${report.after.submissions}`);
  console.log(`软件未变化：${report.softwareUnchanged ? '是' : '否'}`);
  closeDb();
}

main().catch((error) => {
  const conflict = error instanceof PlanConflict || /CONFLICT|PLAN_MISSING/.test(error && error.message);
  console.error(`${conflict ? '已拒绝' : '导入失败'}：${error.message}`);
  try {
    closeDb();
  } catch {
    /* ignore */
  }
  process.exitCode = conflict ? 2 : 1;
});
