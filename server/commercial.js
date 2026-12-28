'use strict';

const { q, transaction } = require('./db');
const { getPublicResource } = require('./resources');
const { intId } = require('./validate');
const { httpError } = require('./errors');

const FLAG_KEYS = ['developerPromo', 'sponsorSlots', 'vendorCoop', 'proAiDemo', 'enterpriseDemo'];
const DEFAULT_FLAGS = Object.freeze({
  developerPromo: false,
  sponsorSlots: false,
  vendorCoop: false,
  proAiDemo: false,
  enterpriseDemo: false,
});
const BUSINESS_CONTACT_EMAIL = 'mse320769@gmail.com';
const VALID_PLATFORMS = new Set(['windows', 'macos', 'linux', 'android', 'ios']);

function cleanStr(raw, maxLen, label, { required = false } = {}) {
  if (raw === undefined || raw === null) {
    if (required) throw httpError(400, 'INVALID_INPUT', `${label}不能为空`);
    return '';
  }
  if (typeof raw !== 'string') throw httpError(400, 'INVALID_INPUT', `${label}格式无效`);
  const val = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (required && !val) throw httpError(400, 'INVALID_INPUT', `${label}不能为空`);
  if (val.length > maxLen) throw httpError(400, 'INVALID_INPUT', `${label}不能超过 ${maxLen} 个字符`);
  return val;
}

function cleanHttpUrl(raw, label, { required = true } = {}) {
  const val = cleanStr(raw, 400, label, { required });
  if (!val) return '';
  if (!/^https?:\/\/[^\s]+$/i.test(val)) {
    throw httpError(400, 'INVALID_URL', `${label}必须是 http:// 或 https:// 开头的有效地址`);
  }
  return val;
}

function getFlags() {
  const row = q.get("SELECT value FROM settings WHERE key = 'commercial_flags'");
  if (!row || !row.value) return { ...DEFAULT_FLAGS };
  try {
    const parsed = JSON.parse(row.value);
    const out = { ...DEFAULT_FLAGS };
    for (const k of FLAG_KEYS) out[k] = Boolean(parsed && parsed[k]);
    return out;
  } catch {
    return { ...DEFAULT_FLAGS };
  }
}

function setFlags(patch = {}) {
  const current = getFlags();
  for (const k of FLAG_KEYS) {
    if (patch[k] !== undefined) current[k] = Boolean(patch[k]);
  }
  q.run(
    "INSERT INTO settings (key, value) VALUES ('commercial_flags', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    JSON.stringify(current)
  );
  return current;
}

function assertFlag(key) {
  const flags = getFlags();
  if (!flags[key]) {
    throw httpError(404, 'FEATURE_DISABLED', '该商业化试点功能当前未开启');
  }
}

// ---------- R4.1 独立开发者推广 ----------
function submitDevPromo(visitor, payload = {}) {
  assertFlag('developerPromo');
  const productName = cleanStr(payload.productName, 80, '产品名称', { required: true });
  const productUrl = cleanHttpUrl(payload.productUrl, '产品官方链接', { required: true });
  const developerClaim = cleanStr(payload.developerClaim, 240, '开发者身份声明', { required: true });
  const freeScope = cleanStr(payload.freeScope, 240, '免费功能范围', { required: true });
  const assetLicense = cleanStr(payload.assetLicense, 240, '素材授权声明', { required: true });
  const summary = cleanStr(payload.summary, 240, '一句话介绍', { required: true });
  const now = new Date().toISOString();
  const info = q.run(
    `INSERT INTO developer_promos (visitor_id, product_name, product_url, developer_claim, free_scope, asset_license, summary, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    visitor.id,
    productName,
    productUrl,
    developerClaim,
    freeScope,
    assetLicense,
    summary,
    now,
    now
  );
  return formatDevPromo(q.get('SELECT * FROM developer_promos WHERE id = ?', info.lastInsertRowid), true);
}

function resubmitDevPromo(visitor, rawId, payload = {}) {
  assertFlag('developerPromo');
  const id = intId(rawId);
  const existing = q.get('SELECT * FROM developer_promos WHERE id = ?', id);
  if (!existing || Number(existing.visitor_id) !== Number(visitor.id)) {
    throw httpError(404, 'PROMO_NOT_FOUND', '推广申请不存在或无权修改');
  }
  if (!['pending', 'changes_requested'].includes(existing.status)) {
    throw httpError(400, 'PROMO_LOCKED', '当前状态的申请不可再修改');
  }
  const productName = payload.productName !== undefined ? cleanStr(payload.productName, 80, '产品名称', { required: true }) : existing.product_name;
  const productUrl = payload.productUrl !== undefined ? cleanHttpUrl(payload.productUrl, '产品官方链接', { required: true }) : existing.product_url;
  const developerClaim = payload.developerClaim !== undefined ? cleanStr(payload.developerClaim, 240, '开发者身份声明', { required: true }) : existing.developer_claim;
  const freeScope = payload.freeScope !== undefined ? cleanStr(payload.freeScope, 240, '免费功能范围', { required: true }) : existing.free_scope;
  const assetLicense = payload.assetLicense !== undefined ? cleanStr(payload.assetLicense, 240, '素材授权声明', { required: true }) : existing.asset_license;
  const summary = payload.summary !== undefined ? cleanStr(payload.summary, 240, '一句话介绍', { required: true }) : existing.summary;
  const now = new Date().toISOString();
  q.run(
    `UPDATE developer_promos
        SET product_name = ?, product_url = ?, developer_claim = ?, free_scope = ?, asset_license = ?, summary = ?, status = 'pending', updated_at = ?
      WHERE id = ? AND visitor_id = ?`,
    productName,
    productUrl,
    developerClaim,
    freeScope,
    assetLicense,
    summary,
    now,
    id,
    visitor.id
  );
  return formatDevPromo(q.get('SELECT * FROM developer_promos WHERE id = ?', id), true);
}

function formatDevPromo(row, includeReview = false) {
  if (!row) return null;
  const base = {
    id: Number(row.id),
    productName: row.product_name,
    productUrl: row.product_url,
    developerClaim: row.developer_claim,
    freeScope: row.free_scope,
    assetLicense: row.asset_license,
    summary: row.summary,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (includeReview) {
    base.reviewNote = row.review_note || '';
    base.reviewedBy = row.reviewed_by || '';
    base.reviewedAt = row.reviewed_at || null;
  }
  return base;
}

function listMyDevPromos(visitor) {
  const rows = q.all('SELECT * FROM developer_promos WHERE visitor_id = ? ORDER BY updated_at DESC, id DESC', visitor.id);
  return { items: rows.map((r) => formatDevPromo(r, true)) };
}

function listPublicDevPromos() {
  if (!getFlags().developerPromo) return { enabled: false, items: [] };
  const rows = q.all("SELECT * FROM developer_promos WHERE status = 'approved' ORDER BY updated_at DESC, id DESC LIMIT 12");
  return { enabled: true, items: rows.map((r) => formatDevPromo(r, false)) };
}

function listAdminDevPromos() {
  const rows = q.all('SELECT * FROM developer_promos ORDER BY updated_at DESC, id DESC LIMIT 100');
  return rows.map((r) => formatDevPromo(r, true));
}

function reviewDevPromo(rawId, payload = {}, adminUsername = 'admin') {
  const id = intId(rawId);
  const status = String(payload.status || '');
  if (!['approved', 'changes_requested', 'rejected', 'withdrawn'].includes(status)) {
    throw httpError(400, 'INVALID_STATUS', '审核状态无效');
  }
  const existing = q.get('SELECT * FROM developer_promos WHERE id = ?', id);
  if (!existing) throw httpError(404, 'PROMO_NOT_FOUND', '推广申请不存在');
  const reviewNote = cleanStr(payload.reviewNote || '', 300, '审核说明');
  const now = new Date().toISOString();
  q.run(
    'UPDATE developer_promos SET status = ?, review_note = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ?',
    status,
    reviewNote,
    adminUsername,
    now,
    now,
    id
  );
  return formatDevPromo(q.get('SELECT * FROM developer_promos WHERE id = ?', id), true);
}

// ---------- R4.2 赞助推荐位（独立展示、明标「赞助」、起止时间/暂停/撤回、零影响自然排序） ----------
function formatSponsor(row) {
  return {
    id: Number(row.id),
    title: row.title,
    summary: row.summary,
    targetUrl: row.target_url,
    slotKey: row.slot_key,
    badgeLabel: row.badge_label || '赞助',
    isSponsored: true,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function listActiveSponsors(nowMs = Date.now()) {
  if (!getFlags().sponsorSlots) return { enabled: false, items: [] };
  const nowIso = new Date(nowMs).toISOString();
  const rows = q.all(
    `SELECT * FROM sponsor_placements
      WHERE status = 'active' AND starts_at <= ? AND ends_at >= ?
      ORDER BY id DESC LIMIT 4`,
    nowIso,
    nowIso
  );
  return { enabled: true, items: rows.map(formatSponsor) };
}

function listAdminSponsors() {
  return q.all('SELECT * FROM sponsor_placements ORDER BY updated_at DESC, id DESC LIMIT 50').map(formatSponsor);
}

function createSponsor(payload = {}, adminUsername = 'admin') {
  const title = cleanStr(payload.title, 60, '赞助标题', { required: true });
  const summary = cleanStr(payload.summary, 160, '赞助简介', { required: true });
  const targetUrl = cleanHttpUrl(payload.targetUrl, '跳转地址', { required: true });
  const startsAt = cleanStr(payload.startsAt, 40, '开始时间', { required: true });
  const endsAt = cleanStr(payload.endsAt, 40, '结束时间', { required: true });
  if (Number.isNaN(Date.parse(startsAt)) || Number.isNaN(Date.parse(endsAt)) || Date.parse(endsAt) <= Date.parse(startsAt)) {
    throw httpError(400, 'INVALID_WINDOW', '结束时间必须晚于开始时间');
  }
  const status = ['draft', 'active', 'paused', 'withdrawn'].includes(String(payload.status)) ? String(payload.status) : 'draft';
  const now = new Date().toISOString();
  const info = q.run(
    `INSERT INTO sponsor_placements (title, summary, target_url, slot_key, badge_label, starts_at, ends_at, status, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'home_banner', '赞助', ?, ?, ?, ?, ?, ?)`,
    title,
    summary,
    targetUrl,
    new Date(startsAt).toISOString(),
    new Date(endsAt).toISOString(),
    status,
    adminUsername,
    now,
    now
  );
  return formatSponsor(q.get('SELECT * FROM sponsor_placements WHERE id = ?', info.lastInsertRowid));
}

function updateSponsor(rawId, payload = {}) {
  const id = intId(rawId);
  const existing = q.get('SELECT * FROM sponsor_placements WHERE id = ?', id);
  if (!existing) throw httpError(404, 'SPONSOR_NOT_FOUND', '赞助位不存在');
  const title = payload.title !== undefined ? cleanStr(payload.title, 60, '赞助标题', { required: true }) : existing.title;
  const summary = payload.summary !== undefined ? cleanStr(payload.summary, 160, '赞助简介', { required: true }) : existing.summary;
  const targetUrl = payload.targetUrl !== undefined ? cleanHttpUrl(payload.targetUrl, '跳转地址', { required: true }) : existing.target_url;
  const startsAt = payload.startsAt !== undefined ? new Date(cleanStr(payload.startsAt, 40, '开始时间', { required: true })).toISOString() : existing.starts_at;
  const endsAt = payload.endsAt !== undefined ? new Date(cleanStr(payload.endsAt, 40, '结束时间', { required: true })).toISOString() : existing.ends_at;
  if (Date.parse(endsAt) <= Date.parse(startsAt)) throw httpError(400, 'INVALID_WINDOW', '结束时间必须晚于开始时间');
  const status = payload.status !== undefined
    ? (['draft', 'active', 'paused', 'withdrawn'].includes(String(payload.status)) ? String(payload.status) : (() => { throw httpError(400, 'INVALID_STATUS', '状态无效'); })())
    : existing.status;
  const now = new Date().toISOString();
  q.run(
    `UPDATE sponsor_placements SET title = ?, summary = ?, target_url = ?, starts_at = ?, ends_at = ?, status = ?, updated_at = ? WHERE id = ?`,
    title,
    summary,
    targetUrl,
    startsAt,
    endsAt,
    status,
    now,
    id
  );
  return formatSponsor(q.get('SELECT * FROM sponsor_placements WHERE id = ?', id));
}

// ---------- R4.3 软件厂商合作（联系人仅授权管理员可见） ----------
function submitVendorInquiry(payload = {}) {
  assertFlag('vendorCoop');
  const companyName = cleanStr(payload.companyName, 80, '厂商/团队名称', { required: true });
  const productName = cleanStr(payload.productName, 80, '产品名称', { required: true });
  const productUrl = cleanHttpUrl(payload.productUrl || '', '产品官网', { required: false });
  const coopType = ['listing', 'sponsor', 'enterprise', 'general'].includes(String(payload.coopType)) ? String(payload.coopType) : 'general';
  const contactName = cleanStr(payload.contactName, 40, '联系人姓名', { required: true });
  const contactEmail = cleanStr(payload.contactEmail, 120, '联系邮箱', { required: true });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
    throw httpError(400, 'INVALID_EMAIL', '请填写有效的联系邮箱');
  }
  const message = cleanStr(payload.message, 600, '合作说明', { required: true });
  const now = new Date().toISOString();
  const info = q.run(
    `INSERT INTO vendor_inquiries (company_name, product_name, product_url, coop_type, contact_name, contact_email, message, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)`,
    companyName,
    productName,
    productUrl,
    coopType,
    contactName,
    contactEmail,
    message,
    now,
    now
  );
  return {
    id: Number(info.lastInsertRowid),
    status: 'new',
    businessContact: BUSINESS_CONTACT_EMAIL,
    message: '合作申请已登记，站点管理员将在后台核对跟进（不会自动发送外部邮件）。',
  };
}

function listAdminVendorInquiries() {
  return q.all('SELECT * FROM vendor_inquiries ORDER BY created_at DESC, id DESC LIMIT 100').map((r) => ({
    id: Number(r.id),
    companyName: r.company_name,
    productName: r.product_name,
    productUrl: r.product_url,
    coopType: r.coop_type,
    contactName: r.contact_name,
    contactEmail: r.contact_email,
    message: r.message,
    status: r.status,
    followUpNote: r.follow_up_note || '',
    updatedBy: r.updated_by || '',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

function updateVendorInquiry(rawId, payload = {}, adminUsername = 'admin') {
  const id = intId(rawId);
  const existing = q.get('SELECT * FROM vendor_inquiries WHERE id = ?', id);
  if (!existing) throw httpError(404, 'INQUIRY_NOT_FOUND', '合作申请不存在');
  const status = payload.status !== undefined
    ? (['new', 'contacted', 'in_progress', 'closed'].includes(String(payload.status)) ? String(payload.status) : (() => { throw httpError(400, 'INVALID_STATUS', '跟进状态无效'); })())
    : existing.status;
  const followUpNote = payload.followUpNote !== undefined ? cleanStr(payload.followUpNote, 400, '跟进备注') : existing.follow_up_note;
  const now = new Date().toISOString();
  q.run(
    'UPDATE vendor_inquiries SET status = ?, follow_up_note = ?, updated_by = ?, updated_at = ? WHERE id = ?',
    status,
    followUpNote,
    adminUsername,
    now,
    id
  );
  return listAdminVendorInquiries().find((x) => x.id === id);
}

// ---------- R4.4 高级 AI 功能演示（长对比 + 方案导出，隔离模拟权益，不消耗普通额度） ----------
function runProAiDemo(visitor, payload = {}) {
  assertFlag('proAiDemo');
  const rawIds = Array.isArray(payload.resourceIds) ? payload.resourceIds : [];
  const ids = [...new Set(rawIds.map((x) => intId(x)))].slice(0, 5);
  if (ids.length < 2) {
    throw httpError(400, 'MIN_TWO_RESOURCES', '请至少选择 2 款已发布工具进行长对比演示（最多 5 款）');
  }
  const items = [];
  for (const id of ids) {
    const r = getPublicResource(id);
    const plats = (r.platformLinks || []).map((p) => p.platform);
    if (!plats.length && r.platform) plats.push(r.platform);
    items.push({
      id: r.id,
      name: r.name,
      type: r.type,
      category: r.category ? r.category.name : '未分类',
      platforms: [...new Set(plats)],
      pricing: r.pricing,
      limitations: r.limitations || '未注明',
      audience: r.audience || [],
      verifiedAt: r.verifiedAt || '待核验',
      officialUrl: r.platformLinks?.[0]?.url || r.officialUrl || r.url || '',
      summary: r.summary,
    });
  }
  const mdLines = [
    `# 拾用长对比与选型方案（高级演示 · 模拟权益）`,
    '',
    '> 本报告仅使用站内已核验公开资料生成，不消耗普通 AI 额度，未接入真实扣费。',
    '',
    '| 工具 | 类型 | 分类 | 平台 | 费用 | 主要限制 | 官方入口 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...items.map((it) => `| ${it.name} | ${it.type === 'website' ? '网站' : '软件'} | ${it.category} | ${it.platforms.join('/') || '网页'} | ${it.pricing.type}${it.pricing.note ? '（' + it.pricing.note + '）' : ''} | ${it.limitations} | ${it.officialUrl || '见详情页'} |`),
  ];
  return {
    demoEntitlement: true,
    billed: false,
    quotaConsumed: 0,
    ownerNickname: visitor.nickname,
    items,
    exportMarkdown: mdLines.join('\n'),
  };
}

// ---------- R4.5 企业工具选型报告样例（列明依据与未知项，不外发企业资料） ----------
function generateEnterpriseReport(payload = {}) {
  assertFlag('enterpriseDemo');
  const teamSize = Math.max(1, Math.min(100000, Number.parseInt(String(payload.teamSize || '20'), 10) || 20));
  const rawPlats = Array.isArray(payload.platforms) ? payload.platforms : ['windows'];
  const platforms = [...new Set(rawPlats.map((p) => String(p).toLowerCase()).filter((p) => VALID_PLATFORMS.has(p)))];
  const budget = ['free', 'freemium', 'any'].includes(String(payload.budget || 'freemium')) ? String(payload.budget || 'freemium') : 'freemium';
  const deployment = ['cloud', 'self_hosted', 'hybrid'].includes(String(payload.deployment || 'hybrid')) ? String(payload.deployment || 'hybrid') : 'hybrid';

  const rows = q.all("SELECT id FROM resources WHERE status = 'published' AND deleted_at IS NULL ORDER BY id DESC LIMIT 120");
  const candidates = [];
  for (const row of rows) {
    let r;
    try { r = getPublicResource(row.id); } catch { continue; }
    if (budget === 'free' && r.pricing.type !== 'free') continue;
    if (budget === 'freemium' && r.pricing.type === 'paid') continue;
    const plats = (r.platformLinks || []).map((p) => p.platform);
    if (!plats.length && r.platform) plats.push(r.platform);
    if (platforms.length && r.type === 'software' && !platforms.some((p) => plats.includes(p))) continue;
    const isSelfHostable = Boolean(r.catalog?.open) || /开源|自托管|本地|离线/i.test(`${r.summary} ${(r.tags || []).join(' ')}`);
    if (deployment === 'self_hosted' && !isSelfHostable) continue;
    candidates.push({
      id: r.id,
      name: r.name,
      category: r.category ? r.category.name : '工具',
      platforms: plats.length ? plats : ['web'],
      pricing: r.pricing,
      verifiedAt: r.verifiedAt || '待核验',
      officialUrl: r.platformLinks?.[0]?.url || r.officialUrl || r.url || '',
      basis: [
        r.pricing.type === 'free' ? '免费许可' : '基础免费/含付费项',
        r.catalog?.open ? '开源可审计' : '核验公开资料',
        r.type === 'website' ? '网页免部署' : `支持 ${plats.join('/') || '指定平台'}`,
      ].join(' · '),
    });
    if (candidates.length >= 6) break;
  }

  return {
    sampleReport: true,
    externalTransmission: false,
    privacyNotice: '本报告仅在当前会话基于站内公开目录生成，未经同意不会外发任何企业需求资料。',
    input: { teamSize, platforms, budget, deployment },
    candidates,
    unknowns: [
      '企业级商用授权条款、席位阶梯报价与合同 SLA（站内仅核验公开个人免费范围，需向厂商确认）',
      '单点登录（SSO / SAML / OIDC）、审计日志合规与等保认证状态',
      '大规模并发与内网私有化部署的硬件规格要求',
    ],
  };
}

module.exports = {
  FLAG_KEYS,
  DEFAULT_FLAGS,
  BUSINESS_CONTACT_EMAIL,
  getFlags,
  setFlags,
  submitDevPromo,
  resubmitDevPromo,
  listMyDevPromos,
  listPublicDevPromos,
  listAdminDevPromos,
  reviewDevPromo,
  listActiveSponsors,
  listAdminSponsors,
  createSponsor,
  updateSponsor,
  submitVendorInquiry,
  listAdminVendorInquiries,
  updateVendorInquiry,
  runProAiDemo,
  generateEnterpriseReport,
};
