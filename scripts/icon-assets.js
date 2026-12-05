'use strict';

/**
 * 受控图标资产包：跨库导出 / 导入（I7）。
 *
 * 稳定键 = 资源类型 + 平台 + 规范化的完整网址，而不是名称：
 * 不同库自增 ID 不同、同名资源可能属于不同平台，只有稳定键才能安全匹配。
 *
 * 资产包只含「稳定键 + 图标元数据 + 文件内容」，不含私有目录绝对路径；
 * 默认写 var/icon-assets，已在 .gitignore 中排除，不进公开仓库。
 *
 * 用法（在 resource-hub 下）：
 *   node scripts/icon-assets.js export --dir var/icon-assets
 *   node scripts/icon-assets.js import --dir var/icon-assets --dry-run      # 生成计划，不写库
 *   node scripts/icon-assets.js import --dir var/icon-assets --plan var/icon-assets/plan.json
 *
 * 安全约束：
 * - 逐文件校验 sha256、大小、单帧、尺寸与 MIME；
 * - 导入必须基于 dry-run 生成的计划：源清单或目标库任一变化（含后台改图）都退出码 2 且零写入；
 * - 导入在一个事务里完成「落文件 + 绑定 + CLI 审计」，失败回滚并回收刚写入的文件；
 * - 冲突（同名资源多义、目标已有不同图标）默认拦截，只有计划里显式 --force 的条目才覆盖。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const BUNDLE_FORMAT = 2;
const ALLOWED_MIME = new Set(['image/webp', 'image/png', 'image/jpeg']);
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_SIDE = 4096;

function parseArgs(argv) {
  const args = {
    command: argv[0] || '',
    dir: 'var/icon-assets',
    plan: '',
    dryRun: false,
    force: false,
    json: false,
  };
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--dir') args.dir = argv[i + 1] || args.dir;
    else if (token === '--plan') args.plan = argv[i + 1] || '';
    else if (token === '--dry-run') args.dryRun = true;
    else if (token === '--force') args.force = true;
    else if (token === '--json') args.json = true;
  }
  return args;
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function fail(message) {
  console.error(`错误：${message}`);
  process.exit(1);
}

/** 规范网址：小写协议/主机、去掉默认端口与片段、路径去尾斜杠、保留查询串。 */
function canonicalUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return text.replace(/\/+$/, '').toLowerCase();
  }
  const protocol = parsed.protocol.toLowerCase();
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port && !(protocol === 'https:' && parsed.port === '443') && !(protocol === 'http:' && parsed.port === '80')
    ? `:${parsed.port}`
    : '';
  let pathname = parsed.pathname.replace(/\/+$/, '');
  if (!pathname) pathname = '';
  const search = parsed.search || '';
  return `${protocol}//${host}${port}${pathname}${search}`;
}

/** 稳定键：类型 | 平台 | 规范网址。名称不参与，避免同名不同平台互相覆盖。 */
function stableKey(row) {
  const platform = String(row.platform || '').trim().toLowerCase();
  const url = canonicalUrl(row.url || row.official_url || '');
  return `${String(row.type || '').trim()}|${platform}|${url}`;
}

async function inspectBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('文件为空');
  if (buffer.length > MAX_BYTES) throw new Error('超过 2MB');
  const meta = await sharp(buffer).metadata();
  const format = meta.format === 'jpg' ? 'jpeg' : meta.format;
  if (!ALLOWED_MIME.has(`image/${format}`)) throw new Error(`不支持的格式 ${meta.format}`);
  if (Number(meta.pages || 1) !== 1) throw new Error('不支持动图');
  if (Number(meta.width) > MAX_SIDE || Number(meta.height) > MAX_SIDE) throw new Error('尺寸超过 4096');
  if (Number(meta.width) < 1 || Number(meta.height) < 1) throw new Error('尺寸无效');
  return {
    width: Number(meta.width),
    height: Number(meta.height),
    mime: `image/${format}`,
  };
}

function loadDb() {
  const db = require('../server/db');
  db.initDb();
  return db;
}

/**
 * 目标库基线指纹：资源内容 + 当前图标绑定。
 * 计划生成后任何后台改动（改名、改网址、换图、移除）都会让指纹变化，apply 直接拒绝。
 */
function databaseFingerprint(q) {
  const resources = q.all(
    `SELECT id, type, name, platform, url, official_url, status, deleted_at, updated_at
       FROM resources ORDER BY id ASC`
  );
  const icons = q.all(
    `SELECT resource_id, file_name, sha256, updated_at FROM resource_icons ORDER BY resource_id ASC`
  );
  return sha256(Buffer.from(JSON.stringify({ resources, icons }), 'utf8'));
}

/** 导出目录必须是新建/空的，或上一次导出的资产包；不认识的目录直接拒绝。 */
function prepareExportDir(outDir) {
  const manifestPath = path.join(outDir, 'manifest.json');
  const filesDir = path.join(outDir, 'files');
  if (fs.existsSync(outDir)) {
    const stat = fs.statSync(outDir);
    if (!stat.isDirectory()) fail(`导出路径不是目录：${outDir}`);
    const names = fs.readdirSync(outDir);
    if (names.length > 0 && !fs.existsSync(manifestPath)) {
      fail(`目录已存在且不是资产包，拒绝覆盖：${outDir}`);
    }
  }
  fs.mkdirSync(outDir, { recursive: true });
  if (fs.existsSync(filesDir)) fs.rmSync(filesDir, { recursive: true, force: true });
  fs.mkdirSync(filesDir, { recursive: true });
  return { manifestPath, filesDir };
}

function exportBundle(args) {
  const { q, closeDb } = loadDb();
  const icons = require('../server/icons');
  const outDir = path.resolve(process.cwd(), args.dir);
  const { manifestPath, filesDir } = prepareExportDir(outDir);

  const rows = q.all(
    `SELECT r.id, r.name, r.type, r.platform, r.url, r.official_url, i.file_name, i.mime, i.bytes, i.width, i.height, i.sha256
       FROM resources r JOIN resource_icons i ON i.resource_id = r.id
      WHERE r.deleted_at IS NULL
      ORDER BY r.type ASC, r.id ASC`
  );
  const keyCount = new Map();
  for (const row of rows) keyCount.set(stableKey(row), (keyCount.get(stableKey(row)) || 0) + 1);

  const entries = [];
  const skipped = [];
  for (const row of rows) {
    const key = stableKey(row);
    if ((keyCount.get(key) || 0) > 1) {
      skipped.push({ stableKey: key, reason: '目标库内稳定键重复，导出会产生歧义' });
      continue;
    }
    const source = icons.iconPath(row.file_name);
    if (!fs.existsSync(source)) {
      skipped.push({ stableKey: key, reason: '图标文件缺失' });
      continue;
    }
    const buffer = fs.readFileSync(source);
    const digest = sha256(buffer);
    if (row.sha256 && row.sha256 !== digest) {
      skipped.push({ stableKey: key, reason: '磁盘文件与记录哈希不一致' });
      continue;
    }
    const stored = `${digest.slice(0, 32)}.webp`;
    fs.writeFileSync(path.join(filesDir, stored), buffer);
    entries.push({
      stableKey: key,
      type: row.type,
      name: row.name,
      platform: row.platform || '',
      url: canonicalUrl(row.url || row.official_url || ''),
      file: stored,
      mime: row.mime,
      bytes: buffer.length,
      width: row.width,
      height: row.height,
      sha256: digest,
    });
  }
  const manifest = {
    format: BUNDLE_FORMAT,
    exportedAt: new Date().toISOString(),
    note: '仅含资源稳定键与图标字节；不含管理员、投稿与私有目录路径。',
    keyOrder: ['type', 'platform', 'url'],
    counts: { icons: entries.length, skipped: skipped.length },
    icons: entries,
    skipped,
  };
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const manifestDigest = sha256(fs.readFileSync(manifestPath));
  closeDb();
  return { outDir, manifestPath, manifestDigest, entries, skipped };
}

function readManifest(dir) {
  const manifestPath = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) fail(`找不到资产包清单：${manifestPath}`);
  const raw = fs.readFileSync(manifestPath);
  let manifest;
  try {
    manifest = JSON.parse(raw.toString('utf8'));
  } catch (error) {
    fail(`清单不是合法 JSON：${error.message}`);
  }
  if (!manifest || manifest.format !== BUNDLE_FORMAT || !Array.isArray(manifest.icons)) {
    fail('资产包清单格式不受支持（需要 format=2 的导出包）');
  }
  return { manifest, manifestDigest: sha256(raw) };
}

/** 生成导入计划（dry-run 与 apply 共用）。 */
async function buildPlan(args, { persist }) {
  const db = loadDb();
  const { q, closeDb } = db;
  const icons = require('../server/icons');
  const dir = path.resolve(process.cwd(), args.dir);
  const { manifest, manifestDigest } = readManifest(dir);

  const resources = q.all('SELECT id, name, type, platform, url, official_url FROM resources WHERE deleted_at IS NULL');
  const byKey = new Map();
  const duplicates = new Set();
  for (const row of resources) {
    const key = stableKey(row);
    if (byKey.has(key)) duplicates.add(key);
    byKey.set(key, row);
  }

  const entries = [];
  for (const entry of manifest.icons) {
    const item = { stableKey: String(entry && entry.stableKey || ''), action: 'skip', reason: '' };
    try {
      if (!entry || typeof entry.stableKey !== 'string' || typeof entry.file !== 'string') throw new Error('条目字段缺失');
      if (!/^[0-9a-f]{32}\.(webp|png|jpe?g)$/.test(entry.file)) throw new Error('文件名非法');
      if (!/^[a-z]+\\|[a-z]*\\|/.test(entry.stableKey)) throw new Error('稳定键格式不合法');
      const filePath = path.join(dir, 'files', entry.file);
      if (path.relative(dir, path.resolve(filePath)).startsWith('..')) throw new Error('路径越界');
      if (!fs.existsSync(filePath)) throw new Error('图标文件缺失');
      const buffer = fs.readFileSync(filePath);
      const digest = sha256(buffer);
      if (digest !== entry.sha256) throw new Error('哈希校验失败');
      const info = await inspectBuffer(buffer);
      item.sha256 = digest;
      item.bytes = buffer.length;
      if (!byKey.has(entry.stableKey)) {
        item.action = 'skip';
        item.reason = '目标库没有匹配稳定键的资源';
        entries.push(item);
        continue;
      }
      if (duplicates.has(entry.stableKey)) {
        item.action = 'conflict';
        item.reason = '目标库存在多条相同稳定键的资源，不猜测';
        entries.push(item);
        continue;
      }
      const target = byKey.get(entry.stableKey);
      const current = q.get('SELECT * FROM resource_icons WHERE resource_id = ?', target.id);
      item.resourceId = target.id;
      item.resourceName = target.name;
      item.currentFileName = current ? current.file_name : null;
      item.currentSha256 = current ? current.sha256 : null;
      if (current && current.sha256 === digest && icons.iconFileExists(current.file_name)) {
        item.action = 'skip';
        item.reason = '已是最新';
        entries.push(item);
        continue;
      }
      if (current && !args.force) {
        item.action = 'conflict';
        item.reason = '目标库已有不同图标，需 --force 才覆盖';
        entries.push(item);
        continue;
      }
      const fileName = `${digest.slice(0, 32)}.webp`;
      const occupied = q.get('SELECT resource_id FROM resource_icons WHERE file_name = ?', fileName);
      if (occupied && occupied.resource_id !== target.id) {
        item.action = 'conflict';
        item.reason = '同一图片已绑定其他资源';
        entries.push(item);
        continue;
      }
      item.action = current ? 'replace' : 'create';
      item.fileName = fileName;
      item.mime = info.mime;
      item.width = info.width;
      item.height = info.height;
      entries.push(item);
    } catch (error) {
      item.action = 'conflict';
      item.reason = error.message;
      entries.push(item);
    }
  }

  const summary = { total: entries.length, create: 0, replace: 0, skip: 0, conflict: 0 };
  for (const item of entries) summary[item.action] += 1;

  const plan = {
    format: BUNDLE_FORMAT,
    generatedAt: new Date().toISOString(),
    bundleDir: dir,
    source: { manifestSha256: manifestDigest },
    baseline: { fingerprint: databaseFingerprint(q) },
    force: Boolean(args.force),
    summary,
    entries,
  };
  if (persist) {
    const planPath = args.plan ? path.resolve(process.cwd(), args.plan) : path.join(dir, 'plan.json');
    fs.writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`);
    plan.planPath = planPath;
  }
  closeDb();
  return plan;
}

function planPathFor(args) {
  return args.plan ? path.resolve(process.cwd(), args.plan) : path.join(path.resolve(process.cwd(), args.dir), 'plan.json');
}

async function applyPlan(args) {
  const db = loadDb();
  const { q, transaction, closeDb } = db;
  const icons = require('../server/icons');
  const { recordAudit } = require('../server/audit');
  const dir = path.resolve(process.cwd(), args.dir);
  const planPath = planPathFor(args);
  if (!fs.existsSync(planPath)) {
    fail(`没有导入计划：${planPath}（先运行 --dry-run 生成计划，再按计划导入）`);
  }
  let plan;
  try {
    plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  } catch (error) {
    fail(`计划不是合法 JSON：${error.message}`);
  }
  if (!plan || plan.format !== BUNDLE_FORMAT || !Array.isArray(plan.entries)) fail('导入计划格式不受支持');
  if (plan.summary && plan.summary.conflict > 0) fail('计划里仍有冲突条目，请先解决后重新生成计划');
  if (plan.bundleDir && path.resolve(plan.bundleDir) !== dir) fail('计划与当前资产包目录不一致，请重新生成计划');

  const { manifest, manifestDigest } = readManifest(dir);
  if (manifestDigest !== plan.source.manifestSha256) {
    console.error('错误：资产包清单在生成计划后发生了变化，拒绝导入（未写入任何内容）');
    process.exitCode = 2;
    closeDb();
    return { applied: false, reason: 'source-changed', plan };
  }
  const fingerprint = databaseFingerprint(q);
  if (fingerprint !== plan.baseline.fingerprint) {
    console.error('错误：目标库内容或图标在生成计划后发生了变化，拒绝导入（未写入任何内容）');
    process.exitCode = 2;
    closeDb();
    return { applied: false, reason: 'target-changed', plan };
  }

  const staged = [];
  const written = [];
  try {
    for (const item of plan.entries) {
      if (item.action !== 'create' && item.action !== 'replace') continue;
      const filePath = path.join(dir, 'files', `${item.sha256.slice(0, 32)}.webp`);
      if (!fs.existsSync(filePath)) throw new Error(`资产包缺少文件：${item.fileName || item.sha256.slice(0, 32)}`);
      const buffer = fs.readFileSync(filePath);
      if (sha256(buffer) !== item.sha256) throw new Error(`资产文件哈希变化：${item.stableKey}`);
      const current = q.get('SELECT * FROM resource_icons WHERE resource_id = ?', item.resourceId);
      const currentSha = current ? current.sha256 : null;
      if (currentSha !== (item.currentSha256 || null)) {
        throw new Error(`目标库图标已变化：${item.stableKey}`);
      }
      staged.push({ item, buffer });
    }

    transaction(() => {
      icons.ensureIconDirs();
      const now = new Date().toISOString();
      for (const { item, buffer } of staged) {
        const target = icons.iconPath(item.fileName);
        const tmp = `${target}.${process.pid}.part`;
        fs.writeFileSync(tmp, buffer, { mode: 0o600 });
        fs.renameSync(tmp, target);
        written.push(item.fileName);
        q.run(
          `INSERT INTO resource_icons (resource_id, file_name, mime, bytes, width, height, sha256, source, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'uploaded', ?, ?)
           ON CONFLICT(resource_id) DO UPDATE SET file_name = excluded.file_name, mime = excluded.mime,
             bytes = excluded.bytes, width = excluded.width, height = excluded.height,
             sha256 = excluded.sha256, source = excluded.source, updated_at = excluded.updated_at, source_url = '', source_page = '', fetched_at = ''`,
          item.resourceId,
          item.fileName,
          item.mime,
          item.bytes,
          item.width,
          item.height,
          item.sha256,
          now,
          now
        );
        recordAudit({
          resourceId: item.resourceId,
          actor: 'icon-assets-cli',
          actorType: 'cli',
          source: 'cli',
          action: 'update',
          changes: {
            icon: {
              before: { fileName: item.currentFileName || null, sha256: item.currentSha256 || null },
              after: { fileName: item.fileName, sha256: item.sha256 },
            },
          },
        });
      }
    });
  } catch (error) {
    // 事务失败：删掉本次新写、且没有任何绑定引用的文件，保持旧图。
    for (const fileName of written) {
      try {
        const bound = q.get('SELECT 1 AS hit FROM resource_icons WHERE file_name = ?', fileName);
        const original = q.get('SELECT 1 AS hit FROM resource_icon_originals WHERE file_name = ?', fileName);
        if (!bound && !original) fs.rmSync(icons.iconPath(fileName), { force: true });
      } catch {
        /* 忽略清理失败 */
      }
    }
    closeDb();
    throw error;
  }

  // 提交成功后再清理被替换下来的旧文件（仍被其他资源/原有图标引用时不动）。
  for (const { item } of staged) {
    if (item.currentFileName && item.currentFileName !== item.fileName) {
      icons.cleanupIconFile(item.currentFileName);
    }
  }
  closeDb();
  return { applied: true, plan };
}

function summarize(plan) {
  return plan.summary || { total: plan.entries.length };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === 'export') {
    const result = exportBundle(args);
    if (args.json) {
      console.log(JSON.stringify({ outDir: result.outDir, manifestSha256: result.manifestDigest, counts: { icons: result.entries.length, skipped: result.skipped.length } }));
    } else {
      console.log(`已导出 ${result.entries.length} 个图标 → ${path.relative(process.cwd(), result.outDir)}`);
      console.log(`清单 SHA-256：${result.manifestDigest}`);
      if (result.skipped.length) console.log(`跳过 ${result.skipped.length} 个：${result.skipped.map((item) => `${item.stableKey}（${item.reason}）`).join('，')}`);
      console.log('提示：资产包含图标字节，已在 .gitignore 中排除，不要提交到公开仓库。');
    }
    return;
  }
  if (args.command === 'import') {
    if (args.dryRun) {
      const plan = await buildPlan(args, { persist: true });
      const summary = summarize(plan);
      if (args.json) {
        console.log(JSON.stringify({ planPath: plan.planPath, summary, blocked: summary.conflict > 0, applied: false, plan: plan.entries }));
      } else {
        console.log(`预检（未写入）：新增 ${summary.create}，替换 ${summary.replace}，跳过 ${summary.skip}，冲突 ${summary.conflict}`);
        for (const item of plan.entries) {
          if (item.action === 'skip' && item.reason === '已是最新') continue;
          console.log(`  [${item.action}] ${item.stableKey}${item.reason ? ' — ' + item.reason : ''}`);
        }
        console.log(`计划已保存：${plan.planPath}`);
        console.log('确认无误后执行：node scripts/icon-assets.js import --dir ' + args.dir + ' --plan ' + plan.planPath);
      }
      if (summary.conflict > 0) process.exitCode = 2;
      return;
    }
    const result = await applyPlan(args);
    const summary = summarize(result.plan);
    if (!result.applied) {
      if (!args.json) console.log(`未导入：${result.reason === 'source-changed' ? '资产包已变化' : '目标库已变化'}，请重新生成计划`);
      if (!process.exitCode) process.exitCode = 2;
      return;
    }
    if (args.json) {
      console.log(JSON.stringify({ applied: true, summary }));
    } else {
      console.log(`导入完成：新增 ${summary.create}，替换 ${summary.replace}，跳过 ${summary.skip}`);
    }
    return;
  }
  console.log('用法：node scripts/icon-assets.js <export|import> --dir <资产包目录> [--dry-run] [--plan <计划文件>] [--force] [--json]');
  process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error('失败：', error && error.message ? error.message : error);
    process.exitCode = 1;
  });
}

module.exports = { stableKey, canonicalUrl, databaseFingerprint, exportBundle, buildPlan, applyPlan };