'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shiyong-stage2c-'));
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
  try { json = JSON.parse(text); } catch { /* HTML or plain */ }
  const setCookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
  const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');
  return { status: res.status, headers: res.headers, text, json, cookie: cookieHeader };
}

async function createVisitor(base, nickname) {
  const r = await req(base, 'POST', '/api/visitor/identities', {
    body: { nickname, avatarKind: 'builtin', avatarKey: 'orbit' },
  });
  assert.equal(r.status, 201);
  return {
    publicId: r.json.visitor.publicId,
    recovery: r.json.recovery,
    cookie: r.cookie,
    csrf: r.json.csrf,
  };
}

async function main() {
  initDb();
  const cat = q.get('SELECT id FROM categories ORDER BY id LIMIT 1');

  const r1 = createResource({
    type: 'website',
    name: 'Alpha Tool',
    summary: '第一个公开测试工具',
    url: 'https://alpha.example.com/',
    officialUrl: 'https://alpha.example.com/',
    categoryId: cat.id,
    pricingType: 'free',
    status: 'published',
  });
  const r2 = createResource({
    type: 'website',
    name: 'Beta Tool',
    summary: '第二个公开测试工具',
    url: 'https://beta.example.com/',
    officialUrl: 'https://beta.example.com/',
    categoryId: cat.id,
    pricingType: 'free',
    status: 'published',
  });
  const rPrivateFav = createResource({
    type: 'website',
    name: 'Secret Private Fav',
    summary: '仅存于私密收藏的工具',
    url: 'https://secret-fav.example.com/',
    officialUrl: 'https://secret-fav.example.com/',
    categoryId: cat.id,
    pricingType: 'free',
    status: 'published',
  });

  const { server, base } = await startServer();
  try {
    const author = await createVisitor(base, '合集作者甲');
    const other = await createVisitor(base, '其他访客乙');

    // Author adds 2 private favorites first — must remain strictly private & intact throughout
    await req(base, 'POST', `/api/resources/${r1.id}/favorite`, { cookie: author.cookie, csrf: author.csrf });
    await req(base, 'POST', `/api/resources/${rPrivateFav.id}/favorite`, { cookie: author.cookie, csrf: author.csrf });
    const favBefore = await req(base, 'GET', '/api/visitor/favorites', { cookie: author.cookie });
    assert.equal(favBefore.json.total, 2);

    // Guest gets 401 on owner collection endpoints
    assert.equal((await req(base, 'GET', '/api/visitor/collections')).status, 401);
    assert.equal((await req(base, 'POST', '/api/visitor/collections', { body: { title: 'Test' } })).status, 401);

    // Missing CSRF / bad origin -> 403
    assert.equal((await req(base, 'POST', '/api/visitor/collections', { cookie: author.cookie, body: { title: 'NoCsrf' } })).status, 403);
    assert.equal((await req(base, 'POST', '/api/visitor/collections', { cookie: author.cookie, csrf: author.csrf, origin: 'https://evil.example', body: { title: 'BadOrigin' } })).status, 403);

    // Create collection with malicious HTML title & private note (defaults to private)
    const xssTitle = '设计合集 <script>alert(1)</script>';
    const privNote = '绝密个人备注-DO-NOT-LEAK-999';
    const created = await req(base, 'POST', '/api/visitor/collections', {
      cookie: author.cookie,
      csrf: author.csrf,
      body: { title: xssTitle, description: '对外公开的简介', privateNote: privNote },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.isPublic, false);
    assert.equal(created.json.privateNote, privNote);
    const colId = created.json.id;
    const slug = created.json.slug;

    // Private collection is 404 on both public API and public HTML page
    assert.equal((await req(base, 'GET', `/api/collections/${slug}`)).status, 404);
    assert.equal((await req(base, 'GET', `/c/${slug}`)).status, 404);

    // Add r1 & r2, then reorder to [r2, r1]
    assert.equal((await req(base, 'POST', `/api/visitor/collections/${colId}/items`, { cookie: author.cookie, csrf: author.csrf, body: { resourceId: r1.id } })).status, 201);
    assert.equal((await req(base, 'POST', `/api/visitor/collections/${colId}/items`, { cookie: author.cookie, csrf: author.csrf, body: { resourceId: r2.id } })).status, 201);
    const reordered = await req(base, 'PUT', `/api/visitor/collections/${colId}/order`, {
      cookie: author.cookie,
      csrf: author.csrf,
      body: { resourceIds: [r2.id, r1.id] },
    });
    assert.equal(reordered.status, 200);
    assert.deepEqual(reordered.json.items.map((x) => x.id), [r2.id, r1.id]);

    // Cross-user unauthorized edit/preview/delete by `other` must fail with 404
    assert.equal((await req(base, 'GET', `/api/visitor/collections/${colId}/preview`, { cookie: other.cookie })).status, 404);
    assert.equal((await req(base, 'PATCH', `/api/visitor/collections/${colId}`, { cookie: other.cookie, csrf: other.csrf, body: { title: 'Hacked' } })).status, 404);
    assert.equal((await req(base, 'POST', `/api/visitor/collections/${colId}/items`, { cookie: other.cookie, csrf: other.csrf, body: { resourceId: rPrivateFav.id } })).status, 404);
    assert.equal((await req(base, 'DELETE', `/api/visitor/collections/${colId}`, { cookie: other.cookie, csrf: other.csrf })).status, 404);

    // Preview before publishing: returns whitelisted public view ONLY
    const preview = await req(base, 'GET', `/api/visitor/collections/${colId}/preview`, { cookie: author.cookie });
    assert.equal(preview.status, 200);
    const pvStr = JSON.stringify(preview.json.publicView);
    assert.ok(!pvStr.includes(privNote), 'preview must never expose privateNote');
    assert.ok(!pvStr.includes(author.recovery), 'preview must never expose recovery credential');
    assert.ok(!pvStr.includes(rPrivateFav.name), 'preview must never expose other private favorites');
    assert.deepEqual(preview.json.publicView.items.map((x) => x.id), [r2.id, r1.id]);

    // Explicitly publish
    const pub = await req(base, 'PATCH', `/api/visitor/collections/${colId}`, {
      cookie: author.cookie,
      csrf: author.csrf,
      body: { isPublic: true },
    });
    assert.equal(pub.status, 200);
    assert.equal(pub.json.isPublic, true);

    // Incognito (no cookie) reads public API & public HTML page
    const pubApi = await req(base, 'GET', `/api/collections/${slug}`);
    assert.equal(pubApi.status, 200);
    assert.match(pubApi.headers.get('cache-control') || '', /no-store/);
    assert.deepEqual(pubApi.json.items.map((x) => x.id), [r2.id, r1.id]);
    const pubApiStr = JSON.stringify(pubApi.json);
    assert.ok(!pubApiStr.includes(privNote), 'public API must never leak privateNote');
    assert.ok(!pubApiStr.includes(author.recovery), 'public API must never leak recovery');
    assert.ok(!pubApiStr.includes(author.publicId), 'public API must never leak internal/publicId');
    assert.ok(!pubApiStr.includes(rPrivateFav.name), 'public API must never leak other private favorites');

    const pubHtml = await req(base, 'GET', `/c/${slug}`);
    assert.equal(pubHtml.status, 200);
    assert.match(pubHtml.headers.get('cache-control') || '', /no-store/);
    assert.ok(!pubHtml.text.includes('<script>alert(1)</script>'), 'malicious title must be HTML-escaped in page meta');
    assert.ok(pubHtml.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'escaped title must appear in meta');

    // Unpublish r2 -> immediately disappears from public collection API
    q.run("UPDATE resources SET status = 'draft' WHERE id = ?", r2.id);
    const afterUnpub = await req(base, 'GET', `/api/collections/${slug}`);
    assert.equal(afterUnpub.status, 200);
    assert.deepEqual(afterUnpub.json.items.map((x) => x.id), [r1.id]);
    assert.equal(afterUnpub.json.itemCount, 1);

    // Revoke publication -> public API & HTML page immediately 404
    const revoked = await req(base, 'PATCH', `/api/visitor/collections/${colId}`, {
      cookie: author.cookie,
      csrf: author.csrf,
      body: { isPublic: false },
    });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.json.isPublic, false);
    const afterRevokeApi = await req(base, 'GET', `/api/collections/${slug}`);
    assert.equal(afterRevokeApi.status, 404);
    assert.match(afterRevokeApi.headers.get('cache-control') || '', /no-store/);
    assert.equal((await req(base, 'GET', `/c/${slug}`)).status, 404);

    // Re-publish, then delete -> 404 immediately, and original private favorites remain untouched
    await req(base, 'PATCH', `/api/visitor/collections/${colId}`, { cookie: author.cookie, csrf: author.csrf, body: { isPublic: true } });
    assert.equal((await req(base, 'GET', `/api/collections/${slug}`)).status, 200);
    assert.equal((await req(base, 'DELETE', `/api/visitor/collections/${colId}`, { cookie: author.cookie, csrf: author.csrf })).status, 200);
    assert.equal((await req(base, 'GET', `/api/collections/${slug}`)).status, 404);
    assert.equal((await req(base, 'GET', `/c/${slug}`)).status, 404);

    const favAfter = await req(base, 'GET', '/api/visitor/favorites', { cookie: author.cookie });
    assert.equal(favAfter.json.total, 2, 'original private favorites must never be altered by collection operations');

    console.log('Stage 2C tests passed (R2.5 collections CRUD/preview/privacy & R2.6 public share/revoke/XSS/unpublish).');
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
