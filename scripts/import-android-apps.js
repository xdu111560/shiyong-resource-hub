'use strict';

// 幂等导入 Android 软件的说明和官方链接；绝不复制、打开或处理 APK 文件。
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const data = JSON.parse(fs.readFileSync(path.join(root, 'content', 'android-apps.json'), 'utf8'));
const mode = process.argv.includes('--apply') ? 'apply' : 'dry-run';
if (!['dry-run', 'apply'].some((x) => process.argv.includes(`--${x}`))) {
  console.log('用法：node scripts/import-android-apps.js --dry-run | --apply');
  process.exit(0);
}
if (data.apps.length !== 5 || data.apps.some((a) => !a.packageName || !a.officialUrl || !a.summary || !a.description)) {
  throw new Error('Android资料不完整');
}

process.env.DATA_DIR ||= path.join(root, 'data');
process.env.UPLOADS_DIR ||= path.join(root, 'uploads');
const { initDb, closeDb, q } = require('../server/db');
const { createResource, updateResource } = require('../server/resources');

function main() {
  initDb();
  const before = q.get('SELECT COUNT(*) n FROM resources').n;
  const filesBefore = q.get('SELECT COUNT(*) n FROM files').n;
  const admins = q.get('SELECT COUNT(*) n FROM admins').n;
  const submissions = q.get('SELECT COUNT(*) n FROM submissions').n;
  const categories = new Map(q.all('SELECT id, slug FROM categories').map((x) => [x.slug, x.id]));
  const existing = q.all("SELECT id, name, official_url AS officialUrl, description FROM resources WHERE type='software' AND platform='android' AND status='published'");
  const dry = mode === 'dry-run';
  q.exec('BEGIN IMMEDIATE');
  try {
    const results = [];
    for (const app of data.apps) {
      const match = existing.find((r) => r.officialUrl === app.officialUrl || r.name === app.name);
      const payload = {
        type: 'software', name: app.name, summary: app.summary, description: `${app.description}\n\nAPK 静态核对：package=${app.packageName}；${app.architecture}。`,
        url: '', platform: 'android', version: app.version, categoryId: categories.get(app.categorySlug),
        tags: app.tags, featured: false, status: 'published', officialUrl: app.officialUrl,
        tutorialUrl: '', tutorialTitle: '', tutorialAuthor: '', tutorialLikes: null, tutorialCheckedAt: '',
        versionSource: '用户目录APK文件名与APK内native libraries目录静态核对；官方来源见content/android-apps.json',
      };
      const resource = match
        ? updateResource(match.id, payload)
        : createResource(payload);
      results.push({ packageName: app.packageName, resourceId: resource.id, name: app.name, action: match ? 'updated' : 'created' });
    }
    if (dry) q.exec('ROLLBACK');
    else q.exec('COMMIT');
    console.log(JSON.stringify({ mode, resourcesBefore: before, resourcesAfter: before + (dry ? 0 : results.filter((r) => r.action === 'created').length), filesBefore, admins, submissions, items: results }, null, 2));
  } catch (error) {
    try { q.exec('ROLLBACK'); } catch {}
    throw error;
  } finally {
    closeDb();
  }
}

main();
