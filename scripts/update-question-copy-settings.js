'use strict';
// Update only the previous built-in wording. Custom admin values are never overwritten.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('../server/config');
const apply = process.argv.includes('--apply');
const db = new DatabaseSync(config.dbPath, { readOnly: !apply });
db.exec('PRAGMA busy_timeout=5000');
const replacements = [
  ['tagline', '好用的资源，清楚地呈现', '网站与软件目录'],
  ['description', '按用途找网站，按平台找软件｜先了解，再前往官方页面', '查找网站与 Android、Windows 软件，了解用途，再前往官网'],
];
const changes = replacements.filter(([key, before]) => db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value === before);
let backup = null;
const appliedKeys = [];
if (apply && changes.length) {
  const dir = path.join(config.dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  backup = path.join(dir, 'before-question-copy-' + new Date().toISOString().replace(/[:.]/g, '-') + '.db');
  db.prepare('VACUUM INTO ?').run(backup);
  db.exec('BEGIN IMMEDIATE');
  try {
    const update = db.prepare('UPDATE settings SET value=? WHERE key=? AND value=?');
    for (const [key, before, after] of changes) {
      if (Number(update.run(after, key, before).changes) > 0) appliedKeys.push(key);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
console.log(JSON.stringify({ apply, backup, changedKeys: apply ? appliedKeys : changes.map(([key]) => key), settings: replacements.map(([key]) => ({ key, value: db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value })) }, null, 2));
db.close();
