'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const root = path.resolve(__dirname, '..');
fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });
const temp = fs.mkdtempSync(path.join(root, 'tmp/official-apps-check-'));
const preload = path.join(temp, 'icons.cjs');
fs.writeFileSync(preload, `global.fetch=async function(url){if(process.env.FAIL_ICON==='1'&&String(url).includes('anaconda'))throw new Error('simulated icon outage');return new Response(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'),{status:200})};`);
function run(folder, mode, extra = {}) {
  return spawnSync(process.execPath, ['--require', preload, 'scripts/import-official-apps.js', mode], {
    cwd: root, encoding: 'utf8', env: { ...process.env, DATA_DIR: path.join(temp, folder), UPLOADS_DIR: path.join(temp, folder, 'uploads'), PRIVATE_ICONS_DIR: path.join(temp, folder, 'private-icons'), ...extra },
  });
}
function okay(result) { assert.equal(result.status, 0, result.stderr || result.stdout); return JSON.parse(result.stdout); }
function read(folder, fn) { const db = new DatabaseSync(path.join(temp, folder, 'shiyong.db')); try { return fn(db); } finally { db.close(); } }
try {
  assert.equal(okay(run('normal', '--dry-run')).items.filter(x => x.action === 'create').length, 3);
  const first = okay(run('normal', '--apply'));
  assert.equal(first.after.resources, first.before.resources + 3);
  assert.deepEqual(Object.fromEntries(Object.entries(first.after).filter(([k]) => k !== 'resources')), Object.fromEntries(Object.entries(first.before).filter(([k]) => k !== 'resources')));
  read('normal', db => { assert.equal(db.prepare('SELECT COUNT(*) n FROM resource_icons').get().n, 3); assert.equal(db.prepare('SELECT COUNT(*) n FROM files').get().n, 0); });
  console.log('PASS three official entries and icons added without installers or unrelated data changes');
  assert.equal(okay(run('normal', '--dry-run')).items.filter(x => x.action === 'skip-existing').length, 3);
  assert.equal(okay(run('normal', '--apply')).after.resources, 3);
  console.log('PASS repeated import skips existing entries');
  okay(run('conflict', '--dry-run'));
  read('conflict', db => db.exec("INSERT INTO resources(type,name,summary,status,created_at,updated_at) VALUES('website','another change','test','draft','now','now')"));
  const conflict = run('conflict', '--apply');assert.notEqual(conflict.status, 0);assert.match(conflict.stderr, /plan changed/);
  read('conflict', db => assert.equal(db.prepare("SELECT COUNT(*) n FROM resources WHERE type='software'").get().n, 0));
  console.log('PASS changed database baseline rejects stale plan before writes');
  okay(run('failure', '--dry-run'));
  const failure = run('failure', '--apply', { FAIL_ICON: '1' });
  assert.notEqual(failure.status, 0);assert.match(failure.stderr, /simulated icon outage/);
  read('failure', db => assert.equal(db.prepare('SELECT COUNT(*) n FROM resources').get().n, 0));
  const iconDir = path.join(temp, 'failure', 'resource-icons');
  function files(dir) { return fs.readdirSync(dir, { withFileTypes: true }).flatMap(x => x.isDirectory() ? files(path.join(dir,x.name)) : [x.name]); }
  assert.equal(files(iconDir).filter(x => /\.(webp|json)$/.test(x)).length, 0);
  console.log('PASS failed second icon leaves no resources or staged icon artifacts');
  okay(run('rollback', '--dry-run'));
  read('rollback', db => db.exec("CREATE TRIGGER reject_second BEFORE INSERT ON resources WHEN NEW.name='Anaconda Distribution' BEGIN SELECT RAISE(ABORT,'simulated insert failure'); END"));
  const rollback = run('rollback', '--apply');assert.notEqual(rollback.status, 0);assert.match(rollback.stderr, /simulated insert failure/);
  read('rollback', db => { assert.equal(db.prepare('SELECT COUNT(*) n FROM resources').get().n, 0);assert.equal(db.prepare('SELECT COUNT(*) n FROM resource_icons').get().n, 0); });
  assert.equal(files(path.join(temp, 'rollback', 'resource-icons')).filter(x => /\.(webp|json)$/.test(x)).length, 0);
  console.log('PASS transaction failure rolls back earlier resources, bindings and icon files');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
