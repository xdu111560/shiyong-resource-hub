'use strict';

/**
 * 第二轮内容字段：结构、校验、映射与映射表完整性。
 * 使用隔离临时库，不触碰 data/shiyong.db。
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(__dirname, '.tmp-round2');
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.DATA_DIR = TMP;
process.env.UPLOADS_DIR = path.join(TMP, 'uploads');

const { initDb, q, closeDb } = require('../server/db');
const validate = require('../server/validate');
const resources = require('../server/resources');

let checks = 0;
let failures = 0;

function check(name, fn) {
  checks += 1;
  try {
    fn();
    console.log(`PASS  ${name}`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL  ${name}\n      → ${error && error.message ? error.message : error}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message || '断言失败');
}

initDb();

check('schema 版本与 8 个内容列已迁移', () => {
  assert(q.get('PRAGMA user_version').user_version >= 5, 'user_version 应 >= 5');
  const cols = new Set(q.all('PRAGMA table_info(resources)').map((row) => row.name));
  for (const name of ['audience', 'recommendation', 'pricing_type', 'pricing_note', 'limitations', 'verified_at', 'verification_state', 'sources']) {
    assert(cols.has(name), `缺列 ${name}`);
  }
});

check('迁移幂等：重复 initDb 不报错且列数不变', () => {
  const before = q.all('PRAGMA table_info(resources)').length;
  closeDb();
  initDb();
  assert(q.all('PRAGMA table_info(resources)').length === before, '列数变化');
});

check('定价枚举只允许 free/freemium/paid/unknown', () => {
  for (const value of ['free', 'freemium', 'paid', 'unknown']) assert(validate.normalizePricingType(value) === value, value);
  for (const value of ['免费', 'trial', 'FREEMIUM']) {
    let threw = false;
    try { validate.normalizePricingType(value); } catch { threw = true; }
    assert(threw, `应拒绝 ${value}`);
  }
});

check('核验状态只允许 verified/partial/pending', () => {
  for (const value of ['verified', 'partial', 'pending']) assert(validate.normalizeVerificationState(value) === value, value);
  let threw = false;
  try { validate.normalizeVerificationState('checked'); } catch { threw = true; }
  assert(threw, '应拒绝 checked');
});

check('核验日期为 YYYY-MM-DD 且不能晚于今天', () => {
  assert(validate.normalizeVerifiedAt('2026-11-30') === '2026-11-30');
  assert(validate.normalizeVerifiedAt('') === '');
  for (const value of ['2026/11/30', '2026-13-01', '2999-01-01']) {
    let threw = false;
    try { validate.normalizeVerifiedAt(value); } catch { threw = true; }
    assert(threw, `应拒绝 ${value}`);
  }
});

check('受众最多 4 项、每项不超过 24 字', () => {
  assert(JSON.stringify(validate.normalizeAudience(['新手', '设计师'])) === '["新手","设计师"]');
  let threw = false;
  try { validate.normalizeAudience(['一', '二', '三', '四', '五']); } catch { threw = true; }
  assert(threw, '应拒绝 5 项');
  threw = false;
  try { validate.normalizeAudience(['x'.repeat(25)]); } catch { threw = true; }
  assert(threw, '应拒绝超长项');
});

check('来源最多 3 条且必须是 http(s)', () => {
  const ok = validate.normalizeSources([{ url: 'https://example.com/a', label: '官方' }]);
  assert(Array.isArray(ok) && ok.length === 1, '应接受合法来源');
  for (const bad of [[{ url: 'javascript:alert(1)', label: 'x' }], [{ url: 'https://a' }, { url: 'https://b' }, { url: 'https://c' }, { url: 'https://d' }]]) {
    let threw = false;
    try { validate.normalizeSources(bad); } catch { threw = true; }
    assert(threw, '应拒绝非法来源');
  }
});

check('创建资源可写入并映射全部内容字段', () => {
  const created = resources.createResource({
    type: 'website',
    name: 'Round2 Fixture',
    url: 'https://example.com/round2',
    categorySlug: 'design',
    summary: '用于第二轮字段测试的隔离站点。',
    description: '使用步骤：\n1. 打开示例。',
    audience: ['测试者'],
    recommendation: '适合验证内容字段映射。',
    pricingType: 'freemium',
    pricingNote: '基础免费，Pro 付费。',
    limitations: '需要联网。',
    verifiedAt: '2026-11-30',
    verificationState: 'partial',
    sources: [{ url: 'https://example.com/round2', label: '官方' }],
    status: 'published',
  }, 1);
  const mapped = resources.getAdminResource(created.id);
  assert(mapped.audience.length === 1 && mapped.audience[0] === '测试者', 'audience 未映射');
  assert(mapped.pricing.type === 'freemium' && mapped.pricing.note.includes('Pro'), 'pricing 未映射');
  assert(mapped.verificationState === 'partial' && mapped.verifiedAt === '2026-11-30', '核验字段未映射');
  assert(mapped.sources.length === 1 && mapped.sources[0].url.startsWith('https://'), 'sources 未映射');
  assert(!('researchNotes' in mapped), '不应暴露内部维护记录');
});

check('非法定价与核验状态被服务层拒绝', () => {
  for (const payload of [
    { pricingType: 'freeish' },
    { verificationState: 'done' },
    { verifiedAt: '2999-01-01' },
  ]) {
    let threw = false;
    try {
      resources.createResource({ type: 'website', name: 'Bad Fixture', url: 'https://example.com/bad', categorySlug: 'design', summary: '非法字段用例。', ...payload }, 1);
    } catch { threw = true; }
    assert(threw, `应拒绝 ${JSON.stringify(payload)}`);
  }
});

check('内容研究映射覆盖 32 条且字段合法', () => {
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'content', 'content-research.json'), 'utf8'));
  const items = Array.isArray(data) ? data : data.items;
  assert(Array.isArray(items), '映射应为数组');
  assert(items.length === 32, `应有 32 条，实际 ${items.length}`);
  const slugs = new Set();
  for (const item of items) {
    assert(item.slug && item.type && item.url, `${item.slug || '?'} 缺身份字段`);
    assert(!slugs.has(`${item.type}:${item.slug}`), `重复 ${item.slug}`);
    slugs.add(`${item.type}:${item.slug}`);
    assert(Array.isArray(item.audience) && item.audience.length >= 1 && item.audience.length <= 4, `${item.slug} audience`);
    assert(typeof item.recommendation === 'string' && item.recommendation.length >= 10, `${item.slug} recommendation`);
    assert(['free', 'freemium', 'paid', 'unknown'].includes(item.pricing && item.pricing.type), `${item.slug} pricing`);
    assert(['verified', 'partial', 'pending'].includes(item.state), `${item.slug} state`);
    if (item.checkedAt) assert(/^\d{4}-\d{2}-\d{2}$/.test(item.checkedAt), `${item.slug} checkedAt`);
    assert(Array.isArray(item.sources) && item.sources.length <= 3, `${item.slug} sources`);
  }
});

check('维护侧研究记录保留核对原文且不再出现在描述中', () => {
  const notes = JSON.parse(fs.readFileSync(path.join(ROOT, 'content', 'research-notes.json'), 'utf8'));
  assert(Array.isArray(notes) && notes.length >= 11, `应至少有 11 条记录，实际 ${notes.length}`);
  for (const note of notes) {
    assert(note.resourceId && note.note && note.note.length > 20, '记录应含 resourceId 与原文');
    assert(!('description' in note), '不应把整段描述写入维护记录');
  }
});

check('清理脚本可重复执行（当前库已无命中）', () => {
  const hits = q.all("SELECT id FROM resources WHERE description LIKE '%核对记录（已核实）%' OR description LIKE '%APK 静态核对：%'");
  assert(hits.length === 0, `仍有 ${hits.length} 条未清理`);
});

check('核验日期严格拒绝日历溢出（2026-02-30 等）', () => {
  for (const value of ['2026-02-30', '2026-04-31', '2026-13-01', '2026-00-10', '2026-01-32']) {
    let threw = false;
    try { validate.normalizeVerifiedAt(value); } catch { threw = true; }
    assert(threw, `${value} 应被拒绝`);
  }
  assert(validate.normalizeVerifiedAt('2024-02-29') === '2024-02-29', '闰年 2 月 29 日应接受');
});

check('已核验/部分核验必须带第一方来源', () => {
  let threw = false;
  try {
    resources.validateResourcePayload({
      type: 'website', name: '来源校验', summary: '这是一条用于校验来源必填规则的测试资源。',
      url: 'https://example.com/', status: 'published',
      verificationState: 'verified', verifiedAt: '2026-01-01', sources: [],
    }, { partial: false });
  } catch (error) {
    threw = /第一方来源/.test(String(error && error.message));
  }
  assert(threw, 'verified 且 sources 为空应被拒绝');
});

check('URL 规范化保留 path 大小写与 query，仅协议/hostname 小写', () => {
  const sync = require('../scripts/sync-content-fields');
  assert(sync.canonicalUrl('HTTPS://Example.COM/A/B?X=1') === 'https://example.com/A/B?X=1', sync.canonicalUrl('HTTPS://Example.COM/A/B?X=1'));
  assert(sync.canonicalUrl('https://motionsites.ai/?prompt=halden-port-hero') !== sync.canonicalUrl('https://motionsites.ai/'), '参数页不应与首页相同');
  assert(sync.canonicalUrl('https://github.com/Foo/Bar') !== sync.canonicalUrl('https://github.com/foo/bar'), 'GitHub 路径大小写不应被抹平');
  assert(sync.canonicalUrl('https://example.com/a/#x') === 'https://example.com/a/', 'hash 应忽略且 path 尾斜杠保留');
});

check('别名只按源映射白名单匹配', () => {
  const sync = require('../scripts/sync-content-fields');
  const noAlias = sync.keysFor({ url: 'https://motionsites.ai/' });
  const withAlias = sync.keysFor({ url: 'https://motionsites.ai/', aliases: ['https://motionsites.ai/?prompt=halden-port-hero'] });
  assert(noAlias.length === 1 && withAlias.length === 2, '别名应显式加入');
  assert(withAlias.includes('https://motionsites.ai/?prompt=halden-port-hero'), '别名应被保留');
  assert(!withAlias.includes('https://motionsites.ai/?other=1'), '未列出的参数页不得隐式匹配');
});

check('研究状态统计与证据分级一致', () => {
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'content', 'content-research.json'), 'utf8'));
  const counts = { verified: 0, partial: 0, pending: 0 };
  for (const item of data.items) counts[item.state] += 1;
  assert(counts.verified === 2 && counts.partial === 26 && counts.pending === 4, JSON.stringify(counts));
  for (const item of data.items) {
    if (item.state === 'pending') continue;
    assert(item.checkedAt, `${item.slug} 缺 checkedAt`);
    assert(Array.isArray(item.sources) && item.sources.length > 0, `${item.slug} 缺来源`);
  }
});

closeDb();
console.log(`\n结果：${failures === 0 ? '全部通过' : '存在失败'}（${checks} 项，失败 ${failures}）`);
process.exitCode = failures === 0 ? 0 : 1;
