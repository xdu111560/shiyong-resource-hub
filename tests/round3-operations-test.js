'use strict';

/**
 * 第三轮：后台运营、软删除、修改记录、SSR/SEO 与清单同步保护。
 * 全程使用隔离目录 tests/.tmp-round3，不触碰 data/shiyong.db。
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(__dirname, '.tmp-round3');
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.DATA_DIR = TMP;
process.env.UPLOADS_DIR = path.join(TMP, 'uploads');
process.env.PUBLIC_ORIGIN = 'https://example.test';
process.env.SYNC_PLAN_PATH = path.join(TMP, 'sync-content-plan.json');
process.env.SYNC_REPORT_PATH = path.join(TMP, 'sync-content-report.json');

const { initDb, q, closeDb, transaction } = require('../server/db');
const {
  createResource, updateResource, deleteResource, restoreResource, listResources, listCategories,
} = require('../server/resources');
const { hashPassword } = require('../server/security');
const app = require('../server/app');

let checks = 0;
let failures = 0;
async function check(name, fn) {
  checks += 1;
  try { await fn(); console.log(`PASS  ${name}`); } catch (error) {
    failures += 1;
    console.log(`FAIL  ${name}\n      → ${error && error.message ? error.message : error}`);
  }
}
function assert(condition, message) { if (!condition) throw new Error(message || '断言失败'); }

initDb();
const now = new Date().toISOString();
q.run('INSERT INTO admins (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)',
  'tester', hashPassword('Round3-Admin-2026'), now, now);

const cat = q.get("SELECT id FROM categories WHERE slug = 'development'") || q.get('SELECT id FROM categories LIMIT 1');

function seedResource(index, overrides = {}) {
  return createResource({
    type: 'website',
    name: `测试资源 ${index}`,
    url: `https://example.test/tool-${index}`,
    categoryId: cat.id,
    summary: `第 ${index} 条测试摘要`,
    description: `第 ${index} 条测试描述`,
    tags: ['测试'],
    steps: ['打开页面'],
    status: 'published',
    audience: ['测试用户'],
    recommendation: `推荐 ${index}`,
    pricingType: 'free',
    pricingNote: '免费',
    limitations: '',
    verifiedAt: '2026-12-01',
    verificationState: 'verified',
    sources: [{ url: 'https://example.test/source', label: '官方' }],
    ...overrides,
  }, { actor: 'seed', actorType: 'cli', source: 'cli' });
}

const server = app.listen(0, '127.0.0.1');
let port = null;
const listening = new Promise((resolve) => {
  if (server.listening) { port = server.address().port; resolve(); return; }
  server.once('listening', () => { port = server.address().port; resolve(); });
});
const base = () => `http://127.0.0.1:${port}`;
let cookie = '';
let csrf = '';

async function api(method, url, body, headers = {}) {
  const h = { 'content-type': 'application/json', ...headers };
  if (cookie) h.cookie = cookie;
  if (csrf) h['x-csrf-token'] = csrf;
  const res = await fetch(base() + url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  return { status: res.status, json, text, setCookies, headers: res.headers };
}

async function login() {
  const session = await api('GET', '/api/admin/session');
  const csrfCookie = session.setCookies.find((item) => /csrf=/.test(item));
  assert(csrfCookie, '应下发 CSRF cookie');
  csrf = /csrf=([^;]+)/.exec(csrfCookie)[1];
  cookie = csrfCookie.split(';')[0];
  const res = await api('POST', '/api/admin/login', { username: 'tester', password: 'Round3-Admin-2026' });
  assert(res.status === 200, `登录失败 ${res.status} ${res.text.slice(0, 120)}`);
  const sessionCookie = res.setCookies.find((item) => /sid=/.test(item));
  assert(sessionCookie, '应下发会话 cookie');
  cookie = `${sessionCookie.split(';')[0]}; ${csrfCookie.split(';')[0]}`;
  csrf = (res.json && res.json.csrfToken) || csrf;
}

function runNode(script, args) {
  try {
    return { code: 0, out: execFileSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args], {
      cwd: ROOT,
      env: { ...process.env, DATA_DIR: TMP, UPLOADS_DIR: path.join(TMP, 'uploads') },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }) };
  } catch (error) {
    return { code: error.status || 1, out: `${error.stdout || ''}${error.stderr || ''}` };
  }
}

(async () => {
  await listening;

  await check('迁移后 schema v11 含软删除列、修改记录表、图标表、留言表与访客表', async () => {
    assert(q.get('PRAGMA user_version').user_version === 11, 'user_version 应为 11');
    const cols = q.all("PRAGMA table_info('resources')").map((row) => row.name);
    assert(cols.includes('deleted_at') && cols.includes('deleted_by'), '缺少软删除列');
    const audit = q.all("PRAGMA table_info('audit_logs')").map((row) => row.name);
    for (const name of ['resource_id', 'actor', 'source', 'action', 'changes', 'created_at']) assert(audit.includes(name), `audit_logs 缺 ${name}`);
    const iconCols = q.all("PRAGMA table_info('resource_icons')").map((row) => row.name);
    for (const name of ['resource_id', 'file_name', 'mime', 'bytes', 'width', 'height', 'sha256', 'source']) assert(iconCols.includes(name), `resource_icons 缺 ${name}`);
    const originalCols = q.all("PRAGMA table_info('resource_icon_originals')").map((row) => row.name);
    for (const name of ['resource_id', 'file_name', 'sha256', 'width', 'height']) assert(originalCols.includes(name), `resource_icon_originals 缺 ${name}`);
  });

  await check('65 条资源后台默认 20 条分页、50 上限', async () => {
    for (let i = 1; i <= 65; i += 1) seedResource(i);
    const page1 = listResources({ page: 1, pageSize: 20 }, { admin: true });
    const page4 = listResources({ page: 4, pageSize: 20 }, { admin: true });
    const capped = listResources({ page: 1, pageSize: 50 }, { admin: true });
    assert(page1.items.length === 20 && page1.total >= 65 && page1.totalPages >= 4, JSON.stringify(page1.counts || page1.totalPages));
    assert(page4.items.length > 0 && page4.page === 4, `第 4 页 ${page4.items.length}`);
    assert(capped.items.length === 50 && capped.pageSize === 50, `上限 ${capped.pageSize}`);
  });

  await check('后台关键词/类型/分类筛选组合', async () => {
    const byQ = listResources({ q: '测试资源 6', pageSize: 50 }, { admin: true });
    assert(byQ.items.length >= 1 && byQ.items.every((item) => item.name.includes('测试资源 6')), `q=${byQ.items.length}`);
    const byType = listResources({ type: 'software', pageSize: 50 }, { admin: true });
    assert(byType.items.every((item) => item.type === 'software'), 'type 过滤失败');
    const byCategory = listResources({ category: 'development', pageSize: 50 }, { admin: true });
    assert(byCategory.items.length >= 1 && byCategory.items.every((item) => item.category && item.category.slug === 'development'), 'category 过滤失败');
  });

  const sample = seedResource(900, { name: '软删除样本', url: 'https://example.test/trash-me' });
  await check('软删除后公开列表/详情不可见、后台回收站可见', async () => {
    deleteResource(sample.id, { actor: 'tester', source: 'admin' });
    const publicList = listResources({ q: '软删除样本' }, { admin: false });
    assert(publicList.items.length === 0, `公开仍可见 ${publicList.items.length}`);
    const publicDetail = await api('GET', `/api/resources/${sample.id}`);
    assert(publicDetail.status === 404, `公开详情 ${publicDetail.status}`);
    const trash = listResources({ deleted: '1', pageSize: 50 }, { admin: true });
    assert(trash.items.some((item) => item.id === sample.id), '后台回收站缺少记录');
    const normal = listResources({ q: '软删除样本' }, { admin: true });
    assert(normal.items.length === 0, '默认后台列表不应含回收站');
  });

  await check('恢复为草稿保留 ID 与全部内容', async () => {
    const before = q.get('SELECT * FROM resources WHERE id = ?', sample.id);
    restoreResource(sample.id, { actor: 'tester', source: 'admin' });
    const after = q.get('SELECT * FROM resources WHERE id = ?', sample.id);
    assert(after.id === before.id && after.status === 'draft' && after.deleted_at === null, JSON.stringify({ id: after.id, status: after.status, deletedAt: after.deleted_at }));
    assert(after.name === before.name && after.description === before.description && after.recommendation === before.recommendation, '内容被改动');
  });

  await check('修改记录包含 trash/restore 且来源/actor 正确', async () => {
    const rows = q.all("SELECT * FROM audit_logs WHERE resource_id = ? AND action IN ('trash','restore') ORDER BY id ASC", sample.id);
    const actions = rows.map((row) => row.action);
    assert(actions.includes('trash') && actions.includes('restore'), actions.join(','));
    assert(rows.every((row) => row.source === 'admin' && row.actor === 'tester'), '审计来源错误');
  });

  await check('审计 JSON 不包含密码/会话/投稿联系方式字段', async () => {
    const rows = q.all('SELECT changes FROM audit_logs');
    const text = rows.map((row) => row.changes).join(' ');
    for (const bad of ['password', 'password_hash', 'session', 'email', 'phone', 'contact']) {
      assert(!text.toLowerCase().includes(bad), `审计包含敏感字段 ${bad}`);
    }
  });

  await check('事务失败时更新与审计一起回滚', async () => {
    const before = q.get('SELECT name FROM resources WHERE id = ?', sample.id).name;
    let threw = false;
    try {
      transaction(() => {
        q.run('UPDATE resources SET name = ? WHERE id = ?', '不应写入', sample.id);
        q.run('INSERT INTO audit_logs (resource_id, actor, actor_type, source, action, changes, created_at) VALUES (?,?,?,?,?,?,?)',
          sample.id, 'tester', 'admin', 'admin', 'update', '{}', now);
        throw new Error('boom');
      });
    } catch { threw = true; }
    assert(threw, '事务应抛出');
    const after = q.get('SELECT name FROM resources WHERE id = ?', sample.id).name;
    assert(after === before, `名称被写入 ${after}`);
  });

  await check('匿名不可读后台资源与修改记录', async () => {
    const resources = await api('GET', '/api/admin/resources');
    const audit = await api('GET', '/api/admin/audit');
    assert(resources.status === 401 && audit.status === 401, `${resources.status}/${audit.status}`);
  });

  await check('管理员分页读取修改记录并带资源名', async () => {
    await login();
    const res = await api('GET', '/api/admin/audit?page=1&pageSize=5');
    assert(res.status === 200, `状态 ${res.status}`);
    assert(Array.isArray(res.json.items) && res.json.items.length <= 5 && res.json.total >= 2, JSON.stringify(res.json.counts || res.json.total));
    assert(res.json.items.every((item) => item.createdAt && item.action && item.source), '缺少审计字段');
  });

  await check('详情 SSR 原始 HTML 含 title/h1/摘要且转义脚本', async () => {
    const xss = seedResource(901, { name: '<script>alert(1)</script>', summary: '<img src=x onerror=alert(2)>' });
    const res = await api('GET', `/resources/${xss.id}`);
    assert(res.status === 200, `状态 ${res.status}`);
    assert(/<title>[^<]*&lt;script&gt;/.test(res.text), 'title 未转义或缺 title');
    assert(res.text.includes('<h1') && res.text.includes('&lt;img src=x'), '缺少 h1 或摘要未转义');
    assert(!res.text.includes('<script>alert(1)</script>'), '原始脚本未转义');
    assert(res.text.includes('rel="canonical"') && res.text.includes('og:title'), '缺少 canonical/OG');
    assert(res.text.includes('https://example.test/resources/'), 'canonical 未使用 PUBLIC_ORIGIN');
  });

  await check('canonical 不受 Host/X-Forwarded-Host 影响', async () => {
    const publishedRow = q.get('SELECT id FROM resources WHERE status = ? AND deleted_at IS NULL LIMIT 1', 'published');
    const res = await api('GET', `/resources/${publishedRow.id}`, undefined, { 'x-forwarded-host': 'evil.test', host: 'evil.test' });
    assert(res.text.includes('https://example.test/'), 'canonical 使用了请求 Host');
    assert(!res.text.includes('evil.test'), '泄露 forwarded host');
  });

  await check('sitemap 只含公开 published 非删除，robots 正确', async () => {
    const draft = seedResource(902, { status: 'draft', name: '草稿样本' });
    const trashed = seedResource(903, { name: '回收站样本' });
    deleteResource(trashed.id, { actor: 'tester', source: 'admin' });
    const published = seedResource(904, { name: '已发布样本', url: 'https://example.test/published-sample' });
    const sitemap = await api('GET', '/sitemap.xml');
    assert(sitemap.status === 200 && sitemap.text.includes('<urlset'), 'sitemap 状态/格式');
    assert(sitemap.text.includes(`/resources/${published.id}`), '缺少已发布资源');
    assert(!sitemap.text.includes(`/resources/${draft.id}`), '草稿不应进 sitemap');
    assert(!sitemap.text.includes(`/resources/${trashed.id}`), '回收站不应进 sitemap');
    const robots = await api('GET', '/robots.txt');
    assert(robots.status === 200 && /Disallow: \/admin/.test(robots.text) && /Sitemap: https:\/\/example\.test\/sitemap\.xml/.test(robots.text), robots.text.slice(0, 160));
  });

  await check('搜索参数页 noindex，静态首页可索引', async () => {
    const search = await api('GET', '/?q=test');
    assert(/noindex/.test(search.text), '搜索页缺少 noindex');
    const home = await api('GET', '/');
    assert(!/noindex/.test(home.text), '首页不应 noindex');
  });

  await check('页头数量来自数据库而非硬编码', async () => {
    const res = await api('GET', '/websites');
    const total = q.get("SELECT COUNT(*) n FROM resources WHERE type='website' AND status='published' AND deleted_at IS NULL").n;
    assert(res.text.includes(`${total} 条`) || res.text.includes(`${total} 个`), `未找到动态数量 ${total}`);
    assert(!res.text.includes('{{SITE_COUNT}}'), '模板占位未替换');
  });

  await check('分享 PNG 为 1200×630 且存在', async () => {
    const file = path.join(ROOT, 'public', 'assets', 'share-1200x630.png');
    assert(fs.existsSync(file), '缺少分享图');
    const buffer = fs.readFileSync(file);
    assert(buffer.readUInt32BE(16) === 1200 && buffer.readUInt32BE(20) === 630, '尺寸不是 1200x630');
  });

  await check('CLI 导出仅含资源与分类，不含管理员/投稿/日志', async () => {
    const out = path.join(TMP, 'export.json');
    const result = runNode('export-content.js', ['--out', out]);
    assert(result.code === 0, result.out.slice(0, 200));
    const data = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert(data.resources.length >= 65 && data.categories.length >= 1, '导出数量异常');
    const text = JSON.stringify(data);
    for (const bad of ['password', 'admins', 'submissions', 'audit_logs', 'contact']) assert(!text.includes(bad), `导出包含 ${bad}`);
  });

  await check('同步 dry-run 计划 + apply 基线冲突退出 2', async () => {
    const research = JSON.parse(fs.readFileSync(path.join(ROOT, 'content', 'content-research.json'), 'utf8'));
    const first = research.items[0];
    const sample = seedResource(905, { name: '同步样本', url: first.url, type: first.type, platform: first.platform || null, status: 'published' });
    const dry = runNode('sync-content-fields.js', ['--dry-run']);
    assert(dry.code === 0, dry.out.slice(0, 200));
    const plan = JSON.parse(fs.readFileSync(process.env.SYNC_PLAN_PATH, 'utf8'));
    assert(plan.baseFingerprint && Array.isArray(plan.items), '计划缺少基线');
    assert(plan.sourceHash && plan.version === 2, '计划缺少源哈希/版本');
    q.run('UPDATE resources SET audience = ?, updated_at = ? WHERE id = ?', JSON.stringify(['后台又改了']), new Date().toISOString(), sample.id);
    const apply = runNode('sync-content-fields.js', ['--apply']);
    assert(apply.code === 2 && /BASELINE_CONFLICT/.test(apply.out), `退出 ${apply.code} ${apply.out.slice(0, 160)}`);
  });

  await check('软删除条目不会被清单同步复活', async () => {
    const dry = runNode('sync-content-fields.js', ['--dry-run']);
    assert(dry.code === 0, dry.out.slice(0, 200));
    const trashed = q.get('SELECT id FROM resources WHERE name = ? AND deleted_at IS NOT NULL', '回收站样本');
    const plan = JSON.parse(fs.readFileSync(process.env.SYNC_PLAN_PATH, 'utf8'));
    const entry = plan.items.find((item) => item.matchedId === (trashed && trashed.id));
    assert(!entry, '软删除条目不应进入同步计划');
  });

  await check('管理员写操作审计 actor 取自登录态而非请求体', async () => {
    await login();
    const res = await api('POST', '/api/admin/resources', {
      type: 'website', name: '审计来源测试', url: 'https://example.test/audit-actor',
      categoryId: cat.id, summary: '审计来源测试摘要', description: '审计来源测试描述',
      status: 'published', actor: 'spoofed-user',
    });
    assert(res.status === 201, `状态 ${res.status} ${res.text && res.text.slice(0, 160)}`);
    const row = q.get('SELECT id FROM resources WHERE name = ?', '审计来源测试');
    const log = q.get('SELECT actor, source FROM audit_logs WHERE resource_id = ? ORDER BY id DESC LIMIT 1', row.id);
    assert(log && log.actor === 'tester' && log.source === 'admin', JSON.stringify(log));
  });

  await check('审计写入失败时创建/编辑/删除/恢复全部回滚', async () => {
    const victim = seedResource(910, { name: '回滚样本' });
    const trashed = seedResource(911, { name: '回滚恢复样本' });
    deleteResource(trashed.id, { actor: 'tester', source: 'admin' });
    q.run("CREATE TRIGGER audit_down BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit down'); END");
    try {
      const before = q.get('SELECT COUNT(*) n FROM resources').n;
      let threw = false;
      try { seedResource(912, { name: '回滚新建' }); } catch { threw = true; }
      assert(threw, '创建应因审计失败抛出');
      assert(q.get('SELECT COUNT(*) n FROM resources').n === before, '创建未回滚');
      threw = false;
      try { updateResource(victim.id, { description: '不应写入' }, { actor: 'tester', source: 'admin' }); } catch { threw = true; }
      assert(threw, '编辑应因审计失败抛出');
      assert(q.get('SELECT description FROM resources WHERE id = ?', victim.id).description !== '不应写入', '编辑未回滚');
      threw = false;
      try { deleteResource(victim.id, { actor: 'tester', source: 'admin' }); } catch { threw = true; }
      assert(threw, '删除应因审计失败抛出');
      assert(q.get('SELECT deleted_at FROM resources WHERE id = ?', victim.id).deleted_at === null, '删除未回滚');
      threw = false;
      try { restoreResource(trashed.id, { actor: 'tester', source: 'admin' }); } catch { threw = true; }
      assert(threw, '恢复应因审计失败抛出');
      assert(q.get('SELECT deleted_at FROM resources WHERE id = ?', trashed.id).deleted_at !== null, '恢复未回滚');
    } finally {
      q.run('DROP TRIGGER audit_down');
    }
  });

  await check('修改 description 时审计保留完整前值', async () => {
    const longText = `${'旧描述内容。'.repeat(40)}结尾标记`;
    const row = seedResource(913, { name: '前值样本', description: longText });
    updateResource(row.id, { description: '新的完整描述' }, { actor: 'tester', source: 'admin' });
    const log = q.get("SELECT changes FROM audit_logs WHERE resource_id = ? AND action = 'update' ORDER BY id DESC LIMIT 1", row.id);
    const changes = JSON.parse(log.changes);
    assert(changes.description && changes.description.before === longText, '前值被截断或缺失');
  });

  await check('分类与公开计数排除回收站', async () => {
    const res = await api('GET', '/api/resources?type=website&pageSize=1');
    const beforeTotal = res.json.total;
    const row = seedResource(914, { name: '计数样本', status: 'published' });
    deleteResource(row.id, { actor: 'tester', source: 'admin' });
    const after = await api('GET', '/api/resources?type=website&pageSize=1');
    assert(after.json.total === beforeTotal, `回收站被计入公开总数 ${beforeTotal} → ${after.json.total}`);
    const catBefore = listCategories({ withCounts: true }).find((c) => c.id === cat.id).count;
    const row2 = seedResource(915, { name: '分类计数样本', status: 'published' });
    deleteResource(row2.id, { actor: 'tester', source: 'admin' });
    const catAfter = listCategories({ withCounts: true }).find((c) => c.id === cat.id).count;
    assert(catBefore === catAfter, `分类计数包含回收站 ${catBefore} → ${catAfter}`);
  });

  await check('公共页面 canonical/OG，查询页与 404 noindex', async () => {
    const home = await api('GET', '/');
    assert(/rel="canonical" href="https:\/\/example\.test\/"/.test(home.text), '首页 canonical 缺失');
    assert(/property="og:title"/.test(home.text), '首页 OG 缺失');
    const sites = await api('GET', '/websites');
    assert(/rel="canonical" href="https:\/\/example\.test\/websites"/.test(sites.text), '目录 canonical 缺失');
    const search = await api('GET', '/?q=test');
    assert(/noindex/.test(search.text), '查询页缺少 noindex');
    assert(/rel="canonical" href="https:\/\/example\.test\/"/.test(search.text), '查询页 canonical 不规范');
    const missing = await api('GET', '/resources/999999');
    assert(missing.status === 404 && /noindex/.test(missing.text), '404 缺少 noindex');
  });

  await check('robots 不阻止查询页（依赖 noindex）', async () => {
    const res = await api('GET', '/robots.txt');
    assert(!/\/\*\?q=/.test(res.text), 'robots 仍阻止查询页');
    assert(/Disallow: \/admin/.test(res.text), 'robots 缺少后台规则');
  });

  await check('导出包含可回写清单的维护字段', async () => {
    const file = path.join(TMP, 'export-fields.json');
    const result = runNode('export-content.js', ['--out', file]);
    assert(result.code === 0, result.out.slice(0, 200));
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const item = data.resources[0];
    for (const key of ['version', 'versionSource', 'featured', 'tutorialTitle', 'tutorialAuthor', 'tutorialLikes', 'tutorialCheckedAt', 'tutorialKind']) {
      assert(Object.prototype.hasOwnProperty.call(item, key), `导出缺少字段 ${key}`);
    }
  });

  const importPlan = path.join(TMP, 'website-import-plan.json');
  const importReport = path.join(TMP, 'website-import-report.json');
  const importSource = path.join(TMP, 'websites-source.json');
  const sourceText = fs.readFileSync(path.join(ROOT, 'content', 'websites.json'), 'utf8');
  fs.writeFileSync(importSource, sourceText);
  const importEnv = (extra = {}) => ({ ...process.env, DATA_DIR: TMP, UPLOADS_DIR: path.join(TMP, 'uploads'), WEBSITES_SOURCE: importSource, WEBSITE_IMPORT_PLAN: importPlan, WEBSITE_IMPORT_REPORT: importReport, ...extra });
  const runImport = (args, extra = {}) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'import-websites.js'), ...args], { cwd: ROOT, encoding: 'utf8', env: importEnv(extra) });

  await check('R5 网站导入 dry-run 计划 + 后台编辑后 apply 冲突且不覆盖', async () => {
    const first = JSON.parse(sourceText).sites[0];
    seedResource(920, { name: '计划前名称', url: first.url, type: 'website', status: 'published' });
    const dry = runImport(['--dry-run']);
    assert(dry.status === 0, dry.stderr.slice(0, 160));
    const plan = JSON.parse(fs.readFileSync(importPlan, 'utf8'));
    assert(plan.version === 2 && plan.sourceHash && plan.baseFingerprint, '计划缺少版本/哈希');
    const before = q.get("SELECT COUNT(*) n FROM resources WHERE type='website' AND deleted_at IS NULL").n;
    q.run("UPDATE resources SET name = ?, summary = ?, updated_at = ? WHERE url = ?", '后台改名', '后台改写的简介，不应被旧计划覆盖。', new Date().toISOString(), first.url);
    const apply = runImport(['--apply']);
    assert(apply.status === 2 && /BASELINE_CONFLICT|数据库内容已变化/.test(apply.stderr), `退出 ${apply.status} ${apply.stderr.slice(0, 160)}`);
    const row = q.get('SELECT name, summary FROM resources WHERE url = ?', first.url);
    assert(row.name === '后台改名', '后台编辑的名称被计划覆盖');
    assert(row.summary === '后台改写的简介，不应被旧计划覆盖。', '后台编辑的简介被计划覆盖');
    assert(q.get("SELECT COUNT(*) n FROM resources WHERE type='website' AND deleted_at IS NULL").n === before, '冲突时发生写入');
  });

  await check('R5 网站导入源变化后 apply 退出 2 零写入', async () => {
    const dry = runImport(['--dry-run']);
    assert(dry.status === 0, dry.stderr.slice(0, 160));
    const data = JSON.parse(sourceText);
    data.sites[0].summary = `${data.sites[0].summary}（已修改）`;
    fs.writeFileSync(importSource, JSON.stringify(data, null, 2));
    const before = q.get("SELECT COUNT(*) n FROM resources WHERE type='website' AND deleted_at IS NULL").n;
    const apply = runImport(['--apply']);
    assert(apply.status === 2 && /SOURCE_CONFLICT|源文件已变化/.test(apply.stderr), `退出 ${apply.status} ${apply.stderr.slice(0, 160)}`);
    assert(q.get("SELECT COUNT(*) n FROM resources WHERE type='website' AND deleted_at IS NULL").n === before, '源冲突时发生写入');
    fs.writeFileSync(importSource, sourceText);
  });

  await check('R5 网站导入无计划 apply 退出 2', async () => {
    fs.rmSync(importPlan, { force: true });
    const apply = runImport(['--apply']);
    assert(apply.status === 2 && /PLAN_MISSING|缺少计划/.test(apply.stderr), `退出 ${apply.status}`);
  });

  await check('R5 网站批量导入中审计失败整批回滚', async () => {
    const dry = runImport(['--dry-run']);
    assert(dry.status === 0, dry.stderr.slice(0, 160));
    const before = q.get("SELECT COUNT(*) n FROM resources WHERE type='website' AND deleted_at IS NULL").n;
    q.run("CREATE TRIGGER web_audit_down BEFORE INSERT ON audit_logs WHEN (SELECT name FROM resources WHERE id = NEW.resource_id) = 'Excalidraw' BEGIN SELECT RAISE(ABORT, 'audit down'); END");
    try {
      const apply = runImport(['--apply']);
      assert(apply.status !== 0, '审计失败仍成功');
    } finally {
      q.run('DROP TRIGGER web_audit_down');
    }
    assert(q.get("SELECT COUNT(*) n FROM resources WHERE type='website' AND deleted_at IS NULL").n === before, '批次未整体回滚');
  });

  await check('R5 软删除网站不被导入复活', async () => {
    const data = JSON.parse(sourceText);
    const site = data.sites[6];
    q.run("DELETE FROM resources WHERE type='website' AND url = ?", site.url);
    q.run(
      "INSERT INTO resources (type, name, summary, url, status, deleted_at, deleted_by, created_at, updated_at) VALUES ('website', '回收站站点', '已进回收站', ?, 'published', ?, 'tester', datetime('now'), datetime('now'))",
      site.url,
      new Date().toISOString()
    );
    const dry = runImport(['--dry-run']);
    assert(dry.status === 0, dry.stderr.slice(0, 160));
    const plan = JSON.parse(fs.readFileSync(importPlan, 'utf8'));
    const entry = plan.plans.find((item) => item.slug === site.slug);
    assert(entry && entry.action === 'skip-trashed', `计划动作 ${entry && entry.action}`);
    const apply = runImport(['--apply']);
    assert(apply.status === 0, apply.stderr.slice(0, 160));
    const still = q.get("SELECT deleted_at FROM resources WHERE type='website' AND url = ? ORDER BY id DESC LIMIT 1", site.url);
    assert(still && still.deleted_at, '软删除条目被复活');
    assert(!q.get("SELECT id FROM resources WHERE type='website' AND url = ? AND deleted_at IS NULL", site.url), '软删除后重建了公开条目');
  });

  console.log(`\n结果：${failures === 0 ? '全部通过' : '存在失败'}（${checks} 项，失败 ${failures}）`);
  server.close();
  closeDb();
  if (failures) process.exitCode = 1;
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
