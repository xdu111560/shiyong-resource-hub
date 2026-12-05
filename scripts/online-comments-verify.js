'use strict';
// 只读核对线上留言功能（不写任何数据）。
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
const OUT = path.join(REPO, 'tmp', 'online-verify', 'comments.txt');
const lines = [];
const log = (msg) => { lines.push(msg); console.log(msg); };

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const stripCr = (buf) => Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');

const readRepo = (rel) => {
  const full = path.join(REPO, rel);
  return fs.existsSync(full) ? fs.readFileSync(full) : null;
};

const compare = async (urlPath, relPath) => {
  const res = await fetch(`${BASE}${urlPath}`);
  const online = Buffer.from(await res.arrayBuffer());
  const repo = readRepo(relPath);
  const onlineLf = sha(stripCr(online));
  const repoLf = repo ? sha(stripCr(repo)) : null;
  const row = {
    path: urlPath,
    status: res.status,
    onlineBytes: online.length,
    repoBytes: repo ? repo.length : null,
    onlineLf: onlineLf.slice(0, 16),
    repoLf: repoLf ? repoLf.slice(0, 16) : null,
    match: Boolean(repo) && onlineLf === repoLf,
  };
  log(`  ${urlPath} -> ${row.status} ${row.onlineBytes}B lf=${row.onlineLf}${row.repoLf ? ` repo=${row.repoLf} match=${row.match}` : ''}`);
  return { res, online, row };
};

(async () => {
  log(`== 线上留言功能核对 @ ${BASE} ${new Date().toISOString()} ==`);

  log('\n[1] 页面与静态资源');
  const pages = await Promise.all(['/', '/websites', '/software', '/admin'].map((p) => fetch(`${BASE}${p}`).then((r) => [p, r.status])));
  for (const [p, status] of pages) log(`  ${p} -> ${status}`);

  log('\n[2] 前台脚本与页面是否包含留言入口');
  const siteJs = await compare('/assets/site.js', 'public/assets/site.js');
  const commentsJs = await compare('/assets/comments.js', 'public/assets/comments.js');
  const firstRes = await fetch(`${BASE}/api/resources?pageSize=1`).then((r) => r.json());
  const firstId = firstRes.items && firstRes.items[0] ? firstRes.items[0].id : null;
  if (!firstId) throw new Error('线上没有可用的已发布资源');
  log(`  用资源 id=${firstId} 校验详情页`);
  const resourceHtml = await compare(`/resources/${firstId}`, 'public/resource.html');
  const body = resourceHtml.online.toString('utf8');
  const hasCommentsSection = body.includes('id="comments"');
  const hasForm = body.includes('id="comment-form"');
  const hasEmpty = body.includes('还没有留言，欢迎分享你的使用体验');
  const hasCommentJs = body.includes('/assets/comments.js');
  log(`  详情页留言区: id=comments=${hasCommentsSection} form=${hasForm} empty=${hasEmpty} script=${hasCommentJs}`);
  if (!hasCommentsSection || !hasForm || !hasCommentJs) throw new Error('详情页缺少留言区');
  if (!commentsJs.res.ok) throw new Error('线上缺少 /assets/comments.js');

  log('\n[3] 公开留言接口');
  const listRes = await fetch(`${BASE}/api/resources/${firstId}/comments`);
  const listJson = await listRes.json();
  log(`  GET /api/resources/${firstId}/comments -> ${listRes.status} total=${listJson.total} items=${(listJson.items || []).length}`);
  const tokenRes = await fetch(`${BASE}/api/resources/${firstId}/comments/token`);
  const tokenJson = await tokenRes.json();
  const tokenOk = typeof tokenJson.token === 'string' && tokenJson.token.split('.').length === 4;
  log(`  GET /api/resources/${firstId}/comments/token -> ${tokenRes.status} tokenFormat=${tokenOk ? 'ok' : 'bad'}`);
  if (!tokenOk) throw new Error('凭证格式异常');

  const crossOrigin = await fetch(`${BASE}/api/resources/${firstId}/comments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example.com' },
    body: JSON.stringify({ nickname: 'x', body: 'y', token: tokenJson.token }),
  });
  log(`  POST 跨站 Origin -> ${crossOrigin.status}（应为 403）`);
  if (crossOrigin.status !== 403) throw new Error('跨站请求未被拒绝');

  const badToken = await fetch(`${BASE}/api/resources/${firstId}/comments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ nickname: 'x', body: 'y', token: 'a.b.c.d' }),
  });
  const badJson = await badToken.json();
  log(`  POST 伪造凭证 -> ${badToken.status} code=${badJson.error && badJson.error.code}`);
  if (badToken.status !== 400) throw new Error('伪造凭证未被拒绝');

  log('\n[4] 管理端鉴权与 schema');
  for (const p of ['/api/admin/stats', '/api/admin/comments', '/api/admin/comments/counts']) {
    const r = await fetch(`${BASE}${p}`);
    log(`  ${p} -> ${r.status}（应为 401）`);
    if (r.status !== 401) throw new Error(`${p} 不是 401`);
  }

  log('\n[5] 首页卡片留言入口');
  const home = await fetch(`${BASE}/`).then((r) => r.text());
  log(`  首页含 res-comments 类=${home.includes('res-comments')}（客户端渲染，缺失属正常）`);

  fs.writeFileSync(OUT, `${lines.join('\n')}\n`, 'utf8');
  log('\nOK 全部检查通过');
  log(`报告：${path.relative(REPO, OUT)}`);
})().catch((err) => {
  log(`FAILED: ${err.message}`);
  fs.writeFileSync(OUT, `${lines.join('\n')}\n`, 'utf8');
  process.exitCode = 1;
});