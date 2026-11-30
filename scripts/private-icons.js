#!/usr/bin/env node
'use strict';

/**
 * 私有真实图标包管理（不进 Git，仓库里只有自制回退 SVG）
 *
 * 用法：
 *   node scripts/private-icons.js status
 *   node scripts/private-icons.js verify
 *   node scripts/private-icons.js extract --from-git <提交或标签>
 *   node scripts/private-icons.js import --from <图标目录> --mapping <映射 JSON>
 *
 * 目录优先级：--dir 参数 > PRIVATE_ICONS_DIR > <DATA_DIR>/private-icons > data/private-icons
 * 私有目录结构：icons.json（{"schema":1,"icons":{"资源名称":"文件.png"}}）+ 图标文件。
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const { isSafeFileName } = require(path.join(ROOT, 'server', 'private-icons.js'));

const MAGIC = {
  '.png': [0x89, 0x50, 0x4e, 0x47],
  '.jpg': [0xff, 0xd8, 0xff],
  '.jpeg': [0xff, 0xd8, 0xff],
  '.webp': [0x52, 0x49, 0x46, 0x46],
  '.avif': null,
};

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
      args[key] = value;
    } else {
      args._.push(token);
    }
  }
  return args;
}

function resolveDir(args) {
  if (args.dir) return path.resolve(args.dir);
  if (process.env.PRIVATE_ICONS_DIR) return path.resolve(process.env.PRIVATE_ICONS_DIR);
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
  return path.join(dataDir, 'private-icons');
}

function readManifest(dir) {
  const manifestPath = path.join(dir, 'icons.json');
  if (!fs.existsSync(manifestPath)) return { icons: {}, path: manifestPath, exists: false };
  const data = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const icons = data && typeof data.icons === 'object' && !Array.isArray(data.icons) ? data.icons : {};
  return { icons, path: manifestPath, exists: true };
}

function inspect(dir) {
  const manifest = readManifest(dir);
  const present = [];
  const missing = [];
  for (const [name, file] of Object.entries(manifest.icons)) {
    if (!isSafeFileName(file)) {
      missing.push({ name, file, reason: '非法文件名（只允许 png/webp/jpg/avif 且不含路径）' });
      continue;
    }
    const abs = path.join(dir, file);
    if (!fs.existsSync(abs)) {
      missing.push({ name, file, reason: '文件不存在' });
      continue;
    }
    const bytes = fs.statSync(abs).size;
    if (bytes === 0) {
      missing.push({ name, file, reason: '空文件' });
      continue;
    }
    present.push({ name, file, bytes });
  }
  return { dir, manifest, present, missing };
}

function printStatus(dir) {
  const { manifest, present, missing } = inspect(dir);
  console.log(`私有图标目录：${dir}`);
  if (!manifest.exists) {
    console.log('状态：未配置（图标清单全部使用仓库内自制 SVG，属正常回退）');
    return 0;
  }
  console.log(`映射条目：${Object.keys(manifest.icons).length}，可用：${present.length}，缺失：${missing.length}`);
  for (const item of present) console.log(`  OK   ${item.name} -> ${item.file} (${item.bytes} B)`);
  for (const item of missing) console.log(`  MISS ${item.name} -> ${item.file}：${item.reason}`);
  return 0;
}

function verify(dir) {
  const { manifest, present, missing } = inspect(dir);
  if (!manifest.exists) {
    console.log('未找到 icons.json；站点会全部使用自制 SVG 回退图。');
    return 0;
  }
  let bad = 0;
  for (const item of present) {
    const ext = path.extname(item.file).toLowerCase();
    const magic = MAGIC[ext];
    if (!magic) continue;
    const head = fs.readFileSync(path.join(dir, item.file)).subarray(0, magic.length);
    if (!magic.every((byte, index) => head[index] === byte)) {
      console.log(`  坏文件 ${item.file}：文件头与 ${ext} 不符`);
      bad += 1;
    }
  }
  console.log(`校验完成：可用 ${present.length}，缺失 ${missing.length}，损坏 ${bad}`);
  if (missing.length || bad) {
    for (const item of missing) console.log(`  MISS ${item.name} -> ${item.file}：${item.reason}`);
    return 1;
  }
  return 0;
}

function writeManifest(dir, mapping, meta) {
  fs.mkdirSync(dir, { recursive: true });
  const icons = {};
  for (const [name, file] of Object.entries(mapping)) {
    if (isSafeFileName(file)) icons[name] = file;
  }
  const body = Object.assign({ schema: 1, icons }, meta);
  fs.writeFileSync(path.join(dir, 'icons.json'), JSON.stringify(body, null, 2) + '\n', 'utf8');
  return Object.keys(icons).length;
}

function gitShow(rev, repoPath) {
  return execFileSync('git', ['show', `${rev}:${repoPath}`], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
}

/** 按文件头判断真实格式（历史图标里有 .png 扩展名实为 WebP 的情况）。 */
function detectExtension(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return '.png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return '.jpg';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return '.webp';
  }
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') return '.avif';
  return null;
}

function extract(args) {
  const rev = args['from-git'];
  if (!rev || rev === 'true') throw new Error('extract 需要 --from-git <提交或标签>');
  const dir = resolveDir(args);
  const manifest = JSON.parse(gitShow(rev, 'public/assets/icons/manifest.json').toString('utf8'));
  const mapping = {};
  let copied = 0;
  for (const [name, value] of Object.entries(manifest.icons || {})) {
    const match = /^\/assets\/icons\/(real|android)\/([A-Za-z0-9._-]+\.(?:png|webp|jpg|jpeg|avif))$/.exec(String(value));
    if (!match) continue;
    const buffer = gitShow(rev, `public/assets/icons/${match[1]}/${match[2]}`);
    const ext = detectExtension(buffer);
    if (!ext) {
      console.log(`  跳过 ${match[2]}：无法识别图片格式`);
      continue;
    }
    const file = match[2].replace(/\.[^.]+$/, ext);
    if (!isSafeFileName(file)) continue;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, file), buffer);
    mapping[name] = file;
    copied += 1;
  }
  const count = writeManifest(dir, mapping, {
    note: `从 ${rev} 的图标清单恢复的真实图标映射；仅服务器本地保存，不提交到仓库。`,
    generatedFrom: rev,
  });
  console.log(`已恢复 ${copied} 个真实图标到 ${dir}，写入 ${count} 条映射。`);
  return 0;
}

function importIcons(args) {
  const from = args.from;
  const mappingPath = args.mapping;
  if (!from || from === 'true' || !mappingPath || mappingPath === 'true') {
    throw new Error('import 需要 --from <图标目录> 与 --mapping <映射 JSON>');
  }
  const dir = resolveDir(args);
  const raw = JSON.parse(fs.readFileSync(path.resolve(mappingPath), 'utf8'));
  const icons = raw && typeof raw.icons === 'object' ? raw.icons : raw;
  if (!icons || typeof icons !== 'object') throw new Error('映射文件缺少 icons 对象');
  const mapping = {};
  let copied = 0;
  for (const [name, file] of Object.entries(icons)) {
    if (!isSafeFileName(file)) throw new Error(`映射中的文件名不合法：${name} -> ${file}`);
    const source = path.join(path.resolve(from), file);
    if (!fs.existsSync(source)) throw new Error(`图标文件不存在：${source}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(source, path.join(dir, file));
    mapping[name] = file;
    copied += 1;
  }
  const count = writeManifest(dir, mapping, {
    note: '由 scripts/private-icons.js import 生成；仅服务器本地保存，不提交到仓库。',
  });
  console.log(`已导入 ${copied} 个图标到 ${dir}，写入 ${count} 条映射。`);
  return 0;
}

function help() {
  console.log('用法：node scripts/private-icons.js <status|verify|extract|import> [--dir <目录>]');
  console.log('  status                      查看私有图标映射与可用性');
  console.log('  verify                      校验缺失与图片文件头');
  console.log('  extract --from-git <rev>    从历史提交的图标清单恢复私有图标包');
  console.log('  import --from <dir> --mapping <json>  导入现成图标包');
  return 0;
}

function main(argv) {
  const args = parseArgs(argv);
  const command = args._[0] || 'status';
  const dir = resolveDir(args);
  switch (command) {
    case 'status':
      return printStatus(dir);
    case 'verify':
      return verify(dir);
    case 'extract':
      return extract(args);
    case 'import':
      return importIcons(args);
    case 'help':
    case '--help':
      return help();
    default:
      console.error(`未知命令：${command}`);
      return help() || 2;
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(`[private-icons] ${error.message}`);
  process.exitCode = 1;
}
