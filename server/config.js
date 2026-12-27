'use strict';

const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function envInt(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

function envBool(name, fallback = false) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw === '1' || raw.toLowerCase() === 'true';
}

const config = {
  root: ROOT,
  publicDir: path.join(ROOT, 'public'),
  host: process.env.HOST || '127.0.0.1',
  port: envInt('PORT', 4173),
  production: process.env.NODE_ENV === 'production',
  dataDir: path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data')),
  uploadsDir: path.resolve(process.env.UPLOADS_DIR || path.join(ROOT, 'uploads')),
  // 真实产品图标属于不可再分发的私有资产，放在仓库外的数据目录，部署时不会被覆盖。
  privateIconsDir: path.resolve(
    process.env.PRIVATE_ICONS_DIR || path.join(process.env.DATA_DIR || path.join(ROOT, 'data'), 'private-icons')
  ),
  maxUploadBytes: envInt('MAX_UPLOAD_MB', 200) * 1024 * 1024,
  maxJsonBytes: envInt('MAX_JSON_KB', 256) * 1024,
  sessionTtlMs: envInt('SESSION_TTL_MINUTES', 720) * 60 * 1000,
  cookieSecure: envBool('COOKIE_SECURE', false),
  trustProxy: envBool('TRUST_PROXY', false),
  // 全局限流：每 IP 每窗口请求数；静态资源（/assets、/media）不计入，避免多图页面误伤。
  rateLimitEnabled: envBool('RATE_LIMIT_ENABLED', true),
  rateLimitWindowMs: envInt('RATE_LIMIT_WINDOW_MINUTES', 1) * 60 * 1000,
  rateLimitMax: envInt('RATE_LIMIT_MAX', 600),
  loginMaxFailures: envInt('LOGIN_MAX_FAILURES', 5),
  loginWindowMs: envInt('LOGIN_WINDOW_MINUTES', 15) * 60 * 1000,
  loginBlockMs: envInt('LOGIN_BLOCK_MINUTES', 15) * 60 * 1000,
  // 投稿：私有附件目录、单文件上限、待审总配额、投稿限速
  privateUploadsDir: path.resolve(
    process.env.SUBMISSION_DIR || path.join(process.env.DATA_DIR || path.join(ROOT, 'data'), 'private-submissions')
  ),
  submitMaxBytes: envInt('SUBMIT_MAX_MB', 50) * 1024 * 1024,
  submitQuotaBytes: envInt('SUBMIT_QUOTA_MB', 1024) * 1024 * 1024,
  submitRateMax: envInt('SUBMIT_RATE_MAX', 5),
  submitRateWindowMs: envInt('SUBMIT_RATE_WINDOW_MINUTES', 60) * 60 * 1000,
  submitConcurrency: envInt('SUBMIT_CONCURRENCY', 2),
  submitMaxFields: envInt('SUBMIT_MAX_FIELDS', 30),
  submitMaxParts: envInt('SUBMIT_MAX_PARTS', 40),
  logRequests: envBool('LOG_REQUESTS', false),
  // 公开留言：每 IP 每窗口条数、同资源重复正文记忆窗口、全局待审配额、正文大小上限。
  commentRateMax: envInt('COMMENT_RATE_MAX', 5),
  commentRateWindowMs: envInt('COMMENT_RATE_WINDOW_MINUTES', 60) * 60 * 1000,
  commentPendingQuota: envInt('COMMENT_PENDING_QUOTA', 1000),
  commentMaxJsonBytes: envInt('COMMENT_MAX_JSON_KB', 16) * 1024,
  commentDuplicateWindowMs: envInt('COMMENT_DUPLICATE_WINDOW_MINUTES', 60) * 60 * 1000,
  commentTokenTtlMs: envInt('COMMENT_TOKEN_TTL_MINUTES', 30) * 60 * 1000,
  // 有期 HMAC 限速标识的有效期（略大于窗口，过期行由写入路径清理）。
  commentTagTtlMs: envInt('COMMENT_TAG_TTL_MINUTES', 120) * 60 * 1000,
  // 免注册访客身份：会话有效期、恢复凭证有效期、头像目录与配额、每身份留言频率。
  visitorSessionTtlMs: envInt('VISITOR_SESSION_DAYS', 180) * 24 * 60 * 60 * 1000,
  visitorAvatarDir: path.resolve(
    process.env.VISITOR_AVATAR_DIR ||
      path.join(process.env.DATA_DIR || path.join(ROOT, 'data'), 'visitor-avatars')
  ),
  visitorAvatarMaxBytes: envInt('VISITOR_AVATAR_MAX_KB', 2048) * 1024,
  visitorAvatarMaxStaged: envInt('VISITOR_AVATAR_MAX_STAGED', 20),
  visitorAvatarMaxFiles: envInt('VISITOR_AVATAR_MAX_FILES', 2000),
  visitorAvatarMaxStorageMb: envInt('VISITOR_AVATAR_MAX_MB', 256),
  visitorAvatarStageTtlMs: envInt('VISITOR_AVATAR_STAGE_MINUTES', 120) * 60 * 1000,
  visitorCommentRateMax: envInt('VISITOR_COMMENT_RATE_MAX', 3),
  visitorCommentRateWindowMs: envInt('VISITOR_COMMENT_RATE_WINDOW_MINUTES', 60) * 60 * 1000,
  visitorCreateRateMax: envInt('VISITOR_CREATE_RATE_MAX', 5),
  visitorRestoreRateMax: envInt('VISITOR_RESTORE_RATE_MAX', 10),
  // 后台补发恢复凭证：每个管理员每窗口最多调用次数（含失败），防止口令泄露后被刷接口。
  visitorReissueRateMax: envInt('ADMIN_REISSUE_RATE_MAX', 10),
  visitorReissueRateWindowMs: envInt('ADMIN_REISSUE_RATE_WINDOW_MINUTES', 60) * 60 * 1000,
  // 后台团队聊天：私有媒体目录、单图/单视频上限、默认保留天数（标记永久保存除外）。
  adminChatMediaDir: path.resolve(
    process.env.ADMIN_CHAT_MEDIA_DIR ||
      path.join(process.env.DATA_DIR || path.join(ROOT, 'data'), 'admin-chat-media')
  ),
  adminChatImageMaxBytes: envInt('ADMIN_CHAT_IMAGE_MAX_MB', 10) * 1024 * 1024,
  adminChatVideoMaxBytes: envInt('ADMIN_CHAT_VIDEO_MAX_MB', 30) * 1024 * 1024,
  adminChatRetentionDays: envInt('ADMIN_CHAT_RETENTION_DAYS', 30),
  // 可信公开源：只读服务端环境变量，绝不从 Host/X-Forwarded-Host 推导。
  publicOrigin: process.env.PUBLIC_ORIGIN || '',
};

config.dbPath = path.join(config.dataDir, 'shiyong.db');

module.exports = config;