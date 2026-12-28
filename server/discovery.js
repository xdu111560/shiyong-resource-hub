'use strict';

const crypto = require('node:crypto');

const aliases = [
  ['流程图','画流程图','绘制流程图','流程图制作'],
  ['文件传输','传文件','传输文件','文件互传','局域网传输'],
  ['视频剪辑','剪视频','剪辑视频','视频编辑'],
  ['Google Chrome','谷歌浏览器','谷歌','Chrome浏览器','chrome'],
  ['语音合成','AI配音','AI 配音','文字转语音','TTS','语音生成'],
  ['本地大模型','本地模型','本地 AI','Ollama'],
  ['画图','绘图','白板'],
  ['游戏平台','游戏商店','游戏启动器'],
];
const groups = new Map(aliases.flatMap(group=>group.map(term=>[term.toLowerCase(),group])));
const topics = new Map([
  ['ai', ['AI 与本地模型', 'Ollama', 'Chatbox', 'Jan', 'Cherry Studio', 'Hugging Face', '魔搭', 'VoiceStudio', 'HuggingFace', 'Upscayl', 'Claude Desktop', 'ChatGPT', 'DeepSeek Harness', 'SkillsMP', 'WorkBuddy', 'CC Switch', 'MotionSites', '本地AI', '本地大模型', 'AI助手', 'AI模型', 'AI客户端', 'AI编程']],
  ['diagram', ['画图与设计', 'Excalidraw', 'diagrams.net', 'Figma', 'Uiverse', 'React Bits', 'Blender', 'Krita', 'Pixelorama', 'darktable', 'ImageGlass', 'Magpie', 'Graphite', 'Flameshot', 'FreeCAD', 'Penpot', 'AFFiNE', '流程图', '白板', '矢量绘图', '3D建模']],
  ['dev', ['开发工具箱', 'GitHub', 'Anaconda', 'Termux', 'Pydroid', 'VS Code', 'Visual Studio Code', 'Zed', 'Notepad++', 'PyCharm', 'DevToys', 'Bruno', 'DBeaver', 'Tabby', 'Lazygit', 'Windows Terminal', 'CC Switch', 'DeepSeek Harness']],
  ['play', ['游戏与模组', 'Steam', 'Epic Games Launcher', 'Phira', 'Wand', 'Watt Toolkit', 'OBS Studio', 'Magpie']],
]);
const topicCategories = new Map([
  ['diagram', ['design']],
  ['dev', ['development']],
  ['play', ['gaming']],
]);
const terms = q => groups.get(q.toLowerCase()) || [q];
// No arbitrary query strings or visitor identifiers in statistics.
const vocabulary = new Map([...aliases.flat(), ...[...topics.values()].flatMap(t=>t.slice(1)),
  'PDF','翻译','录屏','截图','压缩','笔记','网盘','去水印','音乐','壁纸','下载器','修图','OCR','思维导图','格式转换','远程桌面','解压','浏览器'].map(t=>[t.toLowerCase(),t]));
const misses = new Map();
const started = new Date().toISOString();
function recordMiss(q) {
  const label = vocabulary.get(q.trim().toLowerCase()) || '其他（不记录原文）';
  misses.set(label, (misses.get(label)||0)+1);
}
function stats() {
  return {started, rows:[...misses].sort((a,b)=>b[1]-a[1])};
}

// ---------- R2.1 每日发现（按北京时间固定当日 3 项，尽量跨分类并避开近期重复） ----------
const BEIJING_OFFSET_MS = 8 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;

function beijingDateStr(nowMs = Date.now()) {
  return new Date(Number(nowMs) + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

function shiftDateStr(ymd, deltaDays) {
  const base = Date.parse(`${ymd}T00:00:00Z`);
  return new Date(base + deltaDays * DAY_MS).toISOString().slice(0, 10);
}

function stableKey(row) {
  const rawUrl = String(row.official_url || row.url || '').trim();
  if (rawUrl) {
    try {
      const u = new URL(rawUrl);
      const pathname = u.pathname.replace(/\/+$/, '');
      return `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}${pathname}${u.search}`;
    } catch {
      return rawUrl.toLowerCase();
    }
  }
  return `${row.type || 'res'}:${String(row.name || row.id || '').trim().toLowerCase()}`;
}

function dailyHash(dateStr, key) {
  return crypto.createHash('sha256').update(`${dateStr}|${key}`).digest('hex');
}

function dailyBlurb(summary) {
  const raw = String(summary || '').trim();
  if (!raw) return '查看详细介绍与官方入口';
  const cleaned = raw.replace(/^[^？。]{1,28}？(?=.{8})/u, '').trim();
  const first = cleaned.split(/[。！？!?；;\n]/)[0].trim() || cleaned;
  return first.length > 64 ? `${first.slice(0, 63)}…` : first;
}

function buildInterleavedRing(rows, cycleSeed) {
  const byCat = new Map();
  for (const row of rows) {
    const key = stableKey(row);
    const catKey = row.category_id === null || row.category_id === undefined ? `type:${row.type}` : `cat:${row.category_id}`;
    if (!byCat.has(catKey)) byCat.set(catKey, []);
    byCat.get(catKey).push({ row, key, rank: dailyHash(`cycle:${cycleSeed}`, key) });
  }
  const buckets = [...byCat.entries()]
    .map(([catKey, list]) => {
      list.sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.key.localeCompare(b.key)));
      return { catKey, catRank: dailyHash(`cat:${cycleSeed}`, catKey), list };
    })
    .sort((a, b) => (a.catRank < b.catRank ? -1 : a.catRank > b.catRank ? 1 : a.catKey.localeCompare(b.catKey)));

  const ring = [];
  let cursor = 0;
  let added = true;
  while (added) {
    added = false;
    for (const bucket of buckets) {
      if (cursor < bucket.list.length) {
        ring.push(bucket.list[cursor]);
        added = true;
      }
    }
    cursor += 1;
  }
  return ring;
}

function selectDailyPicks(rows, options = {}) {
  const count = Math.max(1, Math.min(6, Number(options.count) || 3));
  const dateStr = options.date || beijingDateStr(options.nowMs !== undefined ? options.nowMs : Date.now());
  if (!Array.isArray(rows) || !rows.length) {
    return { date: dateStr, timezone: 'Asia/Shanghai', items: [] };
  }

  const dayNumber = Math.floor(Date.parse(`${dateStr}T00:00:00Z`) / DAY_MS);
  const n = rows.length;
  const take = Math.min(count, n);
  const startPos = dayNumber * count;
  const cycle = Math.floor(startPos / n);
  const offset = ((startPos % n) + n) % n;

  const baseRing = buildInterleavedRing(rows, cycle);
  // Move previous cycle's last `count * 2` items to the end of this cycle's ring so cycle boundaries never repeat.
  let ring = baseRing;
  if (n > count * 3) {
    const prevTail = new Set(buildInterleavedRing(rows, cycle - 1).slice(Math.max(0, n - count * 2)).map((x) => x.key));
    ring = [...baseRing.filter((x) => !prevTail.has(x.key)), ...baseRing.filter((x) => prevTail.has(x.key))];
  }

  const picked = [];
  const usedKeys = new Set();
  const usedCats = new Set();

  const tryAdd = (entry, requireDistinctCat) => {
    if (picked.length >= take || usedKeys.has(entry.key)) return false;
    const catKey = entry.row.category_id === null || entry.row.category_id === undefined ? `type:${entry.row.type}` : `cat:${entry.row.category_id}`;
    if (requireDistinctCat && usedCats.has(catKey)) return false;
    usedKeys.add(entry.key);
    usedCats.add(catKey);
    picked.push(entry);
    return true;
  };

  const candidateStream = [];
  for (let i = offset; i < n; i += 1) candidateStream.push(ring[i]);
  if (n <= take) {
    for (let i = 0; i < offset; i += 1) candidateStream.push(ring[i]);
  } else if (candidateStream.length < take * 2) {
    const nextBase = buildInterleavedRing(rows, cycle + 1);
    const tailKeys = new Set(ring.slice(Math.max(0, n - count * 2)).map((x) => x.key));
    for (const e of nextBase) if (!tailKeys.has(e.key)) candidateStream.push(e);
    for (const e of nextBase) if (tailKeys.has(e.key)) candidateStream.push(e);
  }

  // Pass 1: pick distinct categories in ring order
  for (const entry of candidateStream) {
    if (picked.length >= take) break;
    tryAdd(entry, true);
  }
  // Pass 2: if fewer than `take` categories exist, fill remaining slots
  for (const entry of candidateStream) {
    if (picked.length >= take) break;
    tryAdd(entry, false);
  }

  return {
    date: dateStr,
    timezone: 'Asia/Shanghai',
    items: picked.map((item) => ({
      ...item.row,
      stableKey: item.key,
      blurb: dailyBlurb(item.row.summary),
    })),
  };
}

function getDailyDiscovery(q, getPublicResource, options = {}) {
  const rows = q.all(
    `SELECT id, type, name, summary, url, official_url, category_id
       FROM resources
      WHERE status = 'published' AND deleted_at IS NULL`
  );
  const picked = selectDailyPicks(rows, options);
  const items = [];
  for (const entry of picked.items) {
    try {
      const { description, ...pub } = getPublicResource(entry.id);
      items.push({ ...pub, blurb: entry.blurb, stableKey: entry.stableKey });
    } catch {
      /* resource unpublished concurrently */
    }
  }
  return {
    date: picked.date,
    timezone: picked.timezone,
    items,
  };
}

// ---------- R2.2 热门排行榜（近 7 天 / 近 30 天 / 总收藏榜，有效独立收藏人数） ----------
const RANKING_MIN_USERS = 3;
const RANKING_LIMIT = 6;

function queryFavoriteRankingWindow(q, getPublicResource, { sinceIso = null, minUsers = RANKING_MIN_USERS, limit = RANKING_LIMIT } = {}) {
  const where = [
    "r.status = 'published'",
    'r.deleted_at IS NULL',
    "v.status = 'active'",
  ];
  const params = [];
  if (sinceIso) {
    where.push('f.created_at >= ?');
    params.push(sinceIso);
  }
  const rows = q.all(
    `SELECT r.id,
            COUNT(DISTINCT f.visitor_id) AS favorite_count,
            MAX(f.created_at) AS latest_favorited_at
       FROM visitor_favorites f
       JOIN resources r ON r.id = f.resource_id
       JOIN visitors v ON v.id = f.visitor_id
      WHERE ${where.join(' AND ')}
      GROUP BY r.id
     HAVING COUNT(DISTINCT f.visitor_id) >= ?
      ORDER BY favorite_count DESC, latest_favorited_at DESC, r.id DESC
      LIMIT ?`,
    ...params,
    minUsers,
    limit
  );
  const items = [];
  for (const row of rows) {
    try {
      const { description, ...pub } = getPublicResource(row.id);
      items.push({
        ...pub,
        favoriteCount: Number(row.favorite_count),
        latestFavoritedAt: row.latest_favorited_at,
      });
    } catch {
      /* ignore concurrently removed resource */
    }
  }
  return items;
}

function getFavoriteRankings(q, getPublicResource, options = {}) {
  const nowMs = options.nowMs !== undefined ? Number(options.nowMs) : Date.now();
  const minUsers = Math.max(1, Number(options.minUsers) || RANKING_MIN_USERS);
  const limit = Math.max(1, Math.min(20, Number(options.limit) || RANKING_LIMIT));
  const weekSince = new Date(nowMs - 7 * DAY_MS).toISOString();
  const monthSince = new Date(nowMs - 30 * DAY_MS).toISOString();

  const weekItems = queryFavoriteRankingWindow(q, getPublicResource, { sinceIso: weekSince, minUsers, limit });
  const monthItems = queryFavoriteRankingWindow(q, getPublicResource, { sinceIso: monthSince, minUsers, limit });
  const allItems = queryFavoriteRankingWindow(q, getPublicResource, { sinceIso: null, minUsers, limit });

  const editorRows = q.all(
    `SELECT id FROM resources
      WHERE status = 'published' AND deleted_at IS NULL AND featured = 1
      ORDER BY updated_at DESC, id DESC
      LIMIT ?`,
    limit
  );
  const editorPicks = [];
  for (const row of editorRows) {
    try {
      const { description, ...pub } = getPublicResource(row.id);
      editorPicks.push(pub);
    } catch {
      /* ignore */
    }
  }

  return {
    minUsers,
    metric: '有效独立收藏人数',
    asOf: new Date(nowMs).toISOString(),
    windows: {
      week: {
        key: 'week',
        label: '近 7 天',
        days: 7,
        since: weekSince,
        metric: '近 7 天有效独立收藏人数',
        items: weekItems,
      },
      month: {
        key: 'month',
        label: '近 30 天',
        days: 30,
        since: monthSince,
        metric: '近 30 天有效独立收藏人数',
        items: monthItems,
      },
      all: {
        key: 'all',
        label: '总收藏榜',
        days: null,
        since: null,
        metric: '累计有效独立收藏人数',
        items: allItems,
      },
    },
    editorPicks,
  };
}

module.exports = {
  terms,
  topics,
  topicCategories,
  recordMiss,
  stats,
  beijingDateStr,
  stableKey,
  dailyBlurb,
  selectDailyPicks,
  getDailyDiscovery,
  getFavoriteRankings,
};
