'use strict';

/**
 * 受控图标资产包：跨库导出 / 导入（I7）。
 *
 * 只导出「稳定键 + 图标元数据 + 文件内容」，不含任何私有目录绝对路径；
 * 资产包默认写 var/icon-assets，已在 .gitignore 中排除，不进公开仓库。
 *
 * 用法（在 resource-hub 下）：
 *   node scripts/icon-assets.js export --dir var/icon-assets
 *   node scripts/icon-assets.js import --dir var/icon-assets --dry-run
 *   node scripts/icon-assets.js import --dir var/icon-assets
 *
 * 安全约束：导入前逐文件校验 sha256、大小、单帧、尺寸与 MIME；
 * 冲突（同名资源在另一库已有不同图标）默认拦截，只有显式 --force 才覆盖。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const ALLOWED_MIME = new Set(['image/webp', 'image/png', 'image/jpeg']);
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_SIDE = 4096;

function parseArgs(argv) {
  const args = { command: argv[0] || '', dir: 'var/icon-assets', dryRun: false, force: false, json: false };
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--dir') args.dir = argv[i + 1] || args.dir;
    else if (token === '--dry-run') args.dryRun = true;
    else if (token === '--force') args.force = true;
    else if (token === '--json') args.json = true;
  }
  return args;
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function stableKey(row) {
  return `${row.type}:${String(row.name || '').trim()}`;
}

function fail(message) {
  console.error(`错误：${message}`);
  process.exit(1);
}

async function inspectBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('文件为空');
  if (buffer.length > MAX_BYTES) throw new Error('超过 2MB');
  const meta = await sharp(buffer).metadata();
  if (!ALLOWED_MIME.has(`image/${meta.format === 'jpg' ? 'jpeg' : meta.format}`)) throw new Error(`不支持的格式 ${meta.format}`);
  if (Number(meta.pages || 1) !== 1) throw new Error('不支持动图');
  if (Number(meta.width) > MAX_SIDE || Number(meta.height) > MAX_SIDE) throw new Error('尺寸超过 4096');
  if (Number(meta.width) < 1 || Number(meta.height) < 1) throw new Error('尺寸无效');
  return { width: Number(meta.width), height: Number(meta.height), mime: meta.format === 'jpg' ? 'image/jpeg' : `image/${meta.format}` };
}

function loadDb() {
  const db = require('../server/db');
  db.initDb();
  return db;
}

function exportBundle(args) {
  const { q, closeDb } = loadDb();
  const icons = require('../server/icons');
  const outDir = path.resolve(process.cwd(), args.dir);
  const filesDir = path.join(outDir, 'files');
  fs.rmSync(filesDir, { recursive: true, force: true });
  fs.mkdirSync(filesDir, { recursive: true });

  const rows = q.all(
    `SELECT r.id, r.name, r.type, i.file_name, i.mime, i.bytes, i.width, i.height, i.sha256
       FROM resources r JOIN resource_icons i ON i.resource_id = r.id
      WHERE r.deleted_at IS NULL
      ORDER BY r.type ASC, r.id ASC`
  );
  const entries = [];
  const skipped = [];
  for (const row of rows) {
    const source = icons.iconPath(row.file_name);
    if (!fs.existsSync(source)) {
      skipped.push({ stableKey: stableKey(row), reason: '图标文件缺失' });
      continue;
    }
    const buffer = fs.readFileSync(source);
    const digest = sha256(buffer);
    if (row.sha256 && row.sha256 !== digest) {
      skipped.push({ stableKey: stableKey(row), reason: '磁盘文件与记录哈希不一致' });
      continue;
    }
    const stored = `${digest.slice(0, 32)}.webp`;
    fs.writeFileSync(path.join(filesDir, stored), buffer);
    entries.push({
      stableKey: stableKey(row),
      type: row.type,
      name: row.name,
      file: stored,
      mime: row.mime,
      bytes: buffer.length,
      width: row.width,
      height: row.height,
      sha256: digest,
    });
  }
  const manifest = {
    format: 1,
    exportedAt: new Date().toISOString(),
    note: '仅含资源稳定键与图标字节；不含管理员、投稿与私有目录路径。',
    counts: { icons: entries.length, skipped: skipped.length },
    icons: entries,
    skipped,
  };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  closeDb();
  return { outDir, entries, skipped };
}

async function importBundle(args) {
  const db = loadDb();
  const { q, transaction, closeDb } = db;
  const icons = require('../server/icons');
  const dir = path.resolve(process.cwd(), args.dir);
  const manifestPath = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) fail(`找不到资产包清单：${manifestPath}`);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    fail(`清单不是合法 JSON：${error.message}`);
  }
  if (!manifest || manifest.format !== 1 || !Array.isArray(manifest.icons)) fail('资产包清单格式不受支持');

  const resources = q.all('SELECT id, name, type FROM resources WHERE deleted_at IS NULL');
  const byKey = new Map();
  for (const row of resources) {
    const key = stableKey(row);
    byKey.set(key, byKey.has(key) ? 'dup' : row);
  }

  const plan = [];
  for (const entry of manifest.icons) {
    const item = { stableKey: entry.stableKey, action: 'skip', reason: '' };
    try {
      if (!entry || typeof entry.stableKey !== 'string' || typeof entry.file !== 'string') throw new Error('条目字段缺失');
      if (!/^[0-9a-f]{32}\.(webp|png|jpe?g)$/.test(entry.file)) throw new Error('文件名非法');
      const filePath = path.join(dir, 'files', entry.file);
      if (!path.resolve(filePath).startsWith(path.resolve(dir))) throw new Error('路径越界');
      if (!fs.existsSync(filePath)) throw new Error('图标文件缺失');
      const buffer = fs.readFileSync(filePath);
      const digest = sha256(buffer);
      if (digest !== entry.sha256) throw new Error('哈希校验失败');
      const info = await inspectBuffer(buffer);
      const target = byKey.get(entry.stableKey);
      if (!target) {
        item.action = 'skip';
        item.reason = '目标库没有同名资源';
        plan.push(item);
        continue;
      }
      if (target === 'dup') {
        item.action = 'conflict';
        item.reason = '目标库存在多条同名资源，不猜测';
        plan.push(item);
        continue;
      }
      const current = q.get('SELECT * FROM resource_icons WHERE resource_id = ?', target.id);
      if (current && current.sha256 === digest && icons.iconFileExists(current.file_name)) {
        item.action = 'skip';
        item.reason = '已是最新';
        plan.push(item);
        continue;
      }
      if (current && !args.force) {
        item.action = 'conflict';
        item.reason = '目标库已有不同图标，需 --force 才覆盖';
        plan.push(item);
        continue;
      }
      const fileName = `${digest.slice(0, 32)}.webp`;
      const occupied = q.get('SELECT resource_id FROM resource_icons WHERE file_name = ?', fileName);
      if (occupied && occupied.resource_id !== target.id) {
        item.action = 'conflict';
        item.reason = '同一图片已绑定其他资源';
        plan.push(item);
        continue;
      }
      item.action = current ? 'replace' : 'create';
      item.resourceId = target.id;
      item.fileName = fileName;
      item.buffer = buffer;
      item.info = info;
      item.digest = digest;
      item.previous = current ? current.file_name : null;
      plan.push(item);
    } catch (error) {
      item.action = 'conflict';
      item.reason = error.message;
      plan.push(item);
    }
  }

  const summary = { total: plan.length, create: 0, replace: 0, skip: 0, conflict: 0 };
  for (const item of plan) summary[item.action] += 1;
  const blocked = summary.conflict > 0;

  if (args.dryRun) {
    closeDb();
    return { dir, summary, plan, blocked, applied: false };
  }
  if (blocked) {
    closeDb();
    return { dir, summary, plan, blocked, applied: false, aborted: '存在冲突，未写入；请先处理冲突或使用 --force' };
  }

  icons.ensureIconDirs();
  transaction(() => {
    for (const item of plan) {
      if (item.action !== 'create' && item.action !== 'replace') continue;
      const target = icons.iconPath(item.fileName);
      const tmp = `${target}.${process.pid}.part`;
      fs.writeFileSync(tmp, item.buffer, { mode: 0o600 });
      fs.renameSync(tmp, target);
      const now = new Date().toISOString();
      q.run(
        `INSERT INTO resource_icons (resource_id, file_name, mime, bytes, width, height, sha256, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'uploaded', ?, ?)
         ON CONFLICT(resource_id) DO UPDATE SET file_name = excluded.file_name, mime = excluded.mime,
           bytes = excluded.bytes, width = excluded.width, height = excluded.height,
           sha256 = excluded.sha256, source = excluded.source, updated_at = excluded.updated_at`,
        item.resourceId, item.fileName, item.info.mime, item.buffer.length, item.info.width, item.info.height, item.digest, now, now
      );

    }
  });
  closeDb();
  return { dir, summary, plan, blocked: false, applied: true };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === 'export') {
    const result = exportBundle(args);
    if (args.json) console.log(JSON.stringify({ outDir: result.outDir, counts: { icons: result.entries.length, skipped: result.skipped.length } }));
    else {
      console.log(`已导出 ${result.entries.length} 个图标 → ${path.relative(process.cwd(), result.outDir)}`);
      if (result.skipped.length) console.log(`跳过 ${result.skipped.length} 个：${result.skipped.map((item) => `${item.stableKey}（${item.reason}）`).join('，')}`);
      console.log('提示：资产包含图标字节，已在 .gitignore 中排除，不要提交到公开仓库。');
    }
    return;
  }
  if (args.command === 'import') {
    const result = await importBundle(args);
    if (args.json) {
      console.log(JSON.stringify({ dir: result.dir, summary: result.summary, blocked: result.blocked, applied: result.applied, aborted: result.aborted || null, plan: result.plan.map(({ buffer, ...rest }) => rest) }));
    } else {
      console.log(`${args.dryRun ? '预检（未写入）' : '导入'}：新增 ${result.summary.create}，替换 ${result.summary.replace}，跳过 ${result.summary.skip}，冲突 ${result.summary.conflict}`);
      for (const item of result.plan) {
        if (item.action === 'skip' && item.reason === '已是最新') continue;
        console.log(`  [${item.action}] ${item.stableKey}${item.reason ? ' — ' + item.reason : ''}`);
      }
      if (result.aborted) console.log(`已中止：${result.aborted}`);
    }
    if (result.blocked) process.exitCode = 2;
    return;
  }
  console.log('用法：node scripts/icon-assets.js <export|import> --dir <资产包目录> [--dry-run] [--force] [--json]');
  process.exitCode = 1;
}

main().catch((error) => {
  console.error('失败：', error && error.message ? error.message : error);
  process.exitCode = 1;
});