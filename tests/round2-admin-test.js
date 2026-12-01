'use strict';

/**
 * 第二轮后台字段：隔离库 HTTP 级校验。
 * 只写 tests/.tmp-round2-admin，不触碰 data/shiyong.db。
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(__dirname, '.tmp-round2-admin');
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.DATA_DIR = TMP;
process.env.UPLOADS_DIR = path.join(TMP, 'uploads');

const { initDb, q, closeDb } = require('../server/db');
const { hashPassword } = require('../server/security');
const app = require('../server/app');

let checks = 0;
let failures = 0;
async function check(name, fn) {
  checks += 1;
  try { await fn(); console.log(`PASS  ${name}`); } catch (error) {
    failures += 1;
    console.log(`FAIL  ${name}\n      → ${error && error.message ? error.message : error}`);
  }
}
function assert(condition, message) { if (!condition) throw new Error(message || '断言失败'); }

initDb();
const now = new Date().toISOString();
q.run('INSERT INTO admins (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)',
  'tester', hashPassword('Round2-Admin-2026'), now, now);

const server = app.listen(0, '127.0.0.1');
let port = null;
const listening = new Promise((resolve) => {
  if (server.listening) { port = server.address().port; resolve(); return; }
  server.once('listening', () => { port = server.address().port; resolve(); });
});
const base = () => `http://127.0.0.1:${port}`;
let cookie = '';
let csrf = '';

async function api(method, url, body) {
  const headers = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  if (csrf) headers['x-csrf-token'] = csrf;
  const res = await fetch(base() + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  return { status: res.status, json, text, setCookies };
}

function detailField(res) {
  return res.json && res.json.error && res.json.error.details ? res.json.error.details.field : undefined;
}

(async () => {
  await listening;
  await check('匿名访问后台资源接口返回 401', async () => {
    const res = await api('GET', '/api/admin/resources');
    assert(res.status === 401, `实际 ${res.status}`);
  });

  const session = await api('GET', '/api/admin/session');
  const csrfCookie = session.setCookies.find((item) => /csrf=/.test(item));
  assert(csrfCookie, '应下发 CSRF cookie');
  csrf = /csrf=([^;]+)/.exec(csrfCookie)[1];
  cookie = csrfCookie.split(';')[0];
  const login = await api('POST', '/api/admin/login', { username: 'tester', password: 'Round2-Admin-2026' });
  assert(login.status === 200, `登录失败 ${login.status} ${login.text}`);
  const sessionCookie = login.setCookies.find((item) => /sid=/.test(item));
  assert(sessionCookie, '应下发会话 cookie');
  cookie = `${sessionCookie.split(';')[0]}; ${csrfCookie.split(';')[0]}`;
  csrf = login.json.csrfToken;

  await check('非法费用类别返回 400', async () => {
    const res = await api('POST', '/api/admin/resources', {
      type: 'website', name: 'Bad Pricing', url: 'https://example.com/bad-pricing', categorySlug: 'design',
      summary: '非法费用类别用例。', pricingType: 'freeish', status: 'draft',
    });
    assert(res.status === 400, `实际 ${res.status}`);
    assert(detailField(res) === 'pricingType', JSON.stringify(res.json));
  });

  await check('已核验但缺核验日期返回 400', async () => {
    const res = await api('POST', '/api/admin/resources', {
      type: 'website', name: 'Verified No Date', url: 'https://example.com/no-date', categorySlug: 'design',
      summary: '核验缺日期用例。', verificationState: 'verified', status: 'draft',
    });
    assert(res.status === 400, `实际 ${res.status}`);
    assert(detailField(res) === 'verifiedAt', JSON.stringify(res.json));
  });

  let createdId = null;
  await check('合法字段创建成功并回传', async () => {
    const res = await api('POST', '/api/admin/resources', {
      type: 'website', name: 'Admin Fixture', url: 'https://example.com/admin-fixture', categorySlug: 'design',
      summary: '后台字段创建用例。', audience: ['新手'], recommendation: '适合后台字段往返测试。',
      pricingType: 'freemium', pricingNote: '基础免费。', limitations: '需联网。',
      verifiedAt: '2026-11-30', verificationState: 'partial',
      sources: [{ url: 'https://example.com/admin-fixture', label: '官方' }], status: 'draft',
    });
    assert(res.status === 201, `实际 ${res.status} ${res.text}`);
    const item = res.json.resource;
    createdId = item.id;
    assert(item.audience[0] === '新手', 'audience');
    assert(item.pricing.type === 'freemium', 'pricing');
    assert(item.verificationState === 'partial', 'state');
    assert(item.sources.length === 1, 'sources');
  });

  await check('部分更新保留未提交字段', async () => {
    const res = await api('PATCH', `/api/admin/resources/${createdId}`, { audience: ['设计师', '新手'] });
    assert(res.status === 200, `实际 ${res.status} ${res.text}`);
    const item = res.json.resource;
    assert(item.audience.length === 2, 'audience 未更新');
    assert(item.pricing.type === 'freemium', '未提交字段被清空');
    assert(item.verifiedAt === '2026-11-30', '核验日期被清空');
  });

  await check('公开接口不返回维护侧研究记录', async () => {
    const res = await api('GET', '/api/resources?pageSize=50');
    assert(res.status === 200, `实际 ${res.status}`);
    assert(!JSON.stringify(res.json).includes('核对记录（已核实）'), '公开响应含内部核对记录');
  });

  console.log(`\n结果：${failures === 0 ? '全部通过' : '存在失败'}（${checks} 项，失败 ${failures}）`);
  server.close();
  closeDb();
  process.exitCode = failures === 0 ? 0 : 1;
})().catch((error) => {
  console.error(error);
  server.close();
  process.exitCode = 1;
});
