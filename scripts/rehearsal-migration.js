#!/usr/bin/env node
'use strict';

/**
 * 部署前隔离演练（I10）：绝不连生产，只用「数据库 + 私有图标」的副本。
 *
 * 步骤：
 *   1. 把源数据库复制到工作目录，并把副本降级成部署前的旧形态（user_version=7、删掉图标两张表）；
 *   2. 用当前代码在副本上启动一次 initDb() + migrateLegacyIcons()，即真实上线会跑的那段迁移；
 *   3. 核对：schema 升到 8、资源/软件/网站/管理员/投稿计数不变、旧图标完成绑定、可公开旧图集合正确；
 *      草稿/回收站资源的旧图不得出现在可公开集合里。
 *
 * 用法：
 *   node scripts/rehearsal-migration.js --source-db data/shiyong.db --source-icons data/private-icons
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--source-db') out.sourceDb = argv[(i += 1)];
    else if (token === '--source-icons') out.sourceIcons = argv[(i += 1)];
    else if (token === '--work-dir') out.workDir = argv[(i += 1)];
    else if (token === '--keep') out.keep = true;
  }
  return out;
}

function fail(message) {
  console.error(`演练失败：${message}`);
  process.exitCode = 1;
  throw new Error(message);
}

function countAll(db) {
  const one = (sql) => db.prepare(sql).get();
  return {
    resources: one('SELECT COUNT(*) n FROM resources WHERE deleted_at IS NULL').n,
    websites: one("SELECT COUNT(*) n FROM resources WHERE type='website' AND deleted_at IS NULL").n,
    software: one("SELECT COUNT(*) n FROM resources WHERE type='software' AND deleted_at IS NULL").n,
    admins: one('SELECT COUNT(*) n FROM admins').n,
    submissions: one('SELECT COUNT(*) n FROM submissions').n,
    user_version: one('PRAGMA user_version').user_version,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const sourceDb = args.sourceDb || path.join(ROOT, 'data', 'shiyong.db');
  const sourceIcons = args.sourceIcons || path.join(ROOT, 'data', 'private-icons');
  if (!fs.existsSync(sourceDb)) fail(`找不到源数据库：${sourceDb}`);
  if (!fs.existsSync(path.join(sourceIcons, 'icons.json'))) fail(`找不到私有图标清单：${sourceIcons}`);

  const workDir = args.workDir || fs.mkdtempSync(path.join(os.tmpdir(), 'icon-rehearsal-'));
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  const dataDir = path.join(workDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(workDir, 'uploads'), { recursive: true });
  fs.copyFileSync(sourceDb, path.join(dataDir, 'shiyong.db'));
  fs.cpSync(sourceIcons, path.join(dataDir, 'private-icons'), { recursive: true });

  // 1. 降级成部署前的旧形态：没有图标表、schema 版本 7。
  const raw = new DatabaseSync(path.join(dataDir, 'shiyong.db'));
  raw.exec('DROP TABLE IF EXISTS resource_icons');
  raw.exec('DROP TABLE IF EXISTS resource_icon_originals');
  raw.exec('PRAGMA user_version = 7');
  const before = countAll(raw);
  raw.close();
  console.log(`副本已降级为部署前形态：${JSON.stringify(before)}`);

  // 2. 用当前代码在副本上跑真实迁移（与线上启动时同一段调用）。
  const probe = path.join(workDir, 'migrate.js');
  fs.writeFileSync(
    probe,
    `'use strict';
const db = require(${JSON.stringify(path.join(ROOT, 'server', 'db.js'))});
const icons = require(${JSON.stringify(path.join(ROOT, 'server', 'icons.js'))});
(async () => {
  db.initDb();
  const migrated = await icons.migrateLegacyIcons();
  const one = (sql) => db.q.get(sql);
  const out = {
    resources: one('SELECT COUNT(*) n FROM resources WHERE deleted_at IS NULL').n,
    websites: one("SELECT COUNT(*) n FROM resources WHERE type='website' AND deleted_at IS NULL").n,
    software: one("SELECT COUNT(*) n FROM resources WHERE type='software' AND deleted_at IS NULL").n,
    admins: one('SELECT COUNT(*) n FROM admins').n,
    submissions: one('SELECT COUNT(*) n FROM submissions').n,
    user_version: one('PRAGMA user_version').user_version,
    icons: one('SELECT COUNT(*) n FROM resource_icons').n,
    originals: one('SELECT COUNT(*) n FROM resource_icon_originals').n,
    legacyPublic: icons.publicLegacyFiles().size,
    migrated: migrated.migrated,
    skipped: migrated.skipped.length,
  };
  db.closeDb();
  console.log('RESULT=' + JSON.stringify(out));
})().catch((error) => { console.error(error); process.exit(1); });
`
  );
  const run = cp.spawnSync(process.execPath, [probe], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      DATA_DIR: dataDir,
      UPLOADS_DIR: path.join(workDir, 'uploads'),
      PRIVATE_ICONS_DIR: path.join(dataDir, 'private-icons'),
    }),
    encoding: 'utf8',
  });
  if (run.status !== 0) fail(`迁移进程退出 ${run.status}：${run.stderr}`);
  const line = String(run.stdout || '')
    .split('\n')
    .filter((item) => item.startsWith('RESULT='))
    .pop();
  if (!line) fail(`迁移进程没有输出结果：${run.stdout}`);
  const after = JSON.parse(line.slice('RESULT='.length));
  console.log(`迁移后：${JSON.stringify(after)}`);

  // 3. 核对。
  if (after.user_version !== 8) fail(`schema 版本 ${after.user_version}，期望 8`);
  for (const key of ['resources', 'websites', 'software', 'admins', 'submissions']) {
    if (after[key] !== before[key]) fail(`${key} 计数变化：${before[key]} → ${after[key]}`);
  }
  if (!(after.icons > 0)) fail('迁移后没有任何图标绑定');
  if (after.originals !== after.icons) fail(`原有图标 ${after.originals} 与绑定 ${after.icons} 不一致`);
  if (!(after.legacyPublic > 0)) fail('可公开旧图集合为空（品牌图标会全部消失）');

  // 草稿/回收站的旧图不得公开：抽一条已绑定资源改成草稿，集合应随之减少。
  const check = new DatabaseSync(path.join(dataDir, 'shiyong.db'));
  const bound = check
    .prepare(
      "SELECT i.resource_id id FROM resource_icons i JOIN resources r ON r.id = i.resource_id WHERE r.status='published' AND r.deleted_at IS NULL AND i.source='legacy' LIMIT 1"
    )
    .get();
  if (!bound) fail('没有绑定在已发布资源上的旧图标，无法验证公开过滤');
  check.prepare("UPDATE resources SET status='draft' WHERE id=?").run(bound.id);
  check.close();
  const recheck = cp.spawnSync(process.execPath, [probe], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      DATA_DIR: dataDir,
      UPLOADS_DIR: path.join(workDir, 'uploads'),
      PRIVATE_ICONS_DIR: path.join(dataDir, 'private-icons'),
    }),
    encoding: 'utf8',
  });
  if (recheck.status !== 0) fail(`二次检查进程退出 ${recheck.status}：${recheck.stderr}`);
  const line2 = String(recheck.stdout || '')
    .split('\n')
    .filter((item) => item.startsWith('RESULT='))
    .pop();
  const second = JSON.parse(line2.slice('RESULT='.length));
  if (!(second.legacyPublic < after.legacyPublic)) {
    fail(`草稿资源的旧图仍可公开：${after.legacyPublic} → ${second.legacyPublic}`);
  }
  console.log(`草稿过滤验证：可公开旧图 ${after.legacyPublic} → ${second.legacyPublic}`);

  if (!args.keep) fs.rmSync(workDir, { recursive: true, force: true });
  console.log(`演练通过：schema 7 → 8，计数不变，图标 ${after.icons} 条、原有 ${after.originals} 条、可公开旧图 ${after.legacyPublic} 个`);
}

main();