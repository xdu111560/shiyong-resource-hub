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

const router = express.Router();

/* 留言 JSON 体单独限制在 16KB，避免和整站默认上限混用。 */
const commentJson = express.json({ limit: config.commentMaxJsonBytes });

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

router.get('/resources', (req, res) => {
  const result = listResources(req.query, { admin: false });
  res.json(result);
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
  res.json(comments.listPublicComments(req.params.id, req.query));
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
    const created = comments.createComment(req.params.id, req.body, req);
    res.status(201).json({
      comment: { status: 'pending' },
      receipt: '留言已提交，审核通过后会显示在下方。',
      id: created.id,
    });
  } catch (err) {
    next(err);
  }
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
