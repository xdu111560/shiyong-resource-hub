'use strict';

/**
 * Admin bootstrap CLI.
 *
 *   node scripts/init-admin.js                         # create admin with a generated password
 *   node scripts/init-admin.js --username shiyong      # custom username
 *   node scripts/init-admin.js --password <pw>         # use a given password (still strength-checked)
 *   node scripts/init-admin.js --reset                 # replace the existing admin's password
 *   node scripts/init-admin.js --data-dir D:\x\data    # alternative data directory
 *
 * Password may also come from SHIYONG_ADMIN_PASSWORD; username from SHIYONG_ADMIN_USERNAME.
 */

const crypto = require('node:crypto');
const path = require('node:path');

function parseArgs(argv) {
  const out = { reset: false, dataDir: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--reset') out.reset = true;
    else if (arg === '--username') out.username = argv[++i];
    else if (arg === '--password') out.password = argv[++i];
    else if (arg === '--data-dir') out.dataDir = argv[++i];
    else {
      console.error(`未知参数：${arg}`);
      process.exit(2);
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/init-admin.js [--username <名字>] [--password <密码>] [--reset] [--data-dir <目录>]`);
  process.exit(0);
}

if (args.dataDir) {
  const resolvedDataDir = path.resolve(args.dataDir);
  process.env.DATA_DIR = resolvedDataDir;
  if (!process.env.UPLOADS_DIR) process.env.UPLOADS_DIR = path.join(path.dirname(resolvedDataDir), 'uploads');
}

const config = require('../server/config');
const { initDb, q, handle } = require('../server/db');
const { hashPassword, passwordProblems } = require('../server/security');

const username = String(args.username || process.env.SHIYONG_ADMIN_USERNAME || 'admin').trim();
if (!/^[A-Za-z0-9_.-]{3,40}$/.test(username)) {
  console.error('用户名需为 3–40 位字母、数字、下划线、点或连字符');
  process.exit(1);
}

let password = typeof args.password === 'string' ? args.password : process.env.SHIYONG_ADMIN_PASSWORD || '';
let generated = false;
if (!password) {
  // 24 random bytes → base64url, guaranteed to contain letters and digits in practice.
  password = `shiyong-${crypto.randomBytes(9).toString('base64url')}${crypto.randomInt(10, 99)}`;
  generated = true;
}

const problems = passwordProblems(password);
if (problems.length) {
  console.error('密码不符合要求：');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

initDb();
const existing = q.get('SELECT id, username FROM admins WHERE username = ?', username);
const now = new Date().toISOString();

if (existing && !args.reset) {
  console.error(`管理员 "${username}" 已存在。如需重置密码，请加 --reset（会作废该账号所有会话）。`);
  process.exit(1);
}

if (existing) {
  q.run('UPDATE admins SET password_hash = ?, updated_at = ? WHERE id = ?', hashPassword(password), now, existing.id);
  q.run('DELETE FROM sessions WHERE admin_id = ?', existing.id);
  q.run('DELETE FROM login_attempts WHERE key LIKE ?', `%|${username.toLowerCase()}`);
  console.log(`已重置管理员密码。`);
} else {
  q.run(
    'INSERT INTO admins (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)',
    username,
    hashPassword(password),
    now,
    now
  );
  console.log('已创建管理员。');
}

console.log(`  用户名：${username}`);
if (generated) {
  console.log(`  初始密码（仅显示这一次）：${password}`);
  console.log('  请立即在后台「账号安全」中修改密码。');
} else {
  console.log('  密码：使用你提供的值（不回显）。');
}
console.log(`  数据库：${config.dbPath}`);
console.log('  登录地址：/admin');
handle().exec('PRAGMA wal_checkpoint(TRUNCATE);');
