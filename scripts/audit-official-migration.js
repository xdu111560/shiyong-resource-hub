'use strict';
/*
 * O1/O2 只读审计：
 *  - 盘点项目自身目录内是否还残留安装包 / 压缩包 / 临时包（不含 node_modules、测试浏览器 profile）；
 *  - 对比「删除前备份库」与「当前正式库」的 19 条软件元数据；
 *  - 校验两份数据库可读且 PRAGMA integrity_check = ok。
 * 只读：不写库、不删文件、不改配置。
 */
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const BACKUP_ROOT = path.join(ROOT, 'backups');
const PACKAGE_EXTS = new Set(['.exe', '.msi', '.apk', '.zip', '.7z', '.rar', '.gz', '.tar', '.part']);
const SKIP_DIRS = new Set(['node_modules', 'browser-profile', 'official-icons']);
const SCAN_DIRS = ['uploads', 'data', 'backups', 'tmp', 'tests', 'content', 'public', 'scripts'];

function walk(dir, base = ROOT) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      out.push(...walk(full, base));
      continue;
    }
    out.push(full);
  }
  return out;
}

const inventory = [];
for (const rel of SCAN_DIRS) {
  const dir = path.join(ROOT, rel);
  if (!fs.existsSync(dir)) continue;
  for (const file of walk(dir)) {
    const ext = path.extname(file).toLowerCase();
    if (!PACKAGE_EXTS.has(ext)) continue;
    const stat = fs.statSync(file);
    inventory.push({
      path: path.relative(ROOT, file).replace(/\\/g, '/'),
      ext,
      bytes: stat.size,
      kind: ext === '.part' ? 'partial-download' : ['.zip', '.7z', '.rar', '.gz', '.tar'].includes(ext) ? 'archive' : 'installer',
    });
  }
}
inventory.sort((a, b) => b.bytes - a.bytes);

const installers = inventory.filter((item) => item.kind === 'installer');
const archives = inventory.filter((item) => item.kind !== 'installer');

function openReadOnly(file) {
  return new DatabaseSync(file, { readOnly: true });
}

const currentDb = path.join(DATA, 'shiyong.db');
const backupDirs = fs.existsSync(BACKUP_ROOT)
  ? fs.readdirSync(BACKUP_ROOT, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
  : [];
const backupDb = backupDirs
  .map((name) => path.join(BACKUP_ROOT, name, 'shiyong.db'))
  .filter((file) => fs.existsSync(file))
  .sort()
  .pop();

function snapshot(file) {
  const db = openReadOnly(file);
  const integrity = db.prepare('PRAGMA integrity_check').get();
  const resources = db.prepare("SELECT id, name, summary, url, official_url, tutorial_url, platform, status, file_id FROM resources WHERE type = 'software' ORDER BY id").all();
  const totals = {
    resources: db.prepare('SELECT COUNT(*) AS n FROM resources').get().n,
    software: db.prepare("SELECT COUNT(*) AS n FROM resources WHERE type = 'software'").get().n,
    files: db.prepare('SELECT COUNT(*) AS n FROM files').get().n,
    withFile: db.prepare('SELECT COUNT(*) AS n FROM resources WHERE file_id IS NOT NULL').get().n,
    admins: db.prepare('SELECT COUNT(*) AS n FROM admins').get().n,
    submissions: db.prepare('SELECT COUNT(*) AS n FROM submissions').get().n,
  };
  db.close();
  return { file: path.relative(ROOT, file).replace(/\\/g, '/'), integrity: integrity.integrity_check, totals, resources };
}

const current = snapshot(currentDb);
const before = backupDb ? snapshot(backupDb) : null;

let diff = [];
if (before) {
  const currentById = new Map(current.resources.map((row) => [row.id, row]));
  for (const row of before.resources) {
    const now = currentById.get(row.id);
    if (!now) {
      diff.push({ id: row.id, field: 'exists', before: 'present', after: 'missing' });
      continue;
    }
    for (const field of ['name', 'summary', 'url', 'official_url', 'tutorial_url', 'platform', 'status']) {
      if ((row[field] ?? null) !== (now[field] ?? null)) {
        diff.push({ id: row.id, name: row.name, field, before: row[field] ?? null, after: now[field] ?? null });
      }
    }
    if (row.file_id !== now.file_id) {
      diff.push({ id: row.id, name: row.name, field: 'file_id', before: row.file_id, after: now.file_id });
    }
  }
  for (const row of current.resources) {
    if (!before.resources.some((item) => item.id === row.id)) diff.push({ id: row.id, field: 'exists', before: 'missing', after: 'present' });
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  scannedDirs: SCAN_DIRS,
  skippedDirs: [...SKIP_DIRS],
  inventory: { total: inventory.length, installers: installers.length, archives: archives.length, partials: inventory.filter((item) => item.kind === 'partial-download').length, items: inventory },
  databases: { before, current },
  metadataDiff: { count: diff, changes: diff },
};
fs.mkdirSync(path.join(ROOT, 'content'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'content', 'migration-audit.json'), JSON.stringify(report, null, 2));

console.log('扫描目录：', SCAN_DIRS.join(', '));
console.log('跳过目录：', [...SKIP_DIRS].join(', '));
console.log('命中包文件：', inventory.length, '（安装器', installers.length, '，压缩包', archives.length, '）');
for (const item of inventory.slice(0, 20)) console.log('  -', item.path, item.bytes, item.kind);
console.log('删除前备份库：', before ? `${before.file} integrity=${before.integrity}` : '未找到');
console.log('当前正式库：', current.file, 'integrity=' + current.integrity);
console.log('总额对比：before', JSON.stringify(before && before.totals), 'after', JSON.stringify(current.totals));
console.log('元数据差异条数：', diff.length);
for (const change of diff.slice(0, 10)) console.log('  *', JSON.stringify(change));
