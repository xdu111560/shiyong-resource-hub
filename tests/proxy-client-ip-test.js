'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

// A dedicated empty database; never point this test at a deployed instance.
const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-proxy-client-ip-'));
process.env.DATA_DIR = tmp;
process.env.UPLOADS_DIR = path.join(tmp, 'uploads');
process.env.TRUST_PROXY = '1';
process.env.LOGIN_MAX_FAILURES = '2';
const { initDb, closeDb } = require('../server/db');
const security = require('../server/security');
const comments = require('../server/comments');
const visitors = require('../server/visitors');
initDb();

const app = express();
app.set('trust proxy', 1);
app.get('/ip', (req, res) => res.json({
  security: security.clientIp(req), comments: comments.clientIp(req), visitors: visitors.clientIp(req),
}));
app.post('/attempt', (req, res) => {
  if (security.checkLoginRate(req, 'proxy-fixture').blocked) return res.sendStatus(429);
  security.recordLoginFailure(req, 'proxy-fixture');
  return res.sendStatus(401);
});
const server = app.listen(0, '127.0.0.1');

(async () => {
  if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  async function get(chain) {
    return (await fetch(base + '/ip', { headers: { 'X-Forwarded-For': chain } })).json();
  }
  for (const chain of ['198.51.100.1, 203.0.113.10', '198.51.100.2, 203.0.113.10', '198.51.100.3, 192.0.2.4, 203.0.113.10']) {
    assert.deepEqual(await get(chain), { security:'203.0.113.10', comments:'203.0.113.10', visitors:'203.0.113.10' });
  }
  console.log('PASS appended ingress address is authoritative for login, comments, visitors and submissions');
  for (const [spoof, expected] of [['198.51.100.21',401], ['198.51.100.22',401], ['198.51.100.23',429]]) {
    const r = await fetch(base + '/attempt', { method:'POST', headers:{ 'X-Forwarded-For':spoof+', 203.0.113.11' } });
    assert.equal(r.status, expected);
  }
  console.log('PASS changing an untrusted first hop cannot bypass persistent login throttling');
  assert.equal((await fetch(base + '/attempt', { method:'POST', headers:{ 'X-Forwarded-For':'198.51.100.23, 203.0.113.12' } })).status,401);
  console.log('PASS different clients retain separate rate buckets');
  app.set('trust proxy', false);
  const direct = await get('198.51.100.99, 203.0.113.99');
  assert.equal(direct.security,'127.0.0.1');
  assert.equal(direct.comments,'127.0.0.1');
  assert.equal(direct.visitors,'127.0.0.1');
  console.log('PASS direct deployment ignores forwarded headers');
  console.log('4 checks, 0 failure(s)');
})().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(async () => {
  await new Promise(resolve => server.close(resolve));
  closeDb();
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
});
