'use strict';

/**
 * 图标资产包导入导出（I7）：隔离库 + 真实 CLI 子进程。
 *
 * 覆盖点：
 * - 稳定键 = 类型 + 平台 + 规范网址（同名不同平台不能互相覆盖，跨库自增 ID 不同也照样匹配）；
 * - dry-run 生成持久计划（含资产包 hash 与目标库基线），apply 只按计划执行；
 * - 缺计划、资产包变化、后台变化一律零写入；
 * - 导入的「落文件 + 绑定 + CLI 审计」在同一事务里，审计失败整批回滚并回收文件。
 *
 * 只写 tests/.tmp-icon-assets，不触碰 data/shiyong.db。
 */

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(__dirname, '.tmp-icon-assets');
fs.rmSync(TMP, { recursive: true, force: true });
const DB_A = path.join(TMP, 'a');
const DB_B = path.join(TMP, 'b');
const BUNDLE = path.join(TMP, 'bundle');

let checks = 0;
let failures = 0;
async function check(name, fn) {
  checks += 1;
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL  ${name}\n      → ${error && error.message ? error.message : error}`);
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message || '断言失败');
}

function useDb(dir) {
  process.env.DATA_DIR = dir;
  process.env.UPLOADS_DIR = path.join(dir, 'uploads');
  process.env.PRIVATE_ICONS_DIR = path.join(dir, 'private-icons');
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(path.join(ROOT, 'server'))) delete require.cache[key];
  }
  return require(path.join(ROOT, 'server/db'));
}

/** A 库：三个资源，其中前两个同名但平台不同；B 库：同样的稳定键、不同的自增 ID。 */
const SEED = [
  { name: 'Round Trip App', type: 'website', platform: '', url: 'https://example.com/app/', color: '#e2402a', size: 128 },
  { name: 'Round Trip App', type: 'software', platform: 'windows', url: 'https://example.com/dl', color: '#1f9d55', size: 96 },
  { name: 'Beta Tool', type: 'software', platform: 'android', url: 'https://beta.example.com', color: '#2244aa', size: 64 },
];

/** 种子资源的稳定键（与 CLI 的 canonicalUrl 对齐：去掉尾部斜杠、平台缺省为空串）。 */
function seedKey(item) {
  return `${item.type}|${item.platform || ''}|${item.url.replace(/\/+$/, '')}`;
}

async function seed(dir, { withIcons, reverse }) {
  const db = useDb(dir);
  const icons = require(path.join(ROOT, 'server/icons'));
  db.initDb();
  icons.ensureIconDirs();
  const order = reverse ? SEED.slice().reverse() : SEED;
  const ids = new Map();
  for (const item of order) {
    const now = new Date().toISOString();
    db.q.run(
      'INSERT INTO resources (name, type, platform, summary, url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      item.name, item.type, item.platform || null, 'asset round trip', item.url, 'published', now, now
    );
    ids.set(seedKey(item), db.q.get('SELECT last_insert_rowid() AS id').id);
  }
  if (withIcons) {
    const sharp = require('sharp');
    for (const item of SEED) {
      const buffer = await sharp({ create: { width: item.size, height: item.size, channels: 4, background: item.color } })
        .webp()
        .toBuffer();
      const digest = crypto.createHash('sha256').update(buffer).digest('hex');
      const fileName = `${digest.slice(0, 32)}.webp`;
      fs.writeFileSync(icons.iconPath(fileName), buffer);
      db.q.run(
        `INSERT INTO resource_icons (resource_id, file_name, mime, bytes, width, height, sha256, source, created_at, updated_at)
         VALUES (?, ?, 'image/webp', ?, ?, ?, ?, 'uploaded', ?, ?)`,
        ids.get(seedKey(item)), fileName, buffer.length, item.size, item.size,
        digest, new Date().toISOString(), new Date().toISOString()
      );
    }
  }
  db.closeDb();
  return ids;
}

function runCli(args, dataDir) {
  return cp.spawnSync(process.execPath, [path.join(ROOT, 'scripts/icon-assets.js'), ...args], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      DATA_DIR: dataDir,
      UPLOADS_DIR: path.join(dataDir, 'uploads'),
      PRIVATE_ICONS_DIR: path.join(dataDir, 'private-icons'),
    }),
    encoding: 'utf8',
  });
}

function readManifest() {
  return JSON.parse(fs.readFileSync(path.join(BUNDLE, 'manifest.json'), 'utf8'));
}

function readPlan() {
  return JSON.parse(fs.readFileSync(path.join(BUNDLE, 'plan.json'), 'utf8'));
}

function iconCount(dir) {
  const p = path.join(dir, 'resource-icons');
  if (!fs.existsSync(p)) return 0;
  return fs.readdirSync(p).filter((name) => /^[0-9a-f]{32}\.(webp|png|jpe?g)$/.test(name)).length;
}

/** 目标库图标绑定快照：任何写入都会改变它。 */
function iconSnapshot(dir) {
  const db = useDb(dir);
  db.initDb();
  try {
    return JSON.stringify(db.q.all('SELECT resource_id, file_name, sha256 FROM resource_icons ORDER BY resource_id'));
  } finally {
    db.closeDb();
  }
}

function bindings(dir) {
  const db = useDb(dir);
  db.initDb();
  try {
    return db.q.all(
      `SELECT r.type, r.platform, r.url, i.file_name, i.sha256
         FROM resources r JOIN resource_icons i ON i.resource_id = r.id
        ORDER BY r.id`
    );
  } finally {
    db.closeDb();
  }
}

function execSql(dir, sql) {
  const db = useDb(dir);
  db.initDb();
  try {
    db.q.run(sql);
  } finally {
    db.closeDb();
  }
}

function parseOut(result) {
  const text = String(result.stdout || '').trim();
  if (!text) throw new Error(`CLI 没有输出 JSON：stderr=${result.stderr}`);
  return JSON.parse(text.split('\n').filter(Boolean).pop());
}

(async () => {
  const idsA = await seed(DB_A, { withIcons: true, reverse: false });
  const idsB = await seed(DB_B, { withIcons: false, reverse: true });

  await check('导出：format=2，稳定键为类型+平台+网址，同名不同平台各自成套', () => {
    const result = runCli(['export', '--dir', BUNDLE], DB_A);
    assert(result.status === 0, `退出码 ${result.status}：${result.stderr}`);
    const manifest = readManifest();
    assert(manifest.format === 2, `format ${manifest.format}`);
    assert(manifest.counts.icons === 3, `导出图标数 ${manifest.counts.icons}`);
    const keys = manifest.icons.map((item) => item.stableKey).sort();
    assert(keys[0] === 'software|android|https://beta.example.com', `稳定键 ${keys[0]}`);
    assert(keys[1] === 'software|windows|https://example.com/dl', `稳定键 ${keys[1]}`);
    // 同一个名称出现在两个平台，规范网址去掉了尾部斜杠
    assert(keys[2] === 'website||https://example.com/app', `稳定键 ${keys[2]}`);
    for (const entry of manifest.icons) {
      assert(/^[0-9a-f]{64}$/.test(entry.sha256), '缺少 sha256');
      assert(fs.existsSync(path.join(BUNDLE, 'files', entry.file)), '图标字节没有落盘');
    }
    const text = JSON.stringify(manifest);
    assert(!text.includes('private-icons'), '清单包含私有目录名');
    assert(!text.includes(DB_A.replace(/\\/g, '\\\\')), '清单泄漏了私有绝对路径');
  });

  await check('导出目录：非资产包目录拒绝覆盖', () => {
    const stranger = path.join(TMP, 'stranger');
    fs.mkdirSync(stranger, { recursive: true });
    fs.writeFileSync(path.join(stranger, 'keep.txt'), 'keep');
    const result = runCli(['export', '--dir', stranger], DB_A);
    assert(result.status === 1, `退出码 ${result.status}`);
    assert((result.stderr || '').includes('拒绝覆盖'), result.stderr);
    assert(fs.readFileSync(path.join(stranger, 'keep.txt'), 'utf8') === 'keep', '未知目录被改动');
  });

  await check('缺计划：直接 import 被拒绝且零写入', () => {
    const before = iconSnapshot(DB_B);
    const result = runCli(['import', '--dir', BUNDLE, '--json'], DB_B);
    assert(result.status === 1, `退出码 ${result.status}`);
    assert((result.stderr || '').includes('没有导入计划'), result.stderr);
    assert(iconSnapshot(DB_B) === before, '无计划导入写了库');
    assert(iconCount(DB_B) === 0, '无计划导入写了文件');
  });

  await check('预检：生成持久计划，含资产包 hash 与目标库基线，不写库', () => {
    const before = iconSnapshot(DB_B);
    const result = runCli(['import', '--dir', BUNDLE, '--dry-run', '--json'], DB_B);
    assert(result.status === 0, `退出码 ${result.status}：${result.stderr}`);
    const out = parseOut(result);
    assert(out.applied === false && out.blocked === false, '预检状态不对');
    assert(out.summary.create === 3, `预检新增 ${out.summary.create}`);
    assert(fs.existsSync(path.join(BUNDLE, 'plan.json')), '没有写出计划文件');
    const plan = readPlan();
    assert(/^[0-9a-f]{64}$/.test(plan.source.manifestSha256), '计划缺少资产包哈希');
    assert(/^[0-9a-f]{64}$/.test(plan.baseline.fingerprint), '计划缺少目标库基线');
    assert(plan.entries.every((item) => item.currentSha256 === null), '基线里记了不存在的绑定');
    assert(iconSnapshot(DB_B) === before, '预检写了库');
    assert(iconCount(DB_B) === 0, '预检写了文件');
  });

  await check('按计划导入：跨库不同 ID 也按稳定键正确绑定', () => {
    const result = runCli(['import', '--dir', BUNDLE, '--plan', path.join(BUNDLE, 'plan.json'), '--json'], DB_B);
    assert(result.status === 0, `退出码 ${result.status}：${result.stderr}`);
    const out = parseOut(result);
    assert(out.applied === true && out.summary.create === 3, `导入结果 ${JSON.stringify(out.summary)}`);
    assert(iconCount(DB_B) === 3, `图标文件数 ${iconCount(DB_B)}`);
    const rows = bindings(DB_B);
    const manifest = readManifest();
    for (const entry of manifest.icons) {
      const row = rows.find((item) => `${item.type}|${item.platform || ''}|${item.url}`.replace(/\/+$/, '') === entry.stableKey);
      assert(row, `没有绑定 ${entry.stableKey}`);
      assert(row.sha256 === entry.sha256, `${entry.stableKey} 绑定了错误的图标`);
    }
    // A、B 两库的自增 ID 顺序不同，绑定必须仍然按稳定键走
    const target = rows.find((item) => item.type === 'website');
    assert(idsA.get(seedKey(SEED[0])) !== idsB.get(seedKey(SEED[0])), '两库 ID 相同，无法验证跨库匹配');
    assert(fs.existsSync(path.join(DB_B, 'resource-icons', target.file_name)), '目标库缺少图标文件');
  });

  await check('重复导入幂等：重新生成计划后全部跳过', () => {
    let result = runCli(['import', '--dir', BUNDLE, '--dry-run', '--json'], DB_B);
    assert(result.status === 0, `预检退出码 ${result.status}：${result.stderr}`);
    const plan = parseOut(result);
    assert(plan.summary.skip === 3 && plan.summary.create === 0, `重复预检 ${JSON.stringify(plan.summary)}`);
    result = runCli(['import', '--dir', BUNDLE, '--plan', path.join(BUNDLE, 'plan.json'), '--json'], DB_B);
    assert(result.status === 0, `导入退出码 ${result.status}`);
    assert(iconCount(DB_B) === 3, `重复导入产生了多余文件 ${iconCount(DB_B)}`);
  });

  await check('源变化：计划生成后资产包被改，拒绝导入且零写入', () => {
    runCli(['import', '--dir', BUNDLE, '--dry-run', '--json'], DB_B);
    const manifestPath = path.join(BUNDLE, 'manifest.json');
    const original = fs.readFileSync(manifestPath);
    const tampered = JSON.parse(original.toString('utf8'));
    tampered.exportedAt = new Date(Date.now() + 1000).toISOString();
    fs.writeFileSync(manifestPath, `${JSON.stringify(tampered, null, 2)}\n`);
    const before = iconSnapshot(DB_B);
    const result = runCli(['import', '--dir', BUNDLE, '--plan', path.join(BUNDLE, 'plan.json')], DB_B);
    assert(result.status === 2, `预期退出码 2，实际 ${result.status}`);
    assert((result.stderr || '').includes('资产包清单在生成计划后发生了变化'), result.stderr);
    assert(iconSnapshot(DB_B) === before, '源变化后仍写了库');
    fs.writeFileSync(manifestPath, original);
  });

  await check('后台变化：计划生成后后台换图，拒绝导入且零写入', async () => {
    runCli(['import', '--dir', BUNDLE, '--dry-run', '--json'], DB_B);
    const db = useDb(DB_B);
    const sharp = require('sharp');
    const buffer = await sharp({ create: { width: 48, height: 48, channels: 4, background: '#884422' } }).webp().toBuffer();
    const digest = crypto.createHash('sha256').update(buffer).digest('hex');
    const fileName = `${digest.slice(0, 32)}.webp`;
    const icons = require(path.join(ROOT, 'server/icons'));
    db.initDb();
    fs.writeFileSync(icons.iconPath(fileName), buffer);
    db.q.run('UPDATE resource_icons SET file_name = ?, sha256 = ?, bytes = ?, width = 48, height = 48 WHERE resource_id = ?',
      fileName, digest, buffer.length, idsB.get(seedKey(SEED[0])));
    const before = iconSnapshot(DB_B);
    db.closeDb();
    const result = runCli(['import', '--dir', BUNDLE, '--plan', path.join(BUNDLE, 'plan.json')], DB_B);
    assert(result.status === 2, `预期退出码 2，实际 ${result.status}`);
    assert((result.stderr || '').includes('目标库内容或图标在生成计划后发生了变化'), result.stderr);
    assert(iconSnapshot(DB_B) === before, '后台变化后仍写了库');
  });

  await check('审计失败：整批回滚，不留新文件', () => {
    // 清空 B 库绑定与文件，重新来一遍干净导入
    const db = useDb(DB_B);
    db.initDb();
    db.q.run('DELETE FROM resource_icons');
    db.closeDb();
    for (const name of fs.readdirSync(path.join(DB_B, 'resource-icons'))) {
      if (/^[0-9a-f]{32}\.(webp|png|jpe?g)$/.test(name)) fs.rmSync(path.join(DB_B, 'resource-icons', name));
    }
    const dry = runCli(['import', '--dir', BUNDLE, '--dry-run', '--json'], DB_B);
    assert(dry.status === 0, `预检退出码 ${dry.status}：${dry.stderr}`);
    assert(parseOut(dry).summary.create === 3, '预检没有 3 条新增');
    // 用触发器在最后一个审计写入时失败：整批必须回滚
    execSql(DB_B, "CREATE TRIGGER t_fail_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'injected audit failure'); END");
    try {
      const before = iconSnapshot(DB_B);
      const result = runCli(['import', '--dir', BUNDLE, '--plan', path.join(BUNDLE, 'plan.json'), '--json'], DB_B);
      assert(result.status === 1, `预期失败退出码 1，实际 ${result.status}`);
      assert((result.stderr || '').includes('injected audit failure'), result.stderr);
      assert(iconSnapshot(DB_B) === before, '审计失败后绑定没有回滚');
      assert(iconCount(DB_B) === 0, `审计失败后留下 ${iconCount(DB_B)} 个孤儿文件`);
    } finally {
      execSql(DB_B, 'DROP TRIGGER t_fail_audit');
    }
  });

  await check('冲突：目标库已有不同图标默认拦截，--force 计划才覆盖', async () => {
    const sharp = require('sharp');
    const buffer = await sharp({ create: { width: 40, height: 40, channels: 4, background: '#556677' } }).webp().toBuffer();
    const digest = crypto.createHash('sha256').update(buffer).digest('hex');
    const fileName = `${digest.slice(0, 32)}.webp`;
    const db = useDb(DB_B);
    const icons = require(path.join(ROOT, 'server/icons'));
    db.initDb();
    fs.writeFileSync(icons.iconPath(fileName), buffer);
    db.q.run(
      `INSERT INTO resource_icons (resource_id, file_name, mime, bytes, width, height, sha256, source, created_at, updated_at)
       VALUES (?, ?, 'image/webp', ?, 40, 40, ?, 'uploaded', ?, ?)`,
      idsB.get(seedKey(SEED[0])), fileName, buffer.length, digest,
      new Date().toISOString(), new Date().toISOString()
    );
    db.closeDb();

    let result = runCli(['import', '--dir', BUNDLE, '--dry-run', '--json'], DB_B);
    assert(result.status === 2, `冲突预检预期 2，实际 ${result.status}`);
    let out = parseOut(result);
    assert(out.summary.conflict === 1 && out.blocked === true, `冲突统计 ${JSON.stringify(out.summary)}`);
    const conflict = out.plan.find((item) => item.action === 'conflict');
    assert(conflict.reason.includes('--force'), `冲突原因 ${conflict.reason}`);
    result = runCli(['import', '--dir', BUNDLE, '--plan', path.join(BUNDLE, 'plan.json')], DB_B);
    assert(result.status === 1, `有冲突的计划不得执行，实际 ${result.status}`);

    result = runCli(['import', '--dir', BUNDLE, '--dry-run', '--force', '--json'], DB_B);
    assert(result.status === 0, `--force 预检退出码 ${result.status}：${result.stderr}`);
    out = parseOut(result);
    assert(out.summary.replace === 1 && out.summary.create === 2, `--force 计划 ${JSON.stringify(out.summary)}`);
    result = runCli(['import', '--dir', BUNDLE, '--plan', path.join(BUNDLE, 'plan.json'), '--json'], DB_B);
    assert(result.status === 0, `--force 导入退出码 ${result.status}：${result.stderr}`);
    assert(parseOut(result).summary.replace === 1, '--force 未执行替换');
    const row = bindings(DB_B).find((item) => item.type === 'website');
    assert(row.sha256 !== digest, '--force 后仍绑定旧图');
  });

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n== 结果：${checks - failures}/${checks} 通过，${failures} 失败 ==`);
  if (failures) process.exitCode = 1;
})();