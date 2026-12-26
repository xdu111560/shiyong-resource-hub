'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dir = fs.mkdtempSync(path.join(__dirname, '../.tmp-vauth-'));
process.env.DATA_DIR = dir;
process.env.UPLOADS_DIR = path.join(dir, 'uploads');
process.env.GITHUB_CLIENT_ID = 'test-gh-client-id';
process.env.GITHUB_CLIENT_SECRET = 'test-gh-client-secret';

const db = require('../server/db');
const app = require('../server/app');
const mailer = require('../server/mailer');
const visitorAuth = require('../server/visitor-auth');

const sentEmails = [];
mailer.setTransportForTest(async (msg) => {
  sentEmails.push(msg);
});

const origFetch = global.fetch;
let ghProfile = { id: 10086, login: 'octodev', name: 'Octo Dev', bio: 'Open source builder' };
global.fetch = async (url, opts) => {
  const s = String(url);
  if (s === 'https://github.com/login/oauth/access_token') {
    const body = JSON.parse(opts.body || '{}');
    assert.equal(body.client_id, 'test-gh-client-id');
    assert.equal(body.client_secret, 'test-gh-client-secret');
    assert(body.code_verifier && body.code_verifier.length >= 32, 'must send PKCE code_verifier');
    return new Response(JSON.stringify({ access_token: 'mock-oauth-access-token' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (s === 'https://api.github.com/user') {
    assert.equal(opts.headers.Authorization, 'Bearer mock-oauth-access-token');
    return new Response(JSON.stringify(ghProfile), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  return origFetch(url, opts);
};

db.initDb();

const server = app.listen(0, '127.0.0.1', async () => {
  try {
    const base = 'http://127.0.0.1:' + server.address().port;
    const call = (route, method = 'GET', body = null, headers = {}, extra = {}) =>
      origFetch(base + route, {
        method,
        redirect: 'manual',
        headers: {
          origin: base,
          ...(body !== null ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body: body !== null ? JSON.stringify(body) : undefined,
        ...extra,
      });

    // 1. Methods endpoint
    const methodsRes = await call('/api/visitor/auth/methods');
    assert.equal(methodsRes.status, 200);
    assert(String(methodsRes.headers.get('cache-control')).includes('no-store'));
    const methods = await methodsRes.json();
    assert.equal(methods.github, true);
    assert.equal(methods.email, true);
    assert.deepEqual(methods.bound, []);

    // 2. Email OTP login flow: send, cooldown, wrong attempts, verify, replay rejection, repeat login
    const send1 = await call('/api/visitor/auth/email/send', 'POST', { email: 'Alice.Test@Example.com', purpose: 'login' });
    assert.equal(send1.status, 200);
    const send1Json = await send1.json();
    assert.equal(send1Json.maskedEmail, 'al***@example.com');
    assert.equal(sentEmails.length, 1);
    const code1 = sentEmails[0].code;
    assert(/^\d{6}$/.test(code1));

    // Cooldown within 60s
    const sendTooFast = await call('/api/visitor/auth/email/send', 'POST', { email: 'alice.test@example.com', purpose: 'login' });
    assert.equal(sendTooFast.status, 429);

    // Wrong code increments attempts
    const badVerify = await call('/api/visitor/auth/email/verify', 'POST', {
      email: 'alice.test@example.com',
      code: code1 === '000000' ? '111111' : '000000',
      purpose: 'login',
    });
    assert.equal(badVerify.status, 400);

    // Correct code creates visitor & logs in
    const okVerify = await call('/api/visitor/auth/email/verify', 'POST', {
      email: 'alice.test@example.com',
      code: code1,
      purpose: 'login',
      nickname: '邮箱爱丽丝',
    });
    assert.equal(okVerify.status, 200);
    const aliceCookie = okVerify.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const aliceData = await okVerify.json();
    assert.equal(aliceData.isNew, true);
    assert.equal(aliceData.visitor.nickname, '邮箱爱丽丝');
    assert.equal(aliceData.bound.length, 1);
    assert.equal(aliceData.bound[0].label, 'al***@example.com');
    // Raw email must NOT be stored in visitor_auth_accounts
    const storedEmailRow = db.q.get("SELECT provider_uid, display_label FROM visitor_auth_accounts WHERE provider='email'");
    assert(!storedEmailRow.provider_uid.includes('alice.test'), 'provider_uid must be hashed, never raw email');

    // Replay same code must fail
    const replay = await call('/api/visitor/auth/email/verify', 'POST', {
      email: 'alice.test@example.com',
      code: code1,
      purpose: 'login',
    });
    assert.equal(replay.status, 400);

    // Repeat login with same email returns the SAME visitor (not a duplicate)
    db.q.run('UPDATE visitor_email_codes SET created_at = created_at - 120000');
    const send2 = await call('/api/visitor/auth/email/send', 'POST', { email: 'alice.test@example.com', purpose: 'login' });
    assert.equal(send2.status, 200);
    const code2 = sentEmails[1].code;
    const relogin = await call('/api/visitor/auth/email/verify', 'POST', {
      email: 'alice.test@example.com',
      code: code2,
      purpose: 'login',
    });
    assert.equal(relogin.status, 200);
    const reloginJson = await relogin.json();
    assert.equal(reloginJson.isNew, false);
    assert.equal(reloginJson.visitor.publicId, aliceData.visitor.publicId);

    // 3. GitHub OAuth PKCE start + open-redirect protection + callback login + repeat login
    const ghStart = await call('/api/visitor/auth/github/start?mode=login&returnTo=//evil.com/phish');
    assert.equal(ghStart.status, 302);
    const ghLoc = new URL(ghStart.headers.get('location'));
    assert.equal(ghLoc.hostname, 'github.com');
    assert.equal(ghLoc.searchParams.get('code_challenge_method'), 'S256');
    assert(ghLoc.searchParams.get('code_challenge'));
    const ghState = ghLoc.searchParams.get('state');
    const ghCookie = ghStart.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    // Tampered state rejected
    const badCb = await call(`/api/visitor/auth/github/callback?code=abc&state=wrongstate`, 'GET', null, { cookie: ghCookie });
    assert.equal(badCb.status, 302);
    assert(badCb.headers.get('location').includes('auth_error=oauth_state'));

    // Valid callback creates GitHub visitor and neutralizes //evil.com to /
    const okCb = await call(`/api/visitor/auth/github/callback?code=validcode&state=${ghState}`, 'GET', null, { cookie: ghCookie });
    assert.equal(okCb.status, 302);
    const cbLoc = okCb.headers.get('location');
    assert(cbLoc.startsWith('/?auth_ok=github_new'), 'open redirect must be neutralized, got: ' + cbLoc);
    const ghSessionCookie = okCb.headers.getSetCookie().find((c) => c.startsWith('visitor_sid=')).split(';')[0];
    const ghSess = await (await call('/api/visitor/session', 'GET', null, { cookie: ghSessionCookie })).json();
    assert.equal(ghSess.visitor.nickname, 'Octo Dev');

    // Bind Alice's already-bound email to GitHub user must fail with 409 EMAIL_TAKEN
    const bindConflict = await call(
      '/api/visitor/auth/email/send',
      'POST',
      { email: 'alice.test@example.com', purpose: 'bind' },
      { cookie: ghSessionCookie, 'x-csrf-token': ghSess.csrf }
    );
    assert.equal(bindConflict.status, 409);

    // Bind a fresh email to GitHub user succeeds
    const bindSend = await call(
      '/api/visitor/auth/email/send',
      'POST',
      { email: 'octo@example.com', purpose: 'bind' },
      { cookie: ghSessionCookie, 'x-csrf-token': ghSess.csrf }
    );
    assert.equal(bindSend.status, 200);
    const bindCode = sentEmails[2].code;
    const bindVerify = await call(
      '/api/visitor/auth/email/verify',
      'POST',
      { email: 'octo@example.com', code: bindCode, purpose: 'bind' },
      { cookie: ghSessionCookie, 'x-csrf-token': ghSess.csrf }
    );
    assert.equal(bindVerify.status, 200);
    const bindJson = await bindVerify.json();
    assert.equal(bindJson.bound.length, 2);

    // Bind Octo's GitHub to Alice must fail with github_taken
    const aliceSess = await (await call('/api/visitor/session', 'GET', null, { cookie: aliceCookie })).json();
    const bindGhStart = await call('/api/visitor/auth/github/start?mode=bind&returnTo=/saved', 'GET', null, { cookie: aliceCookie });
    const bindGhState = new URL(bindGhStart.headers.get('location')).searchParams.get('state');
    const bindGhCookie = bindGhStart.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const bindGhTaken = await call(
      `/api/visitor/auth/github/callback?code=c2&state=${bindGhState}`,
      'GET',
      null,
      { cookie: `${aliceCookie}; ${bindGhCookie}` }
    );
    assert.equal(bindGhTaken.status, 302);
    assert(bindGhTaken.headers.get('location').includes('auth_error=github_taken'));

    // Unbind requires CSRF and removes binding cleanly
    assert.equal((await call('/api/visitor/auth/email', 'DELETE', {}, { cookie: ghSessionCookie })).status, 403);
    const unbindOk = await call('/api/visitor/auth/email', 'DELETE', {}, { cookie: ghSessionCookie, 'x-csrf-token': ghSess.csrf });
    assert.equal(unbindOk.status, 200);
    assert.equal((await unbindOk.json()).bound.length, 1);

    // Cleanup expired codes
    db.q.run("INSERT INTO visitor_email_codes(email_hash,code_hash,purpose,attempts,expires_at,created_at) VALUES('h','c','login',0,1,1)");
    visitorAuth.cleanupExpiredEmailCodes();
    assert.equal(db.q.get("SELECT COUNT(*) n FROM visitor_email_codes WHERE email_hash='h'").n, 0);

    // 4. Schema 15 -> 16 additive migration
    const migPath = path.join(dir, 'v15.db');
    db.closeDb();
    fs.copyFileSync(path.join(dir, 'shiyong.db'), migPath);
    const v15 = new DatabaseSync(migPath);
    v15.exec(`
      DROP TABLE IF EXISTS visitor_auth_accounts;
      DROP TABLE IF EXISTS visitor_email_codes;
      PRAGMA user_version = 15;
    `);
    const vCount = v15.prepare('SELECT COUNT(*) n FROM visitors').get().n;
    v15.close();
    db.initDb({ dbPath: migPath });
    assert.equal(db.q.get('PRAGMA user_version').user_version, 16);
    assert.equal(db.q.get('PRAGMA integrity_check').integrity_check, 'ok');
    assert.deepEqual(db.q.all('PRAGMA foreign_key_check'), []);
    assert.equal(db.q.get('SELECT COUNT(*) n FROM visitors').n, vCount);

    console.log('PASS visitor-auth: GitHub PKCE, email OTP, cooldown, replay, bind/conflict/unbind, CSRF, v15->v16 migration');
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    global.fetch = origFetch;
    mailer.setTransportForTest(null);
    server.close();
    db.closeDb();
    fs.rmSync(dir, { force: true, recursive: true });
  }
});
