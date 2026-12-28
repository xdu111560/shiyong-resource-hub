'use strict';

const { q, transaction } = require('./db');
const { diffFields, recordAudit } = require('./audit');
const { httpError, notFound } = require('./errors');
const { publicFileMeta } = require('./files');
const platforms = require('./platforms');
const {
  attachAdminIcon,
  bindStagedIcon,
  cleanupIconFile,
  discardIconArtifacts,
  iconForResource,
  publicIconUrl,
  iconFileExists,
  removeIcon,
  restoreOriginalIcon,
} = require('./icons');
const {
  cleanText,
  intId,
  normalizeTags,
  normalizeUrl,
  normalizeBoolean,
  normalizeStatus,
  positiveInt,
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
  fail,
} = require('./validate');

const catalog = require('./catalog');
const SELECT_BASE = `
	SELECT r.*, c.name AS category_name, c.slug AS category_slug,
	       f.original_name AS file_name, f.size AS file_size, f.sha256 AS file_sha256, f.ext AS file_ext,
	       ri.file_name AS icon_file, ri.width AS icon_width, ri.height AS icon_height,
	       ri.sha256 AS icon_sha256, ri.source AS icon_source, ri.updated_at AS icon_updated_at,
	       (SELECT COUNT(*) FROM comments cm WHERE cm.resource_id = r.id AND cm.status = 'approved') AS comment_count
	FROM resources r
	LEFT JOIN categories c ON c.id = r.category_id
	LEFT JOIN files f ON f.id = r.file_id
	LEFT JOIN resource_icons ri ON ri.resource_id = r.id
`;

const SORTS = {
  // Square a seeded 31-bit value before pagination. Keep intermediate products within SQLite integers.
  random: '(((r.id * 1103515245 + ?) & 2147483647) * ((r.id * 1103515245 + ?) & 2147483647)) % 2147483647, r.id',
  updated: 'r.updated_at DESC, r.id DESC',
  created: 'r.created_at DESC, r.id DESC',
  name: 'r.name COLLATE NOCASE ASC, r.id ASC',
};

function escapeLike(value) {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function mapResource(row, { detail = false, admin = false } = {}) {
  if (!row) return null;
  const base = {
    id: row.id,
    type: row.type,
    name: row.name,
    summary: row.summary,
    url: row.url,
    platform: row.platform,
    platformLinks: platforms.linksFor(row),
    version: row.version,
    category: row.category_id
      ? { id: row.category_id, name: row.category_name, slug: row.category_slug }
      : null,
    tags: safeTags(row.tags),
    featured: row.featured === 1,
    officialUrl: row.official_url || '',
    versionSource: row.version_source || '',
    tutorial: row.tutorial_url
      ? {
          url: row.tutorial_url,
          title: row.tutorial_title || '',
          author: row.tutorial_author || '',
          likes: row.tutorial_likes === null || row.tutorial_likes === undefined ? null : row.tutorial_likes,
          checkedAt: row.tutorial_checked_at || '',
          kind: row.tutorial_kind || 'tutorial',
        }
      : null,
    audience: safeTags(row.audience),
    recommendation: row.recommendation || '',
    pricing: { type: row.pricing_type || 'unknown', note: row.pricing_note || '' },
    limitations: row.limitations || '',
    verifiedAt: row.verified_at || '',
    verificationState: row.verification_state || 'pending',
    sources: safeSources(row.sources),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    iconUrl: admin ? null : publicIconUrl(row),
    commentCount: Number(row.comment_count || 0),
  };
  if (!admin) base.catalog = catalog.info(row);
  if (detail) base.description = row.description;
  if (admin) {
    /* 只取图标字段：attachAdminIcon 返回的是原始行合并结果，不能整体覆盖已映射字段。 */
    const iconInfo = attachAdminIcon(row);
    base.icon = iconInfo.icon;
    base.iconSource = iconInfo.iconSource;
    base.iconUrl = base.icon && base.icon.available ? base.icon.url : null;
    base.status = row.status;
    base.deletedAt = row.deleted_at || null;
    base.deletedBy = row.deleted_by || '';
    base.categoryId = row.category_id;
    base.fileId = row.file_id;
    base.tutorialUrl = row.tutorial_url || '';
    base.tutorialTitle = row.tutorial_title || '';
    base.tutorialAuthor = row.tutorial_author || '';
    base.tutorialLikes = row.tutorial_likes === undefined ? null : row.tutorial_likes;
    base.tutorialCheckedAt = row.tutorial_checked_at || '';
    base.versionSource = row.version_source || '';
    base.tutorialKind = row.tutorial_kind || '';
    /* O4：本站不再托管安装包，后台也不再暴露附件元数据。 */
    base.fileId = null;
  }
  return base;
}

function auditSnapshot(row) {
  const mapped = mapResource(row, { detail: true, admin: true });
  if (!mapped) return null;
  delete mapped.icon;
  delete mapped.iconUrl;
  return {
    ...mapped,
    pricingType: mapped.pricing ? mapped.pricing.type : 'unknown',
    pricingNote: mapped.pricing ? mapped.pricing.note : '',
  };
}

function safeTags(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.filter((t) => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

function safeSources(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.url === 'string')
      .slice(0, 3)
      .map((item) => ({ url: item.url, label: typeof item.label === 'string' ? item.label : '' }));
  } catch {
    return [];
  }
}

function listResources(params = {}, { admin = false } = {}) {
  const where = [];
  const args = [];
  if (!admin) {
    where.push("r.status = 'published'");
    where.push('r.deleted_at IS NULL');
  } else {
    const deleted = String(params.deleted || '');
    if (deleted === '1' || deleted === 'trash') where.push('r.deleted_at IS NOT NULL');
    else if (deleted === 'all') { /* 包含回收站 */ }
    else where.push('r.deleted_at IS NULL');
    if (params.status && params.status !== 'all') {
      if (params.status !== 'draft' && params.status !== 'published') throw fail('状态筛选无效', 'status');
      where.push('r.status = ?');
      args.push(params.status);
    }
  }
  if (params.type) {
    if (params.type !== 'website' && params.type !== 'software') throw fail('type 只能是 website 或 software', 'type');
    where.push('r.type = ?');
    args.push(params.type);
  }
  if (!admin && (params.sub || params.traits)) {
    const flags = String(params.traits || '').split(',').filter(Boolean);
    if (flags.some(f=> !['free','open','guest','zh'].includes(f)) || String(params.sub||'').length>40) throw fail('筛选条件无效','traits');
    const ids = catalog.index(q,params.type).filter(r=>
      (!params.sub || r.sub===params.sub) &&
      flags.every(f=> f==='free' ? ['free','freemium'].includes(r.pricing_type) : r[f])
    ).map(r=>r.id);
    where.push('r.id IN (SELECT value FROM json_each(?))');
    args.push(JSON.stringify(ids));
  }
  if (params.platform) {
    if (typeof params.platform !== 'string' || !Object.hasOwn(platforms.LABELS, params.platform)) {
      throw fail('平台筛选无效', 'platform');
    }
    where.push("r.type='software' AND (EXISTS (SELECT 1 FROM resource_platforms rp WHERE rp.resource_id=r.id AND rp.platform=?) OR (NOT EXISTS (SELECT 1 FROM resource_platforms rp WHERE rp.resource_id=r.id) AND r.platform=?))");
    args.push(params.platform, params.platform);
  }
  if (params.category !== undefined && params.category !== null && params.category !== '') {
    if (/^[0-9]+$/.test(String(params.category))) {
      where.push('r.category_id = ?');
      args.push(Number(params.category));
    } else {
      where.push('c.slug = ?');
      args.push(String(params.category).slice(0, 60));
    }
  }
  if (params.featured === '1' || params.featured === 'true' || params.featured === true) {
    where.push('r.featured = 1');
  }
  const keyword = cleanText(params.q, { max: 80, field: 'q' });
  const discovery = require('./discovery');
  let relevance = '';
  const rankArgs = [];
  if (keyword) {
    const words = admin ? [keyword] : discovery.terms(keyword);
    const match = field => words.map(word => {
      args.push('%' + escapeLike(word) + '%');
      // “上传文件” describes an upload control, not necessarily device transfer.
      const source = word === '传文件' ? "replace("+field+",'上传文件','')" : field;
      return source + " LIKE ? ESCAPE '\\'";
    }).join(' OR ');
    where.push('(' + ['r.name','r.summary','r.description','r.tags'].map(match).join(' OR ') + ')');
    if (!admin && (!params.sort || params.sort === 'random')) {
      relevance = 'CASE WHEN r.name = ? COLLATE NOCASE THEN 0 WHEN ' +
        words.map(() => "r.name LIKE ? ESCAPE '\\'").join(' OR ') + ' THEN 1 WHEN ' +
        words.map(() => "r.tags LIKE ? ESCAPE '\\'").join(' OR ') + ' THEN 2 WHEN ' +
        words.map(() => "r.summary LIKE ? ESCAPE '\\'").join(' OR ') + ' THEN 3 ELSE 4 END, ';
      const patterns = words.map(w => '%'+escapeLike(w)+'%');
      rankArgs.push(keyword, ...patterns, ...patterns, ...patterns);
    }
  }
  if (!admin && params.topic) {
    const topic = discovery.topics.get(params.topic);
    if (!topic) throw fail('合集不存在', 'topic');
    const clauses = [];
    const cats = (discovery.topicCategories && discovery.topicCategories.get(params.topic)) || [];
    for (const slug of cats) {
      args.push(slug);
      clauses.push('c.slug = ?');
    }
    for (const term of topic.slice(1)) {
      args.push(term, term);
      clauses.push('(instr(lower(r.name),lower(?)) > 0 OR instr(lower(r.tags),lower(?)) > 0)');
    }
    where.push('(' + clauses.join(' OR ') + ')');
  }
  if (!admin && params.omitFeatured === '1') {
    where.push("r.id NOT IN (SELECT id FROM resources WHERE featured=1 AND status='published' AND deleted_at IS NULL ORDER BY updated_at DESC,id DESC LIMIT 6)");
  }
  if (params.sort !== undefined && params.sort !== '' && (!Object.hasOwn(SORTS, params.sort) || (admin && params.sort === 'random'))) {
    throw fail('排序参数只能是 updated、created 或 name', 'sort');
  }
  if (params.pageSize !== undefined && params.pageSize !== '') {
    const size = Number(params.pageSize);
    if (!Number.isInteger(size) || size < 1 || size > 50) throw fail('每页数量必须是 1 到 50 之间的整数', 'pageSize');
  }
  if (params.page !== undefined && params.page !== '') {
    const pageNumber = Number(params.page);
    if (!Number.isInteger(pageNumber) || pageNumber < 1) throw fail('页码必须是从 1 开始的整数', 'page');
  }
  const sortKey = params.sort || 'updated';
  if (sortKey === 'random') {
    const seed = Number(params.seed) >>> 0;
    rankArgs.push(seed, seed);
  }
  const pageSize = Math.min(50, Math.max(1, Number.parseInt(String(params.pageSize || (admin ? '20' : '12')), 10) || (admin ? 20 : 12)));
  const page = Math.max(1, Number.parseInt(String(params.page || '1'), 10) || 1);
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const iconFilter = admin ? String(params.icon || '') : '';
  if (iconFilter && iconFilter !== 'all' && iconFilter !== 'configured' && iconFilter !== 'missing') {
    throw fail('图标筛选只能是 all、configured 或 missing', 'icon');
  }
  if (iconFilter === 'configured' || iconFilter === 'missing') {
    // 可用性需要检查磁盘文件，先取出筛选集合再在服务端内存里分页；后台数据量有限。
    const allRows = q.all(`${SELECT_BASE} ${whereSql} ORDER BY ${SORTS[sortKey]}`, ...args);
    const filtered = allRows.filter((row) => {
      const has = Boolean(row.icon_file) && iconFileExists(row.icon_file);
      return iconFilter === 'configured' ? has : !has;
    });
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const start = (page - 1) * pageSize;
    const rows = filtered.slice(start, start + pageSize);
    return {
      items: rows.map((row) => mapResource(row, { detail: false, admin })),
      total,
      page,
      pageSize,
      totalPages,
      sort: sortKey,
    };
  }
  const total = q.get(`SELECT COUNT(*) AS n FROM resources r LEFT JOIN categories c ON c.id = r.category_id ${whereSql}`, ...args).n;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const rows = q.all(
    `${SELECT_BASE} ${whereSql} ORDER BY ${relevance}${SORTS[sortKey]} LIMIT ? OFFSET ?`,
    ...args, ...rankArgs,
    pageSize,
    (page - 1) * pageSize
  );
  return {
    items: rows.map((row) => mapResource(row, { detail: false, admin })),
    total,
    page,
    pageSize,
    totalPages,
    sort: sortKey,
  };
}

function getResourceRow(id) {
  return q.get(`${SELECT_BASE} WHERE r.id = ?`, id);
}

function getPublicResource(rawId) {
  const id = intId(rawId);
  const row = getResourceRow(id);
  if (!row || row.status !== 'published' || row.deleted_at) throw notFound('资源不存在或尚未发布');
  return mapResource(row, { detail: true });
}

function getAdminResource(rawId) {
  const id = intId(rawId);
  const row = getResourceRow(id);
  if (!row) throw notFound('资源不存在');
  return mapResource(row, { detail: true, admin: true });
}

function validateResourcePayload(payload, { partial = false, existing = null } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw fail('请求体必须是 JSON 对象');
  }
  const out = {};
  const has = (key) => Object.prototype.hasOwnProperty.call(payload, key);
  const merged = existing ? { ...existing } : {};

  const type = has('type') ? payload.type : merged.type;
  if (type !== 'website' && type !== 'software') throw fail('type 只能是 website 或 software', 'type');
  out.type = type;
  if (has('platformLinks')) {
    out.platformLinks = platforms.normalizeLinks(payload.platformLinks);
    if (type === 'website' && out.platformLinks.length) throw fail('网站不需要软件平台入口', 'platformLinks');
    if (type === 'software' && !out.platformLinks.length) throw fail('请至少选择一个平台入口', 'platformLinks');
    if (type === 'software') payload = { ...payload, platform: existing?.type === 'software' ? existing.platform : out.platformLinks[0].platform === 'android' ? 'android' : 'windows' };
  }

  out.name = has('name') || !partial ? cleanText(payload.name, { max: 80, field: 'name', required: true }) : undefined;
  out.summary = has('summary') || !partial ? cleanText(payload.summary, { max: 200, field: 'summary', required: true }) : undefined;
  out.description = has('description') || !partial
    ? cleanText(payload.description, { max: 20000, field: 'description', multiline: true })
    : undefined;

  const urlRequired = type === 'website';
  out.url = has('url') || !partial
    ? normalizeUrl(payload.url, { required: urlRequired, field: 'url' })
    : undefined;

  if (type === 'software') {
    const platform = has('platform') ? payload.platform : merged.platform;
    if (platform !== 'android' && platform !== 'windows') {
      throw fail('软件必须选择平台 android 或 windows', 'platform');
    }
    out.platform = platform;
    out.version = has('version') || !partial ? cleanText(payload.version, { max: 40, field: 'version' }) : undefined;
  } else {
    out.platform = null;
    out.version = has('version') || !partial ? cleanText(payload.version, { max: 40, field: 'version' }) : undefined;
  }

  if (has('categoryId') || !partial) {
    const raw = payload.categoryId;
    if (raw === undefined || raw === null || raw === '' || raw === 'null') {
      out.categoryId = null;
    } else {
      const id = Number.parseInt(String(raw), 10);
      if (!Number.isInteger(id) || id <= 0) throw fail('categoryId 无效', 'categoryId');
      const cat = q.get('SELECT id FROM categories WHERE id = ?', id);
      if (!cat) throw fail('分类不存在', 'categoryId');
      out.categoryId = id;
    }
  }

  if (has('officialUrl') || !partial) out.officialUrl = normalizeOfficialUrl(payload.officialUrl);
  if (has('tutorialUrl') || !partial) {
    out.tutorialUrl = normalizeTutorialUrl(payload.tutorialUrl);
    if (out.tutorialUrl === '') {
      // 教程链接清空时，标题/作者/点赞/核查时间一并清空，避免留下孤立字段。
      out.tutorialTitle = '';
      out.tutorialAuthor = '';
      out.tutorialLikes = null;
      out.tutorialCheckedAt = '';
      out.tutorialKind = '';
    }
  }
  if (has('versionSource') || !partial) out.versionSource = normalizeVersionSource(payload.versionSource);
  if (has('tutorialTitle') || !partial) {
    out.tutorialTitle = cleanText(payload.tutorialTitle, { max: 120, field: 'tutorialTitle' });
  }
  if (has('tutorialAuthor') || !partial) {
    out.tutorialAuthor = cleanText(payload.tutorialAuthor, { max: 80, field: 'tutorialAuthor' });
  }
  if (has('tutorialLikes') || !partial) out.tutorialLikes = normalizeTutorialLikes(payload.tutorialLikes);
  if (has('tutorialCheckedAt') || !partial) {
    out.tutorialCheckedAt = normalizeTutorialCheckedAt(payload.tutorialCheckedAt);
  }
  if (has('tutorialKind') || !partial) {
    out.tutorialKind = normalizeTutorialKind(payload.tutorialKind);
  }
  if (has('audience') || !partial) out.audience = normalizeAudience(payload.audience);
  if (has('recommendation') || !partial) out.recommendation = cleanText(payload.recommendation, { max: 200, field: 'recommendation' });
  if (has('pricingType') || !partial) out.pricingType = normalizePricingType(payload.pricingType);
  if (has('pricingNote') || !partial) out.pricingNote = cleanText(payload.pricingNote, { max: 200, field: 'pricingNote' });
  if (has('limitations') || !partial) out.limitations = cleanText(payload.limitations, { max: 240, field: 'limitations' });
  if (has('verifiedAt') || !partial) out.verifiedAt = normalizeVerifiedAt(payload.verifiedAt);
  if (has('verificationState') || !partial) out.verificationState = normalizeVerificationState(payload.verificationState);
  if (has('sources') || !partial) out.sources = normalizeSources(payload.sources);

  if (has('tags') || !partial) out.tags = normalizeTags(payload.tags);
  if (has('featured') || !partial) out.featured = normalizeBoolean(payload.featured, 'featured');
  if (has('status') || !partial) out.status = normalizeStatus(payload.status, existing ? existing.status : 'draft');

  if (out.type === 'website' && out.fileExt) throw fail('网站资源不能绑定安装包', 'fileId');

  if (out.status === 'published') {
    if (out.type === 'website' && !(out.url || merged.url)) throw fail('发布网站资源前需要填写网址', 'url');
    if (out.type === 'software' && !(out.officialUrl || merged.officialUrl)) {
      throw fail('发布软件资源前需要填写官方下载地址', 'officialUrl');
    }
  }
  const finalState = out.verificationState !== undefined ? out.verificationState : merged.verificationState || 'pending';
  const finalDate = out.verifiedAt !== undefined ? out.verifiedAt : merged.verifiedAt || '';
  if ((finalState === 'verified' || finalState === 'partial') && !finalDate) {
    throw fail('已核验或部分核验必须填写核验日期', 'verifiedAt');
  }
  const finalSources = out.sources !== undefined ? out.sources : merged.sources || [];
  if ((finalState === 'verified' || finalState === 'partial') && (!Array.isArray(finalSources) || finalSources.length === 0)) {
    throw fail('已核验或部分核验必须提供第一方来源', 'sources');
  }
  return out;
}

function iconSummary(resourceId) {
  const icon = iconForResource(resourceId);
  if (!icon) return null;
  return {
    fileId: icon.file_name,
    sha256: icon.sha256,
    width: icon.width,
    height: icon.height,
    bytes: icon.bytes,
    source: icon.source,
    origin: icon.source_url ? {url:icon.source_url,page:icon.source_page,fetchedAt:icon.fetched_at} : null,
  };
}

function createResource(payload, meta = {}) {
  const data = validateResourcePayload(payload, { partial: false });
  const now = new Date().toISOString();
  let createdIcon = null;
  try {
  return transaction(() => {
  const result = q.run(
    `INSERT INTO resources (type, name, summary, description, url, platform, version, category_id, tags, featured, status, file_id,
		                         official_url, tutorial_url, tutorial_title, tutorial_author, tutorial_likes, tutorial_checked_at, version_source, tutorial_kind,
		                         audience, recommendation, pricing_type, pricing_note, limitations, verified_at, verification_state, sources,
		                         created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    data.type,
    data.name,
    data.summary,
    data.description,
    data.url,
    data.platform,
    data.version || '',
    data.categoryId,
    JSON.stringify(data.tags || []),
    data.featured ? 1 : 0,
    data.status,
    null,
    data.officialUrl || '',
    data.tutorialUrl || '',
    data.tutorialUrl ? data.tutorialTitle || '' : '',
    data.tutorialUrl ? data.tutorialAuthor || '' : '',
    data.tutorialUrl ? data.tutorialLikes ?? null : null,
    data.tutorialUrl ? data.tutorialCheckedAt || '' : '',
    data.versionSource || '',
    data.tutorialUrl ? data.tutorialKind || 'tutorial' : '',
    JSON.stringify(data.audience || []),
    data.recommendation || '',
    data.pricingType || 'unknown',
    data.pricingNote || '',
    data.limitations || '',
    data.verifiedAt || '',
    data.verificationState || 'pending',
    JSON.stringify(data.sources || []),
    now,
    now
  );
  const id = Number(result.lastInsertRowid);
  if (data.platformLinks) platforms.syncLinks(id, data.platformLinks);
  if (meta.iconToken) {
    bindStagedIcon(id, meta.iconToken, 'uploaded', meta.actor || 'system');
    createdIcon = { fileName: `${meta.iconToken}.webp`, token: meta.iconToken };
  }
  const after = auditSnapshot(getResourceRow(id));
  const changes = diffFields({}, after);
  if (meta.iconToken) changes.icon = { before: null, after: iconSummary(id) };
  recordAudit({ resourceId: id, actor: meta.actor || 'system', actorType: meta.actorType || 'admin', source: meta.source || 'admin', action: 'create', changes });
  return getAdminResource(id);
  });
  } catch (err) {
    // 事务回滚后 DB 里没有新绑定，回收刚移入的文件与该 token 的 staging 残留。
    if (createdIcon) discardIconArtifacts(createdIcon.fileName, createdIcon.token);
    throw err;
  }
}

function updateResource(rawId, payload, meta = {}) {
  const id = intId(rawId);
  const existing = getResourceRow(id);
  if (!existing) throw notFound('资源不存在');
  const before = auditSnapshot(existing);
  const data = validateResourcePayload(payload, { partial: true, existing: before });
  const fields = [];
  const args = [];
  const mapping = {
    type: 'type', name: 'name', summary: 'summary', description: 'description', url: 'url',
    platform: 'platform', version: 'version', categoryId: 'category_id', featured: 'featured',
    status: 'status', officialUrl: 'official_url', tutorialUrl: 'tutorial_url',
    tutorialTitle: 'tutorial_title', tutorialAuthor: 'tutorial_author', tutorialLikes: 'tutorial_likes',
    tutorialCheckedAt: 'tutorial_checked_at', versionSource: 'version_source', tutorialKind: 'tutorial_kind',
    recommendation: 'recommendation', pricingType: 'pricing_type', pricingNote: 'pricing_note',
    limitations: 'limitations', verifiedAt: 'verified_at', verificationState: 'verification_state',
  };
  for (const [key, column] of Object.entries(mapping)) {
    if (data[key] !== undefined) {
      fields.push(`${column} = ?`);
      if (key === 'featured') args.push(data[key] ? 1 : 0);
      else args.push(data[key]);
    }
  }
  if (data.tags !== undefined) { fields.push('tags = ?'); args.push(JSON.stringify(data.tags)); }
  if (data.audience !== undefined) { fields.push('audience = ?'); args.push(JSON.stringify(data.audience)); }
  if (data.sources !== undefined) { fields.push('sources = ?'); args.push(JSON.stringify(data.sources)); }
  const iconAction = String(payload.iconAction || '');
  if (iconAction && iconAction !== 'remove' && iconAction !== 'restore') {
    throw fail('图标操作只能是 remove、restore 或留空', 'iconAction');
  }
  const wantsIcon = Boolean(meta.iconToken) || iconAction === 'remove' || iconAction === 'restore';
  if (fields.length === 0 && !wantsIcon && data.platformLinks === undefined) return getAdminResource(id);
  if (fields.length) {
    fields.push('updated_at = ?');
    args.push(new Date().toISOString());
    args.push(id);
  }
  let oldFile = null;
  let createdIcon = null;
  let result;
  try {
  result = transaction(() => {
    if (fields.length) q.run(`UPDATE resources SET ${fields.join(', ')} WHERE id = ?`, ...args);
    if (data.type === 'website') platforms.syncLinks(id, []);
    else if (data.platformLinks !== undefined) platforms.syncLinks(id, data.platformLinks);
    const iconBefore = iconSummary(id);
    if (meta.iconToken) {
      const previous = bindStagedIcon(id, meta.iconToken, 'uploaded', meta.actor || 'system');
      oldFile = previous ? previous.file_name : null;
      createdIcon = { fileName: `${meta.iconToken}.webp`, token: meta.iconToken };
    } else if (iconAction === 'remove') {
      const previous = removeIcon(id);
      oldFile = previous ? previous.file_name : null;
    } else if (iconAction === 'restore') {
      const previous = restoreOriginalIcon(id);
      oldFile = previous ? previous.file_name : null;
    }
    const after = auditSnapshot(getResourceRow(id));
    const changes = diffFields(before, after);
    const iconAfter = iconSummary(id);
    if (JSON.stringify(iconBefore) !== JSON.stringify(iconAfter)) {
      changes.icon = { before: iconBefore, after: iconAfter };
    }
    if (Object.keys(changes).length) {
      let action = 'update';
      if (changes.status) action = changes.status.after === 'published' ? 'publish' : 'unpublish';
      recordAudit({
        resourceId: id,
        actor: meta.actor || 'system',
        actorType: meta.actorType || 'admin',
        source: meta.source || 'admin',
        action,
        changes,
      });
    }
    return getAdminResource(id);
  });
  } catch (err) {
    if (createdIcon) discardIconArtifacts(createdIcon.fileName, createdIcon.token);
    throw err;
  }
  if (oldFile) cleanupIconFile(oldFile);
  return result;
}

function deleteResource(rawId, meta = {}) {
  const id = intId(rawId);
  const row = getResourceRow(id);
  if (!row) throw notFound('资源不存在');
  if (row.deleted_at) throw httpError(409, 'ALREADY_TRASHED', '资源已在回收站');
  return transaction(() => {
    const now = new Date().toISOString();
    q.run('UPDATE resources SET deleted_at = ?, deleted_by = ?, updated_at = ? WHERE id = ?', now, meta.actor || 'system', now, id);
    recordAudit({
      resourceId: id,
      actor: meta.actor || 'system',
      actorType: meta.actorType || 'admin',
      source: meta.source || 'admin',
      action: 'trash',
      changes: { deletedAt: { before: null, after: now } },
    });
    return { id, deleted: true, deletedAt: now };
  });
}

function restoreResource(rawId, meta = {}) {
  const id = intId(rawId);
  const row = getResourceRow(id);
  if (!row) throw notFound('资源不存在');
  if (!row.deleted_at) throw httpError(409, 'NOT_TRASHED', '资源不在回收站');
  return transaction(() => {
    const now = new Date().toISOString();
    q.run("UPDATE resources SET deleted_at = NULL, deleted_by = '', status = 'draft', updated_at = ? WHERE id = ?", now, id);
    recordAudit({
      resourceId: id,
      actor: meta.actor || 'system',
      actorType: meta.actorType || 'admin',
      source: meta.source || 'admin',
      action: 'restore',
      changes: { status: { before: row.status, after: 'draft' }, deletedAt: { before: row.deleted_at, after: null } },
    });
    return getAdminResource(id);
  });
}

function listCategories({ withCounts = false } = {}) {
  const rows = q.all('SELECT id, name, slug, sort_order, created_at FROM categories ORDER BY sort_order ASC, id ASC');
  const counts = withCounts
    ? new Map(
        q
          .all("SELECT category_id, COUNT(*) AS n FROM resources WHERE status = 'published' AND deleted_at IS NULL GROUP BY category_id")
          .map((row) => [row.category_id, row.n])
      )
    : null;
  return rows.map((row) => {
    const item = { id: row.id, name: row.name, slug: row.slug, sortOrder: row.sort_order };
    if (counts) item.count = counts.get(row.id) || 0;
    return item;
  });
}

function stats() {
  const byStatus = q.all('SELECT status, COUNT(*) AS n FROM resources WHERE deleted_at IS NULL GROUP BY status');
  const byType = q.all('SELECT type, COUNT(*) AS n FROM resources WHERE deleted_at IS NULL GROUP BY type');
  const map = (rows, key) => Object.fromEntries(rows.map((r) => [r[key], r.n]));
  return {
    resources: {
      total: q.get('SELECT COUNT(*) AS n FROM resources WHERE deleted_at IS NULL').n,
      trash: q.get('SELECT COUNT(*) AS n FROM resources WHERE deleted_at IS NOT NULL').n,
      published: map(byStatus, 'status').published || 0,
      draft: map(byStatus, 'status').draft || 0,
      websites: map(byType, 'type').website || 0,
      software: map(byType, 'type').software || 0,
      featured: q.get("SELECT COUNT(*) AS n FROM resources WHERE featured = 1 AND status = 'published' AND deleted_at IS NULL").n,
    },
    categories: q.get('SELECT COUNT(*) AS n FROM categories').n,
    files: q.get('SELECT COUNT(*) AS n FROM files').n,
    storageBytes: q.get('SELECT COALESCE(SUM(size),0) AS n FROM files').n,
  };
}

module.exports = {
  SORTS,
  mapResource,
  listResources,
  getResourceRow,
  getPublicResource,
  getAdminResource,
  validateResourcePayload,
  createResource,
  updateResource,
  deleteResource,
  restoreResource,
  listCategories,
  stats,
  safeTags,
  escapeLike,
};
