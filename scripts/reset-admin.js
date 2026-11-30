'use strict';

// 一次性维护脚本：把正式库恢复到「未初始化管理员」状态。
// 用法：node scripts/reset-admin.js [--data-dir data]

const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const args = process.argv.slice(2);
let dataDir = 'data';
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--data-dir' && args[i + 1]) dataDir = args[i + 1];
}

const dbPath = path.resolve(process.cwd(), dataDir, 'shiyong.db');
const db = new DatabaseSync(dbPath);
db.exec('DELETE FROM sessions');
db.exec('DELETE FROM login_attempts');
const removed = db.prepare('DELETE FROM admins').run();
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
const left = db.prepare('SELECT COUNT(*) AS n FROM admins').get().n;
db.close();
console.log(`数据库：${dbPath}`);
console.log(`已删除管理员账号：${removed.changes} 个，剩余 ${left} 个`);
console.log('现在是未初始化状态，请运行 node scripts/init-admin.js 创建管理员。');
