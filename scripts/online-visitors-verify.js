'use strict';
// 只读核对线上访客身份功能（不写任何数据，不创建身份或留言）。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const baseArg = process.argv.includes('--base') ? process.argv[process.argv.indexOf('--base') + 1] : '';
const BASE = (baseArg || process.env.SHIYONG_BASE_URL || '').replace(/\/+$/, '');
if (!BASE) {
  console.error('缺少线上站点地址：请用 --base <url> 或 SHIYONG_BASE_URL 指定（生产地址不进仓库）');
  process.exit(2);
}
const REPO = path.resolve(__dirname, '..');
const OUT = path.join(REPO, 'tmp', 'online-verify', 'visitors.txt');
const lines = [];
const log = (msg) => { lines.push(msg); console.log(msg); };

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const stripCr = (buf) => Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');

const compare = async (urlPath, relPath) => {
  const res = await fetch(`${BASE}${urlPath}`);
  const online = Buffer.from(await res.arrayBuffer());
  const full = path.join(REPO, relPath);
  const repo = fs.existsSync(full) ? fs.readFileSync(full) : null;
  const onlineLf = sha(stripCr(online));
  const repoLf = repo ? sha(stripCr(repo)) : null;
  const row = { path: urlPath, status: res.status, onlineBytes: online.length, onlineLf: onlineLf.slice(0, 16), repoLf: repoLf ? repoLf.slice(0, 16) : null, match: Boolean(repo) && onlineLf === repoLf };
  log(`  ${urlPath} -> ${row.status} ${row.onlineBytes}B lf=${row.onlineLf}${row.repoLf ? ` repo=${row.repoLf} match=${row.match}` : ''}`);
  return { res, online, row };
};

const fail = (msg) => { throw new Error(msg); };

(async () => {
  log(`== 线上访客身份核对 @ ${BASE} ${new Date().toISOString()} ==`);

  log('\n[1] 页面可达');
  for (const p of ['/', '/websites', '/software', '/admin', '/api/health']) {
    const res = await fetch(`${BASE}${p}`);
    log(`  ${p} -> ${res.status}`);
    if (p === '/api/health' ? res.status !== 200 : ![200, 304].includes(res.status)) fail(`${p} 状态异常`);
  }

  log('\n[2] 前端脚本与头像资源与仓库一致');
  for (const [url, rel] of [
    ['/assets/visitor.js', 'public/assets/visitor.js'],
    ['/assets/visitor-avatars/orbit.svg', 'public/assets/visitor-avatars/orbit.svg'],
    ['/assets/visitor-avatars/prism.svg', 'public/assets/visitor-avatars/prism.svg'],
    ['/assets/comments.js', 'public/assets/comments.js'],
  ]) {
    const { row } = await compare(url, rel);
    if (!row.match) fail(`${url} 与仓库不一致`);
  }

  log('\n[3] 公共页面已引入身份脚本与详情页留言身份行');
  const firstRes = await fetch(`${BASE}/api/resources?pageSize=1`).then((r) => r.json());
  const firstId = firstRes.items && firstRes.items[0] ? firstRes.items[0].id : null;
  if (!firstId) fail('线上没有可用的已发布资源');
  for (const p of ['/', '/websites', '/software', '/about', `/resources/${firstId}`]) {
    const html = await fetch(`${BASE}${p}`).then((r) => r.text());
    const hasScript = html.includes('/assets/visitor.js');
    log(`  ${p} 引用 visitor.js = ${hasScript}`);
    if (!hasScript) fail(`${p} 未引入 visitor.js`);
  }
  const detail = await fetch(`${BASE}/resources/${firstId}`).then((r) => r.text());
  for (const needle of ['id="comment-identity"', 'id="comment-enter"']) {
    log(`  详情页包含 ${needle} = ${detail.includes(needle)}`);
    if (!detail.includes(needle)) fail(`详情页缺少 ${needle}`);
  }

  log('\n[4] 未登录会话为 null 且不缓存');
  const sessionRes = await fetch(`${BASE}/api/visitor/session`);
  const sessionJson = await sessionRes.json();
  log(`  GET /api/visitor/session -> ${sessionRes.status} visitor=${JSON.stringify(sessionJson.visitor)} cache=${sessionRes.headers.get('cache-control')}`);
  if (sessionRes.status !== 200 || sessionJson.visitor !== null) fail('未登录会话应为 null');
  if (!String(sessionRes.headers.get('cache-control') || '').includes('no-store')) fail('会话接口应 no-store');

  log('\n[5] 游客（无会话）留言必须 401，且不写入数据');
  const before = await fetch(`${BASE}/api/resources/${firstId}/comments`).then((r) => r.json());
  const tokenRes = await fetch(`${BASE}/api/resources/${firstId}/comments/token`).then((r) => r.json());
  const postRes = await fetch(`${BASE}/api/resources/${firstId}/comments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-comment-token': tokenRes.token, origin: BASE },
    body: JSON.stringify({ body: '线上只读核对：游客不应写入' }),
  });
  const postJson = await postRes.json().catch(() => ({}));
  const after = await fetch(`${BASE}/api/resources/${firstId}/comments`).then((r) => r.json());
  log(`  POST /api/resources/${firstId}/comments -> ${postRes.status} code=${postJson.error && postJson.error.code}；留言总数 ${before.total} -> ${after.total}`);
  if (postRes.status !== 401) fail('游客留言应 401');
  if (postJson.error && postJson.error.code !== 'AUTH_REQUIRED') fail('游客留言错误码应为 AUTH_REQUIRED');
  if (before.total !== after.total) fail('游客提交不应改变留言总数');

  log('\n[6] 后台访客管理与名片接口未授权');
  for (const p of ['/api/admin/visitors', '/api/admin/visitors?status=banned']) {
    const res = await fetch(`${BASE}${p}`);
    log(`  ${p} -> ${res.status}`);
    if (res.status !== 401) fail(`${p} 应 401`);
  }
  const card = await fetch(`${BASE}/api/visitors/00000000000000000000000000000000/card`);
  log(`  /api/visitors/<不存在>/card -> ${card.status}`);
  if (card.status !== 404) fail('未知公开 ID 应 404');

  log('\n[7] 未绑定的头像文件不可枚举');
  const ghost = await fetch(`${BASE}/media/visitors/${'0'.repeat(32)}.webp`);
  log(`  /media/visitors/${'0'.repeat(32)}.webp -> ${ghost.status}`);
  if (ghost.status !== 404) fail('未绑定头像应 404');

  log('\n[8] 历史匿名留言保持「历史访客」，不被认领');
  const list = after;
  const items = list.items || [];
  const claimed = items.filter((item) => item.visitor && item.visitor.publicId);
  log(`  公开留言 ${items.length} 条，带身份 ${claimed.length} 条，历史 ${items.filter((i) => i.historical).length} 条`);
  if (items.length && claimed.length) fail('线上不应出现已认领的旧匿名留言');
  if (items.length && items.length !== items.filter((i) => i.historical).length) fail('旧留言应全部标记为历史访客');

  log('\n== 全部线上核对通过 ==');
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
})().catch((err) => {
  lines.push(`\nFAIL ${err.message}`);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
  console.error(`FAIL ${err.message}`);
  process.exit(1);
});