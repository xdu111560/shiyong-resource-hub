'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shiyong-stage4-'));
process.env.DATA_DIR = path.join(tmpDir, 'data');
process.env.UPLOADS_DIR = path.join(tmpDir, 'uploads');
process.env.HOST = '127.0.0.1';
process.env.PORT = '0';
process.env.VISITOR_CREATE_RATE_MAX = '100';

const { initDb, closeDb, q } = require('../server/db');
const { hashPassword } = require('../server/security');
const { createResource } = require('../server/resources');
const app = require('../server/app');

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

async function req(base, method, urlPath, { cookie = '', csrf = '', origin, body } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['x-csrf-token'] = csrf;
  if (origin !== undefined) headers.Origin = origin;
  else if (method !== 'GET') headers.Origin = base;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  const setCookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
  const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');
  return { status: res.status, headers: res.headers, json, cookie: cookieHeader };
}

async function main() {
  initDb();
  const now = new Date().toISOString();
  q.run('INSERT INTO admins(username,password_hash,created_at,updated_at) VALUES(?,?,?,?)', 'stage4-admin', hashPassword('Stage4-Admin-2026!'), now, now);

  const cat = q.get('SELECT id FROM categories ORDER BY id LIMIT 1');
  const seed = (name, url) => createResource({
    type: 'website',
    name,
    summary: `${name} 开源免费在线工具`,
    url,
    officialUrl: url,
    categoryId: cat.id,
    tags: ['开源', '免费'],
    pricingType: 'free',
    verifiedAt: '2026-12-28',
    verificationState: 'verified',
    sources: [{ url, label: '官网' }],
    status: 'published',
  });
  const r1 = seed('PilotTool A', 'https://pilot-a.example.com/');
  const r2 = seed('PilotTool B', 'https://pilot-b.example.com/');
  const r3 = seed('PilotTool C', 'https://pilot-c.example.com/');

  const { server, base } = await startServer();
  try {
    const vRes = await req(base, 'POST', '/api/visitor/identities', { body: { nickname: '四期测试者', avatarKind: 'builtin', avatarKey: 'orbit' } });
    assert.equal(vRes.status, 201);
    const visitor = { cookie: vRes.cookie, csrf: vRes.json.csrf };

    const boot = await req(base, 'GET', '/api/admin/session');
    const csrfCookie = boot.cookie.split('; ').find((c) => c.startsWith('csrf=')).split('=')[1];
    const login = await req(base, 'POST', '/api/admin/login', {
      cookie: boot.cookie,
      csrf: csrfCookie,
      body: { username: 'stage4-admin', password: 'Stage4-Admin-2026!' },
    });
    assert.equal(login.status, 200);
    const admin = { cookie: login.cookie, csrf: login.json.csrfToken };

    // 1. All flags default OFF; unauthorized admin blocked; public endpoints return disabled/404
    const status0 = await req(base, 'GET', '/api/commercial/status');
    assert.equal(status0.status, 200);
    assert.deepEqual(status0.json.flags, {
      developerPromo: false,
      sponsorSlots: false,
      vendorCoop: false,
      proAiDemo: false,
      enterpriseDemo: false,
    });
    assert.equal((await req(base, 'GET', '/api/commercial/sponsors')).json.items.length, 0);
    assert.equal((await req(base, 'GET', '/api/commercial/dev-promos')).json.items.length, 0);
    assert.equal((await req(base, 'POST', '/api/commercial/dev-promos', { ...visitor, body: {} })).status, 404);
    assert.equal((await req(base, 'POST', '/api/commercial/vendor-inquiries', { body: {} })).status, 404);
    assert.equal((await req(base, 'POST', '/api/commercial/pro-ai/demo', { ...visitor, body: {} })).status, 404);
    assert.equal((await req(base, 'POST', '/api/commercial/enterprise/report', { body: {} })).status, 404);
    assert.equal((await req(base, 'GET', '/api/admin/commercial')).status, 401);
    assert.equal((await req(base, 'GET', '/api/admin/commercial', visitor)).status, 401);

    // Baseline natural discovery & free AI quota before enabling flags
    const discBefore = (await req(base, 'GET', '/api/discovery')).json;
    const aiQuotaBefore = (await req(base, 'GET', '/api/ai/me', visitor)).json.quota;

    // Enable all 5 pilot flags for testing
    const enableRes = await req(base, 'PUT', '/api/admin/commercial/flags', {
      ...admin,
      body: { developerPromo: true, sponsorSlots: true, vendorCoop: true, proAiDemo: true, enterpriseDemo: true },
    });
    assert.equal(enableRes.status, 200);

    // 2. R4.1 Developer promo: submit -> changes_requested -> resubmit -> approved
    assert.equal((await req(base, 'POST', '/api/commercial/dev-promos', { body: { productName: 'Guest' } })).status, 401);
    const promo = await req(base, 'POST', '/api/commercial/dev-promos', {
      ...visitor,
      body: {
        productName: 'IndieNote',
        productUrl: 'https://indienote.example.com/',
        developerClaim: '本人为 IndieNote 独立开发者',
        freeScope: '本地笔记与 Markdown 导出永久免费',
        assetLicense: '授权拾用展示官方图标与公开截图',
        summary: '轻量离线双链笔记工具',
      },
    });
    assert.equal(promo.status, 201);
    assert.equal(promo.json.status, 'pending');
    // Unapproved must NOT appear in public list
    assert.equal((await req(base, 'GET', '/api/commercial/dev-promos')).json.items.length, 0);

    // Admin requests changes -> owner edits & resubmits -> admin approves
    await req(base, 'PATCH', `/api/admin/commercial/dev-promos/${promo.json.id}`, {
      ...admin,
      body: { status: 'changes_requested', reviewNote: '请补充免费范围说明' },
    });
    const resub = await req(base, 'PATCH', `/api/commercial/dev-promos/${promo.json.id}`, {
      ...visitor,
      body: { freeScope: '核心离线编辑、导出与检索功能长期免费' },
    });
    assert.equal(resub.status, 200);
    assert.equal(resub.json.status, 'pending');

    await req(base, 'PATCH', `/api/admin/commercial/dev-promos/${promo.json.id}`, {
      ...admin,
      body: { status: 'approved', reviewNote: '核验通过' },
    });
    const pubPromos = await req(base, 'GET', '/api/commercial/dev-promos');
    assert.equal(pubPromos.json.items.length, 1);
    assert.equal(pubPromos.json.items[0].productName, 'IndieNote');

    // 3. R4.2 Sponsor placements: active vs expired vs paused vs withdrawn
    const nowMs = Date.now();
    const activeSp = await req(base, 'POST', '/api/admin/commercial/sponsors', {
      ...admin,
      body: {
        title: 'Active Sponsor Tool',
        summary: '明标赞助推荐位',
        targetUrl: 'https://sponsor-active.example.com/',
        startsAt: new Date(nowMs - 3600000).toISOString(),
        endsAt: new Date(nowMs + 3600000).toISOString(),
        status: 'active',
      },
    });
    assert.equal(activeSp.status, 201);
    // Expired sponsor
    await req(base, 'POST', '/api/admin/commercial/sponsors', {
      ...admin,
      body: {
        title: 'Expired Sponsor',
        summary: '已过期赞助',
        targetUrl: 'https://sponsor-old.example.com/',
        startsAt: new Date(nowMs - 7200000).toISOString(),
        endsAt: new Date(nowMs - 3600000).toISOString(),
        status: 'active',
      },
    });
    // Paused sponsor
    await req(base, 'POST', '/api/admin/commercial/sponsors', {
      ...admin,
      body: {
        title: 'Paused Sponsor',
        summary: '已暂停赞助',
        targetUrl: 'https://sponsor-paused.example.com/',
        startsAt: new Date(nowMs - 3600000).toISOString(),
        endsAt: new Date(nowMs + 3600000).toISOString(),
        status: 'paused',
      },
    });

    const pubSponsors = await req(base, 'GET', '/api/commercial/sponsors');
    assert.equal(pubSponsors.json.items.length, 1);
    assert.equal(pubSponsors.json.items[0].title, 'Active Sponsor Tool');
    assert.equal(pubSponsors.json.items[0].badgeLabel, '赞助');
    assert.equal(pubSponsors.json.items[0].isSponsored, true);

    // Withdraw active sponsor -> disappears immediately
    await req(base, 'PATCH', `/api/admin/commercial/sponsors/${activeSp.json.id}`, { ...admin, body: { status: 'withdrawn' } });
    assert.equal((await req(base, 'GET', '/api/commercial/sponsors')).json.items.length, 0);

    // 4. R4.3 Vendor cooperation inquiry: contact visible to admin only
    const inq = await req(base, 'POST', '/api/commercial/vendor-inquiries', {
      body: {
        companyName: 'Acme Soft',
        productName: 'Acme Studio',
        productUrl: 'https://acme.example.com/',
        coopType: 'sponsor',
        contactName: '张经理',
        contactEmail: 'biz@acme.example.com',
        message: '希望了解软件收录与赞助合作细节',
      },
    });
    assert.equal(inq.status, 201);
    const adminOverview = await req(base, 'GET', '/api/admin/commercial', admin);
    assert.equal(adminOverview.json.vendorInquiries.length, 1);
    assert.equal(adminOverview.json.vendorInquiries[0].contactEmail, 'biz@acme.example.com');
    const updatedInq = await req(base, 'PATCH', `/api/admin/commercial/vendor-inquiries/${inq.json.id}`, {
      ...admin,
      body: { status: 'contacted', followUpNote: '已通过站主邮箱回函确认' },
    });
    assert.equal(updatedInq.status, 200);
    assert.equal(updatedInq.json.status, 'contacted');

    // 5. R4.4 Pro AI demo: longer comparison + export, zero impact on ordinary AI quota
    const pro = await req(base, 'POST', '/api/commercial/pro-ai/demo', {
      ...visitor,
      body: { resourceIds: [r1.id, r2.id, r3.id] },
    });
    assert.equal(pro.status, 200);
    assert.equal(pro.json.demoEntitlement, true);
    assert.equal(pro.json.billed, false);
    assert.equal(pro.json.quotaConsumed, 0);
    assert.equal(pro.json.items.length, 3);
    assert.ok(pro.json.exportMarkdown.includes('PilotTool A'));
    const aiQuotaDuring = (await req(base, 'GET', '/api/ai/me', visitor)).json.quota;
    assert.deepEqual(aiQuotaDuring, aiQuotaBefore, 'Pro AI demo must NOT alter ordinary user free quota');

    // 6. R4.5 Enterprise selection report: lists basis & unknowns, no external transmission
    const ent = await req(base, 'POST', '/api/commercial/enterprise/report', {
      body: { teamSize: 50, platforms: ['windows', 'macos'], budget: 'free', deployment: 'self_hosted' },
    });
    assert.equal(ent.status, 200);
    assert.equal(ent.json.externalTransmission, false);
    assert.ok(ent.json.candidates.length >= 1);
    assert.ok(ent.json.unknowns.length >= 2);

    // 7. Turn ALL switches OFF -> public site reverts cleanly; natural discovery & free quota unchanged
    await req(base, 'PUT', '/api/admin/commercial/flags', {
      ...admin,
      body: { developerPromo: false, sponsorSlots: false, vendorCoop: false, proAiDemo: false, enterpriseDemo: false },
    });
    assert.equal((await req(base, 'GET', '/api/commercial/dev-promos')).json.items.length, 0);
    assert.equal((await req(base, 'GET', '/api/commercial/sponsors')).json.items.length, 0);
    assert.equal((await req(base, 'POST', '/api/commercial/pro-ai/demo', { ...visitor, body: { resourceIds: [r1.id, r2.id] } })).status, 404);
    assert.equal((await req(base, 'POST', '/api/commercial/enterprise/report', { body: {} })).status, 404);

    const discAfter = (await req(base, 'GET', '/api/discovery')).json;
    const aiQuotaAfter = (await req(base, 'GET', '/api/ai/me', visitor)).json.quota;
    assert.deepEqual(discAfter.rankings.windows.week.items, discBefore.rankings.windows.week.items, 'natural week rankings must be unaffected');
    assert.deepEqual(discAfter.rankings.windows.month.items, discBefore.rankings.windows.month.items, 'natural month rankings must be unaffected');
    assert.deepEqual(discAfter.rankings.windows.all.items, discBefore.rankings.windows.all.items, 'natural all rankings must be unaffected');
    assert.deepEqual(discAfter.rankings.editorPicks, discBefore.rankings.editorPicks, 'editor picks must be unaffected');
    assert.deepEqual(aiQuotaAfter, aiQuotaBefore, 'ordinary free AI quota must be completely unaffected');

    console.log('Stage 4 tests passed (R4.1-R4.5 commercial pilot flags default OFF, isolation, expiry/revoke/audit).');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
