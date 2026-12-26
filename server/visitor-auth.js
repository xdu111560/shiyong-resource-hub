'use strict';

/**
 * 访客账号登录与绑定（GitHub OAuth PKCE + 邮箱验证码）。
 *
 * 安全设计：
 * - 完全复用现有 visitors / visitor_sessions / visitor_sid 体系，不破坏老的恢复凭证；
 * - GitHub OAuth 校验 HMAC 签名 HttpOnly state Cookie + PKCE (S256) + 严格相对路径 returnTo；
 * - 邮箱库内只存加盐域分隔哈希（provider_uid）与脱敏展示（ab***@xx.com），不暴露原始邮箱；
 * - 验证码 6 位纯数字、哈希存储、10 分钟过期、最多输错 5 次作废、60 秒冷却、单邮箱每日上限与 IP 限流；
 * - 所有认证路由均设 Cache-Control: private, no-store 与 Vary: Cookie。
 */

const crypto = require('node:crypto');
const express = require('express');
const config = require('./config');
const { q, transaction, getSecret, setSecret } = require('./db');
const { httpError } = require('./errors');
const { recordAudit } = require('./audit');
const { safeEqual } = require('./security');
const visitors = require('./visitors');
const mailer = require('./mailer');

const router = express.Router();

const OAUTH_COOKIE = 'sy_gh_oauth';
const OAUTH_TTL_MS = 10 * 60 * 1000;
const CODE_TTL_MS = 10 * 60 * 1000;
const CODE_COOLDOWN_MS = 60 * 1000;
const CODE_MAX_DAILY = 6;
const CODE_MAX_ATTEMPTS = 5;

const EMAIL_RE = /^[a-z0-9._%+-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

function env(name) {
  return String(process.env[name] || '').trim();
}

function githubConfigured() {
  return Boolean(env('GITHUB_CLIENT_ID') && env('GITHUB_CLIENT_SECRET'));
}

function emailConfigured() {
  return mailer.isConfigured();
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

function hmacSign(secretKey, payload) {
  return crypto.createHmac('sha256', secretKey).update(payload).digest('base64url');
}

function oauthSigningKey() {
  let key = getSecret('visitor-oauth-state');
  if (!key) {
    key = crypto.randomBytes(32).toString('hex');
    setSecret('visitor-oauth-state', key);
  }
  return key;
}

function emailPepper() {
  let key = getSecret('visitor-email-pepper');
  if (!key) {
    key = crypto.randomBytes(32).toString('hex');
    setSecret('visitor-email-pepper', key);
  }
  return key;
}

function normalizeEmail(raw) {
  if (typeof raw !== 'string') throw httpError(400, 'INVALID_EMAIL', '请输入有效的邮箱地址', { field: 'email' });
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned || cleaned.length > 120 || !EMAIL_RE.test(cleaned)) {
    throw httpError(400, 'INVALID_EMAIL', '请输入有效的邮箱地址', { field: 'email' });
  }
  return cleaned;
}

function maskEmail(email) {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  const head = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${head}***@${domain}`;
}

function hashEmail(normalizedEmail) {
  return crypto.createHmac('sha256', emailPepper()).update(`shiyong-email-v1:${normalizedEmail}`).digest('hex');
}

function hashCode(emailHash, code, purpose) {
  return crypto.createHmac('sha256', emailPepper()).update(`shiyong-code-v1:${purpose}:${emailHash}:${code}`).digest('hex');
}

function safeReturnTo(raw) {
  const text = String(raw || '/').trim();
  if (!text.startsWith('/') || text.startsWith('//') || text.includes('\r') || text.includes('\n')) return '/';
  return text.slice(0, 200);
}

function expectedOrigin(req) {
  if (config.publicOrigin) return config.publicOrigin;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || req.protocol || 'http';
  return `${proto}://${req.headers.host || ''}`;
}

function parseCookies(req) {
  const header = String(req.headers.cookie || '');
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      out[key] = part.slice(idx + 1).trim();
    }
  }
  return out;
}

function appendQuery(relPath, key, value) {
  const u = new URL(relPath, 'https://shiyong.local');
  u.searchParams.set(key, value);
  return u.pathname + u.search + u.hash;
}

function listBoundAccounts(visitorId) {
  return q
    .all(
      'SELECT provider, display_label AS label, created_at AS createdAt FROM visitor_auth_accounts WHERE visitor_id = ? ORDER BY id ASC',
      visitorId
    )
    .map((r) => ({ provider: r.provider, label: r.label, createdAt: r.createdAt }));
}

function issueSilentRecovery(visitorId) {
  const raw = crypto.randomBytes(32).toString('hex');
  const hash = sha256(`shiyong-visitor-recovery-v1:${raw}`);
  const nowIso = new Date().toISOString();
  q.run(
    `INSERT INTO visitor_credentials (visitor_id, hash, created_at, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(visitor_id) DO UPDATE SET hash = excluded.hash, updated_at = excluded.updated_at`,
    visitorId,
    hash,
    nowIso,
    nowIso
  );
  return raw;
}

function pickUniqueNickname(preferredRaw, fallbackPrefix) {
  const candidates = [];
  const raw = String(preferredRaw || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (raw) {
    const trimmed = Array.from(raw).slice(0, visitors.NICKNAME_MAX).join('');
    candidates.push(trimmed);
  }
  const base = Array.from(raw || fallbackPrefix).slice(0, 14).join('') || fallbackPrefix;
  for (let i = 0; i < 8; i += 1) {
    const suffix = crypto.randomBytes(2).toString('hex');
    candidates.push(`${base}_${suffix}`.slice(0, visitors.NICKNAME_MAX));
  }
  candidates.push(`${fallbackPrefix}_${crypto.randomBytes(3).toString('hex')}`);

  for (const cand of candidates) {
    try {
      const norm = visitors.normalizeNickname(cand);
      const clash = q.get('SELECT id FROM visitors WHERE nickname_key = ?', norm.key);
      if (!clash) return norm;
    } catch {
      continue;
    }
  }
  return visitors.normalizeNickname(`sy_${crypto.randomBytes(4).toString('hex')}`);
}

function createVisitorWithAuth({ provider, providerUid, displayLabel, preferredNickname, fallbackPrefix, bio = '' }) {
  return transaction(() => {
    const existing = q.get(
      'SELECT visitor_id FROM visitor_auth_accounts WHERE provider = ? AND provider_uid = ?',
      provider,
      providerUid
    );
    if (existing) {
      return { visitorId: existing.visitor_id, isNew: false };
    }
    const norm = pickUniqueNickname(preferredNickname, fallbackPrefix);
    const cleanBio = visitors.normalizeBio(bio ? Array.from(String(bio)).slice(0, visitors.BIO_MAX).join('') : '');
    const publicId = crypto.randomBytes(16).toString('hex');
    const nowIso = new Date().toISOString();
    const res = q.run(
      `INSERT INTO visitors (public_id, nickname, nickname_key, bio, avatar_kind, avatar_key, welcome_pending, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'auto', '', 1, ?, ?)`,
      publicId,
      norm.display,
      norm.key,
      cleanBio,
      nowIso,
      nowIso
    );
    const visitorId = Number(res.lastInsertRowid);
    issueSilentRecovery(visitorId);
    q.run(
      `INSERT INTO visitor_auth_accounts (visitor_id, provider, provider_uid, display_label, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      visitorId,
      provider,
      providerUid,
      displayLabel,
      nowIso,
      nowIso
    );
    recordAudit({
      resourceId: null,
      actor: norm.display,
      actorType: 'visitor',
      source: 'system',
      action: 'visitor.create',
      changes: { publicId, nickname: norm.display, provider },
    });
    return { visitorId, isNew: true };
  });
}

function cleanupExpiredEmailCodes() {
  const now = Date.now();
  q.run('DELETE FROM visitor_email_codes WHERE expires_at < ? OR (consumed_at IS NOT NULL AND consumed_at < ?)', now - 86400000, now - 86400000);
}

router.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  res.vary('Cookie');
  next();
});

router.use(express.json({ limit: '8kb' }));

// 1. 查询可用登录方式与当前身份已绑定账号
router.get('/methods', (req, res) => {
  const current = visitors.getVisitorSession(req);
  res.json({
    github: githubConfigured(),
    email: emailConfigured(),
    bound: current ? listBoundAccounts(current.visitor.id) : [],
  });
});

// 2. GitHub OAuth 发起
router.get('/github/start', (req, res, next) => {
  try {
    if (!githubConfigured()) {
      throw httpError(503, 'OAUTH_NOT_CONFIGURED', 'GitHub 登录暂未配置');
    }
    const mode = req.query.mode === 'bind' ? 'bind' : 'login';
    const returnTo = safeReturnTo(req.query.returnTo);
    let visitorId = null;
    if (mode === 'bind') {
      const current = visitors.getVisitorSession(req);
      if (!current || current.visitor.status !== 'active') {
        return res.redirect(302, appendQuery(returnTo, 'auth_error', 'auth_required'));
      }
      visitorId = current.visitor.id;
    }

    const state = crypto.randomBytes(16).toString('hex');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    const payload = Buffer.from(
      JSON.stringify({ state, mode, visitorId, returnTo, codeVerifier, exp: Date.now() + OAUTH_TTL_MS }),
      'utf8'
    ).toString('base64url');
    const signed = `${payload}.${hmacSign(oauthSigningKey(), payload)}`;

    res.cookie(OAUTH_COOKIE, signed, {
      httpOnly: true,
      secure: Boolean(config.cookieSecure || config.production),
      sameSite: 'lax',
      maxAge: OAUTH_TTL_MS,
      path: '/api/visitor/auth/github',
    });

    const redirectUri = `${expectedOrigin(req)}/api/visitor/auth/github/callback`;
    const authUrl = new URL('https://github.com/login/oauth/authorize');
    authUrl.searchParams.set('client_id', env('GITHUB_CLIENT_ID'));
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('scope', 'read:user');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    res.redirect(302, authUrl.href);
  } catch (err) {
    next(err);
  }
});

// 3. GitHub OAuth 回调
router.get('/github/callback', async (req, res) => {
  const clearOauthCookie = () => {
    res.clearCookie(OAUTH_COOKIE, { path: '/api/visitor/auth/github' });
  };
  let returnTo = '/';
  try {
    if (!githubConfigured()) {
      clearOauthCookie();
      return res.redirect(302, '/?auth_error=oauth_unavailable');
    }
    const rawCookie = parseCookies(req)[OAUTH_COOKIE] || '';
    clearOauthCookie();
    const dot = rawCookie.indexOf('.');
    if (dot <= 0) return res.redirect(302, '/?auth_error=oauth_state');
    const payloadB64 = rawCookie.slice(0, dot);
    const sig = rawCookie.slice(dot + 1);
    if (!safeEqual(hmacSign(oauthSigningKey(), payloadB64), sig)) {
      return res.redirect(302, '/?auth_error=oauth_state');
    }
    const stateObj = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    returnTo = safeReturnTo(stateObj.returnTo);
    if (!stateObj.exp || stateObj.exp < Date.now()) {
      return res.redirect(302, appendQuery(returnTo, 'auth_error', 'oauth_expired'));
    }
    if (req.query.error) {
      return res.redirect(302, appendQuery(returnTo, 'auth_error', 'oauth_cancelled'));
    }
    const code = String(req.query.code || '');
    const state = String(req.query.state || '');
    if (!code || !state || !safeEqual(stateObj.state, state)) {
      return res.redirect(302, appendQuery(returnTo, 'auth_error', 'oauth_state'));
    }

    const redirectUri = `${expectedOrigin(req)}/api/visitor/auth/github/callback`;
    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'shiyong-resource-hub',
      },
      body: JSON.stringify({
        client_id: env('GITHUB_CLIENT_ID'),
        client_secret: env('GITHUB_CLIENT_SECRET'),
        code,
        redirect_uri: redirectUri,
        code_verifier: stateObj.codeVerifier,
      }),
    });
    if (!tokenRes.ok) return res.redirect(302, appendQuery(returnTo, 'auth_error', 'oauth_exchange'));
    const tokenJson = await tokenRes.json();
    if (!tokenJson || !tokenJson.access_token) {
      return res.redirect(302, appendQuery(returnTo, 'auth_error', 'oauth_exchange'));
    }

    const userRes = await fetch('https://api.github.com/user', {
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: 'Bearer ' + tokenJson.access_token,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'shiyong-resource-hub',
      },
    });
    if (!userRes.ok) return res.redirect(302, appendQuery(returnTo, 'auth_error', 'oauth_profile'));
    const ghUser = await userRes.json();
    if (!ghUser || !ghUser.id || !ghUser.login) {
      return res.redirect(302, appendQuery(returnTo, 'auth_error', 'oauth_profile'));
    }

    const providerUid = String(ghUser.id);
    const displayLabel = '@' + String(ghUser.login).slice(0, 40);
    const nowIso = new Date().toISOString();

    if (stateObj.mode === 'bind') {
      const current = visitors.getVisitorSession(req);
      if (!current || current.visitor.status !== 'active' || current.visitor.id !== stateObj.visitorId) {
        return res.redirect(302, appendQuery(returnTo, 'auth_error', 'auth_required'));
      }
      const owner = q.get(
        "SELECT visitor_id FROM visitor_auth_accounts WHERE provider = 'github' AND provider_uid = ?",
        providerUid
      );
      if (owner && owner.visitor_id !== current.visitor.id) {
        return res.redirect(302, appendQuery(returnTo, 'auth_error', 'github_taken'));
      }
      q.run(
        `INSERT INTO visitor_auth_accounts (visitor_id, provider, provider_uid, display_label, created_at, updated_at)
         VALUES (?, 'github', ?, ?, ?, ?)
         ON CONFLICT(visitor_id, provider) DO UPDATE SET provider_uid = excluded.provider_uid, display_label = excluded.display_label, updated_at = excluded.updated_at`,
        current.visitor.id,
        providerUid,
        displayLabel,
        nowIso,
        nowIso
      );
      return res.redirect(302, appendQuery(returnTo, 'auth_ok', 'github_bound'));
    }

    // mode === 'login'
    const existing = q.get(
      "SELECT visitor_id FROM visitor_auth_accounts WHERE provider = 'github' AND provider_uid = ?",
      providerUid
    );
    let visitorId;
    let isNew = false;
    if (existing) {
      visitorId = existing.visitor_id;
      const v = q.get('SELECT * FROM visitors WHERE id = ?', visitorId);
      if (!v || v.status !== 'active') {
        return res.redirect(302, appendQuery(returnTo, 'auth_error', 'banned'));
      }
      q.run(
        "UPDATE visitor_auth_accounts SET display_label = ?, updated_at = ? WHERE visitor_id = ? AND provider = 'github'",
        displayLabel,
        nowIso,
        visitorId
      );
    } else {
      const created = createVisitorWithAuth({
        provider: 'github',
        providerUid,
        displayLabel,
        preferredNickname: ghUser.name || ghUser.login,
        fallbackPrefix: 'gh',
        bio: ghUser.bio || '',
      });
      visitorId = created.visitorId;
      isNew = created.isNew;
    }

    const session = visitors.createVisitorSession(visitorId, req);
    res.setHeader('Set-Cookie', visitors.visitorCookie(session.token, config.visitorSessionTtlMs / 1000));
    return res.redirect(302, appendQuery(returnTo, 'auth_ok', isNew ? 'github_new' : 'github'));
  } catch {
    clearOauthCookie();
    return res.redirect(302, appendQuery(returnTo, 'auth_error', 'oauth_failed'));
  }
});

// 4. 发送邮箱验证码（登录或绑定）
router.post('/email/send', async (req, res, next) => {
  try {
    visitors.requireSameOrigin(req);
    if (!emailConfigured()) {
      throw httpError(503, 'EMAIL_NOT_CONFIGURED', '邮箱验证码服务暂未配置');
    }
    const body = req.body || {};
    const purpose = body.purpose === 'bind' ? 'bind' : 'login';
    let current = null;
    if (purpose === 'bind') {
      current = visitors.getVisitorSession(req);
      if (!current || current.visitor.status !== 'active') {
        throw httpError(401, 'AUTH_REQUIRED', '请先登录身份后再绑定邮箱');
      }
      visitors.requireVisitorCsrf(req, current.session);
    }

    const ipRate = visitors.rateByIp(req, 'email-send', 10, 15 * 60 * 1000);
    if (ipRate.blocked) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((ipRate.retryAfterMs || 1000) / 1000))));
      throw httpError(429, 'EMAIL_RATE_LIMITED', '请求验证码过于频繁，请稍后再试');
    }

    const email = normalizeEmail(body.email);
    const emailHash = hashEmail(email);
    const maskedEmail = maskEmail(email);
    const now = Date.now();

    if (purpose === 'bind') {
      const owner = q.get(
        "SELECT visitor_id FROM visitor_auth_accounts WHERE provider = 'email' AND provider_uid = ?",
        emailHash
      );
      if (owner && owner.visitor_id !== current.visitor.id) {
        throw httpError(409, 'EMAIL_TAKEN', '该邮箱已绑定其他身份，可直接用该邮箱登录');
      }
    }

    const lastSent = q.get(
      'SELECT created_at FROM visitor_email_codes WHERE email_hash = ? ORDER BY id DESC LIMIT 1',
      emailHash
    );
    if (lastSent && now - Number(lastSent.created_at) < CODE_COOLDOWN_MS) {
      const waitSec = Math.ceil((CODE_COOLDOWN_MS - (now - Number(lastSent.created_at))) / 1000);
      res.setHeader('Retry-After', String(waitSec));
      throw httpError(429, 'EMAIL_COOLDOWN', `请 ${waitSec} 秒后再重新获取验证码`);
    }

    const dailyCount = q.get(
      'SELECT COUNT(*) AS n FROM visitor_email_codes WHERE email_hash = ? AND created_at > ?',
      emailHash,
      now - 86400000
    ).n;
    if (dailyCount >= CODE_MAX_DAILY) {
      throw httpError(429, 'EMAIL_DAILY_LIMIT', '该邮箱今日获取验证码次数已达上限，请明天再试');
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = hashCode(emailHash, code, purpose);
    const insertedId = q.run(
      `INSERT INTO visitor_email_codes (email_hash, code_hash, purpose, visitor_id, attempts, expires_at, created_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
      emailHash,
      codeHash,
      purpose,
      current ? current.visitor.id : null,
      now + CODE_TTL_MS,
      now
    ).lastInsertRowid;

    try {
      await mailer.sendVerificationCode({ to: email, code, purpose });
    } catch {
      q.run('DELETE FROM visitor_email_codes WHERE id = ?', insertedId);
      throw httpError(502, 'EMAIL_SEND_FAILED', '验证码发送失败，请稍后重试');
    }

    res.json({ ok: true, maskedEmail, cooldownSeconds: 60 });
  } catch (err) {
    next(err);
  }
});

// 5. 校验邮箱验证码（登录或绑定）
router.post('/email/verify', (req, res, next) => {
  try {
    visitors.requireSameOrigin(req);
    const body = req.body || {};
    const purpose = body.purpose === 'bind' ? 'bind' : 'login';
    let current = null;
    if (purpose === 'bind') {
      current = visitors.getVisitorSession(req);
      if (!current || current.visitor.status !== 'active') {
        throw httpError(401, 'AUTH_REQUIRED', '请先登录身份后再绑定邮箱');
      }
      visitors.requireVisitorCsrf(req, current.session);
    }

    const ipRate = visitors.rateByIp(req, 'email-verify', 20, 15 * 60 * 1000);
    if (ipRate.blocked) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((ipRate.retryAfterMs || 1000) / 1000))));
      throw httpError(429, 'EMAIL_RATE_LIMITED', '尝试过于频繁，请稍后再试');
    }

    const email = normalizeEmail(body.email);
    const code = String(body.code || '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(code)) {
      throw httpError(400, 'INVALID_CODE', '请输入 6 位数字验证码', { field: 'code' });
    }

    const emailHash = hashEmail(email);
    const maskedEmail = maskEmail(email);
    const now = Date.now();
    const row = q.get(
      `SELECT * FROM visitor_email_codes
        WHERE email_hash = ? AND purpose = ? AND consumed_at IS NULL AND expires_at >= ?
        ORDER BY id DESC LIMIT 1`,
      emailHash,
      purpose,
      now
    );
    if (!row || (purpose === 'bind' && row.visitor_id !== current.visitor.id)) {
      throw httpError(400, 'CODE_INVALID', '验证码无效或已过期，请重新获取');
    }
    if (row.attempts >= CODE_MAX_ATTEMPTS) {
      throw httpError(400, 'CODE_EXHAUSTED', '错误次数过多，请重新获取验证码');
    }

    const expectedHash = hashCode(emailHash, code, purpose);
    if (!safeEqual(row.code_hash, expectedHash)) {
      q.run('UPDATE visitor_email_codes SET attempts = attempts + 1 WHERE id = ?', row.id);
      throw httpError(400, 'CODE_INVALID', '验证码不正确，请检查后重试');
    }

    const nowIso = new Date().toISOString();

    if (purpose === 'bind') {
      transaction(() => {
        const consumed = q.run(
          'UPDATE visitor_email_codes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL',
          now,
          row.id
        );
        if (!consumed.changes) throw httpError(400, 'CODE_INVALID', '验证码已失效，请重新获取');
        const owner = q.get(
          "SELECT visitor_id FROM visitor_auth_accounts WHERE provider = 'email' AND provider_uid = ?",
          emailHash
        );
        if (owner && owner.visitor_id !== current.visitor.id) {
          throw httpError(409, 'EMAIL_TAKEN', '该邮箱已绑定其他身份');
        }
        q.run(
          `INSERT INTO visitor_auth_accounts (visitor_id, provider, provider_uid, display_label, created_at, updated_at)
           VALUES (?, 'email', ?, ?, ?, ?)
           ON CONFLICT(visitor_id, provider) DO UPDATE SET provider_uid = excluded.provider_uid, display_label = excluded.display_label, updated_at = excluded.updated_at`,
          current.visitor.id,
          emailHash,
          maskedEmail,
          nowIso,
          nowIso
        );
      });
      return res.json({ ok: true, bound: listBoundAccounts(current.visitor.id) });
    }

    // purpose === 'login'
    const outcome = transaction(() => {
      const consumed = q.run(
        'UPDATE visitor_email_codes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL',
        now,
        row.id
      );
      if (!consumed.changes) throw httpError(400, 'CODE_INVALID', '验证码已失效，请重新获取');

      const existing = q.get(
        "SELECT visitor_id FROM visitor_auth_accounts WHERE provider = 'email' AND provider_uid = ?",
        emailHash
      );
      if (existing) {
        const v = q.get('SELECT * FROM visitors WHERE id = ?', existing.visitor_id);
        if (!v || v.status !== 'active') throw httpError(403, 'VISITOR_BANNED', '该身份已被封禁，无法登录');
        return { visitorId: existing.visitor_id, isNew: false };
      }

      const preferred = typeof body.nickname === 'string' && body.nickname.trim()
        ? body.nickname.trim()
        : email.split('@')[0];
      return createVisitorWithAuth({
        provider: 'email',
        providerUid: emailHash,
        displayLabel: maskedEmail,
        preferredNickname: preferred,
        fallbackPrefix: 'sy',
      });
    });

    const session = visitors.createVisitorSession(outcome.visitorId, req);
    const rowVisitor = q.get('SELECT * FROM visitors WHERE id = ?', outcome.visitorId);
    res.setHeader('Set-Cookie', visitors.visitorCookie(session.token, config.visitorSessionTtlMs / 1000));
    res.json({
      ok: true,
      isNew: outcome.isNew,
      visitor: visitors.visitorSelf(rowVisitor),
      csrf: session.csrf,
      expiresAt: new Date(session.expiresAt).toISOString(),
      bound: listBoundAccounts(outcome.visitorId),
    });
  } catch (err) {
    next(err);
  }
});

// 6. 解绑第三方/邮箱登录方式
router.delete('/:provider', (req, res, next) => {
  try {
    visitors.requireSameOrigin(req);
    const current = visitors.getVisitorSession(req);
    if (!current || current.visitor.status !== 'active') {
      throw httpError(401, 'AUTH_REQUIRED', '请先登录');
    }
    visitors.requireVisitorCsrf(req, current.session);
    const provider = String(req.params.provider || '');
    if (provider !== 'github' && provider !== 'email') {
      throw httpError(400, 'INVALID_PROVIDER', '不支持的账号类型');
    }
    q.run('DELETE FROM visitor_auth_accounts WHERE visitor_id = ? AND provider = ?', current.visitor.id, provider);
    res.json({ ok: true, bound: listBoundAccounts(current.visitor.id) });
  } catch (err) {
    next(err);
  }
});

module.exports = {
  router,
  cleanupExpiredEmailCodes,
  listBoundAccounts,
  maskEmail,
  githubConfigured,
  emailConfigured,
};
