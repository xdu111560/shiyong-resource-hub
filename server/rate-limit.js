'use strict';

/**
 * 全局请求限流（每 IP 每窗口）。
 *
 * 目的：给公开页面与所有 API 一个通用请求上限，防止单个来源无限抓取。
 * 已有的登录（checkLoginRate）、留言（checkCommentRate）、投稿（checkSubmitRate）
 * 等更严格的业务限流保持不变，本层只是兜底。
 *
 * 静态资源（/assets/、/media/ 的 GET/HEAD）不计入：一个页面会加载几十个图标、
 * 头像和特效脚本，把这些算进每 IP 配额会让校园 NAT 或正常读者被误伤。
 * 这些路径的内容都是固定文件或已严格校验的随机文件名，不做业务写入。
 *
 * 阈值与开关均可通过环境变量配置（见 server/config.js 与 .env.example）。
 * 使用 express-rate-limit 标准中间件，便于静态分析与审计。
 */

const rateLimit = require('express-rate-limit');
const config = require('./config');

const STATIC_PREFIXES = ['/assets/', '/media/'];

function isStaticAsset(req) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const pathname = req.path || '/';
  return STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function createGlobalLimiter() {
  return rateLimit({
    windowMs: config.rateLimitWindowMs,
    limit: config.rateLimitMax,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: (req) => !config.rateLimitEnabled || isStaticAsset(req),
    handler: (req, res) => {
      const retryAfterSeconds = Math.max(1, Math.ceil(config.rateLimitWindowMs / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error: { code: 'RATE_LIMITED', message: '请求过于频繁，请稍后再试' },
      });
    },
  });
}

module.exports = { createGlobalLimiter, isStaticAsset };
