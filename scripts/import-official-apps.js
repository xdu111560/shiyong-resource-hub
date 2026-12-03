'use strict';

// Additive official-link import. Existing or trashed entries are never overwritten.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('../server/config');
const { initDb, closeDb, handle, q, transaction } = require('../server/db');
const { createResource, validateResourcePayload } = require('../server/resources');
const icons = require('../server/icons');
const root = path.resolve(__dirname, '..');
const communityGames = process.argv.includes('--community-games');
const additionalApps = process.argv.includes('--additional-apps');
if (communityGames && additionalApps) throw new Error('Choose one collection');
const sourcePath = path.join(root, additionalApps ? 'content/additional-apps.json' : communityGames ? 'content/community-games.json' : 'content/official-apps.json');
const planPath = path.join(config.dataDir, additionalApps ? 'additional-apps-plan.json' : communityGames ? 'community-games-plan.json' : 'official-apps-plan.json');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const baseline = () => hash(JSON.stringify([q.all('SELECT * FROM resources ORDER BY id'), q.all('SELECT * FROM categories ORDER BY id')]));
const counts = () => Object.fromEntries(['resources', 'admins', 'submissions', 'visitors', 'comments'].map(table => [table, q.get(`SELECT COUNT(*) n FROM ${table}`).n]));
const allowed = new Map(additionalApps ? [
  ['phira', 'https://github.com/TeamFlos/phira'],
  ['voicestudio', 'https://voicestudio.sh/zh/'],
  ['chrome', 'https://www.google.cn/chrome/'],
  ['uptodown-app-store', 'https://uptodown-android.en.uptodown.com/android'],
] : communityGames ? [
  ['modelscope', 'https://modelscope.cn/'],
  ['hugging-face', 'https://huggingface.co/'],
  ['github', 'https://github.com/'],
  ['steam', 'https://store.steampowered.com/about/'],
  ['epic-games', 'https://store.epicgames.com/download'],
  ['wand', 'https://wand.com/'],
] : [
  ['ollama', 'https://ollama.com/'],
  ['anaconda', 'https://www.anaconda.com/download'],
  ['chatbox', 'https://chatboxai.app/'],
]);

async function main() {
  const args = process.argv.slice(2).filter(x => !['--community-games', '--additional-apps'].includes(x));
  if (args.length !== 1 || !['--dry-run', '--apply'].includes(args[0])) throw new Error('Usage: node scripts/import-official-apps.js --dry-run | --apply');
  const sourceBytes = fs.readFileSync(sourcePath);
  const source = JSON.parse(sourceBytes);
  if (source.apps.length !== allowed.size || new Set(source.apps.map(x => x.slug)).size !== allowed.size) throw new Error('Unexpected source entries');
  initDb();
  const staged = [];
  let committed = false;
  try {
    const entries = source.apps.map(app => {
      if (allowed.get(app.slug) !== app.officialUrl) throw new Error('Unexpected official URL');
      const iconUrl = new URL(app.iconSourceUrl);
      const officialIconHosts = additionalApps ? ['api.github.com', 'img.utdstc.com'] : communityGames ? ['avatars.githubusercontent.com', 'github.githubassets.com', 'cdn.fastly.steamstatic.com', 'store.fastly.steamstatic.com', 'cdn2.unrealengine.com', 'launcher.epicgames.com'] : [];
      if (iconUrl.protocol !== 'https:' || ![new URL(app.officialUrl).hostname, ...officialIconHosts].includes(iconUrl.hostname)) throw new Error('Icon must come from an approved official host');
      const type = app.type || 'software';
      if (!['website', 'software'].includes(type)) throw new Error('Unsupported type');
      const matches = q.all('SELECT id,name,official_url,url,deleted_at,platform FROM resources WHERE type=? AND (official_url=? OR url=? OR name=?)', type, app.officialUrl, app.officialUrl, app.name);
      if (matches.length > 1 || (matches.length && ((matches[0].official_url || matches[0].url) !== app.officialUrl || matches[0].name !== app.name || matches[0].platform !== (app.platform || null)))) throw new Error('Ambiguous existing entry: ' + app.slug);
      const category = q.get('SELECT id FROM categories WHERE slug=?', app.categorySlug);
      if (!category && !((communityGames || additionalApps) && app.categorySlug === 'gaming')) throw new Error('Unknown category: ' + app.categorySlug);
      const { slug, categorySlug, iconSourceUrl, ...fields } = app;
      const payload = { ...fields, type, url: type === 'website' ? app.officialUrl : '', categoryId: category ? category.id : null, status: 'published', featured: false, version: '', versionSource: type === 'software' ? '仅提供官方发布渠道，不固定版本号；以官网当前版本为准' : '', verifiedAt: source.checkedAt, verificationState: 'verified', tutorialUrl: '' };
      validateResourcePayload(payload);
      return { slug, payload, categorySlug, iconSourceUrl, action: matches.length ? (matches[0].deleted_at ? 'skip-trashed' : 'skip-existing') : 'create' };
    });
    if (args[0] === '--dry-run') {
      const plan = { sourceHash: hash(sourceBytes), baseline: baseline(), entries };
      fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));
      console.log(JSON.stringify({ mode: 'dry-run', counts: counts(), items: entries.map(({ slug, action }) => ({ slug, action })) }, null, 2));
      return;
    }
    const plan = JSON.parse(fs.readFileSync(planPath));
    if (plan.sourceHash !== hash(sourceBytes) || plan.baseline !== baseline() || JSON.stringify(plan.entries) !== JSON.stringify(entries)) throw new Error('Import plan changed; run --dry-run again');
    const before = counts();
    const backupPath = path.join(config.dataDir, 'official-apps-backup-' + Date.now() + '.db');
    handle().exec("VACUUM INTO '" + backupPath.replace(/'/g, "''") + "'");
    icons.ensureIconDirs();
    for (const entry of entries.filter(x => x.action === 'create')) {
      const headers = new URL(entry.iconSourceUrl).hostname === 'api.github.com' ? { Accept: 'application/vnd.github.raw+json' } : {};
      const response = await fetch(entry.iconSourceUrl, { headers, redirect: 'error', signal: AbortSignal.timeout(20000) });
      if (!response.ok || Number(response.headers.get('content-length') || 0) > icons.MAX_BYTES) throw new Error('Official icon download failed: ' + entry.slug);
      let iconBytes = Buffer.from(await response.arrayBuffer());
      if (iconBytes.length > icons.MAX_BYTES) throw new Error('Official icon too large');
      // Only this curated CLI path rasterizes trusted first-party SVG assets.
      // Public/admin uploads keep the existing PNG/JPEG/WebP-only validation.
      if (new URL(entry.iconSourceUrl).pathname.endsWith('.svg')) {
        let raster = require('sharp')(iconBytes, { density: 72, limitInputPixels: icons.MAX_SIDE * icons.MAX_SIDE });
        const meta = await raster.metadata();
        // The Steam download page supplies a white wordmark. Use its original
        // left-hand emblem with a dark backing so it remains legible on cards.
        if (entry.slug === 'steam' && meta.width === 278 && meta.height === 84) {
          raster = raster.extract({ left: 0, top: 0, width: 84, height: 84 }).flatten({ background: '#171a21' });
        }
        iconBytes = await raster.resize(256, 256, { fit: 'inside' }).png().toBuffer();
      }
      const upload = await icons.stageUpload(iconBytes);
      staged.push({ slug: entry.slug, token: upload.token });
    }
    const items = transaction(() => {
      if (plan.baseline !== baseline()) throw new Error('Database changed; run --dry-run again');
      if (entries.some(x => x.action === 'create' && x.categorySlug === 'gaming') && !q.get("SELECT id FROM categories WHERE slug='gaming'")) {
        const now = new Date().toISOString();
        q.run("INSERT INTO categories(name,slug,sort_order,created_at) VALUES('游戏娱乐','gaming',70,?)", now);
      }
      const result = entries.map(entry => {
        if (entry.action !== 'create') return { slug: entry.slug, action: entry.action };
        const categoryId = q.get('SELECT id FROM categories WHERE slug=?', entry.categorySlug).id;
        const resource = createResource({ ...entry.payload, categoryId }, { actor: 'import-official-apps', actorType: 'system', source: 'cli', iconToken: staged.find(x => x.slug === entry.slug).token });
        return { slug: entry.slug, action: 'created', id: resource.id };
      });
      const after = counts();
      const created = result.filter(x => x.action === 'created').length;
      if (after.resources !== before.resources + created || Object.keys(before).some(k => k !== 'resources' && after[k] !== before[k])) throw new Error('Unexpected count change; rolling back');
      return result;
    });
    committed = true;
    console.log(JSON.stringify({ mode: 'apply', backupPath, before, after: counts(), items }, null, 2));
  } finally {
    if (!committed) for (const item of staged) icons.discardIconArtifacts(item.token + '.webp', item.token);
    closeDb();
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
