'use strict';

const { httpError } = require('./errors');

const LIMITS = {
  name: 80,
  summary: 200,
  description: 20000,
  version: 40,
  url: 2000,
  tag: 24,
  tags: 10,
  siteName: 40,
  tagline: 80,
  siteDescription: 300,
  announcement: 300,
  categoryName: 30,
  slug: 40,
};

function fail(message, field) {
  return httpError(400, 'VALIDATION_ERROR', message, field ? { field } : undefined);
}

/** Strip NUL and other C0 control characters except \n and \t, normalise newlines and trim. */
function cleanText(value, { max, field, required = false, multiline = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw fail(`${field || '字段'}不能为空`, field);
    return '';
  }
  if (typeof value !== 'string') throw fail(`${field || '字段'}必须是文本`, field);
  let text = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  if (!multiline) text = text.replace(/\n/g, ' ');
  text = text.trim();
  if (required && text === '') throw fail(`${field || '字段'}不能为空`, field);
  if (max && text.length > max) throw fail(`${field || '字段'}最多 ${max} 个字符`, field);
  return text;
}

function intId(value, field = 'id') {
  const text = String(value === undefined || value === null ? '' : value);
  if (!/^[0-9]{1,12}$/.test(text)) throw httpError(404, 'NOT_FOUND', '未找到');
  return Number.parseInt(text, 10);
}

function positiveInt(value, field, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const text = String(value === undefined || value === null ? '' : value);
  if (!/^[0-9]+$/.test(text)) throw fail(`${field} 必须是整数`, field);
  const n = Number.parseInt(text, 10);
  if (n < min || n > max) throw fail(`${field} 超出范围`, field);
  return n;
}

function normalizeUrl(raw, { required = false, field = 'url' } = {}) {
  const text = cleanText(raw, { max: LIMITS.url, field, required });
  if (text === '') return '';
  if (/\s/.test(text)) throw fail('网址不能包含空格', field);
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw fail('网址格式无效', field);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw fail('网址只支持 http / https', field);
  }
  if (!parsed.hostname) throw fail('网址缺少域名', field);
  return parsed.href;
}

const BILIBILI_VIDEO_HOST = new Set(['www.bilibili.com', 'bilibili.com', 'm.bilibili.com']);

/** 官网：只接受 http/https，可留空。 */
function normalizeOfficialUrl(raw, field = 'officialUrl') {
  return normalizeUrl(raw, { field, required: false });
}

/** B 站教程：必须是 bilibili.com 的视频页，可留空。 */
function normalizeTutorialUrl(raw) {
  const text = cleanText(raw, { max: LIMITS.url, field: 'tutorialUrl' });
  if (text === '') return '';
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw fail('教程链接格式无效', 'tutorialUrl');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw fail('教程链接只支持 http / https', 'tutorialUrl');
  }
  if (!BILIBILI_VIDEO_HOST.has(parsed.hostname.toLowerCase())) {
    throw fail('教程链接必须是 bilibili.com 视频页', 'tutorialUrl');
  }
  if (!/^\/video\/BV[0-9A-Za-z]{8,12}\/?$/.test(parsed.pathname)) {
    throw fail('教程链接必须是具体视频页（含 BV 号）', 'tutorialUrl');
  }
  const bvid = parsed.pathname.replace(/^\/video\//, '').replace(/\/$/, '');
  return `https://www.bilibili.com/video/${bvid}`;
}

/** 点赞数：未知用 null（不能拿 0 冒充未知）。 */
function normalizeTutorialLikes(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const value = typeof raw === 'number' ? raw : Number(String(raw).replace(/[,，\s]/g, ''));
  if (!Number.isFinite(value) || value < 0) throw fail('点赞数必须是非负整数或留空', 'tutorialLikes');
  return Math.round(value);
}

/** 核查时间：ISO 日期或 2026-11-29 这类日期，统一存成 YYYY-MM-DD。 */
function normalizeTutorialCheckedAt(raw) {
  const text = cleanText(raw, { max: 40, field: 'tutorialCheckedAt' });
  if (text === '') return '';
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) throw fail('核查时间格式应为 YYYY-MM-DD', 'tutorialCheckedAt');
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  if (Number.isNaN(Date.parse(date))) throw fail('核查时间不是有效日期', 'tutorialCheckedAt');
  return date;
}

/** 版本来源：一句话说明版本号从哪来（文件名、VersionInfo、官网），可留空。 */
function normalizeVersionSource(raw) {
  return cleanText(raw, { max: 120, field: 'versionSource' });
}

const TUTORIAL_KINDS = new Set(['tutorial', 'demo']);

/** 教程性质：tutorial（逐步操作）/ demo（演示、介绍）。 */
function normalizeTutorialKind(raw) {
  const text = cleanText(raw, { max: 16, field: 'tutorialKind' });
  if (text === '') return 'tutorial';
  if (!TUTORIAL_KINDS.has(text)) {
    throw fail('教程性质只能是 tutorial 或 demo', 'tutorialKind');
  }
  return text;
}

const PRICING_TYPES = new Set(['free', 'freemium', 'paid', 'unknown']);
const VERIFICATION_STATES = new Set(['verified', 'partial', 'pending']);

/** 适用人群：最多 4 个短语，每项 24 字以内。 */
function normalizeAudience(raw) {
  if (raw === undefined || raw === null || raw === '') return [];
  let list = raw;
  if (typeof raw === 'string') list = raw.split(/[,，、]/);
  if (!Array.isArray(list)) throw fail('适用人群必须是数组', 'audience');
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (typeof item !== 'string') throw fail('适用人群每项必须是文本', 'audience');
    const text = item.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (text.length > 24) throw fail('单个适用人群最多 24 个字符', 'audience');
    if (seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length > 4) throw fail('适用人群最多 4 项', 'audience');
  }
  return out;
}

/** 费用类别只有四种；未知必须写 unknown，不允许默认成免费。 */
function normalizePricingType(raw) {
  const text = cleanText(raw, { max: 20, field: 'pricingType' });
  const value = text === '' ? 'unknown' : text;
  if (!PRICING_TYPES.has(value)) throw fail('费用类别只能是 free、freemium、paid 或 unknown', 'pricingType');
  return value;
}

/** 核验状态：已核验 / 部分核验 / 待核验。 */
function normalizeVerificationState(raw) {
  const text = cleanText(raw, { max: 20, field: 'verificationState' });
  const value = text === '' ? 'pending' : text;
  if (!VERIFICATION_STATES.has(value)) {
    throw fail('核验状态只能是 verified、partial 或 pending', 'verificationState');
  }
  return value;
}

/** 核验日期：YYYY-MM-DD，且不能晚于今天。 */
function normalizeVerifiedAt(raw) {
  const text = cleanText(raw, { max: 10, field: 'verifiedAt' });
  if (text === '') return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw fail('核验日期格式应为 YYYY-MM-DD', 'verifiedAt');
  const [year, month, day] = text.split('-').map((part) => Number(part));
  const time = Date.UTC(year, month - 1, day);
  const check = new Date(time);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw fail('核验日期不是有效日期', 'verifiedAt');
  }
  const today = new Date();
  const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  if (time > todayUtc) throw fail('核验日期不能晚于今天', 'verifiedAt');
  return text;
}

/** 第一方来源：最多 3 条，仅允许 http(s) 链接与短标签。 */
function normalizeSources(raw) {
  if (raw === undefined || raw === null || raw === '') return [];
  if (!Array.isArray(raw)) throw fail('来源必须是数组', 'sources');
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') throw fail('来源每项必须是对象', 'sources');
    const url = normalizeUrl(item.url, { required: true, field: 'sources' });
    const label = cleanText(item.label, { max: 40, field: 'sources' });
    out.push({ url, label });
    if (out.length > 3) throw fail('来源最多 3 条', 'sources');
  }
  return out;
}

function normalizeTags(raw) {
  if (raw === undefined || raw === null || raw === '') return [];
  let list = raw;
  if (typeof raw === 'string') {
    list = raw.split(/[,，]/);
  }
  if (!Array.isArray(list)) throw fail('标签必须是数组', 'tags');
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') throw fail('标签必须是文本', 'tags');
    const tag = item.trim();
    if (!tag) continue;
    if (tag.length > LIMITS.tag) throw fail(`单个标签最多 ${LIMITS.tag} 个字符`, 'tags');
    if (seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length > LIMITS.tags) throw fail(`最多 ${LIMITS.tags} 个标签`, 'tags');
  }
  return out;
}

function normalizeBoolean(value, field) {
  if (value === true || value === 1 || value === '1' || value === 'true') return true;
  if (value === false || value === 0 || value === '0' || value === 'false' || value === undefined || value === null) {
    return false;
  }
  throw fail(`${field} 必须是布尔值`, field);
}

function normalizeStatus(value, fallback = 'draft') {
  if (value === undefined || value === null || value === '') return fallback;
  if (value === 'draft' || value === 'published') return value;
  throw fail('状态只能是 draft 或 published', 'status');
}

function normalizeSlug(raw) {
  const text = cleanText(raw, { max: LIMITS.slug, field: 'slug', required: true }).toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(text)) {
    throw fail('slug 需为 2–40 位小写字母、数字或连字符', 'slug');
  }
  return text;
}

function normalizeSettings(payload) {
  const out = {};
  if (payload.siteName !== undefined) {
    out.siteName = cleanText(payload.siteName, { max: LIMITS.siteName, field: 'siteName', required: true });
  }
  if (payload.tagline !== undefined) {
    out.tagline = cleanText(payload.tagline, { max: LIMITS.tagline, field: 'tagline' });
  }
  if (payload.description !== undefined) {
    out.description = cleanText(payload.description, { max: LIMITS.siteDescription, field: 'description' });
  }
  if (payload.announcement !== undefined) {
    out.announcement = cleanText(payload.announcement, { max: LIMITS.announcement, field: 'announcement', multiline: true });
  }
  return out;
}

module.exports = {
  LIMITS,
  fail,
  cleanText,
  intId,
  positiveInt,
  normalizeUrl,
  normalizeOfficialUrl,
  normalizeTutorialUrl,
  normalizeTutorialLikes,
  normalizeTutorialCheckedAt,
  normalizeVersionSource,
  normalizeTutorialKind,
  normalizeAudience,
  normalizePricingType,
  normalizeVerificationState,
  normalizeVerifiedAt,
  normalizeSources,
  normalizeTags,
  normalizeBoolean,
  normalizeStatus,
  normalizeSlug,
  normalizeSettings,
};
