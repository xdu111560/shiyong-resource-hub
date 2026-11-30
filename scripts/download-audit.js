#!/usr/bin/env node
'use strict';

/**
 * 下载抽查：真实走一遍 /api/downloads/:id，核对响应头、字节数、SHA-256 与原名。
 *
 *   node scripts/download-audit.js                       # 抽样：两个 MSI + 最大 EXE + 最小 EXE
 *   node scripts/download-audit.js --all                 # 全部软件条目
 *   node scripts/download-audit.js --pick pycharm,blender
 *   node scripts/download-audit.js --base http://127.0.0.1:4173 --keep
 *
 * 默认把下载内容写到系统临时目录并在校验后删除，避免在项目里再存一份 3.5GB。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const argv = process.argv.slice(2);
const options = { base: 'http://127.0.0.1:4173', all: false, keep: false, pick: null, json: false };
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index];
  if (arg === '--base') {
    options.base = argv[index + 1];
    index += 1;
  } else if (arg === '--all') {
    options.all = true;
  } else if (arg === '--keep') {
    options.keep = true;
  } else if (arg === '--json') {
    options.json = true;
  } else if (arg === '--pick') {
    options.pick = new Set(argv[index + 1].split(',').map((item) => item.trim()).filter(Boolean));
    index += 1;
  } else if (arg === '--help' || arg === '-h') {
    console.log('用法：node scripts/download-audit.js [--all] [--pick a,b] [--base URL] [--keep] [--json]');
    process.exit(0);
  } else {
    throw new Error(`未知参数：${arg}`);
  }
}

async function listSoftware() {
  const response = await fetch(`${options.base}/api/resources?pageSize=50&type=software`);
  if (!response.ok) throw new Error(`列表请求失败：${response.status}`);
  const body = await response.json();
  return body.items.filter((item) => item.downloadUrl);
}

function sampleOf(items) {
  const chosen = new Map();
  const pickBy = (predicate, label) => {
    const found = items.find((item) => !chosen.has(item.id) && predicate(item));
    if (found) chosen.set(found.id, { item: found, reason: label });
  };
  const msi = items.filter((item) => item.file && item.file.name.toLowerCase().endsWith('.msi'));
  for (const item of msi) chosen.set(item.id, { item, reason: 'MSI 条目' });
  const exes = items.filter((item) => item.file && item.file.name.toLowerCase().endsWith('.exe'));
  exes.sort((a, b) => b.file.size - a.file.size);
  if (exes[0]) chosen.set(exes[0].id, { item: exes[0], reason: '最大 EXE' });
  const smallest = exes[exes.length - 1];
  if (smallest) chosen.set(smallest.id, { item: smallest, reason: '最小 EXE' });
  return [...chosen.values()];
}

async function downloadAndHash(url) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`);
  const headers = Object.fromEntries(response.headers.entries());
  const tempPath = path.join(os.tmpdir(), `shiyong-audit-${crypto.randomBytes(6).toString('hex')}.bin`);
  const handle = fs.createWriteStream(tempPath, { flags: 'wx' });
  const hash = crypto.createHash('sha256');
  let bytes = 0;

  await new Promise(async (resolve, reject) => {
    try {
      for await (const chunk of response.body) {
        hash.update(chunk);
        bytes += chunk.length;
        if (!handle.write(chunk)) {
          await new Promise((done) => handle.once('drain', done));
        }
      }
      handle.end(resolve);
    } catch (error) {
      reject(error);
    }
  });

  const actual = hash.digest('hex');
  if (options.keep) {
    console.log(`  保留文件：${tempPath}`);
  } else {
    await fsp.rm(tempPath, { force: true });
  }
  return { headers, bytes, sha256: actual, tempPath };
}

function needsQuotes(name) {
  return /[^\x20-\x7e]/.test(name);
}

async function main() {
  const items = await listSoftware();
  if (!items.length) throw new Error('没有可下载的软件条目');
  let targets;
  if (options.pick) {
    targets = items
      .filter((item) => options.pick.has(item.id) || options.pick.has(String(item.id)) || [...options.pick].some((key) => item.name.toLowerCase().includes(key.toLowerCase())))
      .map((item) => ({ item, reason: '手工指定' }));
    if (!targets.length) throw new Error('--pick 没有匹配到任何条目');
  } else if (options.all) {
    targets = items.map((item) => ({ item, reason: '全量' }));
  } else {
    targets = sampleOf(items);
  }

  const results = [];
  for (const { item, reason } of targets) {
    process.stdout.write(`抽查 #${item.id} ${item.name}（${reason}）… `);
    const url = `${options.base}${item.downloadUrl}`;
    const { headers, bytes, sha256 } = await downloadAndHash(url);
    const disposition = headers['content-disposition'] || '';
    const problems = [];
    if (bytes !== item.file.size) problems.push(`字节数 ${bytes} ≠ 记录 ${item.file.size}`);
    if (sha256 !== item.file.sha256) problems.push('SHA-256 与记录不一致');
    if (headers['x-download-sha256'] !== item.file.sha256) problems.push('响应头哈希与记录不一致');
    if (!/^attachment;/.test(disposition)) problems.push('Content-Disposition 不是 attachment');
    if (!disposition.includes('filename*=UTF-8')) problems.push('缺少 filename* 编码');
    if (headers['x-content-type-options'] !== 'nosniff') problems.push('缺少 nosniff');
    if (!headers['content-length'] || Number(headers['content-length']) !== bytes) problems.push('Content-Length 与实际字节不一致');
    if (needsQuotes(item.file.name) && !/filename\*=UTF-8''/.test(disposition)) problems.push('中文文件名没有用 filename* 传递');
    if (!disposition.includes(encodeURIComponent(item.file.name).replace(/%2F/gi, '/'))) {
      // 允许未编码的单引号等字符，只在完全对不上时报错
      if (!decodeURIComponent((disposition.match(/filename\*=UTF-8''([^;]+)/) || [])[1] || '') === item.file.name) {
        problems.push(`原始文件名不匹配：${disposition}`);
      }
    }
    results.push({ id: item.id, name: item.name, file: item.file.name, size: bytes, sha256, disposition, problems });
    console.log(problems.length ? `失败：${problems.join('；')}` : `OK（${(bytes / 1024 / 1024).toFixed(1)} MB）`);
  }

  const failed = results.filter((row) => row.problems.length);
  if (options.json) {
    console.log(JSON.stringify({ base: options.base, results }, null, 2));
  } else {
    console.log(`== 抽查 ${results.length} 条，通过 ${results.length - failed.length}，失败 ${failed.length} ==`);
  }
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`抽查失败：${error.message}`);
  process.exitCode = 1;
});
