#!/usr/bin/env node
'use strict';

// 线上筛选下拉验收（只读）：核对线上静态文件与仓库同源、页面引用、接口状态与计数。
// 用法：node scripts/online-filter-verify.js --base https://<domain> --out tmp/online-verify/filter.txt
// 生产地址不进仓库：--base 或环境变量 SHIYONG_BASE_URL 必须显式提供。

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = { base: process.env.SHIYONG_BASE_URL || '', out: 'tmp/online-verify/filter.txt' };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--base') args.base = argv[i += 1];
    else if (key === '--out') args.out = argv[i += 1];
  }
  if (!args.base) {
    console.error('缺少线上站点地址：请用 --base <url> 或 SHIYONG_BASE_URL 指定（生产地址不进仓库）');
    process.exit(2);
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const lines = [];

function log(text) {
  lines.push(text);
  console.log(text);
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function get(url) {
  const res = await fetch(url, { redirect: 'manual', headers: { 'user-agent': 'dsh-verify/1.0' } });
  const buffer = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, buffer };
}

const ASSETS = ['/assets/filter-select.js', '/assets/app.css', '/assets/admin.js', '/admin', '/assets/site.js'];

async function main() {
  log(`# 线上筛选下拉验收（只读）  ${new Date().toISOString()}`);
  log(`# base=${args.base}`);
  log('');

  for (const asset of ASSETS) {
    const res = await get(args.base + asset);
    const repoFile = path.join(ROOT, asset === '/admin' ? 'public/admin.html' : `public${asset}`);
    const local = fs.readFileSync(repoFile);
    const lf = (buf) => buf.toString('utf8').replace(/\r\n/g, '\n');
    const same = lf(res.buffer) === lf(local);
    // 线上是按仓库导出的文件、部署后保持 CRLF，所以同时给出「原始字节」与「LF 归一后」两种哈希，
    // 并用 sameIgnoringCRLF 说明归一后逐字节相同（只比 sha 会误读）。
    const onlineRaw = sha256(res.buffer);
    const repoRaw = sha256(local);
    const onlineLf = sha256(Buffer.from(lf(res.buffer), 'utf8'));
    const repoLf = sha256(Buffer.from(lf(local), 'utf8'));
    log(`${asset} status=${res.status} onlineBytes=${res.buffer.length} repoBytes=${local.length} sameIgnoringCRLF=${same}`);
    log(`   online rawSha=${onlineRaw}`);
    log(`   repo   rawSha=${repoRaw}`);
    log(`   online lfSha=${onlineLf}`);
    log(`   repo   lfSha=${repoLf} match=${repoLf === onlineLf}`);
  }

  const admin = (await get(`${args.base}/admin`)).buffer.toString('utf8');
  log(`/admin 引用 filter-select.js = ${admin.includes('/assets/filter-select.js')}`);
  log(`/admin 五个 data-filter-select = ${(admin.match(/data-filter-select/g) || []).length}`);

  const css = (await get(`${args.base}/assets/app.css`)).buffer.toString('utf8');
  for (const needle of ['.select.select-native', '.select-trigger', '.select-panel', '.select-option', 'pointer: coarse',
    '.select-option:not(.is-selected):hover', 'overflow-wrap: anywhere']) {
    log(`app.css 含 ${needle} = ${css.includes(needle)}`);
  }
  log(`app.css 含已删除的 .select-measure = ${css.includes('.select-measure')}`);
  log(`app.css 含 .select-empty 空态样式 = ${css.includes('.select-empty')}`);

  const js = (await get(`${args.base}/assets/filter-select.js`)).buffer.toString('utf8');
  log(`filter-select.js 含 PANEL_MAX_WIDTH = 220 = ${js.includes('PANEL_MAX_WIDTH = 220')}`);
  log(`filter-select.js 含 aria-busy 加载态 = ${js.includes("aria-busy")}`);
  log(`filter-select.js 含「暂无选项」空态 = ${js.includes('暂无选项')}`);
  log(`filter-select.js 含 select-empty 类名 = ${js.includes('select-empty')}`);

  for (const p of ['/api/health', '/', '/websites', '/software', '/api/admin/stats', '/api/admin/resources?icon=missing']) {
    const res = await get(args.base + p);
    log(`GET ${p} -> ${res.status}`);
  }

  const list = JSON.parse((await get(`${args.base}/api/resources?pageSize=50`)).buffer.toString('utf8'));
  const withIcon = (list.items || []).filter((item) => item.iconUrl);
  log(`/api/resources?pageSize=50 total=${list.total} 带图标=${withIcon.length}`);

  const manifest = JSON.parse((await get(`${args.base}/assets/icons/manifest.json`)).buffer.toString('utf8'));
  log(`旧图清单 icons=${Object.keys(manifest.icons || {}).length} privateIcons=${manifest.privateIcons}`);

  const outPath = path.resolve(ROOT, args.out);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, lines.join('\n') + '\n', 'utf8');
  log('');
  log(`写入 ${args.out}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});