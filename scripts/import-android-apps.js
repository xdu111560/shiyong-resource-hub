'use strict';

// 幂等导入 Android 软件的说明和官方链接；绝不复制、打开或处理 APK 文件。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const sourcePath = path.join(root, 'content', 'android-apps.json');
const planPath = path.join(root, 'tmp', 'android-import-plan.json');
const data = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
const sourceHash = crypto.createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');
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
const { initDb, closeDb, q, transaction } = require('../server/db');
const { createResource, updateResource } = require('../server/resources');

function fingerprint() {
  return crypto
    .createHash('sha256')
    .update(
      q
        .all("SELECT id, updated_at, deleted_at FROM resources WHERE type='software' AND platform='android' ORDER BY id")
        .map((r) => `${r.id}|${r.updated_at}|${r.deleted_at || ''}`)
        .join('\n')
    )
    .digest('hex');
}

function buildPlan() {
  const categories = new Map(q.all('SELECT id, slug FROM categories').map((x) => [x.slug, x.id]));
  const existing = q.all("SELECT id, name, official_url AS officialUrl, deleted_at FROM resources WHERE type='software' AND platform='android'");
  const items = data.apps.map((app) => {
    const match = existing.find((r) => r.officialUrl === app.officialUrl || r.name === app.name);
    const payload = {
      type: 'software',
      name: app.name,
      summary: app.summary,
      description: app.description,
      url: '',
      platform: 'android',
      version: app.version,
      categoryId: categories.get(app.categorySlug),
      tags: app.tags,
      featured: false,
      status: 'published',
      officialUrl: app.officialUrl,
      tutorialUrl: '',
      tutorialTitle: '',
      tutorialAuthor: '',
      tutorialLikes: null,
      tutorialCheckedAt: '',
      versionSource: '官方发布页与 content/android-apps.json 版本字段；不处理安装包',
    };
    if (match && match.deleted_at) return { packageName: app.packageName, matchedId: match.id, action: 'skip-trashed', payload };
    return { packageName: app.packageName, matchedId: match ? match.id : null, action: match ? 'update' : 'create', payload };
  });
  return { version: 1, generatedAt: new Date().toISOString(), sourceHash, baseFingerprint: fingerprint(), items };
}

function main() {
  initDb();
  try {
    if (mode === 'dry-run') {
      const plan = buildPlan();
      fs.mkdirSync(path.dirname(planPath), { recursive: true });
      fs.writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`);
      console.log(
        JSON.stringify(
          {
            mode,
            plan: path.relative(process.cwd(), planPath),
            actions: plan.items.reduce((acc, item) => ((acc[item.action] = (acc[item.action] || 0) + 1), acc), {}),
            items: plan.items.map(({ packageName, matchedId, action }) => ({ packageName, matchedId, action })),
          },
          null,
          2
        )
      );
      return;
    }

    if (!fs.existsSync(planPath)) throw new Error('缺少 dry-run 计划，先执行 --dry-run');
    const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
    if (plan.sourceHash !== sourceHash) throw new Error('SOURCE_CONFLICT：dry-run 后源文件已变化，请重新 --dry-run');
    if (plan.baseFingerprint !== fingerprint()) throw new Error('BASELINE_CONFLICT：dry-run 后数据库已变化，请重新 --dry-run');

    const results = transaction(() => {
      if (plan.baseFingerprint !== fingerprint()) throw new Error('BASELINE_CONFLICT：事务内基线已变化');
      return plan.items.map((item) => {
        if (item.action === 'skip-trashed') return { packageName: item.packageName, action: 'skip-trashed' };
        if (item.action === 'create') {
          const created = createResource(item.payload, { actor: 'import-android-apps', source: 'cli' });
          return { packageName: item.packageName, resourceId: created.id, action: 'created' };
        }
        const updated = updateResource(item.matchedId, item.payload, { actor: 'import-android-apps', source: 'cli' });
        return { packageName: item.packageName, resourceId: updated.id, action: 'updated' };
      });
    });
    console.log(JSON.stringify({ mode, items: results }, null, 2));
  } finally {
    closeDb();
  }
}

main();
