'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shiyong-stage2b-'));
process.env.DATA_DIR = path.join(tmpDir, 'data');
process.env.UPLOADS_DIR = path.join(tmpDir, 'uploads');
process.env.HOST = '127.0.0.1';
process.env.PORT = '0';
process.env.VISITOR_CREATE_RATE_MAX = '100';

const { initDb, closeDb, q } = require('../server/db');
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

async function createVisitorSession(base, nickname) {
  const r = await req(base, 'POST', '/api/visitor/identities', {
    body: { nickname, avatarKind: 'builtin', avatarKey: 'orbit' },
  });
  assert.equal(r.status, 201, `create visitor ${nickname} failed: ${JSON.stringify(r.json)}`);
  const row = q.get('SELECT id FROM visitors WHERE public_id = ?', r.json.visitor.publicId);
  return {
    id: Number(row.id),
    publicId: r.json.visitor.publicId,
    cookie: r.cookie,
    csrf: r.json.csrf,
  };
}

async function main() {
  initDb();
  const cats = q.all('SELECT id, slug, name FROM categories ORDER BY id');
  const devCat = cats.find((c) => /dev|开发/.test(c.slug + c.name)) || cats[0];
  const designCat = cats.find((c) => /design|设计/.test(c.slug + c.name)) || cats[1] || cats[0];

  // Seed diverse resources for R2.3 & R2.4
  const macDevFree = createResource({
    type: 'software',
    name: 'MacCode Free',
    summary: 'macOS 免费开源代码编辑与开发调试工具',
    description: '适用于 macOS 的免费编程开发工具。',
    officialUrl: 'https://maccode.example.com/',
    categoryId: devCat.id,
    platform: 'macos',
    platformLinks: [{ platform: 'macos', url: 'https://maccode.example.com/mac' }],
    tags: ['开发', '代码', '终端'],
    pricingType: 'free',
    pricingNote: '完全免费',
    verifiedAt: '2026-12-27',
    verificationState: 'verified',
    sources: [{ url: 'https://maccode.example.com/', label: '官网' }],
    status: 'published',
  });

  const macDevPaid = createResource({
    type: 'software',
    name: 'MacCode Pro',
    summary: 'macOS 付费商业代码开发套件',
    description: '付费专业 IDE。',
    officialUrl: 'https://maccode-pro.example.com/',
    categoryId: devCat.id,
    platform: 'macos',
    platformLinks: [{ platform: 'macos', url: 'https://maccode-pro.example.com/mac' }],
    tags: ['开发', '代码'],
    pricingType: 'paid',
    pricingNote: '付费订阅',
    verifiedAt: '2026-12-27',
    verificationState: 'verified',
    sources: [{ url: 'https://maccode-pro.example.com/', label: '官网' }],
    status: 'published',
  });

  const winDesignFree = createResource({
    type: 'software',
    name: 'WinSketch Studio',
    summary: 'Windows 免费画图设计与矢量绘图工具',
    description: 'Windows 设计软件。',
    officialUrl: 'https://winsketch.example.com/',
    categoryId: designCat.id,
    platform: 'windows',
    platformLinks: [{ platform: 'windows', url: 'https://winsketch.example.com/win' }],
    tags: ['设计', '矢量绘图', '画板'],
    pricingType: 'free',
    pricingNote: '完全免费',
    verifiedAt: '2026-12-27',
    verificationState: 'verified',
    sources: [{ url: 'https://winsketch.example.com/', label: '官网' }],
    status: 'published',
  });

  const winDesignPeer = createResource({
    type: 'software',
    name: 'WinDraw Peer',
    summary: 'Windows 免费矢量绘图与流程图白板',
    description: '同类矢量绘图工具。',
    officialUrl: 'https://windraw.example.com/',
    categoryId: designCat.id,
    platform: 'windows',
    platformLinks: [{ platform: 'windows', url: 'https://windraw.example.com/win' }],
    tags: ['设计', '矢量绘图'],
    pricingType: 'free',
    pricingNote: '完全免费',
    verifiedAt: '2026-12-27',
    verificationState: 'verified',
    sources: [{ url: 'https://windraw.example.com/', label: '官网' }],
    status: 'published',
  });

  const webDevFree = createResource({
    type: 'website',
    name: 'WebJSON Lab',
    summary: '在线免费 JSON 格式化与 API 调试开发工具',
    description: '在线开发者工具。',
    url: 'https://webjson.example.com/',
    officialUrl: 'https://webjson.example.com/',
    categoryId: devCat.id,
    tags: ['开发', 'JSON', 'API'],
    pricingType: 'free',
    pricingNote: '完全免费',
    verifiedAt: '2026-12-27',
    verificationState: 'verified',
    sources: [{ url: 'https://webjson.example.com/', label: '官网' }],
    status: 'published',
  });

  const draftRes = createResource({
    type: 'website',
    name: 'Draft Hidden Tool',
    summary: '草稿测试工具',
    description: '未发布。',
    url: 'https://draft-hidden.example.com/',
    officialUrl: 'https://draft-hidden.example.com/',
    categoryId: devCat.id,
    tags: ['测试'],
    pricingType: 'free',
    pricingNote: '完全免费',
    status: 'draft',
  });

  const { server, base } = await startServer();
  try {
    const v1 = await createVisitorSession(base, '评分用户甲');
    const v2 = await createVisitorSession(base, '评分用户乙');
    const v3 = await createVisitorSession(base, '评分用户丙');
    const v4 = await createVisitorSession(base, '封禁评分丁');

    // ========== R2.3 Tests ==========
    // 1. Guest read returns count=0, sufficient=false, average=null
    const guestRead = await req(base, 'GET', `/api/resources/${macDevFree.id}/rating`);
    assert.equal(guestRead.status, 200);
    assert.equal(guestRead.json.count, 0);
    assert.equal(guestRead.json.sufficient, false);
    assert.equal(guestRead.json.average, null);
    assert.equal(guestRead.json.myScore, null);
    assert.match(guestRead.headers.get('cache-control') || '', /no-store/);

    // 2. Guest write -> 401
    const guestWrite = await req(base, 'PUT', `/api/resources/${macDevFree.id}/rating`, { body: { score: 5 } });
    assert.equal(guestWrite.status, 401);

    // 3. Missing CSRF -> 403; cross-origin -> 403
    const noCsrf = await req(base, 'PUT', `/api/resources/${macDevFree.id}/rating`, { cookie: v1.cookie, body: { score: 5 } });
    assert.equal(noCsrf.status, 403);
    const badOrigin = await req(base, 'PUT', `/api/resources/${macDevFree.id}/rating`, {
      cookie: v1.cookie,
      csrf: v1.csrf,
      origin: 'https://evil.example.com',
      body: { score: 5 },
    });
    assert.equal(badOrigin.status, 403);

    // 4. Invalid scores -> 400
    for (const badScore of [0, 6, 3.5, 'abc']) {
      const bad = await req(base, 'PUT', `/api/resources/${macDevFree.id}/rating`, {
        cookie: v1.cookie,
        csrf: v1.csrf,
        body: { score: badScore },
      });
      assert.equal(bad.status, 400, `score=${badScore} should be 400`);
    }

    // 5. Concurrent submission deduplication (same visitor, 5 parallel PUTs -> 1 DB row)
    const concurrent = await Promise.all([
      req(base, 'PUT', `/api/resources/${macDevFree.id}/rating`, { cookie: v1.cookie, csrf: v1.csrf, body: { score: 3 } }),
      req(base, 'PUT', `/api/resources/${macDevFree.id}/rating`, { cookie: v1.cookie, csrf: v1.csrf, body: { score: 4 } }),
      req(base, 'PUT', `/api/resources/${macDevFree.id}/rating`, { cookie: v1.cookie, csrf: v1.csrf, body: { score: 5 } }),
    ]);
    assert.ok(concurrent.every((r) => r.status === 200));
    const rowCount = q.get('SELECT COUNT(*) AS c FROM resource_ratings WHERE resource_id = ?', macDevFree.id).c;
    assert.equal(rowCount, 1, 'concurrent rating upserts must keep 1 row per visitor');

    // Normalize v1=5, add v2=4 -> count=2, still insufficient (no misleading average)
    await req(base, 'PUT', `/api/resources/${macDevFree.id}/rating`, { cookie: v1.cookie, csrf: v1.csrf, body: { score: 5 } });
    const r2 = await req(base, 'PUT', `/api/resources/${macDevFree.id}/rating`, { cookie: v2.cookie, csrf: v2.csrf, body: { score: 4 } });
    assert.equal(r2.status, 200);
    assert.equal(r2.json.count, 2);
    assert.equal(r2.json.sufficient, false);
    assert.equal(r2.json.average, null);
    assert.equal(r2.json.myScore, 4);

    // Add v3=5 -> count=3, sufficient=true, average=(5+4+5)/3 = 4.7
    const r3 = await req(base, 'PUT', `/api/resources/${macDevFree.id}/rating`, { cookie: v3.cookie, csrf: v3.csrf, body: { score: 5 } });
    assert.equal(r3.status, 200);
    assert.equal(r3.json.count, 3);
    assert.equal(r3.json.sufficient, true);
    assert.equal(r3.json.average, 4.7);
    assert.equal(r3.json.myScore, 5);

    // v4 rates 1, then gets banned -> banned user's rating must be excluded & write rejected
    await req(base, 'PUT', `/api/resources/${macDevFree.id}/rating`, { cookie: v4.cookie, csrf: v4.csrf, body: { score: 1 } });
    q.run("UPDATE visitors SET status = 'banned' WHERE id = ?", v4.id);
    const afterBan = await req(base, 'GET', `/api/resources/${macDevFree.id}/rating`);
    assert.equal(afterBan.json.count, 3);
    assert.equal(afterBan.json.average, 4.7);
    const bannedWrite = await req(base, 'PUT', `/api/resources/${macDevFree.id}/rating`, { cookie: v4.cookie, csrf: v4.csrf, body: { score: 2 } });
    assert.equal(bannedWrite.status, 403);

    // Update v2 from 4 -> 3 => (5+3+5)/3 = 4.3
    const updated = await req(base, 'PUT', `/api/resources/${macDevFree.id}/rating`, { cookie: v2.cookie, csrf: v2.csrf, body: { score: 3 } });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.average, 4.3);

    // Revoke v3 -> count drops to 2, sufficient=false, average=null
    const revoked = await req(base, 'DELETE', `/api/resources/${macDevFree.id}/rating`, { cookie: v3.cookie, csrf: v3.csrf });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.json.count, 2);
    assert.equal(revoked.json.sufficient, false);
    assert.equal(revoked.json.average, null);
    assert.equal(revoked.json.myScore, null);

    // Unpublished resource cannot be rated or read
    const draftRate = await req(base, 'PUT', `/api/resources/${draftRes.id}/rating`, { cookie: v1.cookie, csrf: v1.csrf, body: { score: 5 } });
    assert.equal(draftRate.status, 404);
    const draftRead = await req(base, 'GET', `/api/resources/${draftRes.id}/rating`);
    assert.equal(draftRead.status, 404);

    // ========== R2.4 Tests ==========
    // 1. Guest receives 401 on preferences & recommendations
    assert.equal((await req(base, 'GET', '/api/visitor/preferences')).status, 401);
    assert.equal((await req(base, 'GET', '/api/visitor/recommendations')).status, 401);

    // 2. Fresh logged-in User v1 (no prefs, no favorites) -> unconfigured generic homepage
    const initRec = await req(base, 'GET', '/api/visitor/recommendations', { cookie: v1.cookie });
    assert.equal(initRec.status, 200);
    assert.equal(initRec.json.active, false);
    assert.equal(initRec.json.state, 'unconfigured');
    assert.deepEqual(initRec.json.items, []);
    assert.match(initRec.headers.get('cache-control') || '', /no-store/);
    assert.match(initRec.headers.get('vary') || '', /Cookie/i);

    // 3. User v1 sets macOS + dev + freeOnly -> gets MacCode Free & WebJSON Lab, NOT MacCode Pro (paid) or WinSketch (Windows)
    const prefA = await req(base, 'PUT', '/api/visitor/preferences', {
      cookie: v1.cookie,
      csrf: v1.csrf,
      body: { platforms: ['macos'], goals: ['dev'], categories: [devCat.slug], freeOnly: true },
    });
    assert.equal(prefA.status, 200);
    assert.equal(prefA.json.preferences.configured, true);

    const recA = await req(base, 'GET', '/api/visitor/recommendations', { cookie: v1.cookie });
    assert.equal(recA.status, 200);
    assert.equal(recA.json.active, true);
    assert.equal(recA.json.ownerPublicId, v1.publicId);
    const idsA = recA.json.items.map((x) => x.id);
    assert.ok(idsA.includes(macDevFree.id), 'v1 should be recommended macOS free dev tool');
    assert.ok(idsA.includes(webDevFree.id), 'v1 should be recommended web free dev tool');
    assert.ok(!idsA.includes(macDevPaid.id), 'freeOnly must exclude paid tool');
    assert.ok(!idsA.includes(winDesignFree.id), 'macOS pref must exclude Windows-only software');
    assert.ok(recA.json.items.every((x) => typeof x.recommendReason === 'string' && x.recommendReason.length > 0));

    // 4. User v2 sets Windows + design + favorites WinSketch -> gets WinDraw Peer (not WinSketch, not MacCode), no cross-leak with v1
    await req(base, 'POST', `/api/resources/${winDesignFree.id}/favorite`, { cookie: v2.cookie, csrf: v2.csrf });
    await req(base, 'PUT', '/api/visitor/preferences', {
      cookie: v2.cookie,
      csrf: v2.csrf,
      body: { platforms: ['windows'], goals: ['design'], categories: [designCat.slug], freeOnly: false },
    });
    const recB = await req(base, 'GET', '/api/visitor/recommendations', { cookie: v2.cookie });
    assert.equal(recB.status, 200);
    assert.equal(recB.json.ownerPublicId, v2.publicId);
    const idsB = recB.json.items.map((x) => x.id);
    assert.ok(idsB.includes(winDesignPeer.id), 'v2 should be recommended peer Windows design tool');
    assert.ok(!idsB.includes(winDesignFree.id), 'already favorited resource must be excluded');
    assert.ok(!idsB.includes(macDevFree.id), 'Windows pref must exclude macOS-only software');

    // Re-check v1 is completely unaffected by v2
    const recAAgain = await req(base, 'GET', '/api/visitor/recommendations', { cookie: v1.cookie });
    assert.equal(recAAgain.json.ownerPublicId, v1.publicId);
    assert.deepEqual(recAAgain.json.items.map((x) => x.id), idsA);

    // 5. Disable recommendations for v1 -> active=false, state=disabled
    await req(base, 'PUT', '/api/visitor/preferences', { cookie: v1.cookie, csrf: v1.csrf, body: { enabled: false } });
    const recDisabled = await req(base, 'GET', '/api/visitor/recommendations', { cookie: v1.cookie });
    assert.equal(recDisabled.status, 200);
    assert.equal(recDisabled.json.active, false);
    assert.equal(recDisabled.json.state, 'disabled');
    assert.deepEqual(recDisabled.json.items, []);

    // 6. Reset preferences for v1 -> back to unconfigured & enabled=true
    const resetRes = await req(base, 'DELETE', '/api/visitor/preferences', { cookie: v1.cookie, csrf: v1.csrf });
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.json.preferences.configured, false);
    assert.equal(resetRes.json.preferences.enabled, true);
    const recReset = await req(base, 'GET', '/api/visitor/recommendations', { cookie: v1.cookie });
    assert.equal(recReset.json.state, 'unconfigured');

    console.log('Stage 2B tests passed (R2.3 ratings & R2.4 personalized recommendations).');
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
