'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { q, transaction } = require('./db');
const { httpError, notFound } = require('./errors');
const resources = require('./resources');
const submissions = require('./submissions');
const comments = require('./comments');
const discovery = require('./discovery');
const linkImport = require('./link-import');
const iconDiscovery = require('./icon-discovery');
const icons = require('./icons');
const { createReader, safeUrl } = require('./icon-network');
const { diffFields, recordAudit } = require('./audit');
const { cleanText, intId, normalizeSlug } = require('./validate');

const router = express.Router();
const safeReader = createReader();

const MAX_TOOL_STEPS = 8;
const MAX_HISTORY_MSGS = 12;
const PROPOSAL_TTL_MS = 30 * 60 * 1000;
const MAX_PROPOSALS_PER_ADMIN = 40;
const MAX_BATCH_UPDATE = 25;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_PER_MIN = 12;
const UPSTREAM_TIMEOUT_MS = 55000;

const proposals = new Map();
const rateBuckets = new Map();
const activeRuns = new Set();

let customLlmCaller = null;
let customLinkReader = null;

function setTestHooks({ llmCaller, linkReader } = {}) {
  customLlmCaller = llmCaller || null;
  customLinkReader = linkReader || null;
}

function getDeepSeekKey() {
  return String(process.env.SHIYONG_DEEPSEEK_KEY || '').trim();
}

function getModel() {
  return String(process.env.SHIYONG_ADMIN_AGENT_MODEL || 'deepseek-chat').trim() || 'deepseek-chat';
}

function getReader() {
  return customLinkReader || safeReader;
}

function noStore(_req, res, next) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.vary('Cookie');
  next();
}

function purgeExpiredProposals() {
  const now = Date.now();
  for (const [id, p] of proposals) {
    if (p.expiresAt <= now) {
      cleanupProposalArtifacts(p);
      proposals.delete(id);
    }
  }
}

function cleanupProposalArtifacts(proposal) {
  if (!proposal || proposal.status === 'confirmed') return;
  const tokens = new Set();
  if (proposal.payload?.iconToken) tokens.add(proposal.payload.iconToken);
  if (Array.isArray(proposal.payload?.items)) {
    for (const it of proposal.payload.items) {
      if (it?.patch?.iconToken) tokens.add(it.patch.iconToken);
    }
  }
  for (const token of tokens) {
    try { icons.discardIconArtifacts(null, token); } catch { /* ignore */ }
  }
}

function scrubPii(text) {
  return String(text || '')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[已脱敏邮箱]')
    .replace(/\b(?:sk-[a-z0-9]{12,}|re_[a-z0-9_]{12,}|gh[pou]_[a-z0-9]{16,})\b/gi, '[已脱敏密钥]')
    .replace(/\b1[3-9]\d{9}\b/g, '[已脱敏号码]')
    .replace(/\s+/g, ' ')
    .trim();
}

function categoryLookup() {
  const rows = q.all('SELECT id, name, slug FROM categories ORDER BY sort_order, id');
  const bySlug = new Map();
  const byId = new Map();
  for (const r of rows) {
    bySlug.set(r.slug, r);
    byId.set(r.id, r);
  }
  return { rows, bySlug, byId };
}

function resolveCategoryId(slugOrId) {
  if (slugOrId === undefined || slugOrId === null || slugOrId === '') return null;
  const { bySlug, byId } = categoryLookup();
  if (typeof slugOrId === 'number' || /^\d+$/.test(String(slugOrId))) {
    const id = Number(slugOrId);
    if (!byId.has(id)) throw httpError(400, 'INVALID_CATEGORY', `分类 ID ${id} 不存在`);
    return id;
  }
  const slug = normalizeSlug(slugOrId);
  const found = bySlug.get(slug);
  if (!found) throw httpError(400, 'INVALID_CATEGORY', `分类 slug "${slug}" 不存在`);
  return found.id;
}

function createProposal(admin, { kind, title, summary, riskLevel = 'normal', preview, payload }) {
  purgeExpiredProposals();
  const owned = [...proposals.values()].filter((p) => p.adminId === admin.adminId && p.status === 'pending');
  if (owned.length >= MAX_PROPOSALS_PER_ADMIN) {
    owned.sort((a, b) => a.createdAt - b.createdAt);
    const oldest = owned[0];
    cleanupProposalArtifacts(oldest);
    proposals.delete(oldest.id);
  }
  const id = 'prop_' + crypto.randomBytes(12).toString('hex');
  const now = Date.now();
  const record = {
    id,
    adminId: admin.adminId,
    adminUsername: admin.username,
    kind,
    title: cleanText(title, 120) || '待确认操作',
    summary: cleanText(summary, 300) || '',
    riskLevel,
    status: 'pending',
    preview,
    payload,
    createdAt: now,
    expiresAt: now + PROPOSAL_TTL_MS,
    result: null,
  };
  proposals.set(id, record);
  return publicProposal(record);
}

function publicProposal(p) {
  return {
    id: p.id,
    kind: p.kind,
    title: p.title,
    summary: p.summary,
    riskLevel: p.riskLevel,
    status: p.status,
    preview: p.preview,
    createdAt: new Date(p.createdAt).toISOString(),
    expiresAt: new Date(p.expiresAt).toISOString(),
    result: p.result,
  };
}

// ---------- Safe Whitelisted Business Tools (Zero Shell / Zero Raw SQL) ----------

const TOOL_LABELS = {
  get_site_insights: '分析站内数据与用户需求缺口',
  search_catalog: '按条件检索站内资源库',
  audit_catalog_health: '执行全库健康与死链巡检',
  preview_url_import: '安全抓取官网信息、查重与图标',
  discover_resource_icon: '为已有条目抓取官方图标',
  list_pending_submissions: '读取待审投稿并查重体检',
  list_pending_comments: '读取待审与近期留言',
  propose_create_resource: '生成新资源收录预览草稿卡',
  propose_batch_update_resources: '生成批量修改 Diff 确认卡',
  propose_review_submission: '生成投稿审核建议单',
  propose_review_comment: '生成留言审核与回复草稿',
};

const TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'get_site_insights',
      description: '获取全站资源统计、各分类分布、搜索零结果热词、待审投稿/留言数，以及近 7 天前台 AI 助手的脱敏提问主题（用于需求缺口洞察）。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_catalog',
      description: '按关键词、类型、分类、状态、是否精选、是否缺图标、核验状态等条件查询站内资源库（只读）。',
      parameters: {
        type: 'object',
        properties: {
          q: { type: 'string', description: '关键词（匹配名称、简介、标签）' },
          type: { type: 'string', enum: ['website', 'software'] },
          categorySlug: { type: 'string', description: '分类 slug，如 productivity/design/development/learning/system/media/gaming' },
          status: { type: 'string', enum: ['published', 'draft', 'all'] },
          featured: { type: 'boolean' },
          missingIcon: { type: 'boolean', description: 'true 仅返回未绑定图标的条目' },
          verificationState: { type: 'string', enum: ['verified', 'partial', 'pending'] },
          staleDays: { type: 'integer', description: '筛选核验日期早于多少天前（或为空）的条目' },
          limit: { type: 'integer', description: '返回条数，默认 20，上限 40' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'audit_catalog_health',
      description: '执行全库质量体检：统计缺图标、缺标签、简介过短、未核验/超期复核、分类均衡度，并可选执行 SSRF 防护的实时死链抽检。',
      parameters: {
        type: 'object',
        properties: {
          checkLinks: { type: 'boolean', description: '是否联网抽检官网链接可用性（单次最多抽检 12 条）' },
          categorySlug: { type: 'string', description: '可选：仅巡检指定分类' },
          staleDays: { type: 'integer', description: '核验超期阈值天数，默认 90' },
          limit: { type: 'integer', description: '最多返回问题条目数，默认 20，上限 30' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'preview_url_import',
      description: '安全抓取一个外部官网或 GitHub 仓库链接：自动防 SSRF、查重、提取标题/简介并抓取暂存真实官方图标候选（不写入数据库）。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '必须是 http/https 公开网址' },
        },
        required: ['url'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'discover_resource_icon',
      description: '为站内已有资源重新抓取并暂存官方图标候选，返回 iconToken 供后续 propose_batch_update_resources 使用。',
      parameters: {
        type: 'object',
        properties: {
          resourceId: { type: 'integer', description: '已有资源 ID' },
        },
        required: ['resourceId'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_pending_submissions',
      description: '读取待审用户投稿（已脱敏隐私联系方式），并自动检查是否与站内已有条目重复，可选检查投稿链接是否可访问。',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'integer', description: '最多返回条数，默认 10，上限 20' },
          checkLinks: { type: 'boolean', description: '是否在线核验投稿网址可达性（最多 6 条）' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_pending_comments',
      description: '读取待审核或近期留言列表（已脱敏访客隐私字段），用于风险初筛与草拟管理员回复。',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['pending', 'approved', 'rejected', 'hidden', 'all'] },
          limit: { type: 'integer', description: '默认 15，上限 30' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_create_resource',
      description: '生成一条“新增资源入库”的待确认草稿卡（不会立即写库，必须管理员在界面点击确认后才生效）。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          type: { type: 'string', enum: ['website', 'software'] },
          url: { type: 'string', description: 'website 类型的官网地址' },
          officialUrl: { type: 'string', description: 'software 类型的官网地址' },
          categorySlug: { type: 'string', description: 'productivity/design/development/learning/system/media/gaming' },
          summary: { type: 'string', description: '简洁中文一句话用途介绍（20-160字）' },
          description: { type: 'string', description: '纯文本详细介绍' },
          tags: { type: 'array', items: { type: 'string' } },
          audience: { type: 'array', items: { type: 'string' } },
          recommendation: { type: 'string' },
          pricingType: { type: 'string', enum: ['free', 'freemium', 'paid', 'unknown'] },
          pricingNote: { type: 'string' },
          limitations: { type: 'string' },
          platform: { type: 'string', enum: ['windows', 'android', 'macos', 'linux', 'ios'] },
          platformLinks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                platform: { type: 'string', enum: ['windows', 'android', 'macos', 'linux', 'ios'] },
                url: { type: 'string' },
              },
              required: ['platform', 'url'],
            },
          },
          iconToken: { type: 'string', description: '来自 preview_url_import 的暂存图标 token（如有）' },
          sources: {
            type: 'array',
            items: {
              type: 'object',
              properties: { url: { type: 'string' }, label: { type: 'string' } },
              required: ['url', 'label'],
            },
          },
          status: { type: 'string', enum: ['draft', 'published'], description: '建议默认 draft，经管理员确认时可切为 published' },
        },
        required: ['name', 'type', 'categorySlug', 'summary'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_batch_update_resources',
      description: '生成“批量修改资源（分类、标签、精选、状态、简介、推荐语、核验日期、绑定新图标）”的 Diff 确认卡，最多 25 条，必须管理员确认才写库。不允许删除资源。',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: '本次批量调整说明' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'integer' },
                patch: {
                  type: 'object',
                  properties: {
                    categorySlug: { type: 'string' },
                    tags: { type: 'array', items: { type: 'string' } },
                    featured: { type: 'boolean' },
                    status: { type: 'string', enum: ['draft', 'published'] },
                    summary: { type: 'string' },
                    recommendation: { type: 'string' },
                    verifiedAt: { type: 'string' },
                    verificationState: { type: 'string', enum: ['verified', 'partial', 'pending'] },
                    iconToken: { type: 'string' },
                  },
                  additionalProperties: false,
                },
              },
              required: ['id', 'patch'],
              additionalProperties: false,
            },
          },
        },
        required: ['reason', 'items'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_review_submission',
      description: '为一条待审投稿生成“通过入库”或“拒绝”的审核建议单，必须管理员在界面点击确认才执行。',
      parameters: {
        type: 'object',
        properties: {
          submissionId: { type: 'integer' },
          decision: { type: 'string', enum: ['approve', 'reject'] },
          reviewNote: { type: 'string', description: '审核说明或拒绝理由' },
          riskNotes: { type: 'string', description: '风险初筛说明（是否重复、疑似破解/广告/无法访问等）' },
          overrides: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              summary: { type: 'string' },
              categorySlug: { type: 'string' },
              tags: { type: 'array', items: { type: 'string' } },
            },
            additionalProperties: false,
          },
        },
        required: ['submissionId', 'decision', 'reviewNote'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_review_comment',
      description: '为一条留言生成“审核状态调整（通过/拒绝/隐藏）”和/或“管理员回复草稿”的确认单，必须管理员点击确认才执行。',
      parameters: {
        type: 'object',
        properties: {
          commentId: { type: 'integer' },
          statusAction: { type: 'string', enum: ['approve', 'reject', 'hide', 'keep'] },
          rejectNote: { type: 'string', description: '当 statusAction 为 reject 时的拒绝理由（仅管理员可见）' },
          reply: { type: 'string', description: '可选：草拟的公开管理员回复' },
          riskNotes: { type: 'string', description: '初筛分析' },
        },
        required: ['commentId', 'statusAction'],
        additionalProperties: false,
      },
    },
  },
];

async function checkSingleUrlSafe(rawUrl, signal) {
  try {
    const parsed = safeUrl(rawUrl);
    const reader = getReader();
    const res = await reader(parsed.href, {
      kind: 'page',
      siteHost: parsed.hostname.replace(/^www\./, ''),
      signal,
      deadline: Date.now() + 6500,
    });
    return { ok: true, status: 200, finalUrl: res.url || parsed.href };
  } catch (err) {
    return {
      ok: false,
      status: err.status || 0,
      code: err.code || 'FETCH_FAILED',
      message: err.message || '无法访问',
    };
  }
}

const TOOL_HANDLERS = {
  async get_site_insights() {
    const resStats = resources.stats();
    const categories = q.all(
      `SELECT c.slug, c.name,
              COUNT(CASE WHEN r.status='published' AND r.deleted_at IS NULL THEN 1 END) AS published,
              COUNT(CASE WHEN r.type='website' AND r.status='published' AND r.deleted_at IS NULL THEN 1 END) AS websites,
              COUNT(CASE WHEN r.type='software' AND r.status='published' AND r.deleted_at IS NULL THEN 1 END) AS software
         FROM categories c LEFT JOIN resources r ON r.category_id = c.id
        GROUP BY c.id ORDER BY c.sort_order, c.id`
    );
    const misses = discovery.stats();
    const subCounts = submissions.countSubmissions();
    const pendingComments = comments.pendingCount();
    const featured = q.all(
      `SELECT r.id, r.name, r.type, c.name AS category
         FROM resources r LEFT JOIN categories c ON c.id = r.category_id
        WHERE r.featured = 1 AND r.status = 'published' AND r.deleted_at IS NULL
        ORDER BY r.updated_at DESC LIMIT 12`
    );
    const weekAgo = Date.now() - 7 * 86400000;
    const aiQuestions = q.all(
      'SELECT substr(question, 1, 60) AS q, COUNT(*) AS n FROM ai_turns WHERE at >= ? GROUP BY substr(question, 1, 60) ORDER BY n DESC LIMIT 12',
      weekAgo
    ).map((row) => ({ question: scrubPii(row.q), count: row.n }));

    return {
      resources: resStats.resources,
      categories,
      featured,
      pendingSubmissions: subCounts.pending || 0,
      pendingComments,
      searchMisses: {
        startedAt: misses.started,
        topTerms: (misses.rows || []).slice(0, 15).map(([term, count]) => ({ term, count })),
      },
      recentAiDemand7d: aiQuestions,
    };
  },

  async search_catalog(args = {}) {
    const limit = Math.min(40, Math.max(1, Number(args.limit) || 20));
    const where = ['r.deleted_at IS NULL'];
    const params = [];
    if (args.type === 'website' || args.type === 'software') {
      where.push('r.type = ?');
      params.push(args.type);
    }
    if (args.status && args.status !== 'all') {
      where.push('r.status = ?');
      params.push(args.status);
    }
    if (args.categorySlug) {
      where.push('c.slug = ?');
      params.push(normalizeSlug(args.categorySlug));
    }
    if (typeof args.featured === 'boolean') {
      where.push('r.featured = ?');
      params.push(args.featured ? 1 : 0);
    }
    if (args.missingIcon === true) {
      where.push('ri.resource_id IS NULL');
    }
    if (args.verificationState) {
      where.push('r.verification_state = ?');
      params.push(args.verificationState);
    }
    if (args.staleDays && Number(args.staleDays) > 0) {
      const cutoff = new Date(Date.now() - Number(args.staleDays) * 86400000).toISOString().slice(0, 10);
      where.push("(r.verified_at IS NULL OR r.verified_at = '' OR r.verified_at < ?)");
      params.push(cutoff);
    }
    if (args.q && String(args.q).trim()) {
      const like = '%' + String(args.q).trim().slice(0, 80) + '%';
      where.push('(r.name LIKE ? OR r.summary LIKE ? OR r.tags LIKE ?)');
      params.push(like, like, like);
    }
    const total = q.get(
      `SELECT COUNT(*) AS n
         FROM resources r
         LEFT JOIN categories c ON c.id = r.category_id
         LEFT JOIN resource_icons ri ON ri.resource_id = r.id
        WHERE ${where.join(' AND ')}`,
      ...params
    ).n;
    const rows = q.all(
      `SELECT r.id, r.name, r.type, r.status, r.featured, r.url, r.official_url AS officialUrl,
              r.summary, r.tags, r.verified_at AS verifiedAt, r.verification_state AS verificationState,
              c.slug AS categorySlug, c.name AS categoryName,
              CASE WHEN ri.resource_id IS NOT NULL THEN 1 ELSE 0 END AS hasIcon
         FROM resources r
         LEFT JOIN categories c ON c.id = r.category_id
         LEFT JOIN resource_icons ri ON ri.resource_id = r.id
        WHERE ${where.join(' AND ')}
        ORDER BY r.updated_at DESC, r.id DESC
        LIMIT ?`,
      ...params,
      limit
    ).map((r) => {
      let tags = [];
      try { tags = JSON.parse(r.tags || '[]'); } catch { tags = []; }
      return { ...r, featured: Boolean(r.featured), hasIcon: Boolean(r.hasIcon), tags };
    });
    return { total, returned: rows.length, items: rows };
  },

  async audit_catalog_health(args = {}, ctx) {
    const staleDays = Math.min(365, Math.max(7, Number(args.staleDays) || 90));
    const limit = Math.min(30, Math.max(1, Number(args.limit) || 20));
    const cutoff = new Date(Date.now() - staleDays * 86400000).toISOString().slice(0, 10);
    const where = ["r.deleted_at IS NULL", "r.status = 'published'"];
    const params = [];
    if (args.categorySlug) {
      where.push('c.slug = ?');
      params.push(normalizeSlug(args.categorySlug));
    }
    const rows = q.all(
      `SELECT r.id, r.name, r.type, r.url, r.official_url AS officialUrl, r.summary, r.tags,
              r.verified_at AS verifiedAt, r.verification_state AS verificationState, r.featured,
              c.slug AS categorySlug, c.name AS categoryName,
              CASE WHEN ri.resource_id IS NOT NULL THEN 1 ELSE 0 END AS hasIcon
         FROM resources r
         LEFT JOIN categories c ON c.id = r.category_id
         LEFT JOIN resource_icons ri ON ri.resource_id = r.id
        WHERE ${where.join(' AND ')}
        ORDER BY r.verified_at ASC, r.id ASC`,
      ...params
    );

    const summary = {
      scanned: rows.length,
      missingIconCount: 0,
      shortSummaryCount: 0,
      missingTagsCount: 0,
      pendingOrStaleCount: 0,
      brokenLinksChecked: 0,
      brokenLinksFound: 0,
    };
    const flagged = [];
    for (const r of rows) {
      const issues = [];
      let tags = [];
      try { tags = JSON.parse(r.tags || '[]'); } catch { tags = []; }
      if (!r.hasIcon) { summary.missingIconCount++; issues.push('缺少官方图标'); }
      if (!r.summary || r.summary.trim().length < 12) { summary.shortSummaryCount++; issues.push('简介过短'); }
      if (!Array.isArray(tags) || tags.length === 0) { summary.missingTagsCount++; issues.push('缺少标签'); }
      if (r.verificationState !== 'verified' || !r.verifiedAt || r.verifiedAt < cutoff) {
        summary.pendingOrStaleCount++;
        issues.push(r.verificationState !== 'verified' ? `核验状态：${r.verificationState}` : `超过 ${staleDays} 天未复核（${r.verifiedAt || '无日期'}）`);
      }
      if (issues.length && flagged.length < limit) {
        flagged.push({
          id: r.id,
          name: r.name,
          type: r.type,
          categorySlug: r.categorySlug,
          url: r.url || r.officialUrl || '',
          hasIcon: Boolean(r.hasIcon),
          issues,
        });
      }
    }

    const linkResults = [];
    if (args.checkLinks === true) {
      const toCheck = rows
        .map((r) => ({ id: r.id, name: r.name, targetUrl: r.type === 'website' ? r.url : r.officialUrl }))
        .filter((x) => x.targetUrl && /^https?:\/\//i.test(x.targetUrl))
        .slice(0, 12);
      summary.brokenLinksChecked = toCheck.length;
      for (let i = 0; i < toCheck.length; i += 4) {
        const batch = toCheck.slice(i, i + 4);
        const res = await Promise.all(
          batch.map(async (item) => {
            const check = await checkSingleUrlSafe(item.targetUrl, ctx.signal);
            return { id: item.id, name: item.name, url: item.targetUrl, ...check };
          })
        );
        for (const r of res) {
          if (!r.ok) summary.brokenLinksFound++;
          linkResults.push(r);
        }
      }
    }

    return { summary, flaggedItems: flagged, linkChecks: linkResults };
  },

  async preview_url_import(args = {}, ctx) {
    const rawUrl = String(args.url || '').trim();
    if (!rawUrl) throw httpError(400, 'URL_REQUIRED', '请提供网址');
    safeUrl(rawUrl);
    const preview = await linkImport.preview(rawUrl, {
      ownerId: ctx.admin.adminId,
      signal: ctx.signal,
      read: getReader(),
    });
    return {
      inputUrl: preview.inputUrl,
      pageUrl: preview.pageUrl,
      duplicates: preview.duplicates,
      warning: preview.warning,
      resource: preview.resource,
      candidates: (preview.candidates || []).slice(0, 5).map((c) => ({
        token: c.token,
        previewUrl: `/api/admin/icons/stage/${c.token}/preview`,
        width: c.width,
        height: c.height,
        sourceUrl: c.sourceUrl,
      })),
    };
  },

  async discover_resource_icon(args = {}, ctx) {
    const id = intId(args.resourceId);
    const item = resources.getAdminResource(id);
    const targetUrl = item.type === 'website' ? item.url : item.officialUrl;
    if (!targetUrl) throw httpError(400, 'NO_URL', `资源 #${id} 没有官网地址，无法抓取图标`);
    safeUrl(targetUrl);
    const result = await iconDiscovery.discover(targetUrl, {
      ownerId: ctx.admin.adminId,
      signal: ctx.signal,
      read: getReader(),
    });
    return {
      resourceId: id,
      name: item.name,
      targetUrl,
      warning: result.warning || '',
      candidates: (result.candidates || []).slice(0, 5).map((c) => ({
        token: c.token,
        previewUrl: `/api/admin/icons/stage/${c.token}/preview`,
        width: c.width,
        height: c.height,
        sourceUrl: c.sourceUrl,
      })),
    };
  },

  async list_pending_submissions(args = {}, ctx) {
    const limit = Math.min(20, Math.max(1, Number(args.limit) || 10));
    const list = submissions.listSubmissions({ status: 'pending', pageSize: limit, page: 1 });
    const items = [];
    for (let i = 0; i < list.items.length; i += 1) {
      const s = list.items[i];
      const dupes = s.url ? linkImport.duplicates([s.url]) : [];
      let linkCheck = null;
      if (args.checkLinks === true && s.url && i < 6) {
        linkCheck = await checkSingleUrlSafe(s.url, ctx.signal);
      }
      // Privacy boundary #3: strip raw submitter contact/email/ip before sending to DeepSeek
      items.push({
        id: s.id,
        type: s.type,
        name: s.name,
        summary: scrubPii(s.summary),
        description: scrubPii(s.description).slice(0, 400),
        url: s.url || '',
        platform: s.platform || '',
        categorySlug: s.categorySlug || '',
        tags: s.tags || [],
        createdAt: s.createdAt,
        duplicates: dupes,
        linkCheck,
      });
    }
    return { totalPending: list.total, items };
  },

  async list_pending_comments(args = {}) {
    const limit = Math.min(30, Math.max(1, Number(args.limit) || 15));
    const status = args.status && args.status !== 'all' ? args.status : 'pending';
    const res = comments.listAdminComments({
      status: args.status === 'all' ? '' : status,
      pageSize: limit,
      page: 1,
    });
    return {
      total: res.total,
      items: (res.items || []).map((c) => ({
        id: c.id,
        resourceId: c.resourceId,
        resourceName: c.resourceName,
        nickname: scrubPii(c.nickname),
        content: scrubPii(c.body),
        status: c.status,
        reply: c.replyBody || '',
        createdAt: c.createdAt,
      })),
    };
  },

  // ---------- Two-Phase Proposal Tools (NEVER mutate DB directly!) ----------

  async propose_create_resource(args = {}, ctx) {
    const type = args.type === 'software' ? 'software' : 'website';
    const name = cleanText(args.name, 80);
    const summary = cleanText(args.summary, 200);
    if (!name || !summary) throw httpError(400, 'INVALID_INPUT', '名称和一句话简介不能为空');
    const categoryId = resolveCategoryId(args.categorySlug);
    const { byId } = categoryLookup();
    const categoryName = categoryId ? byId.get(categoryId)?.name : '';

    const primaryUrl = type === 'website' ? String(args.url || args.officialUrl || '').trim() : String(args.officialUrl || args.url || '').trim();
    if (!primaryUrl) throw httpError(400, 'URL_REQUIRED', '必须提供公开官网地址');
    safeUrl(primaryUrl);

    const urlsToCheck = [primaryUrl];
    const platformLinks = Array.isArray(args.platformLinks)
      ? args.platformLinks
          .filter((p) => p && p.platform && p.url)
          .map((p) => {
            safeUrl(p.url);
            urlsToCheck.push(p.url);
            return { platform: String(p.platform).toLowerCase(), url: String(p.url).trim() };
          })
      : [];
    const dupes = linkImport.duplicates(urlsToCheck);
    if (dupes.length) {
      return {
        blocked: true,
        reason: '检测到站内已存在重复资源，已阻止创建重复入库建议',
        duplicates: dupes,
      };
    }

    const cleanSources = Array.isArray(args.sources) && args.sources.length
      ? args.sources
          .filter((s) => s && s.url)
          .slice(0, 5)
          .map((s) => ({ url: safeUrl(s.url).href, label: cleanText(s.label || '官方网站', 40) }))
      : [{ url: primaryUrl, label: '官方网站' }];

    let iconToken = '';
    let iconPreviewUrl = '';
    if (args.iconToken && /^[a-f0-9]{32}$/.test(String(args.iconToken))) {
      try {
        icons.readStaged(String(args.iconToken), ctx.admin.adminId);
        iconToken = String(args.iconToken);
        iconPreviewUrl = `/api/admin/icons/stage/${iconToken}/preview`;
      } catch {
        iconToken = '';
      }
    }

    const desiredStatus = args.status === 'published' ? 'published' : 'draft';
    const payload = {
      type,
      name,
      summary,
      description: String(args.description || '').slice(0, 12000),
      url: type === 'website' ? primaryUrl : '',
      officialUrl: primaryUrl,
      categoryId,
      categorySlug: args.categorySlug,
      tags: Array.isArray(args.tags) ? args.tags.map((t) => cleanText(t, 24)).filter(Boolean).slice(0, 10) : [],
      audience: Array.isArray(args.audience) ? args.audience.map((t) => cleanText(t, 24)).filter(Boolean).slice(0, 6) : [],
      recommendation: cleanText(args.recommendation || '', 300),
      pricingType: ['free', 'freemium', 'paid', 'unknown'].includes(args.pricingType) ? args.pricingType : 'unknown',
      pricingNote: cleanText(args.pricingNote || '', 200),
      limitations: cleanText(args.limitations || '', 300),
      platform: type === 'software' ? (args.platform || (platformLinks[0] && platformLinks[0].platform) || 'windows') : '',
      platformLinks: type === 'software' ? platformLinks : [],
      sources: cleanSources,
      status: desiredStatus,
      iconToken,
    };

    const proposal = createProposal(ctx.admin, {
      kind: 'create_resource',
      title: `收录新${type === 'website' ? '网站' : '软件'}：${name}`,
      summary: `${categoryName || '未分类'} · ${desiredStatus === 'published' ? '确认后发布' : '确认后存为草稿'}${iconToken ? ' · 含官方图标' : ' · 暂无图标'}`,
      preview: {
        name,
        type,
        categoryName,
        categorySlug: args.categorySlug,
        url: primaryUrl,
        summary,
        description: payload.description,
        tags: payload.tags,
        pricingType: payload.pricingType,
        pricingNote: payload.pricingNote,
        status: desiredStatus,
        iconPreviewUrl,
        sources: cleanSources,
      },
      payload,
    });
    ctx.proposals.push(proposal);
    return { proposalCreated: true, proposal };
  },

  async propose_batch_update_resources(args = {}, ctx) {
    const rawItems = Array.isArray(args.items) ? args.items : [];
    if (!rawItems.length) throw httpError(400, 'EMPTY_BATCH', '至少需要提供一条待修改资源');
    if (rawItems.length > MAX_BATCH_UPDATE) {
      throw httpError(400, 'BATCH_TOO_LARGE', `单次批量修改建议最多 ${MAX_BATCH_UPDATE} 条`);
    }
    const ALLOWED_PATCH_KEYS = new Set([
      'categorySlug', 'tags', 'featured', 'status', 'summary', 'recommendation', 'verifiedAt', 'verificationState', 'iconToken',
    ]);
    const reason = cleanText(args.reason || '批量整理与更新', 160);
    const { byId } = categoryLookup();
    const prepared = [];
    const diffs = [];

    for (const entry of rawItems) {
      const id = intId(entry.id);
      const current = resources.getAdminResource(id);
      const rawPatch = entry.patch && typeof entry.patch === 'object' ? entry.patch : {};
      const cleanPatch = {};
      for (const [k, v] of Object.entries(rawPatch)) {
        if (!ALLOWED_PATCH_KEYS.has(k)) continue;
        cleanPatch[k] = v;
      }
      const updatePayload = {};
      const diffEntries = [];
      if (cleanPatch.categorySlug !== undefined) {
        const nextCatId = resolveCategoryId(cleanPatch.categorySlug);
        if (nextCatId !== current.categoryId) {
          updatePayload.categoryId = nextCatId;
          diffEntries.push({
            field: '分类',
            before: current.category?.name || '未分类',
            after: byId.get(nextCatId)?.name || '未分类',
          });
        }
      }
      if (Array.isArray(cleanPatch.tags)) {
        const nextTags = cleanPatch.tags.map((t) => cleanText(t, 24)).filter(Boolean).slice(0, 12);
        if (JSON.stringify(nextTags) !== JSON.stringify(current.tags || [])) {
          updatePayload.tags = nextTags;
          diffEntries.push({ field: '标签', before: (current.tags || []).join('、') || '无', after: nextTags.join('、') || '无' });
        }
      }
      if (typeof cleanPatch.featured === 'boolean' && cleanPatch.featured !== Boolean(current.featured)) {
        updatePayload.featured = cleanPatch.featured;
        diffEntries.push({ field: '首页精选', before: current.featured ? '是' : '否', after: cleanPatch.featured ? '是' : '否' });
      }
      if (cleanPatch.status === 'draft' || cleanPatch.status === 'published') {
        if (cleanPatch.status !== current.status) {
          updatePayload.status = cleanPatch.status;
          diffEntries.push({ field: '发布状态', before: current.status, after: cleanPatch.status });
        }
      }
      if (typeof cleanPatch.summary === 'string' && cleanPatch.summary.trim() && cleanPatch.summary.trim() !== current.summary) {
        updatePayload.summary = cleanText(cleanPatch.summary, 200);
        diffEntries.push({ field: '简介', before: current.summary, after: updatePayload.summary });
      }
      if (typeof cleanPatch.recommendation === 'string' && cleanPatch.recommendation.trim() !== (current.recommendation || '')) {
        updatePayload.recommendation = cleanText(cleanPatch.recommendation, 300);
        diffEntries.push({ field: '推荐语', before: current.recommendation || '无', after: updatePayload.recommendation });
      }
      if (typeof cleanPatch.verifiedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(cleanPatch.verifiedAt) && cleanPatch.verifiedAt !== current.verifiedAt) {
        updatePayload.verifiedAt = cleanPatch.verifiedAt;
        diffEntries.push({ field: '核验日期', before: current.verifiedAt || '无', after: cleanPatch.verifiedAt });
      }
      if (['verified', 'partial', 'pending'].includes(cleanPatch.verificationState) && cleanPatch.verificationState !== current.verificationState) {
        updatePayload.verificationState = cleanPatch.verificationState;
        diffEntries.push({ field: '核验状态', before: current.verificationState, after: cleanPatch.verificationState });
      }
      let iconToken = '';
      let iconPreviewUrl = '';
      if (cleanPatch.iconToken && /^[a-f0-9]{32}$/.test(String(cleanPatch.iconToken))) {
        icons.readStaged(String(cleanPatch.iconToken), ctx.admin.adminId);
        iconToken = String(cleanPatch.iconToken);
        iconPreviewUrl = `/api/admin/icons/stage/${iconToken}/preview`;
        diffEntries.push({ field: '官方图标', before: current.iconUrl ? '已有图标' : '无图标', after: '绑定新抓取图标' });
      }
      if (!diffEntries.length) continue;
      prepared.push({ id, name: current.name, patch: { ...updatePayload, iconToken } });
      diffs.push({ id, name: current.name, iconPreviewUrl, changes: diffEntries });
    }

    if (!prepared.length) {
      return { proposalCreated: false, message: '检查后所有目标字段与现有值一致，无需改动。' };
    }

    const proposal = createProposal(ctx.admin, {
      kind: 'batch_update_resources',
      title: `批量更新 ${prepared.length} 条资源`,
      summary: reason,
      preview: { reason, diffs },
      payload: { reason, items: prepared },
    });
    ctx.proposals.push(proposal);
    return { proposalCreated: true, proposal };
  },

  async propose_review_submission(args = {}, ctx) {
    const id = intId(args.submissionId);
    const sub = submissions.getSubmissionById(id);
    if (!sub) throw notFound('投稿不存在');
    if (sub.status !== 'pending') {
      return { blocked: true, reason: `投稿 #${id} 当前状态为 ${sub.status}，非待审状态` };
    }
    const decision = args.decision === 'approve' ? 'approve' : 'reject';
    const reviewNote = cleanText(args.reviewNote || '', 300);
    if (!reviewNote) throw httpError(400, 'NOTE_REQUIRED', '请提供审核说明或拒绝理由');
    const overrides = {};
    if (decision === 'approve' && args.overrides && typeof args.overrides === 'object') {
      if (args.overrides.name) overrides.name = cleanText(args.overrides.name, 80);
      if (args.overrides.summary) overrides.summary = cleanText(args.overrides.summary, 200);
      if (args.overrides.categorySlug) overrides.categorySlug = normalizeSlug(args.overrides.categorySlug);
      if (Array.isArray(args.overrides.tags)) overrides.tags = args.overrides.tags.map((t) => cleanText(t, 24)).filter(Boolean);
    }
    const dupes = sub.url ? linkImport.duplicates([sub.url]) : [];
    const proposal = createProposal(ctx.admin, {
      kind: 'review_submission',
      title: `${decision === 'approve' ? '通过' : '拒绝'}投稿 #${id}：${sub.name}`,
      summary: reviewNote,
      preview: {
        submissionId: id,
        name: sub.name,
        url: sub.url || '',
        summary: sub.summary,
        decision,
        reviewNote,
        riskNotes: cleanText(args.riskNotes || '', 300),
        duplicates: dupes,
        overrides,
      },
      payload: { submissionId: id, decision, reviewNote, overrides },
    });
    ctx.proposals.push(proposal);
    return { proposalCreated: true, proposal };
  },

  async propose_review_comment(args = {}, ctx) {
    const id = intId(args.commentId);
    const row = q.get(
      `SELECT c.id, c.resource_id AS resourceId, c.nickname, c.body, c.status, c.reply_body AS replyBody, r.name AS resourceName
         FROM comments c LEFT JOIN resources r ON r.id = c.resource_id
        WHERE c.id = ? AND c.status != 'trashed'`,
      id
    );
    if (!row) throw notFound('留言不存在');
    const statusAction = ['approve', 'reject', 'hide', 'keep'].includes(args.statusAction) ? args.statusAction : 'keep';
    const reply = typeof args.reply === 'string' ? cleanText(args.reply, 600) : '';
    const rejectNote = typeof args.rejectNote === 'string' ? cleanText(args.rejectNote, 200) : '';
    if (statusAction === 'reject' && !rejectNote) {
      throw httpError(400, 'NOTE_REQUIRED', '拒绝留言必须填写理由');
    }
    if (statusAction === 'keep' && !reply) {
      throw httpError(400, 'EMPTY_ACTION', '至少需要调整留言状态或提供回复草稿');
    }
    const actionLabel = { approve: '通过', reject: '拒绝', hide: '隐藏', keep: '保持状态' }[statusAction];
    const proposal = createProposal(ctx.admin, {
      kind: 'review_comment',
      title: `留言 #${id}（${row.resourceName || '资源'}）：${actionLabel}${reply ? ' + 回复' : ''}`,
      summary: reply ? `拟回复：${reply.slice(0, 80)}` : (rejectNote || `将留言状态改为 ${actionLabel}`),
      preview: {
        commentId: id,
        resourceName: row.resourceName || '',
        nickname: row.nickname,
        content: row.body,
        currentStatus: row.status,
        statusAction,
        rejectNote,
        reply,
        riskNotes: cleanText(args.riskNotes || '', 300),
      },
      payload: { commentId: id, statusAction, rejectNote, reply },
    });
    ctx.proposals.push(proposal);
    return { proposalCreated: true, proposal };
  },
};

// ---------- Proposal Execution (Confirm & Cancel with Audit Logging) ----------

async function executeProposal(proposal, edits, admin) {
  const actor = `${admin.username} (agent)`;

  if (proposal.kind === 'create_resource') {
    const p = { ...proposal.payload };
    if (edits && typeof edits === 'object') {
      if (typeof edits.name === 'string' && edits.name.trim()) p.name = cleanText(edits.name, 80);
      if (typeof edits.summary === 'string' && edits.summary.trim()) p.summary = cleanText(edits.summary, 200);
      if (edits.status === 'draft' || edits.status === 'published') p.status = edits.status;
    }
    const iconToken = p.iconToken || undefined;
    delete p.iconToken;
    if (p.status === 'published') {
      p.verificationState = 'pending';
    }
    const created = resources.createResource(p, {
      actor,
      actorType: 'admin',
      source: 'admin',
      iconToken,
    });
    recordAudit({
      resourceId: created.id,
      actor,
      actorType: 'admin',
      source: 'admin',
      action: 'agent.create',
      changes: { proposalId: proposal.id, name: created.name, status: created.status, hasIcon: Boolean(created.iconUrl) },
    });
    return { resourceId: created.id, name: created.name, status: created.status, url: `/resources/${created.id}` };
  }

  if (proposal.kind === 'batch_update_resources') {
    const updated = [];
    for (const item of proposal.payload.items) {
      const patch = { ...item.patch };
      const iconToken = patch.iconToken || undefined;
      delete patch.iconToken;
      const res = resources.updateResource(item.id, patch, {
        actor,
        actorType: 'admin',
        source: 'admin',
        iconToken,
      });
      updated.push({ id: res.id, name: res.name });
    }
    recordAudit({
      resourceId: updated.length === 1 ? updated[0].id : null,
      actor,
      actorType: 'admin',
      source: 'admin',
      action: 'agent.batchUpdate',
      changes: { proposalId: proposal.id, reason: proposal.payload.reason, count: updated.length, ids: updated.map((x) => x.id) },
    });
    return { count: updated.length, updated };
  }

  if (proposal.kind === 'review_submission') {
    const p = { ...proposal.payload };
    const note = (edits && typeof edits.reviewNote === 'string' && edits.reviewNote.trim())
      ? cleanText(edits.reviewNote, 300)
      : p.reviewNote;
    if (p.decision === 'approve') {
      const result = await submissions.approveSubmission(p.submissionId, {
        reviewer: actor,
        overrides: { ...(p.overrides || {}), reviewNote: note },
      });
      recordAudit({
        resourceId: result.resource?.id || null,
        actor,
        actorType: 'admin',
        source: 'admin',
        action: 'agent.reviewSubmission',
        changes: { proposalId: proposal.id, submissionId: p.submissionId, decision: 'approve', note },
      });
      return { submissionId: p.submissionId, decision: 'approve', resourceId: result.resource?.id || null };
    }
    const rejected = await submissions.rejectSubmission(p.submissionId, {
      reviewer: actor,
      note,
    });
    recordAudit({
      resourceId: null,
      actor,
      actorType: 'admin',
      source: 'admin',
      action: 'agent.reviewSubmission',
      changes: { proposalId: proposal.id, submissionId: p.submissionId, decision: 'reject', note },
    });
    return { submissionId: p.submissionId, decision: 'reject', status: rejected.status };
  }

  if (proposal.kind === 'review_comment') {
    const p = { ...proposal.payload };
    const reply = edits && typeof edits.reply === 'string' ? cleanText(edits.reply, 600) : p.reply;
    const rejectNote = edits && typeof edits.rejectNote === 'string' ? cleanText(edits.rejectNote, 200) : p.rejectNote;
    let out = null;
    if (p.statusAction !== 'keep') {
      const targetStatus = p.statusAction === 'approve' ? 'approved' : p.statusAction === 'reject' ? 'rejected' : 'hidden';
      out = comments.reviewComment(p.commentId, targetStatus, { actor, note: rejectNote });
    }
    if (reply) {
      out = comments.setCommentReply(p.commentId, reply, { actor });
    }
    recordAudit({
      resourceId: out?.resourceId || null,
      actor,
      actorType: 'admin',
      source: 'admin',
      action: 'agent.reviewComment',
      changes: { proposalId: proposal.id, commentId: p.commentId, statusAction: p.statusAction, hasReply: Boolean(reply) },
    });
    return { commentId: p.commentId, status: out?.status, hasReply: Boolean(reply) };
  }

  throw httpError(400, 'UNKNOWN_PROPOSAL_KIND', '不支持的操作类型');
}

// ---------- DeepSeek Tool-Calling Loop ----------

const SYSTEM_PROMPT = `你是「拾用 SHIYONG」管理后台的运营 Agent（副驾驶），帮助管理员高效完成站内运营与维护。
你严格遵循以下工作规范与安全边界：
1. 你只能使用系统提供的白名单业务工具；绝不假装拥有 Shell、任意 SQL、删除资源、封禁访客、修改密码/站点设置或补发凭证的权限，遇到高危请求应明确说明属于受限范围并提示管理员在对应后台页面人工操作。
2. 所有写操作必须采用「先预览确认，再由管理员点击执行」两阶段模式：调用 propose_* 工具生成确认卡片，严禁谎称“已直接写入数据库”，而应说明“已生成待确认卡片，请核对后点击确认执行”。
3. 严禁编造官网地址、图标、资源 ID 或统计数字。每次分析或建卡前必须先调用查询/抓取工具获取真实数据；收录新资源时，优先调用 preview_url_import 查重并抓取官方图标，再按拾用规范撰写清晰的中文简介、标签、适用人群和推荐语，然后调用 propose_create_resource。
4. 审核投稿和留言时，重点检查是否含破解/盗版/引流广告/重复收录/失效链接，草拟得体、客观、克制的中文回复或拒审说明。
5. 输出简洁、结构化、中文表达自然，用条目和具体 ID/名称方便管理员快速决策。`;

async function callDeepSeek(messages, signal) {
  if (customLlmCaller) {
    return customLlmCaller({ messages, tools: TOOL_SCHEMAS, model: getModel(), signal });
  }
  const apiKey = getDeepSeekKey();
  if (!apiKey) {
    throw httpError(503, 'AGENT_UNCONFIGURED', '尚未配置 DeepSeek API Key（SHIYONG_DEEPSEEK_KEY），请先在服务器环境文件中配置');
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPSTREAM_TIMEOUT_MS);
  const onAbort = () => ctrl.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  try {
    const resp = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      redirect: 'error',
      signal: ctrl.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: getModel(),
        messages,
        tools: TOOL_SCHEMAS,
        tool_choice: 'auto',
        temperature: 0.2,
        max_tokens: 1800,
      }),
    });
    if (!resp.ok) {
      if (resp.status === 401 || resp.status === 403) {
        throw httpError(502, 'UPSTREAM_AUTH', 'DeepSeek 密钥校验未通过，请检查服务器环境变量 SHIYONG_DEEPSEEK_KEY');
      }
      if (resp.status === 402) {
        throw httpError(502, 'UPSTREAM_BALANCE', 'DeepSeek 账户余额不足，请充值后再试');
      }
      if (resp.status === 429) {
        throw httpError(429, 'UPSTREAM_RATE', 'DeepSeek 接口当前请求繁忙，请稍后再试');
      }
      throw httpError(502, 'UPSTREAM_ERROR', `DeepSeek 接口暂不可用（HTTP ${resp.status}），请稍后重试`);
    }
    const data = await resp.json();
    const choice = data && data.choices && data.choices[0];
    if (!choice || !choice.message) {
      throw httpError(502, 'UPSTREAM_EMPTY', 'DeepSeek 未返回有效回复');
    }
    return {
      message: choice.message,
      usage: data.usage || null,
    };
  } catch (err) {
    if (err.status) throw err;
    if (err.name === 'AbortError') {
      throw httpError(504, 'UPSTREAM_TIMEOUT', 'DeepSeek 响应超时或已取消，请重试');
    }
    throw httpError(502, 'UPSTREAM_NETWORK', '无法连接到 DeepSeek 接口，请检查服务器网络');
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

function sendSse(res, event, data) {
  if (res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function checkRate(adminId) {
  const now = Date.now();
  for (const [k, b] of rateBuckets) if (b.resetAt <= now) rateBuckets.delete(k);
  const bucket = rateBuckets.get(adminId) || { count: 0, resetAt: now + RATE_WINDOW_MS };
  if (bucket.count >= RATE_LIMIT_PER_MIN) {
    throw httpError(429, 'AGENT_RATE_LIMIT', '后台 Agent 请求过于频繁，请 1 分钟后再试');
  }
  bucket.count += 1;
  rateBuckets.set(adminId, bucket);
}

// ---------- Routes (mounted under /api/admin/agent AFTER requireAdmin + requireSameOrigin + requireCsrf) ----------

router.use(noStore);

router.get('/status', (req, res) => {
  purgeExpiredProposals();
  const pendingProposals = [...proposals.values()]
    .filter((p) => p.adminId === req.admin.adminId && p.status === 'pending')
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(publicProposal);

  res.json({
    configured: Boolean(getDeepSeekKey() || customLlmCaller),
    provider: 'DeepSeek',
    model: getModel(),
    pendingProposals,
    quickPrompts: [
      { label: '全库体检', prompt: '请对全站资源做一次健康巡检（包括缺图、简介过短、超期复核，并抽检 10 条链接可用性），整理出优先修复清单。' },
      { label: '需求缺口洞察', prompt: '分析目前各分类体量、搜索零结果热词和近 7 天前台 AI 提问需求，指出最值得补充的 3 个工具方向。' },
      { label: '初审待处理投稿', prompt: '请读取所有待审投稿，检查是否重复和疑似风险，逐条给出通过或拒绝建议单。' },
      { label: '初审待处理留言', prompt: '请读取待审核留言，帮我排查垃圾广告并为正常留言草拟得体的回复建议单。' },
      { label: '收录新网址', prompt: '帮我抓取并整理这个网站的收录草稿：https://' },
    ],
    boundaries: [
      '白名单业务工具，禁止 Shell 与任意 SQL',
      '读自动、写确认（所有入库/修改/审核均需人工点击确认）',
      '外网抓取启用 SSRF 内网拦截，绝不向模型暴露密码、密钥或恢复凭证',
      '每次确认执行均自动写入「修改记录」审计日志',
    ],
  });
});

router.post('/chat', express.json({ limit: '48kb' }), async (req, res, next) => {
  const adminId = req.admin.adminId;
  try {
    checkRate(adminId);
  } catch (err) {
    return next(err);
  }
  if (activeRuns.has(adminId)) {
    return next(httpError(429, 'AGENT_BUSY', '当前已有正在执行的运营 Agent 任务，请等待完成或取消'));
  }

  const rawPrompt = cleanText(req.body?.message || '', 2000);
  if (!rawPrompt) {
    return next(httpError(400, 'EMPTY_MESSAGE', '请输入操作指令'));
  }
  const rawHistory = Array.isArray(req.body?.history) ? req.body.history.slice(-MAX_HISTORY_MSGS) : [];
  const safeHistory = [];
  for (const h of rawHistory) {
    if (!h || (h.role !== 'user' && h.role !== 'assistant')) continue;
    const content = cleanText(h.content || '', 2000);
    if (content) safeHistory.push({ role: h.role, content });
  }

  activeRuns.add(adminId);
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...safeHistory,
    { role: 'user', content: rawPrompt },
  ];
  const ctx = {
    admin: req.admin,
    signal: controller.signal,
    proposals: [],
  };
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;

  try {
    let finalAnswer = '';
    for (let step = 0; step < MAX_TOOL_STEPS; step += 1) {
      if (controller.signal.aborted) break;
      sendSse(res, 'step', {
        phase: 'thinking',
        step: step + 1,
        label: step === 0 ? '正在理解指令并规划工具调用…' : '正在综合工具结果继续分析…',
      });

      const llmRes = await callDeepSeek(messages, controller.signal);
      if (llmRes.usage) {
        totalPromptTokens += Number(llmRes.usage.prompt_tokens) || 0;
        totalCompletionTokens += Number(llmRes.usage.completion_tokens) || 0;
      }
      const msg = llmRes.message;
      const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];

      if (!toolCalls.length) {
        finalAnswer = String(msg.content || '').trim();
        break;
      }

      messages.push({
        role: 'assistant',
        content: msg.content || '',
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls) {
        if (controller.signal.aborted) break;
        const name = tc?.function?.name || '';
        const label = TOOL_LABELS[name] || `未知工具 (${name})`;
        sendSse(res, 'step', { phase: 'tool_start', tool: name, label });

        let toolOut;
        if (!Object.prototype.hasOwnProperty.call(TOOL_HANDLERS, name)) {
          toolOut = { error: 'FORBIDDEN_TOOL', message: `工具 ${name} 不在后台安全白名单内，已拒绝调用` };
        } else {
          try {
            const parsedArgs = tc?.function?.arguments ? JSON.parse(tc.function.arguments) : {};
            const beforePropCount = ctx.proposals.length;
            toolOut = await TOOL_HANDLERS[name](parsedArgs, ctx);
            if (ctx.proposals.length > beforePropCount) {
              for (let i = beforePropCount; i < ctx.proposals.length; i += 1) {
                sendSse(res, 'proposal', { proposal: ctx.proposals[i] });
              }
            }
          } catch (toolErr) {
            toolOut = {
              error: toolErr.code || 'TOOL_ERROR',
              message: toolErr.message || '工具执行失败',
            };
          }
        }

        sendSse(res, 'step', {
          phase: 'tool_done',
          tool: name,
          label,
          ok: !toolOut?.error,
        });

        messages.push({
          role: 'tool',
          tool_call_id: tc.id || ('call_' + step),
          content: JSON.stringify(toolOut).slice(0, 14000),
        });
      }
    }

    if (!finalAnswer && !controller.signal.aborted) {
      finalAnswer = '已完成上述工具分析与草稿准备。如需继续执行写操作，请在下方待确认卡片中核对并点击确认。';
    }
    sendSse(res, 'answer', {
      content: finalAnswer,
      proposals: ctx.proposals,
      usage: {
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
      },
    });
    sendSse(res, 'done', { ok: true });
  } catch (err) {
    if (!controller.signal.aborted) {
      sendSse(res, 'error', {
        code: err.code || 'AGENT_ERROR',
        message: err.message || '后台 Agent 处理失败，请稍后重试',
      });
    }
  } finally {
    activeRuns.delete(adminId);
    if (!res.writableEnded) res.end();
  }
});

router.post('/proposals/:id/confirm', express.json({ limit: '16kb' }), async (req, res, next) => {
  try {
    purgeExpiredProposals();
    const proposal = proposals.get(req.params.id);
    if (!proposal || proposal.adminId !== req.admin.adminId) {
      throw notFound('该待确认卡片不存在或已过期，请重新生成');
    }
    if (proposal.status !== 'pending') {
      throw httpError(409, 'PROPOSAL_ALREADY_HANDLED', `该建议卡片已处于「${proposal.status}」状态，不可重复执行`);
    }
    proposal.status = 'executing';
    try {
      const result = await executeProposal(proposal, req.body?.edits || null, req.admin);
      proposal.status = 'confirmed';
      proposal.result = result;
      res.json({ ok: true, proposal: publicProposal(proposal), result });
    } catch (execErr) {
      proposal.status = 'pending';
      throw execErr;
    }
  } catch (err) {
    next(err);
  }
});

router.post('/proposals/:id/cancel', (req, res, next) => {
  try {
    purgeExpiredProposals();
    const proposal = proposals.get(req.params.id);
    if (!proposal || proposal.adminId !== req.admin.adminId) {
      throw notFound('该待确认卡片不存在或已过期');
    }
    if (proposal.status === 'confirmed') {
      throw httpError(409, 'PROPOSAL_CONFIRMED', '该建议已确认执行，无法取消');
    }
    proposal.status = 'cancelled';
    cleanupProposalArtifacts(proposal);
    proposals.delete(proposal.id);
    res.json({ ok: true, id: req.params.id });
  } catch (err) {
    next(err);
  }
});

module.exports = {
  router,
  TOOL_SCHEMAS,
  TOOL_HANDLERS,
  setTestHooks,
  scrubPii,
  _proposals: proposals,
};
