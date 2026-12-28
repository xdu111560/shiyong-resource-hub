'use strict';
const { q, transaction } = require('./db');
const { getPublicResource } = require('./resources');
const { recordAudit } = require('./audit');
const { cleanText, intId } = require('./validate');
const { httpError } = require('./errors');
const KINDS = { link: '链接打不开', content: '介绍有误', platform: '平台或版本有误', other: '其他问题' };
function pageInfo(params, total) {
  const pages = Math.max(1, Math.ceil(total / 12));
  const requested = Number(params.page || 1);
  if (!Number.isSafeInteger(requested) || requested < 1) throw httpError(400, 'INVALID_PAGE', '页码无效');
  const page = Math.min(pages, requested);
  return { total, page, pageSize: 12, totalPages: pages, offset: (page - 1) * 12 };
}
function favorite(visitor, resourceId, enabled) {
  const id = intId(resourceId);
  return transaction(() => {
    if (!enabled) { q.run('DELETE FROM visitor_favorites WHERE visitor_id=? AND resource_id=?', visitor.id, id); return { favorite: false }; }
    const resource = getPublicResource(id);
    if (q.get('SELECT 1 FROM visitor_favorites WHERE visitor_id=? AND resource_id=?', visitor.id, id)) return { favorite: true };
    if (q.get('SELECT COUNT(*) n FROM visitor_favorites WHERE visitor_id=?', visitor.id).n >= 500) throw httpError(429, 'FAVORITES_LIMIT', '最多收藏500条，请先整理已有收藏');
    q.run('INSERT INTO visitor_favorites(visitor_id,resource_id,saved_name,created_at) VALUES(?,?,?,?)', visitor.id, id, resource.name, new Date().toISOString());
    return { favorite: true };
  });
}
function listFavoriteIds(visitorId) {
  const rows = q.all('SELECT resource_id FROM visitor_favorites WHERE visitor_id=?', visitorId);
  return { ids: rows.map((row) => row.resource_id) };
}
function listFavorites(visitorId, params) {
  const info = pageInfo(params, q.get('SELECT COUNT(*) n FROM visitor_favorites WHERE visitor_id=?', visitorId).n);
  const rows = q.all('SELECT f.*,r.status,r.deleted_at FROM visitor_favorites f JOIN resources r ON r.id=f.resource_id WHERE f.visitor_id=? ORDER BY f.created_at DESC,f.resource_id DESC LIMIT 12 OFFSET ?', visitorId, info.offset);
  return { ...info, items: rows.map(row => row.status === 'published' && !row.deleted_at ? { ...getPublicResource(row.resource_id), available: true } : { id: row.resource_id, name: row.saved_name, available: false }) };
}
function createReport(visitor, resourceId, payload) {
  const resource = getPublicResource(resourceId);
  if (typeof payload.kind !== 'string' || !Object.hasOwn(KINDS, payload.kind)) throw httpError(400, 'REPORT_KIND', '请选择问题类型');
  const body = cleanText(payload.body, { required: true, max: 1000, multiline: true, field: 'body' });
  if (body.length < 5) throw httpError(400, 'REPORT_BODY', '请至少填写5个字，帮助我们定位问题');
  return transaction(() => {
    if (q.get("SELECT id FROM resource_reports WHERE visitor_id=? AND resource_id=? AND status IN ('pending','working')", visitor.id, resource.id)) throw httpError(409, 'REPORT_PENDING', '这个资源已有你的待处理反馈，可到“我的反馈”查看进度');
    if (q.get('SELECT COUNT(*) n FROM resource_reports WHERE visitor_id=? AND created_at>=?', visitor.id, new Date(Date.now() - 3600000).toISOString()).n >= 5) throw httpError(429, 'REPORT_RATE', '每小时最多提交5条反馈，请稍后再试');
    if (q.get("SELECT COUNT(*) n FROM resource_reports WHERE status IN ('pending','working')").n >= 1000) throw httpError(503, 'REPORT_QUEUE', '反馈队列暂满，请稍后再试');
    const now = new Date().toISOString();
    const result = q.run('INSERT INTO resource_reports(visitor_id,resource_id,saved_name,kind,body,created_at,updated_at) VALUES(?,?,?,?,?,?,?)', visitor.id, resource.id, resource.name, payload.kind, body, now, now);
    return { id: Number(result.lastInsertRowid), status: 'pending' };
  });
}
function listReports(params, visitorId) {
  const clauses = [], args = [];
  if (visitorId) { clauses.push('visitor_id=?'); args.push(visitorId); }
  if (params.status) {
    if (!['pending','working','resolved','declined'].includes(params.status)) throw httpError(400, 'REPORT_STATUS', '处理状态无效');
    clauses.push('status=?');args.push(params.status);
  }
  const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
  const info = pageInfo(params, q.get('SELECT COUNT(*) n FROM resource_reports' + where, ...args).n);
  const rows = q.all('SELECT id,resource_id,saved_name,kind,body,status,reply,created_at,updated_at FROM resource_reports' + where + ' ORDER BY id DESC LIMIT 12 OFFSET ?', ...args, info.offset);
  return { ...info, items: rows.map(row => {
    const publicRow = q.get("SELECT id FROM resources WHERE id=? AND status='published' AND deleted_at IS NULL", row.resource_id);
    return { id: row.id, resourceId: publicRow ? row.resource_id : null, name: row.saved_name, kind: row.kind, body: row.body, status: row.status, reply: row.reply, createdAt: row.created_at, version: row.updated_at };
  }) };
}
function reviewReport(id, payload, actor) {
  id = intId(id);
  return transaction(() => {
    const old = q.get('SELECT * FROM resource_reports WHERE id=?', id);
    if (!old) throw httpError(404, 'REPORT_NOT_FOUND', '反馈不存在');
    if (!['pending','working','resolved','declined'].includes(payload.status)) throw httpError(400, 'REPORT_STATUS', '处理状态无效');
    if (payload.version !== old.updated_at) throw httpError(409, 'REPORT_CONFLICT', '反馈已被其他操作更新，请刷新后重试');
    const reply = cleanText(payload.reply, { max: 500, multiline: true, field: 'reply' });
    if (['resolved','declined'].includes(payload.status) && !reply) throw httpError(400, 'REPORT_REPLY', '完成处理时请填写结果说明');
    const now = new Date(Math.max(Date.now(), Date.parse(old.updated_at) + 1)).toISOString();
    q.run('UPDATE resource_reports SET status=?,reply=?,updated_at=? WHERE id=?', payload.status, reply, now, id);
    recordAudit({ resourceId: old.resource_id, actor, source: 'admin', action: 'report.review', changes: { reportId: id, status: { before: old.status, after: payload.status }, reply: { before: old.reply, after: reply } } });
    return { ok: true };
  });
}

// ---------- R2.3 用户评分（1–5 星，同一身份每资源仅 1 条，少于 3 人不公布均分） ----------
const RATING_MIN_COUNT = 3;

function getRatingSummary(resourceId, visitorId = null) {
  const id = intId(resourceId);
  getPublicResource(id);
  const stats = q.get(
    `SELECT COUNT(*) AS n, AVG(rt.score) AS avg_score
       FROM resource_ratings rt
       JOIN visitors v ON v.id = rt.visitor_id
      WHERE rt.resource_id = ? AND v.status = 'active'`,
    id
  );
  const count = Number(stats && stats.n) || 0;
  const sufficient = count >= RATING_MIN_COUNT;
  const average = sufficient ? Math.round(Number(stats.avg_score) * 10) / 10 : null;
  let myScore = null;
  if (visitorId) {
    const mine = q.get('SELECT score FROM resource_ratings WHERE visitor_id = ? AND resource_id = ?', visitorId, id);
    if (mine) myScore = Number(mine.score);
  }
  return {
    resourceId: id,
    count,
    minCount: RATING_MIN_COUNT,
    sufficient,
    average,
    myScore,
  };
}

function rateResource(visitor, resourceId, rawScore) {
  const id = intId(resourceId);
  const score = Number(rawScore);
  if (!Number.isInteger(score) || score < 1 || score > 5) {
    throw httpError(400, 'INVALID_RATING', '评分必须是 1 到 5 之间的整数');
  }
  return transaction(() => {
    getPublicResource(id);
    const now = new Date().toISOString();
    q.run(
      `INSERT INTO resource_ratings (visitor_id, resource_id, score, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(visitor_id, resource_id) DO UPDATE SET score = excluded.score, updated_at = excluded.updated_at`,
      visitor.id,
      id,
      score,
      now,
      now
    );
    return getRatingSummary(id, visitor.id);
  });
}

function unrateResource(visitor, resourceId) {
  const id = intId(resourceId);
  return transaction(() => {
    getPublicResource(id);
    q.run('DELETE FROM resource_ratings WHERE visitor_id = ? AND resource_id = ?', visitor.id, id);
    return getRatingSummary(id, visitor.id);
  });
}

// ---------- R2.4 个性化偏好与「为你推荐」（仅显式偏好 + 已有收藏，绝不采集设备指纹） ----------
const VALID_PLATFORMS = ['windows', 'macos', 'linux', 'android', 'ios'];
const PLATFORM_LABELS = { windows: 'Windows', macos: 'macOS', linux: 'Linux', android: 'Android', ios: 'iOS' };
const GOALS = {
  office: { label: '日常办公', re: /办公|文档|PDF|笔记|效率|翻译|表格|二维码|热榜|剪贴板|搜索/i },
  dev: { label: '编程开发', re: /开发|代码|终端|Git|API|数据库|编程|调试|正则|JSON|容器|模型|AI/i },
  design: { label: '画图设计', re: /设计|画图|绘图|白板|流程图|配色|图标|矢量|修图|UI|3D|壁纸/i },
  media: { label: '影音创作', re: /视频|剪辑|录屏|音频|音乐|白噪音|播客|截图|图片|播放|转码/i },
  study: { label: '学习研究', re: /学习|文献|单词|记忆|电子书|数学|历史|知识|教程|健身|科研/i },
  play: { label: '休闲解压', re: /游戏|解压|摸鱼|互动|街机|棋|像素|益智|电台|全景/i },
  privacy: { label: '隐私安全', re: /隐私|加密|密码|开源|离线|本地|安全|局域网|验证/i },
};

function parseJsonArray(raw) {
  try {
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function getPreferences(visitorId) {
  const row = q.get('SELECT * FROM visitor_preferences WHERE visitor_id = ?', visitorId);
  if (!row) {
    return {
      configured: false,
      enabled: true,
      platforms: [],
      categories: [],
      goals: [],
      freeOnly: false,
      updatedAt: null,
    };
  }
  const platforms = parseJsonArray(row.platforms).filter((p) => VALID_PLATFORMS.includes(p));
  const categories = parseJsonArray(row.categories).map(String).filter(Boolean);
  const goals = parseJsonArray(row.goals).filter((g) => Object.hasOwn(GOALS, g));
  const freeOnly = Boolean(row.free_only);
  const configured = Boolean(platforms.length || categories.length || goals.length || freeOnly);
  return {
    configured,
    enabled: Boolean(row.enabled),
    platforms,
    categories,
    goals,
    freeOnly,
    updatedAt: row.updated_at || null,
  };
}

function savePreferences(visitor, payload = {}) {
  const existing = getPreferences(visitor.id);
  const enabled = payload.enabled === undefined ? existing.enabled : Boolean(payload.enabled);
  const freeOnly = payload.freeOnly === undefined ? existing.freeOnly : Boolean(payload.freeOnly);

  let platforms = existing.platforms;
  if (payload.platforms !== undefined) {
    if (!Array.isArray(payload.platforms) || payload.platforms.length > VALID_PLATFORMS.length) {
      throw httpError(400, 'INVALID_PREFS', '平台偏好格式无效');
    }
    platforms = [...new Set(payload.platforms.map((p) => String(p).toLowerCase()).filter((p) => VALID_PLATFORMS.includes(p)))];
  }

  let categories = existing.categories;
  if (payload.categories !== undefined) {
    if (!Array.isArray(payload.categories) || payload.categories.length > 10) {
      throw httpError(400, 'INVALID_PREFS', '兴趣分类格式无效');
    }
    const validSlugs = new Set(q.all('SELECT slug FROM categories').map((c) => c.slug));
    categories = [...new Set(payload.categories.map(String).filter((s) => validSlugs.has(s)))];
  }

  let goals = existing.goals;
  if (payload.goals !== undefined) {
    if (!Array.isArray(payload.goals) || payload.goals.length > Object.keys(GOALS).length) {
      throw httpError(400, 'INVALID_PREFS', '用途偏好格式无效');
    }
    goals = [...new Set(payload.goals.map(String).filter((g) => Object.hasOwn(GOALS, g)))];
  }

  const now = new Date().toISOString();
  q.run(
    `INSERT INTO visitor_preferences (visitor_id, enabled, platforms, categories, goals, free_only, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(visitor_id) DO UPDATE SET
       enabled = excluded.enabled,
       platforms = excluded.platforms,
       categories = excluded.categories,
       goals = excluded.goals,
       free_only = excluded.free_only,
       updated_at = excluded.updated_at`,
    visitor.id,
    enabled ? 1 : 0,
    JSON.stringify(platforms),
    JSON.stringify(categories),
    JSON.stringify(goals),
    freeOnly ? 1 : 0,
    now
  );
  return getPreferences(visitor.id);
}

function resetPreferences(visitor) {
  q.run('DELETE FROM visitor_preferences WHERE visitor_id = ?', visitor.id);
  return getPreferences(visitor.id);
}

function getPersonalRecommendations(visitor, { limit = 6 } = {}) {
  const prefs = getPreferences(visitor.id);
  const favRows = q.all(
    `SELECT f.resource_id, r.name, r.category_id, r.tags, c.name AS cat_name
       FROM visitor_favorites f
       JOIN resources r ON r.id = f.resource_id
       LEFT JOIN categories c ON c.id = r.category_id
      WHERE f.visitor_id = ? AND r.status = 'published' AND r.deleted_at IS NULL
      ORDER BY f.created_at DESC`,
    visitor.id
  );
  const favIds = new Set(favRows.map((r) => Number(r.resource_id)));

  if (!prefs.enabled) {
    return {
      active: false,
      state: 'disabled',
      ownerPublicId: visitor.public_id || visitor.publicId || '',
      preferences: prefs,
      favoriteCount: favIds.size,
      items: [],
    };
  }
  if (!prefs.configured && favIds.size === 0) {
    return {
      active: false,
      state: 'unconfigured',
      ownerPublicId: visitor.public_id || visitor.publicId || '',
      preferences: prefs,
      favoriteCount: 0,
      items: [],
    };
  }

  const favCatMap = new Map();
  const favTagMap = new Map();
  const GENERIC_TAG_RE = /^(免费|开源|跨平台|软件|网站|知乎高赞|实用|效率|装机必备|Windows|Android|macOS|Linux|iOS)$/i;
  for (const fav of favRows) {
    if (fav.category_id && !favCatMap.has(fav.category_id)) {
      favCatMap.set(fav.category_id, { name: fav.name, catName: fav.cat_name || '' });
    }
    for (const tag of parseJsonArray(fav.tags)) {
      const t = String(tag || '').trim();
      if (t && !GENERIC_TAG_RE.test(t) && !favTagMap.has(t.toLowerCase())) {
        favTagMap.set(t.toLowerCase(), { tag: t, name: fav.name });
      }
    }
  }

  const platMap = new Map();
  for (const link of q.all('SELECT resource_id, platform FROM resource_platforms')) {
    const rid = Number(link.resource_id);
    if (!platMap.has(rid)) platMap.set(rid, new Set());
    platMap.get(rid).add(link.platform);
  }

  const prefCatSet = new Set(prefs.categories);
  const prefPlatSet = new Set(prefs.platforms);
  const allRows = q.all(
    `SELECT r.id, r.type, r.name, r.summary, r.tags, r.platform, r.pricing_type, r.verification_state, r.updated_at,
            r.category_id, c.slug AS cat_slug, c.name AS cat_name
       FROM resources r
       LEFT JOIN categories c ON c.id = r.category_id
      WHERE r.status = 'published' AND r.deleted_at IS NULL`
  );

  const scored = [];
  for (const row of allRows) {
    const rid = Number(row.id);
    if (favIds.has(rid)) continue;
    if (prefs.freeOnly && row.pricing_type !== 'free') continue;

    const rowPlats = platMap.get(rid) || new Set(row.platform ? [row.platform] : []);
    let matchedPlat = '';
    if (prefPlatSet.size > 0 && row.type === 'software') {
      for (const p of prefPlatSet) {
        if (rowPlats.has(p)) { matchedPlat = p; break; }
      }
      if (!matchedPlat) continue; // Respect user's explicit OS preference for software
    }

    let score = 0;
    const reasons = [];

    if (row.cat_slug && prefCatSet.has(row.cat_slug)) {
      score += 10;
      reasons.push(`匹配你关注的「${row.cat_name}」`);
    }

    const searchText = `${row.name} ${row.summary || ''} ${row.tags || ''}`;
    for (const gKey of prefs.goals) {
      const def = GOALS[gKey];
      if (def && def.re.test(searchText)) {
        score += 8;
        reasons.push(`契合「${def.label}」用途`);
        break;
      }
    }

    if (matchedPlat) {
      score += 6;
      reasons.push(`支持 ${PLATFORM_LABELS[matchedPlat]}`);
    } else if (prefPlatSet.size > 0 && row.type === 'website') {
      score += 2;
    }

    const rowTags = parseJsonArray(row.tags);
    let tagHit = null;
    for (const t of rowTags) {
      const hit = favTagMap.get(String(t || '').trim().toLowerCase());
      if (hit) { tagHit = hit; break; }
    }
    if (tagHit) {
      score += 7;
      reasons.push(`与收藏的 ${tagHit.name} 标签相近`);
    } else if (row.category_id && favCatMap.has(row.category_id)) {
      const fc = favCatMap.get(row.category_id);
      score += 5;
      reasons.push(`与收藏的 ${fc.name} 同属${fc.catName || '同类'}`);
    }

    if (prefs.freeOnly && row.pricing_type === 'free') {
      score += 2;
      if (!reasons.length) reasons.push('完全免费工具');
    }

    if (score <= 0) continue;
    if (row.verification_state === 'verified') score += 1;

    scored.push({
      id: rid,
      score,
      updatedAt: row.updated_at || '',
      reason: reasons.slice(0, 2).join(' · ') || '符合你的使用偏好',
    });
  }

  scored.sort((a, b) => b.score - a.score || (b.updatedAt > a.updatedAt ? 1 : b.updatedAt < a.updatedAt ? -1 : b.id - a.id));

  const items = [];
  for (const entry of scored.slice(0, Math.max(1, Math.min(12, Number(limit) || 6)))) {
    try {
      const { description, ...pub } = getPublicResource(entry.id);
      items.push({ ...pub, recommendReason: entry.reason });
    } catch {
      /* ignore concurrently unpublished resource */
    }
  }

  return {
    active: true,
    state: 'ready',
    ownerPublicId: visitor.public_id || visitor.publicId || '',
    preferences: prefs,
    favoriteCount: favIds.size,
    items,
  };
}

module.exports = {
  KINDS,
  GOALS,
  VALID_PLATFORMS,
  favorite,
  listFavoriteIds,
  listFavorites,
  createReport,
  listReports,
  reviewReport,
  getRatingSummary,
  rateResource,
  unrateResource,
  getPreferences,
  savePreferences,
  resetPreferences,
  getPersonalRecommendations,
};
