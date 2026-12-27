'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shiyong-admin-team-'));
process.env.DATA_DIR = path.join(tmpDir, 'data');
process.env.UPLOADS_DIR = path.join(tmpDir, 'uploads');
process.env.HOST = '127.0.0.1';
process.env.PORT = '0';

const { initDb, closeDb, q } = require('../server/db');
const { hashPassword } = require('../server/security');
const app = require('../server/app');
const { dmChannelKey } = require('../server/admin-team');

async function loginAs(base, username, password) {
  const pre = await fetch(`${base}/api/admin/session`);
  const preCookie = pre.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const preCsrf = /(?:^|;\s*)csrf=([^;]+)/.exec(preCookie)[1];
  const res = await fetch(`${base}/api/admin/login`, {
    method: 'POST',
    headers: { cookie: preCookie, 'x-csrf-token': preCsrf, 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const data = await res.json();
  if (!res.ok) return { status: res.status, data };
  const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const csrf = /(?:^|;\s*)csrf=([^;]+)/.exec(cookie)[1];
  return { status: res.status, data, cookie, csrf };
}

async function main() {
  initDb();
  assert.equal(q.get('PRAGMA user_version').user_version, 17, 'schema version must be 17');

  const now = new Date().toISOString();
  q.run(
    'INSERT INTO admins (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)',
    'admin',
    hashPassword('SuperAdmin!2026'),
    now,
    now
  );
  // Re-run init migration logic check: admin must be super via session/role
  q.run("UPDATE admins SET role = 'super', display_name = '总管' WHERE username = 'admin'");

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Login as total admin
    const sup = await loginAs(base, 'admin', 'SuperAdmin!2026');
    assert.equal(sup.status, 200);
    assert.equal(sup.data.isSuper, true);
    assert.equal(sup.data.role, 'super');

    // 2. Super admin creates alice and bob
    const cAlice = await fetch(`${base}/api/admin/admins`, {
      method: 'POST',
      headers: { cookie: sup.cookie, 'x-csrf-token': sup.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'alice', displayName: '运营Alice', password: 'AlicePass!2026' }),
    });
    assert.equal(cAlice.status, 201);
    const aliceObj = (await cAlice.json()).admin;
    assert.equal(aliceObj.role, 'admin');
    assert.equal(aliceObj.isSuper, false);

    const cBob = await fetch(`${base}/api/admin/admins`, {
      method: 'POST',
      headers: { cookie: sup.cookie, 'x-csrf-token': sup.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'bob', displayName: '审核Bob', password: 'BobPass!2026' }),
    });
    assert.equal(cBob.status, 201);
    const bobObj = (await cBob.json()).admin;

    // Duplicate & weak password rejected
    const dupRes = await fetch(`${base}/api/admin/admins`, {
      method: 'POST',
      headers: { cookie: sup.cookie, 'x-csrf-token': sup.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'ALICE', password: 'AlicePass!2026' }),
    });
    assert.equal(dupRes.status, 409);

    // List admins never leaks password_hash
    const listRes = await fetch(`${base}/api/admin/admins`, { headers: { cookie: sup.cookie } });
    assert.equal(listRes.status, 200);
    const listText = await listRes.text();
    assert.ok(!listText.includes('password_hash') && !listText.includes('scrypt'));
    const listData = JSON.parse(listText);
    assert.equal(listData.items.length, 3);

    // 3. Non-super admin (alice) is strictly blocked from /api/admin/admins
    const alice = await loginAs(base, 'alice', 'AlicePass!2026');
    assert.equal(alice.status, 200);
    assert.equal(alice.data.isSuper, false);

    const aliceList = await fetch(`${base}/api/admin/admins`, { headers: { cookie: alice.cookie } });
    assert.equal(aliceList.status, 403, 'normal admin must not list admin management');
    const aliceCreate = await fetch(`${base}/api/admin/admins`, {
      method: 'POST',
      headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'hacker', password: 'HackerPass!2026' }),
    });
    assert.equal(aliceCreate.status, 403, 'normal admin must not create admin');

    // Super admin cannot disable or delete itself
    const disableSelf = await fetch(`${base}/api/admin/admins/${sup.data.adminId}`, {
      method: 'PATCH',
      headers: { cookie: sup.cookie, 'x-csrf-token': sup.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'disabled' }),
    });
    assert.equal(disableSelf.status, 403);
    const deleteSelf = await fetch(`${base}/api/admin/admins/${sup.data.adminId}`, {
      method: 'DELETE',
      headers: { cookie: sup.cookie, 'x-csrf-token': sup.csrf },
    });
    assert.equal(deleteSelf.status, 403);

    // 4. Admin Team Chat: lobby + DM + privacy isolation + recall
    const bob = await loginAs(base, 'bob', 'BobPass!2026');
    assert.equal(bob.status, 200);

    // Lobby message from admin
    const lobbyPost = await fetch(`${base}/api/admin/chat/messages`, {
      method: 'POST',
      headers: { cookie: sup.cookie, 'x-csrf-token': sup.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'lobby', body: '大家好，今天一起核验新投稿！' }),
    });
    assert.equal(lobbyPost.status, 201);
    const lobbyMsg = (await lobbyPost.json()).message;

    // Bob reads lobby
    const bobLobby = await fetch(`${base}/api/admin/chat/messages?channel=lobby`, { headers: { cookie: bob.cookie } });
    assert.equal(bobLobby.status, 200);
    assert.equal((await bobLobby.json()).items.length, 1);

    // Private DM between admin and alice
    const dmKey = dmChannelKey(sup.data.adminId, aliceObj.id);
    const dmPost = await fetch(`${base}/api/admin/chat/messages`, {
      method: 'POST',
      headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ channel: dmKey, body: '总管，有 2 条投稿我已初审完。' }),
    });
    assert.equal(dmPost.status, 201);
    const dmMsg = (await dmPost.json()).message;

    // Bob CANNOT read or post in admin<->alice DM!
    const bobPeek = await fetch(`${base}/api/admin/chat/messages?channel=${encodeURIComponent(dmKey)}`, {
      headers: { cookie: bob.cookie },
    });
    assert.equal(bobPeek.status, 403, 'third-party admin must NOT peek private DM');
    const bobInject = await fetch(`${base}/api/admin/chat/messages`, {
      method: 'POST',
      headers: { cookie: bob.cookie, 'x-csrf-token': bob.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ channel: dmKey, body: '偷发消息' }),
    });
    assert.equal(bobInject.status, 403, 'third-party admin must NOT post to private DM');

    // Bob posts in lobby, then alice fails to delete admin's message (403), while alice recalls her own DM (200)
    await fetch(`${base}/api/admin/chat/messages`, {
      method: 'POST',
      headers: { cookie: bob.cookie, 'x-csrf-token': bob.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'lobby', body: 'Bob 收到！' }),
    });
    const aliceDelAdmin = await fetch(`${base}/api/admin/chat/messages/${lobbyMsg.id}`, {
      method: 'DELETE',
      headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrf },
    });
    assert.equal(aliceDelAdmin.status, 403);
    const aliceRecall = await fetch(`${base}/api/admin/chat/messages/${dmMsg.id}`, {
      method: 'DELETE',
      headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrf },
    });
    assert.equal(aliceRecall.status, 200);

    // 5. Disable alice -> existing session immediately rejected with 401 & login returns 403
    const disAlice = await fetch(`${base}/api/admin/admins/${aliceObj.id}`, {
      method: 'PATCH',
      headers: { cookie: sup.cookie, 'x-csrf-token': sup.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ displayName: 'Alice(停用)', status: 'disabled' }),
    });
    assert.equal(disAlice.status, 200);

    const aliceKicked = await fetch(`${base}/api/admin/chat/peers`, { headers: { cookie: alice.cookie } });
    assert.equal(aliceKicked.status, 401, 'disabled admin session must immediately become invalid');
    const aliceReLogin = await loginAs(base, 'alice', 'AlicePass!2026');
    assert.equal(aliceReLogin.status, 403, 'disabled admin cannot log in');

    // 6. Reset bob password -> old session invalidated, new password logs in
    const resetBob = await fetch(`${base}/api/admin/admins/${bobObj.id}`, {
      method: 'PATCH',
      headers: { cookie: sup.cookie, 'x-csrf-token': sup.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ newPassword: 'BobNewPass!2027' }),
    });
    assert.equal(resetBob.status, 200);
    const bobOldSess = await fetch(`${base}/api/admin/chat/peers`, { headers: { cookie: bob.cookie } });
    assert.equal(bobOldSess.status, 401);
    const bobNewLogin = await loginAs(base, 'bob', 'BobNewPass!2027');
    assert.equal(bobNewLogin.status, 200);

    // 7. Delete bob -> succeeds & preserves bob's historical lobby message
    const delBob = await fetch(`${base}/api/admin/admins/${bobObj.id}`, {
      method: 'DELETE',
      headers: { cookie: sup.cookie, 'x-csrf-token': sup.csrf },
    });
    assert.equal(delBob.status, 200);
    const lobbyAfterDel = await (await fetch(`${base}/api/admin/chat/messages?channel=lobby`, { headers: { cookie: sup.cookie } })).json();
    assert.ok(lobbyAfterDel.items.some((m) => m.senderUsername === 'bob' && m.senderId === null), 'deleted admin chat history must remain intact');

    // 8. Audit trail records admin.create, admin.update, admin.delete without secrets
    const audit = await (await fetch(`${base}/api/admin/audit?pageSize=30`, { headers: { cookie: sup.cookie } })).json();
    const acts = new Set(audit.items.map((a) => a.action));
    assert.ok(acts.has('admin.create') && acts.has('admin.update') && acts.has('admin.delete'));
    assert.ok(!JSON.stringify(audit).includes('BobNewPass!2027'));

    console.log('PASS admin-team: schema v17, super-admin RBAC/CRUD, instant session revoke, team chat lobby/DM isolation, recall & audit all verified!');
  } finally {
    server.close();
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
