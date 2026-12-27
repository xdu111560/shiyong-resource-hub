'use strict';

const crypto = require('node:crypto');
const { clientIp } = require('./client-ip');
const config = require('./config');
const { q } = require('./db');

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;

/** scrypt password hash: scrypt$N$r$p$salt$hash */
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 64 * 1024 * 1024,
  });
  return ['scrypt', SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString('hex'), hash.toString('hex')].join('$');
}

function verifyPassword(password, stored) {
  try {
    const parts = String(stored).split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const [, N, r, p, saltHex, hashHex] = parts;
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(String(password), salt, expected.length, {
      N: Number(N),
      r: Number(r),
      p: Number(p),
      maxmem: 64 * 1024 * 1024,
    });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function passwordProblems(password) {
  const pw = String(password || '');
  const problems = [];
  if (pw.length < 10) problems.push('密码至少 10 个字符');
  if (pw.length > 200) problems.push('密码最多 200 个字符');
  if (!/[A-Za-z]/.test(pw)) problems.push('密码需包含字母');
  if (!/[0-9]/.test(pw)) problems.push('密码需包含数字');
  if (/^(password|12345|admin|qwerty)/i.test(pw)) problems.push('密码过于常见');
  return problems;
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

function parseCookies(header = '') {
  const out = {};
  if (typeof header !== 'string' || header === '') return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

function serializeCookie(name, value, options = {}) {
  const bits = [`${name}=${encodeURIComponent(value)}`];
  bits.push(`Path=${options.path || '/'}`);
  if (options.maxAge !== undefined) bits.push(`Max-Age=${Math.floor(options.maxAge / 1000)}`);
  if (options.httpOnly !== false) bits.push('HttpOnly');
  bits.push(`SameSite=${options.sameSite || 'Strict'}`);
  if (options.secure || config.cookieSecure) bits.push('Secure');
  return bits.join('; ');
}

function createSession(adminId) {
  const id = randomToken(32);
  const csrf = randomToken(32);
  const now = Date.now();
  q.run(
    'INSERT INTO sessions (id, admin_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    id,
    adminId,
    csrf,
    now,
    now + config.sessionTtlMs
  );
  return { id, csrf, expiresAt: now + config.sessionTtlMs };
}

function getSession(req) {
  const cookies = req.cookies || parseCookies(req.headers.cookie);
  const sid = cookies.sid;
  if (!sid) return null;
  const row = q.get(
    `SELECT s.id, s.admin_id, s.csrf, s.expires_at, a.username, a.role, a.display_name, a.status
			 FROM sessions s JOIN admins a ON a.id = s.admin_id
			 WHERE s.id = ?`,
    sid
  );
  if (!row) return null;
  if (row.expires_at < Date.now() || row.status !== 'active') {
    q.run('DELETE FROM sessions WHERE id = ?', sid);
    return null;
  }
  const isSuper = row.role === 'super' || String(row.username || '').toLowerCase() === 'admin';
  return {
    id: row.id,
    adminId: row.admin_id,
    csrf: row.csrf,
    username: row.username,
    displayName: row.display_name || row.username,
    role: isSuper ? 'super' : (row.role || 'admin'),
    isSuper,
  };
}

function destroySession(sessionId) {
  if (sessionId) q.run('DELETE FROM sessions WHERE id = ?', sessionId);
}

function destroyAllSessions(adminId) {
  q.run('DELETE FROM sessions WHERE admin_id = ?', adminId);
}

function purgeExpiredSessions() {
  q.run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function rateLimitKey(req, username) {
  return `${clientIp(req)}|${String(username || '').toLowerCase().slice(0, 64)}`;
}

function checkLoginRate(req, username) {
  const key = rateLimitKey(req, username);
  const row = q.get('SELECT count, first_at, blocked_until FROM login_attempts WHERE key = ?', key);
  if (!row) return { blocked: false, remaining: config.loginMaxFailures };
  const now = Date.now();
  if (row.blocked_until > now) {
    return { blocked: true, retryAfterMs: row.blocked_until - now, remaining: 0 };
  }
  if (now - row.first_at > config.loginWindowMs) {
    q.run('DELETE FROM login_attempts WHERE key = ?', key);
    return { blocked: false, remaining: config.loginMaxFailures };
  }
  const remaining = Math.max(0, config.loginMaxFailures - row.count);
  return { blocked: remaining <= 0, retryAfterMs: row.blocked_until > now ? row.blocked_until - now : 0, remaining };
}

function recordLoginFailure(req, username) {
  const key = rateLimitKey(req, username);
  const now = Date.now();
  const row = q.get('SELECT count, first_at FROM login_attempts WHERE key = ?', key);
  if (!row || now - row.first_at > config.loginWindowMs) {
    q.run(
      'INSERT INTO login_attempts (key, count, first_at, blocked_until) VALUES (?, 1, ?, 0) ON CONFLICT(key) DO UPDATE SET count = 1, first_at = excluded.first_at, blocked_until = 0',
      key,
      now
    );
    return;
  }
  const count = row.count + 1;
  const blockedUntil = count >= config.loginMaxFailures ? now + config.loginBlockMs : 0;
  q.run(
    'UPDATE login_attempts SET count = ?, blocked_until = ? WHERE key = ?',
    count,
    blockedUntil,
    key
  );
}

function clearLoginFailures(req, username) {
  q.run('DELETE FROM login_attempts WHERE key = ?', rateLimitKey(req, username));
}

module.exports = {
  hashPassword,
  verifyPassword,
  passwordProblems,
  randomToken,
  parseCookies,
  serializeCookie,
  createSession,
  getSession,
  destroySession,
  destroyAllSessions,
  purgeExpiredSessions,
  safeEqual,
  clientIp,
  checkLoginRate,
  recordLoginFailure,
  clearLoginFailures,
};
