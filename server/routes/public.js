'use strict';

const fs = require('node:fs');
const express = require('express');
const config = require('../config');
const { getSettings, q } = require('../db');
const { listResources, getPublicResource, listCategories } = require('../resources');
const { diskPathFor, fileExists } = require('../files');
const { intId } = require('../validate');
const { notFound, httpError } = require('../errors');
const comments = require('../comments');
const visitors = require('../visitors');

const router = express.Router();
router.use('/visitor', (_req,res,next) => { res.set('Cache-Control','no-store'); next(); });

/* 留言 JSON 体单独限制在 16KB，避免和整站默认上限混用。 */
const commentJson = express.json({ limit: config.commentMaxJsonBytes });
/* 身份接口只收小 JSON，头像走原始二进制路由。 */
const visitorJson = express.json({ limit: 8 * 1024 });
const avatarRaw = express.raw({
  type: ['image/png', 'image/jpeg', 'image/webp'],
  limit: config.visitorAvatarMaxBytes,
});

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

router.get('/health', (req, res) => {
  res.json({ ok: true, site: getSettings().siteName });
});

/* 公开设置只暴露展示字段：settings 里可能有内部键，绝不整表返回。 */
const PUBLIC_SETTING_KEYS = ['siteName', 'tagline', 'description', 'announcement'];

router.get('/settings', (req, res) => {
  const all = getSettings();
  const settings = {};
  for (const key of PUBLIC_SETTING_KEYS) settings[key] = all[key];
  res.json({ settings });
});

router.get('/categories', (req, res) => {
  res.json({ items: listCategories({ withCounts: true }) });
});

router.get('/discovery', (_req,res) => {
  res.set(NO_STORE);
  const discovery = require('../discovery');
  const topics = [...discovery.topics].map(([key,[label]])=>({key,label,total:listResources({topic:key,pageSize:1}).total})).filter(t=>t.total);
  const daily = discovery.getDailyDiscovery(q, getPublicResource);
  const rankings = discovery.getFavoriteRankings(q, getPublicResource);
  const popular = rankings.windows.all.items.map((item) => ({ id: item.id, name: item.name }));
  res.json({ topics, popular, daily, rankings });
});

router.get('/resources', (req, res) => {
  const result = listResources(req.query, { admin: false });
  const isSuggest = req.query.suggest === '1' || req.query.suggest === 'true';
  if (!isSuggest && !result.total && typeof req.query.q === 'string' && req.query.q.trim() && !req.query.category && !req.query.type && !req.query.platform && !req.query.topic && !req.query.omitFeatured && !req.query.featured) {
    require('../discovery').recordMiss(req.query.q);
    require('../gaps').recordGap({
      rawTerm: req.query.q,
      source: 'search_miss',
      fingerprint: visitors.visitorIpTag(req),
    });
  }
  res.json(result);
});

router.post('/gaps/feedback', express.json({ limit: '4kb' }), (req, res) => {
  res.set(NO_STORE);
  const origin = req.headers.origin;
  if (origin && origin !== expectedOrigin(req)) {
    return res.status(403).json({ error: { code: 'CROSS_ORIGIN_BLOCKED', message: '跨站请求被拒绝' } });
  }
  const term = req.body && typeof req.body.term === 'string' ? req.body.term : '';
  const gaps = require('../gaps');
  if (!gaps.sanitizeGapTerm(term)) {
    return res.status(400).json({ error: { code: 'INVALID_GAP_TERM', message: '请填写 2–36 字的工具名称或用途，勿包含邮箱、手机号、网址或密钥' } });
  }
  const out = gaps.recordGap({
    rawTerm: term,
    source: 'feedback',
    fingerprint: visitors.visitorIpTag(req),
  });
  res.status(201).json({ ok: true, deduplicated: Boolean(out.deduplicated) });
});

const catalog=require('../catalog');
router.get('/catalog/facets', (req,res)=>{
  const type=req.query.type;
  if (!['website','software'].includes(type)) return res.status(400).json({error:{message:'请选择资源类型'}});
  res.json({items:catalog.facets(q,type)});
});
router.get('/resources/:id/similar', (req,res)=>{
  const r=getPublicResource(req.params.id);
  const base=q.get('SELECT r.*,c.slug category_slug FROM resources r LEFT JOIN categories c ON r.category_id=c.id WHERE r.id=?',r.id);
  const items=catalog.related(q,base).map(({id,reason})=>{
    const {description,...resource}=getPublicResource(id);
    return {...resource,reason};
  });
  res.json({items});
});

router.get('/resources/:id/alternatives', (req, res) => {
  res.set(NO_STORE);
  const aiTools = require('../ai-tools');
  res.json(aiTools.findAlternatives(req.params.id, {
    platform: req.query.platform || '',
    freeOnly: req.query.freeOnly === '1' || req.query.freeOnly === 'true',
    limit: 3,
  }));
});

router.get('/resources/:id', (req, res) => {
  res.json({ resource: getPublicResource(req.params.id) });
});

/**
 * 资源留言（C1/C2/C5）。
 *
 * 公开接口只返回 nickname/body/createdAt/reply，绝不返回 IP 标识、审核人、
 * 拒绝理由等内部字段；提交一律落到 pending，需要管理员审核后才公开。
 */
router.get('/resources/:id/comments', (req, res) => {
  res.set(NO_STORE);
  res.vary('Cookie');
  const current = visitors.getVisitorSession(req);
  const data = comments.listPublicComments(req.params.id, req.query);
  if (!current || current.visitor.status !== 'active') {
    for (const item of data.items) if (item.visitor) item.visitor.bio = '';
  }
  res.json(data);
});

router.get('/resources/:id/comments/token', (req, res) => {
  comments.assertCommentableResource(req.params.id);
  const token = comments.createCommentToken(req.params.id);
  res.json({ token: token.token, expiresAt: new Date(token.expiresAt).toISOString() });
});

/* 同源判定：优先用配置里的公开域名；未配置时以本次请求的 Host 为准，
   这样本地开发与带反向代理的生产都能保持「仅同源可提交」。 */
function expectedOrigin(req) {
  if (config.publicOrigin) return config.publicOrigin;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || req.protocol || 'http';
  return `${proto}://${req.headers.host || ''}`;
}

router.post('/resources/:id/comments', commentJson, (req, res, next) => {
  const origin = req.headers.origin;
  if (origin && origin !== expectedOrigin(req)) {
    return res.status(403).json({ error: { code: 'CROSS_ORIGIN_BLOCKED', message: '跨站请求被拒绝' } });
  }
  try {
    // 身份只能来自服务端会话：游客 / 未进入 / 会话失效一律拒绝匿名提交
    const current = visitors.getVisitorSession(req);
    if (!current) {
      throw httpError(401, 'AUTH_REQUIRED', '创建昵称身份后即可参与交流');
    }
    if (!comments.verifyCommentToken(req.headers['x-comment-token'], req.params.id)) {
      /* token 过期或不匹配：顺手发一张新的，前端可无感重试，不暴露内部细节。 */
      const fresh = comments.createCommentToken(req.params.id);
      res.setHeader('x-comment-token', fresh.token);
      throw httpError(400, 'COMMENT_TOKEN_INVALID', '页面已过期，请刷新后重新提交');
    }
    const rate = comments.checkCommentRate(req);
    if (rate.blocked) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((rate.retryAfterMs || 1000) / 1000))));
      throw httpError(429, 'COMMENT_RATE_LIMITED', '留言太频繁了，请稍后再试');
    }
    /* 每次尝试都计数，避免靠报错探测绕过限额。 */
    comments.recordCommentHit(req);
    const created = comments.createComment(req.params.id, req.body, req, current.visitor);
    res.status(201).json({
      comment: { status: 'pending' },
      receipt: '留言已提交，审核通过后会显示在下方。',
      id: created.id,
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// 免注册访客身份（V1–V6）
// ---------------------------------------------------------------------------

function sendIdentity(res, payload) {
  res.setHeader('Set-Cookie', payload.cookie);
  res.setHeader('Cache-Control', 'no-store');
  res.status(201).json({
    visitor: payload.visitor,
    recovery: payload.recovery || null,
    csrf: payload.session.csrf,
    expiresAt: new Date(payload.session.expiresAt).toISOString(),
  });
}

router.get('/visitor/session', (req, res) => {
  const current = visitors.getVisitorSession(req);
  res.setHeader('Cache-Control', 'no-store');
  if (!current) {
    return res.json({ visitor: null, csrf: null, expiresAt: null });
  }
  res.json({
    visitor: visitors.visitorSelf(current.visitor),
    csrf: current.session.csrf,
    expiresAt: new Date(current.session.expiresAt).toISOString(),
  });
});

/** 私有留言历史，只根据当前身份确定所有者。 */
router.get('/visitor/comments', (req, res, next) => {
  res.set(NO_STORE);
  res.vary('Cookie');
  try {
    const current = visitors.getVisitorSession(req);
    if (!current) throw httpError(401, 'AUTH_REQUIRED', '请先创建或恢复身份，再查看自己的留言');
    res.json(comments.listVisitorComments(current.visitor.id, req.query));
  } catch (err) {
    next(err);
  }
});

/** 创建头像暂存票据：创建流程还没有身份，头像暂存归属这张票据。 */
router.post('/visitor/avatar-ticket', (req, res, next) => {
  try {
    visitors.requireSameOrigin(req);
    const ticket = visitors.createAvatarTicket(req);
    res.setHeader('Set-Cookie', ticket.cookie);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  } catch (err) {
    if (err && err.status) return next(err);
    res.status(500).json({ error: { code: 'AVATAR_TICKET_FAILED', message: '暂时无法准备头像上传' } });
  }
});

router.post('/visitor/identities', visitorJson, (req, res, next) => {
  try {
    visitors.requireSameOrigin(req);
    const payload = visitors.createVisitor(req.body || {}, req);
    sendIdentity(res, payload);
  } catch (err) {
    next(err);
  }
});

router.post('/visitor/restore', visitorJson, (req, res, next) => {
  try {
    visitors.requireSameOrigin(req);
    const payload = visitors.restoreVisitor((req.body || {}).recovery, req);
    sendIdentity(res, payload);
  } catch (err) {
    next(err);
  }
});

/**
 * 领取「新身份首次欢迎」：同源 + 会话 CSRF + 原子 UPDATE，只有第一次 granted。
 * 不返回恢复凭证，也不接收任何客户端身份参数。
 */
router.post('/visitor/welcome/claim', visitorJson, (req, res, next) => {
  try {
    const current = visitors.getVisitorSession(req);
    if (!current) throw httpError(401, 'AUTH_REQUIRED', '会话已失效，请先恢复身份');
    visitors.requireSameOrigin(req);
    const out = visitors.claimWelcome(req, current.session, current.visitor);
    res.setHeader('Cache-Control', 'no-store');
    res.json(out);
  } catch (err) {
    next(err);
  }
});

router.post('/visitor/logout', visitorJson, (req, res, next) => {
  try {
    const current = visitors.getVisitorSession(req);
    if (!current) {
      res.setHeader('Set-Cookie', visitors.clearVisitorCookie());
      return res.json({ ok: true, visitor: null });
    }
    visitors.requireSameOrigin(req);
    visitors.switchToGuest(req, current.session, current.visitor);
    res.setHeader('Set-Cookie', visitors.clearVisitorCookie());
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, visitor: null });
  } catch (err) {
    next(err);
  }
});

router.patch('/visitor/profile', visitorJson, (req, res, next) => {
  try {
    const current = visitors.getVisitorSession(req);
    if (!current) throw httpError(401, 'AUTH_REQUIRED', '会话已失效，请先恢复身份');
    visitors.requireSameOrigin(req);
    const updated = visitors.updateProfile(req, current.session, current.visitor, req.body || {});
    res.setHeader('Cache-Control', 'no-store');
    res.json({ visitor: updated });
  } catch (err) {
    next(err);
  }
});

router.post('/visitor/recovery', visitorJson, (req, res, next) => {
  try {
    const current = visitors.getVisitorSession(req);
    if (!current) throw httpError(401, 'AUTH_REQUIRED', '会话已失效，请先恢复身份');
    visitors.requireSameOrigin(req);
    const out = visitors.regenerateRecovery(req, current.session, current.visitor);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ recovery: out.recovery });
  } catch (err) {
    next(err);
  }
});

/** 头像上传：游客创建流程（票据 cookie）与会话内更换共用，权限互不影响。 */
router.post('/visitor/avatar', avatarRaw, (req, res, next) => {
  (async () => {
    try {
      const current = visitors.getVisitorSession(req);
      visitors.requireSameOrigin(req);
      const kind = current ? 'session' : 'create';
      const result = await visitors.uploadAvatarFor(
        req,
        current && current.session,
        current && current.visitor,
        req.body,
        kind
      );
      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  })();
});

router.get('/visitor/avatar/stage/:token/preview', (req, res) => {
  const staged = visitors.stagedAvatarFile(req.params.token);
  if (!staged) return res.status(404).end();
  res.setHeader('Cache-Control', 'no-store');
  res.type(staged.mime);
  fs.createReadStream(staged.file).pipe(res);
});

router.get('/visitors', (req, res) => {
  res.set(NO_STORE);
  res.vary('Cookie');
  const current = visitors.getVisitorSession(req);
  if (!current) throw httpError(401, 'AUTH_REQUIRED', '请先创建或恢复身份，再查看拾友');
  if (current.visitor.status !== 'active') throw httpError(403, 'VISITOR_BANNED', '当前身份无法查看拾友');
  res.json(visitors.listMemberDirectory(req.query));
});

router.get('/visitors/:publicId/card', (req, res) => {
  res.set(NO_STORE);
  res.vary('Cookie');
  const current = visitors.getVisitorSession(req);
  if (!current) throw httpError(401, 'AUTH_REQUIRED', '请先创建或恢复身份，再查看个人资料');
  if (current.visitor.status !== 'active') throw httpError(403, 'VISITOR_BANNED', '当前身份无法查看个人资料');
  const row = q.get('SELECT * FROM visitors WHERE public_id = ?', String(req.params.publicId || ''));
  if (!row || row.status !== 'active') throw notFound('访客不存在');
  res.json({ visitor: visitors.memberCard(row) });
});

/**
 * Download an installer. The id is always a resource id; a bare file id can
 * never be used here, and unpublished resources can never yield a file.
 */
router.get('/downloads/:id', (req, res) => {
  /* O4：历史下载地址不再返回任何二进制，只给出明确说明。 */
  res.status(410).json({
    error: {
      code: 'DOWNLOAD_RETIRED',
      message: '本站已不再托管安装包，请到条目的「访问官网」获取官方下载。',
    },
  });
});

module.exports = router;
