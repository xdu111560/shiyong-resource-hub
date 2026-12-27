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
const { dmChannelKey, purgeExpiredChatMessages } = require('../server/admin-team');

// Minimal valid 1x1 PNG & minimal MP4 ftyp header for real magic-byte upload tests
const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
const SAMPLE_MP4 = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypisom', 'ascii'),
  Buffer.from([0x00, 0x00, 0x02, 0x00]),
  Buffer.from('isomiso2mp41', 'ascii'),
  Buffer.alloc(128, 0x42),
]);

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
  assert.equal(q.get('PRAGMA user_version').user_version, 18, 'schema version must be 18');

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

    // 4b. Rich chat: emoji, image upload, video upload + Range 206, SVG rejection, DM media 403 isolation, pin, 30-day purge & search
    // Upload PNG to admin<->alice DM with emoji caption
    const imgUp = await fetch(
      `${base}/api/admin/chat/upload?channel=${encodeURIComponent(dmKey)}&filename=${encodeURIComponent('首页截图.png')}&pinned=0`,
      {
        method: 'POST',
        headers: {
          cookie: alice.cookie,
          'x-csrf-token': alice.csrf,
          'content-type': 'image/png',
          'x-chat-caption': encodeURIComponent('看下这个配色 🔥✨'),
        },
        body: SAMPLE_PNG,
      }
    );
    assert.equal(imgUp.status, 201, 'valid PNG upload must succeed');
    const imgMsg = (await imgUp.json()).message;
    assert.equal(imgMsg.msgType, 'image');
    assert.equal(imgMsg.isPinned, false);
    assert.ok(imgMsg.media && imgMsg.media.url.endsWith(`/${imgMsg.id}`));

    // Alice & super-admin can read DM image; Bob gets 403!
    const imgReadAlice = await fetch(`${base}${imgMsg.media.url}`, { headers: { cookie: alice.cookie } });
    assert.equal(imgReadAlice.status, 200);
    assert.equal(imgReadAlice.headers.get('content-type'), 'image/png');
    assert.equal((await imgReadAlice.arrayBuffer()).byteLength, SAMPLE_PNG.length);
    const imgReadBob = await fetch(`${base}${imgMsg.media.url}`, { headers: { cookie: bob.cookie } });
    assert.equal(imgReadBob.status, 403, 'third-party admin must NOT read DM media');

    // Disguised SVG/HTML upload must be rejected (400 UNSUPPORTED_MEDIA)
    const svgUp = await fetch(`${base}/api/admin/chat/upload?channel=lobby&filename=evil.svg`, {
      method: 'POST',
      headers: { cookie: sup.cookie, 'x-csrf-token': sup.csrf, 'content-type': 'image/png' },
      body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    });
    assert.equal(svgUp.status, 400, 'SVG must be rejected');

    // Upload MP4 video to lobby with pinned=1 (permanent save)
    const vidUp = await fetch(
      `${base}/api/admin/chat/upload?channel=lobby&filename=${encodeURIComponent('演示录屏.mp4')}&pinned=1`,
      {
        method: 'POST',
        headers: {
          cookie: sup.cookie,
          'x-csrf-token': sup.csrf,
          'content-type': 'video/mp4',
          'x-chat-caption': encodeURIComponent('新版动效录屏 🎬'),
        },
        body: SAMPLE_MP4,
      }
    );
    assert.equal(vidUp.status, 201, 'valid MP4 upload must succeed');
    const vidMsg = (await vidUp.json()).message;
    assert.equal(vidMsg.msgType, 'video');
    assert.equal(vidMsg.isPinned, true);

    // HTTP Range request (206 Partial Content) on video stream
    const vidRange = await fetch(`${base}${vidMsg.media.url}`, {
      headers: { cookie: bob.cookie, range: 'bytes=0-31' },
    });
    assert.equal(vidRange.status, 206, 'video Range request must return 206');
    assert.equal(vidRange.headers.get('content-range'), `bytes 0-31/${SAMPLE_MP4.length}`);
    assert.equal((await vidRange.arrayBuffer()).byteLength, 32);

    // Toggle pin on lobbyMsg -> true, and verify third-party Bob cannot pin admin<->alice DM image
    const pinLobby = await fetch(`${base}/api/admin/chat/messages/${lobbyMsg.id}/pin`, {
      method: 'PATCH',
      headers: { cookie: sup.cookie, 'x-csrf-token': sup.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ pinned: true }),
    });
    assert.equal(pinLobby.status, 200);
    assert.equal((await pinLobby.json()).message.isPinned, true);

    const bobPinDm = await fetch(`${base}/api/admin/chat/messages/${imgMsg.id}/pin`, {
      method: 'PATCH',
      headers: { cookie: bob.cookie, 'x-csrf-token': bob.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ pinned: true }),
    });
    assert.equal(bobPinDm.status, 403, 'third-party admin must NOT pin DM message');

    // Search API: keyword, type=video, pinned=1, and strict DM privacy (Bob cannot find Alice's DM!)
    const sAllAlice = await (
      await fetch(`${base}/api/admin/chat/search?channel=all&q=${encodeURIComponent('配色')}`, { headers: { cookie: alice.cookie } })
    ).json();
    assert.equal(sAllAlice.total, 1, 'Alice finds her own DM image caption');
    assert.equal(sAllAlice.items[0].id, imgMsg.id);

    const sAllBob = await (
      await fetch(`${base}/api/admin/chat/search?channel=all&q=${encodeURIComponent('配色')}`, { headers: { cookie: bob.cookie } })
    ).json();
    assert.equal(sAllBob.total, 0, 'Bob search across all channels must NOT leak admin<->alice DM');

    const sVideoPinned = await (
      await fetch(`${base}/api/admin/chat/search?channel=lobby&type=video&pinned=1`, { headers: { cookie: bob.cookie } })
    ).json();
    assert.equal(sVideoPinned.total, 1);
    assert.equal(sVideoPinned.items[0].id, vidMsg.id);

    // Jump aroundId test
    const aroundRes = await (
      await fetch(`${base}/api/admin/chat/messages?channel=lobby&aroundId=${vidMsg.id}&limit=20`, { headers: { cookie: bob.cookie } })
    ).json();
    assert.ok(aroundRes.items.some((m) => m.id === vidMsg.id));

    // 30-day retention purge: age BOTH imgMsg (unpinned) & vidMsg (pinned) to 35 days ago
    const oldIso = new Date(Date.now() - 35 * 86400 * 1000).toISOString();
    q.run('UPDATE admin_messages SET created_at = ? WHERE id IN (?, ?)', oldIso, imgMsg.id, vidMsg.id);
    const imgFileBefore = q.get('SELECT media_file FROM admin_messages WHERE id = ?', imgMsg.id).media_file;
    const vidFileBefore = q.get('SELECT media_file FROM admin_messages WHERE id = ?', vidMsg.id).media_file;
    const purgeResult = purgeExpiredChatMessages();
    assert.equal(purgeResult.deleted, 1, 'only expired unpinned message should be purged');
    assert.equal(purgeResult.filesRemoved, 1, 'expired unpinned media file must be deleted from disk');
    assert.equal(q.get('SELECT id FROM admin_messages WHERE id = ?', imgMsg.id), undefined, 'expired unpinned row removed');
    assert.ok(q.get('SELECT id FROM admin_messages WHERE id = ?', vidMsg.id), 'pinned message must survive 30-day purge');
    assert.equal(fs.existsSync(path.join(process.env.DATA_DIR, 'admin-chat-media', imgFileBefore)), false);
    assert.equal(fs.existsSync(path.join(process.env.DATA_DIR, 'admin-chat-media', vidFileBefore)), true);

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

    console.log('PASS admin-team: schema v18, super-admin RBAC/CRUD, instant session revoke, team chat emoji/image/video/Range/pin/30d-purge/search & DM isolation all verified!');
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
