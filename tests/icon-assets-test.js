'use strict';

/**
 * 图标资产包导入导出（I7）：隔离库 + 真实 CLI 子进程。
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

function seed(dir, withIcon) {
  fs.mkdirSync(dir, { recursive: true });
  process.env.DATA_DIR = dir;
  process.env.UPLOADS_DIR = path.join(dir, 'uploads');
  process.env.PRIVATE_ICONS_DIR = path.join(dir, 'private-icons');
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(path.join(ROOT, 'server'))) delete require.cache[key];
  }
  const { initDb, q, closeDb } = require(path.join(ROOT, 'server/db'));
  const icons = require(path.join(ROOT, 'server/icons'));
  initDb();
  icons.ensureIconDirs();
  const now = new Date().toISOString();
  q.run(
    'INSERT INTO resources (name, type, summary, url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    'Round Trip App', 'website', 'round trip', 'https://example.com', 'published', now, now
  );
  const id = q.get('SELECT id FROM resources WHERE name = ?', 'Round Trip App').id;
  if (!withIcon) {
    closeDb();
    return Promise.resolve(null);
  }
  const sharp = require('sharp');
  return sharp({ create: { width: 128, height: 128, channels: 4, background: '#e2402a' } })
    .webp()
    .toBuffer()
    .then((buffer) => {
      const digest = crypto.createHash('sha256').update(buffer).digest('hex');
      const fileName = `${digest.slice(0, 32)}.webp`;
      fs.writeFileSync(icons.iconPath(fileName), buffer);
      q.run(
        `INSERT INTO resource_icons (resource_id, file_name, mime, bytes, width, height, sha256, source, created_at, updated_at)
         VALUES (?, ?, 'image/webp', ?, 128, 128, ?, 'uploaded', ?, ?)`,
        id, fileName, buffer.length, digest, now, now
      );
      closeDb();
      return fileName;
    });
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

function iconCount(dir) {
  const icons = require(path.join(ROOT, 'server/icons'));
  const p = path.join(dir, 'resource-icons');
  if (!fs.existsSync(p)) return 0;
  return fs.readdirSync(p).filter((name) => /^[0-9a-f]{32}\.(webp|png|jpe?g)$/.test(name)).length;
}

(async () => {
  await seed(DB_A, true);
  await seed(DB_B, false);

  let result = null;

  await check('导出：生成 manifest 且只含稳定键与哈希', () => {
    result = runCli(['export', '--dir', BUNDLE], DB_A);
    assert(result.status === 0, `退出码 ${result.status}：${result.stderr}`);
    const manifest = readManifest();
    assert(manifest.format === 1, 'format 不为 1');
    assert(manifest.counts.icons === 1, `导出图标数 ${manifest.counts.icons}`);
    const entry = manifest.icons[0];
    assert(entry.stableKey === 'website:Round Trip App', `稳定键 ${entry.stableKey}`);
    assert(/^[0-9a-f]{64}$/.test(entry.sha256), '缺少 sha256');
    assert(fs.existsSync(path.join(BUNDLE, 'files', entry.file)), '图标字节没有落盘');
    const text = JSON.stringify(manifest);
    assert(!text.includes(DB_A.replace(/\\/g, '\\\\')), '清单泄漏了私有绝对路径');
    assert(!text.includes('private-icons'), '清单包含私有目录名');
  });

  await check('导出：资产包位于 var/ 且被 .gitignore 覆盖', () => {
    const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
    assert(/^var\/$/m.test(ignore), '.gitignore 未忽略 var/');
  });

  await check('预检：--dry-run 不写库也不写文件', () => {
    result = runCli(['import', '--dir', BUNDLE, '--dry-run', '--json'], DB_B);
    assert(result.status === 0, `退出码 ${result.status}：${result.stderr}`);
    const out = JSON.parse(result.stdout.trim());
    assert(out.applied === false, 'dry-run 声称已写入');
    assert(out.summary.create === 1, `预检新增数 ${out.summary.create}`);
    assert(iconCount(DB_B) === 0, 'dry-run 写了图标文件');
  });

  await check('导入：按稳定键绑定并复制字节', () => {
    result = runCli(['import', '--dir', BUNDLE, '--json'], DB_B);
    assert(result.status === 0, `退出码 ${result.status}：${result.stderr}`);
    const out = JSON.parse(result.stdout.trim());
    assert(out.applied === true && out.summary.create === 1, `导入结果 ${JSON.stringify(out.summary)}`);
    assert(iconCount(DB_B) === 1, '图标文件数量不对');
    const entry = readManifest().icons[0];
    assert(fs.existsSync(path.join(DB_B, 'resource-icons', entry.file)), '目标库缺少图标文件');
  });

  await check('导入：重复执行幂等（跳过已是最新）', () => {
    result = runCli(['import', '--dir', BUNDLE, '--json'], DB_B);
    assert(result.status === 0, `退出码 ${result.status}`);
    const out = JSON.parse(result.stdout.trim());
    assert(out.summary.skip === 1 && out.summary.create === 0, `重复导入 ${JSON.stringify(out.summary)}`);
    assert(iconCount(DB_B) === 1, '重复导入产生了多余文件');
  });

  await check('哈希校验：被篡改的资产包被拦截且不写入', () => {
    const entry = readManifest().icons[0];
    const target = path.join(BUNDLE, 'files', entry.file);
    const good = fs.readFileSync(target);
    const bytes = Buffer.from(good);
    bytes[0] ^= 0xff;
    fs.writeFileSync(target, bytes);
    result = runCli(['import', '--dir', BUNDLE, '--json'], DB_B);
    assert(result.status === 2, `预期冲突退出码 2，实际 ${result.status}`);
    const out = JSON.parse(result.stdout.trim());
    assert(out.blocked === true && out.applied === false, '冲突未被拦截');
    assert(out.plan[0].reason === '哈希校验失败', `冲突原因 ${out.plan[0].reason}`);
    fs.writeFileSync(target, good);
  });

  await check('冲突保护：目标库已有不同图标时默认不覆盖', async () => {
    // 还原资产包内容
    const entry = readManifest().icons[0];
    const target = path.join(BUNDLE, 'files', entry.file);
    const good = await require('sharp')({ create: { width: 128, height: 128, channels: 4, background: '#e2402a' } }).webp().toBuffer();
    fs.writeFileSync(target, good);
    const digest = crypto.createHash('sha256').update(good).digest('hex');
    const manifest = readManifest();
    manifest.icons[0].sha256 = digest;
    manifest.icons[0].bytes = good.length;
    fs.writeFileSync(path.join(BUNDLE, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

    // 在 B 库把图标换成另一张图（模拟后台已改）
    process.env.DATA_DIR = DB_B;
    for (const key of Object.keys(require.cache)) {
      if (key.startsWith(path.join(ROOT, 'server'))) delete require.cache[key];
    }
    const { initDb, q, closeDb } = require(path.join(ROOT, 'server/db'));
    const icons = require(path.join(ROOT, 'server/icons'));
    initDb();
    const other = await require('sharp')({ create: { width: 64, height: 64, channels: 4, background: '#2244aa' } }).webp().toBuffer();
    const otherDigest = crypto.createHash('sha256').update(other).digest('hex');
    const otherName = `${otherDigest.slice(0, 32)}.webp`;
    fs.writeFileSync(icons.iconPath(otherName), other);
    q.run('UPDATE resource_icons SET file_name = ?, sha256 = ?, bytes = ?, width = 64, height = 64, updated_at = ?',
      otherName, otherDigest, other.length, new Date().toISOString());
    closeDb();

    result = runCli(['import', '--dir', BUNDLE, '--json'], DB_B);
    assert(result.status === 2, `预期冲突退出码 2，实际 ${result.status}`);
    const out = JSON.parse(result.stdout.trim());
    assert(out.summary.conflict === 1, `冲突数 ${out.summary.conflict}`);
    assert(out.plan[0].reason.includes('--force'), `冲突原因 ${out.plan[0].reason}`);

    result = runCli(['import', '--dir', BUNDLE, '--force', '--json'], DB_B);
    assert(result.status === 0, `--force 退出码 ${result.status}：${result.stderr}`);
    const forced = JSON.parse(result.stdout.trim());
    assert(forced.summary.replace === 1, `--force 替换数 ${forced.summary.replace}`);
  });

  await check('清单缺失：给出明确错误而不是崩溃', () => {
    result = runCli(['import', '--dir', path.join(TMP, 'missing')], DB_B);
    assert(result.status === 1, `退出码 ${result.status}`);
    assert((result.stderr || '').includes('找不到资产包清单'), result.stderr);
  });

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n== 结果：${checks - failures}/${checks} 通过，${failures} 失败 ==`);
  if (failures) process.exitCode = 1;
})();