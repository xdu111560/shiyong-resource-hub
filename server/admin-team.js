'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const config = require('./config');
const { q, transaction } = require('./db');
const { hashPassword, passwordProblems, destroyAllSessions } = require('./security');
const { recordAudit } = require('./audit');
const { httpError, notFound } = require('./errors');
const { cleanText, intId } = require('./validate');

const adminsRouter = express.Router();
const chatRouter = express.Router();

const USERNAME_RE = /^[a-zA-Z0-9_-]{3,32}$/;
const SAFE_MEDIA_FILE_RE = /^[0-9a-f]{32}\.(png|jpg|gif|webp|mp4|webm|mov)$/;
const DATE_YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_MESSAGE_LEN = 1500;
const CHAT_RATE_WINDOW_MS = 60 * 1000;
const CHAT_RATE_MAX = 40;

const chatRates = new Map();
const sseClients = new Set();

function noStore(_req, res, next) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.vary('Cookie');
  next();
}

function isSuperRow(row) {
  return Boolean(row && (row.role === 'super' || String(row.username || '').toLowerCase() === 'admin'));
}

function toPublicAdmin(row) {
  const isSuper = isSuperRow(row);
  return {
    id: Number(row.id),
    username: row.username,
    displayName: row.display_name || row.username,
    role: isSuper ? 'super' : (row.role || 'admin'),
    isSuper,
    status: row.status || 'active',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at || null,
  };
}

function requireSuperAdmin(req, _res, next) {
  if (!req.admin || !req.admin.isSuper) {
    return next(httpError(403, 'SUPER_ADMIN_ONLY', '仅总管理员（admin）可执行管理员账号管理操作'));
  }
  next();
}

// ---------- Super-Admin CRUD (/api/admin/admins) ----------

adminsRouter.use(noStore, requireSuperAdmin);

adminsRouter.get('/', (_req, res) => {
  const rows = q.all(
    `SELECT id, username, display_name, role, status, created_at, updated_at, last_login_at
       FROM admins
      ORDER BY CASE WHEN LOWER(username) = 'admin' OR role = 'super' THEN 0 ELSE 1 END, id ASC`
  );
  res.json({ items: rows.map(toPublicAdmin) });
});

adminsRouter.post('/', express.json({ limit: '16kb' }), (req, res, next) => {
  try {
    const body = req.body || {};
    const username = String(body.username || '').trim();
    if (!USERNAME_RE.test(username)) {
      throw httpError(400, 'INVALID_USERNAME', '用户名需为 3–32 位字母、数字、下划线或连字符');
    }
    if (username.toLowerCase() === 'admin') {
      throw httpError(409, 'RESERVED_USERNAME', 'admin 为总管理员保留账号名');
    }
    const existing = q.get('SELECT id FROM admins WHERE LOWER(username) = LOWER(?)', username);
    if (existing) {
      throw httpError(409, 'DUPLICATE_USERNAME', `管理员用户名「${username}」已存在`);
    }
    const displayName = cleanText(body.displayName || '', 32) || username;
    const password = typeof body.password === 'string' ? body.password : '';
    const problems = passwordProblems(password);
    if (problems.length) {
      throw httpError(400, 'WEAK_PASSWORD', '密码不符合强度要求：' + problems.join('；'), problems);
    }

    const now = new Date().toISOString();
    const created = transaction(() => {
      const info = q.run(
        `INSERT INTO admins (username, password_hash, role, display_name, status, created_at, updated_at)
         VALUES (?, ?, 'admin', ?, 'active', ?, ?)`,
        username,
        hashPassword(password),
        displayName,
        now,
        now
      );
      const id = Number(info.lastInsertRowid);
      recordAudit({
        resourceId: null,
        actor: req.admin.username,
        actorType: 'admin',
        source: 'admin',
        action: 'admin.create',
        changes: { adminId: id, username, displayName, role: 'admin' },
      });
      return q.get('SELECT id, username, display_name, role, status, created_at, updated_at, last_login_at FROM admins WHERE id = ?', id);
    });

    res.status(201).json({ admin: toPublicAdmin(created) });
  } catch (err) {
    next(err);
  }
});

adminsRouter.patch('/:id', express.json({ limit: '16kb' }), (req, res, next) => {
  try {
    const id = intId(req.params.id);
    const target = q.get('SELECT * FROM admins WHERE id = ?', id);
    if (!target) throw notFound('管理员账号不存在');
    const targetIsSuper = isSuperRow(target);

    const body = req.body || {};
    const updates = [];
    const args = [];
    const auditChanges = { targetId: id, targetUsername: target.username };
    let revokeSessions = false;

    if (body.displayName !== undefined) {
      const nextName = cleanText(body.displayName, 32) || target.username;
      if (nextName !== (target.display_name || target.username)) {
        updates.push('display_name = ?');
        args.push(nextName);
        auditChanges.displayName = { before: target.display_name || target.username, after: nextName };
      }
    }

    if (body.status !== undefined) {
      const nextStatus = String(body.status);
      if (nextStatus !== 'active' && nextStatus !== 'disabled') {
        throw httpError(400, 'INVALID_STATUS', '状态只能是 active 或 disabled');
      }
      if (targetIsSuper && nextStatus !== 'active') {
        throw httpError(403, 'SUPER_ADMIN_PROTECTED', '总管理员（admin）不可被停用');
      }
      if (id === req.admin.adminId && nextStatus !== 'active') {
        throw httpError(403, 'SELF_DISABLE_FORBIDDEN', '不能停用当前登录账号');
      }
      if (nextStatus !== target.status) {
        updates.push('status = ?');
        args.push(nextStatus);
        auditChanges.status = { before: target.status, after: nextStatus };
        if (nextStatus === 'disabled') revokeSessions = true;
      }
    }

    if (typeof body.newPassword === 'string' && body.newPassword.length > 0) {
      if (targetIsSuper) {
        throw httpError(403, 'SUPER_ADMIN_PROTECTED', '总管理员密码请通过左侧「修改密码」自行修改');
      }
      const problems = passwordProblems(body.newPassword);
      if (problems.length) {
        throw httpError(400, 'WEAK_PASSWORD', '新密码不符合强度要求：' + problems.join('；'), problems);
      }
      updates.push('password_hash = ?');
      args.push(hashPassword(body.newPassword));
      auditChanges.passwordReset = true;
      revokeSessions = true;
    }

    if (!updates.length) {
      return res.json({ admin: toPublicAdmin(target) });
    }

    const now = new Date().toISOString();
    updates.push('updated_at = ?');
    args.push(now, id);

    const updated = transaction(() => {
      q.run(`UPDATE admins SET ${updates.join(', ')} WHERE id = ?`, ...args);
      if (revokeSessions) destroyAllSessions(id);
      recordAudit({
        resourceId: null,
        actor: req.admin.username,
        actorType: 'admin',
        source: 'admin',
        action: 'admin.update',
        changes: auditChanges,
      });
      return q.get('SELECT id, username, display_name, role, status, created_at, updated_at, last_login_at FROM admins WHERE id = ?', id);
    });

    res.json({ admin: toPublicAdmin(updated) });
  } catch (err) {
    next(err);
  }
});

adminsRouter.delete('/:id', (req, res, next) => {
  try {
    const id = intId(req.params.id);
    const target = q.get('SELECT * FROM admins WHERE id = ?', id);
    if (!target) throw notFound('管理员账号不存在');
    if (isSuperRow(target) || id === req.admin.adminId) {
      throw httpError(403, 'SUPER_ADMIN_PROTECTED', '不能删除总管理员（admin）或当前登录账号');
    }

    transaction(() => {
      destroyAllSessions(id);
      q.run('UPDATE admin_messages SET sender_id = NULL WHERE sender_id = ?', id);
      q.run('DELETE FROM admins WHERE id = ?', id);
      recordAudit({
        resourceId: null,
        actor: req.admin.username,
        actorType: 'admin',
        source: 'admin',
        action: 'admin.delete',
        changes: { deletedId: id, username: target.username, displayName: target.display_name || target.username },
      });
    });

    res.json({ ok: true, id });
  } catch (err) {
    next(err);
  }
});

// ---------- Admin Team Chat (/api/admin/chat) ----------

function dmChannelKey(idA, idB) {
  const a = Number(idA);
  const b = Number(idB);
  return a < b ? `dm:${a}:${b}` : `dm:${b}:${a}`;
}

function parseAndAuthorizeChannel(rawChannel, adminId) {
  const ch = String(rawChannel || 'lobby').trim();
  if (ch === 'lobby') return { channel: 'lobby', participants: null };
  const m = /^dm:(\d+):(\d+)$/.exec(ch);
  if (!m) throw httpError(400, 'INVALID_CHANNEL', '聊天频道格式无效');
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a <= 0 || b <= 0 || a === b || a > b) {
    throw httpError(400, 'INVALID_CHANNEL', '私聊频道标识无效');
  }
  if (adminId !== a && adminId !== b) {
    throw httpError(403, 'FORBIDDEN_CHANNEL', '无权查看或发送其他管理员之间的私聊消息');
  }
  return { channel: ch, participants: [a, b] };
}

function ensureChatMediaDir() {
  fs.mkdirSync(config.adminChatMediaDir, { recursive: true });
  return config.adminChatMediaDir;
}

function detectChatMedia(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  // PNG
  if (
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return { msgType: 'image', mime: 'image/png', ext: '.png' };
  }
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { msgType: 'image', mime: 'image/jpeg', ext: '.jpg' };
  }
  // GIF87a / GIF89a
  const head6 = buf.subarray(0, 6).toString('ascii');
  if (head6 === 'GIF87a' || head6 === 'GIF89a') {
    return { msgType: 'image', mime: 'image/gif', ext: '.gif' };
  }
  // WebP
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { msgType: 'image', mime: 'image/webp', ext: '.webp' };
  }
  // WebM (EBML header)
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { msgType: 'video', mime: 'video/webm', ext: '.webm' };
  }
  // ISO Base Media (MP4 / MOV): 'ftyp' box at offset 4
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii');
    if (brand === 'qt  ') return { msgType: 'video', mime: 'video/quicktime', ext: '.mov' };
    return { msgType: 'video', mime: 'video/mp4', ext: '.mp4' };
  }
  return null;
}

function sanitizeMediaName(raw, fallbackExt) {
  const cleaned = String(raw || '')
    .replace(/[\r\n\t\0]/g, ' ')
    .replace(/[\\/]/g, '_')
    .trim()
    .slice(0, 120);
  return cleaned || `attachment${fallbackExt || ''}`;
}

function removeMediaFileQuiet(fileName) {
  if (!fileName || !SAFE_MEDIA_FILE_RE.test(fileName)) return false;
  const full = path.join(config.adminChatMediaDir, fileName);
  try {
    fs.unlinkSync(full);
    return true;
  } catch {
    return false;
  }
}

function escapeLike(str) {
  return String(str).replace(/[\\%_]/g, '\\$&');
}

function messagePreviewText(row) {
  const text = String(row.body || '').trim();
  const tag = row.msg_type === 'image' ? '[图片]' : row.msg_type === 'video' ? '[视频]' : '';
  if (tag && text) return `${tag} ${text}`.slice(0, 48);
  if (tag) return `${tag} ${row.media_name || ''}`.trim().slice(0, 48);
  return text.slice(0, 48);
}

function formatMessage(row) {
  const id = Number(row.id);
  const hasMedia = Boolean(row.media_file && SAFE_MEDIA_FILE_RE.test(row.media_file));
  return {
    id,
    channel: row.channel,
    senderId: row.sender_id === null ? null : Number(row.sender_id),
    senderUsername: row.sender_username,
    senderName: row.sender_name || row.sender_username,
    senderRole: row.sender_role || 'admin',
    msgType: row.msg_type || 'text',
    body: row.body || '',
    media: hasMedia
      ? {
          url: `/api/admin/chat/media/${id}`,
          mime: row.media_mime || '',
          name: row.media_name || '',
          size: Number(row.media_size || 0),
        }
      : null,
    isPinned: Boolean(row.is_pinned),
    pinnedAt: row.pinned_at || null,
    createdAt: row.created_at,
  };
}

function purgeExpiredChatMessages(nowMs = Date.now()) {
  const days = Math.max(1, Number(config.adminChatRetentionDays || 30));
  const cutoff = new Date(nowMs - days * 86400 * 1000).toISOString();
  const expired = q.all(
    'SELECT id, media_file FROM admin_messages WHERE is_pinned = 0 AND created_at < ?',
    cutoff
  );
  if (!expired.length) return { deleted: 0, filesRemoved: 0, cutoff };
  q.run('DELETE FROM admin_messages WHERE is_pinned = 0 AND created_at < ?', cutoff);
  let filesRemoved = 0;
  for (const row of expired) {
    if (removeMediaFileQuiet(row.media_file)) filesRemoved += 1;
  }
  return { deleted: expired.length, filesRemoved, cutoff };
}

function broadcastChatEvent(channel, participants, eventName, payload) {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) {
    if (client.res.writableEnded) {
      sseClients.delete(client);
      continue;
    }
    if (channel !== 'lobby' && (!participants || !participants.includes(client.adminId))) {
      continue;
    }
    try {
      client.res.write(frame);
    } catch {
      sseClients.delete(client);
    }
  }
}

function checkChatRate(adminId) {
  const now = Date.now();
  for (const [k, b] of chatRates) if (b.resetAt <= now) chatRates.delete(k);
  const bucket = chatRates.get(adminId) || { count: 0, resetAt: now + CHAT_RATE_WINDOW_MS };
  if (bucket.count >= CHAT_RATE_MAX) {
    throw httpError(429, 'CHAT_RATE_LIMIT', '发送消息过快，请稍后再试');
  }
  bucket.count += 1;
  chatRates.set(adminId, bucket);
}

chatRouter.use(noStore);

chatRouter.get('/peers', (req, res) => {
  const meId = req.admin.adminId;
  const rows = q.all(
    `SELECT id, username, display_name, role, status, created_at, updated_at, last_login_at
       FROM admins
      WHERE status = 'active'
      ORDER BY CASE WHEN LOWER(username) = 'admin' OR role = 'super' THEN 0 ELSE 1 END, id ASC`
  );
  const peers = rows.map(toPublicAdmin);

  const channelSummary = (key) => {
    const last = q.get(
      'SELECT id, sender_name, msg_type, body, media_name, created_at FROM admin_messages WHERE channel = ? ORDER BY id DESC LIMIT 1',
      key
    );
    const total = q.get('SELECT COUNT(*) AS n FROM admin_messages WHERE channel = ?', key)?.n || 0;
    return {
      messageCount: total,
      lastMessage: last
        ? { id: Number(last.id), senderName: last.sender_name, preview: messagePreviewText(last), createdAt: last.created_at }
        : null,
    };
  };

  const channels = [
    {
      key: 'lobby',
      kind: 'lobby',
      label: '全部管理员群聊',
      ...channelSummary('lobby'),
    },
    ...peers
      .filter((p) => p.id !== meId)
      .map((p) => {
        const key = dmChannelKey(meId, p.id);
        return {
          key,
          kind: 'dm',
          peerId: p.id,
          peerUsername: p.username,
          peerRole: p.role,
          label: p.displayName,
          ...channelSummary(key),
        };
      }),
  ];

  res.json({
    me: {
      id: meId,
      username: req.admin.username,
      displayName: req.admin.displayName,
      role: req.admin.role,
      isSuper: req.admin.isSuper,
    },
    retentionDays: config.adminChatRetentionDays,
    imageMaxMb: Math.round(config.adminChatImageMaxBytes / (1024 * 1024)),
    videoMaxMb: Math.round(config.adminChatVideoMaxBytes / (1024 * 1024)),
    peers,
    channels,
  });
});

chatRouter.get('/messages', (req, res, next) => {
  try {
    const { channel } = parseAndAuthorizeChannel(req.query.channel, req.admin.adminId);
    const afterId = Math.max(0, Number.parseInt(String(req.query.afterId || '0'), 10) || 0);
    const beforeId = Math.max(0, Number.parseInt(String(req.query.beforeId || '0'), 10) || 0);
    const aroundId = Math.max(0, Number.parseInt(String(req.query.aroundId || '0'), 10) || 0);
    const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit || '60'), 10) || 60));

    let rows;
    if (aroundId > 0) {
      const half = Math.max(10, Math.floor(limit / 2));
      const before = q
        .all('SELECT * FROM admin_messages WHERE channel = ? AND id <= ? ORDER BY id DESC LIMIT ?', channel, aroundId, half)
        .reverse();
      const after = q.all(
        'SELECT * FROM admin_messages WHERE channel = ? AND id > ? ORDER BY id ASC LIMIT ?',
        channel,
        aroundId,
        half
      );
      rows = [...before, ...after];
    } else if (afterId > 0) {
      rows = q.all(
        'SELECT * FROM admin_messages WHERE channel = ? AND id > ? ORDER BY id ASC LIMIT ?',
        channel,
        afterId,
        limit
      );
    } else if (beforeId > 0) {
      rows = q
        .all('SELECT * FROM admin_messages WHERE channel = ? AND id < ? ORDER BY id DESC LIMIT ?', channel, beforeId, limit)
        .reverse();
    } else {
      rows = q
        .all('SELECT * FROM admin_messages WHERE channel = ? ORDER BY id DESC LIMIT ?', channel, limit)
        .reverse();
    }
    res.json({ channel, items: rows.map(formatMessage) });
  } catch (err) {
    next(err);
  }
});

chatRouter.get('/search', (req, res, next) => {
  try {
    const meId = req.admin.adminId;
    const rawChannel = String(req.query.channel || 'all').trim();
    const keyword = String(req.query.q || '').trim().slice(0, 100);
    const type = String(req.query.type || 'all').trim();
    const pinnedOnly = req.query.pinned === '1' || req.query.pinned === 'true';
    const fromRaw = String(req.query.from || '').trim();
    const toRaw = String(req.query.to || '').trim();
    const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit || '30'), 10) || 30));
    const offset = Math.max(0, Number.parseInt(String(req.query.offset || '0'), 10) || 0);

    const where = [];
    const params = [];

    if (rawChannel && rawChannel !== 'all') {
      const { channel } = parseAndAuthorizeChannel(rawChannel, meId);
      where.push('channel = ?');
      params.push(channel);
    } else {
      where.push("(channel = 'lobby' OR channel LIKE ? OR channel LIKE ?)");
      params.push(`dm:${meId}:%`, `dm:%:${meId}`);
    }

    if (type !== 'all') {
      if (!['text', 'image', 'video'].includes(type)) {
        throw httpError(400, 'INVALID_TYPE', '筛选类型仅支持 all/text/image/video');
      }
      where.push('msg_type = ?');
      params.push(type);
    }

    if (pinnedOnly) {
      where.push('is_pinned = 1');
    }

    if (keyword) {
      const like = `%${escapeLike(keyword)}%`;
      where.push("(body LIKE ? ESCAPE '\\' OR media_name LIKE ? ESCAPE '\\' OR sender_name LIKE ? ESCAPE '\\' OR sender_username LIKE ? ESCAPE '\\')");
      params.push(like, like, like, like);
    }

    if (fromRaw) {
      if (!DATE_YMD_RE.test(fromRaw)) throw httpError(400, 'INVALID_DATE', '开始日期格式应为 YYYY-MM-DD');
      const d = new Date(`${fromRaw}T00:00:00+08:00`);
      if (Number.isNaN(d.getTime())) throw httpError(400, 'INVALID_DATE', '开始日期无效');
      where.push('created_at >= ?');
      params.push(d.toISOString());
    }

    if (toRaw) {
      if (!DATE_YMD_RE.test(toRaw)) throw httpError(400, 'INVALID_DATE', '结束日期格式应为 YYYY-MM-DD');
      const d = new Date(`${toRaw}T23:59:59.999+08:00`);
      if (Number.isNaN(d.getTime())) throw httpError(400, 'INVALID_DATE', '结束日期无效');
      where.push('created_at <= ?');
      params.push(d.toISOString());
    }

    const sqlWhere = where.join(' AND ');
    const total = q.get(`SELECT COUNT(*) AS n FROM admin_messages WHERE ${sqlWhere}`, ...params)?.n || 0;
    const rows = q.all(
      `SELECT * FROM admin_messages WHERE ${sqlWhere} ORDER BY id DESC LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset
    );

    res.json({
      total,
      limit,
      offset,
      hasMore: offset + rows.length < total,
      items: rows.map(formatMessage),
    });
  } catch (err) {
    next(err);
  }
});

chatRouter.post('/messages', express.json({ limit: '16kb' }), (req, res, next) => {
  try {
    checkChatRate(req.admin.adminId);
    const { channel, participants } = parseAndAuthorizeChannel(req.body?.channel, req.admin.adminId);
    if (participants) {
      const otherId = participants[0] === req.admin.adminId ? participants[1] : participants[0];
      const peer = q.get("SELECT id FROM admins WHERE id = ? AND status = 'active'", otherId);
      if (!peer) throw httpError(404, 'PEER_NOT_FOUND', '对方管理员不存在或已停用');
    }
    const body = String(req.body?.body || '').replace(/\r\n/g, '\n').trim();
    if (!body) throw httpError(400, 'EMPTY_MESSAGE', '消息内容不能为空');
    if (body.length > MAX_MESSAGE_LEN) {
      throw httpError(400, 'MESSAGE_TOO_LONG', `单条消息最多 ${MAX_MESSAGE_LEN} 字`);
    }
    const isPinned = req.body?.pinned ? 1 : 0;
    const now = new Date().toISOString();
    const info = q.run(
      `INSERT INTO admin_messages (channel, sender_id, sender_username, sender_name, sender_role, msg_type, body, is_pinned, pinned_by, pinned_at, created_at)
       VALUES (?, ?, ?, ?, ?, 'text', ?, ?, ?, ?, ?)`,
      channel,
      req.admin.adminId,
      req.admin.username,
      req.admin.displayName || req.admin.username,
      req.admin.role || 'admin',
      body,
      isPinned,
      isPinned ? req.admin.adminId : null,
      isPinned ? now : null,
      now
    );
    const row = q.get('SELECT * FROM admin_messages WHERE id = ?', Number(info.lastInsertRowid));
    const msg = formatMessage(row);
    broadcastChatEvent(channel, participants, 'message', { message: msg });
    res.status(201).json({ message: msg });
  } catch (err) {
    next(err);
  }
});

chatRouter.post('/upload', (req, res, next) => {
  let channelInfo;
  let caption = '';
  let rawFilename = '';
  let isPinned = 0;
  try {
    checkChatRate(req.admin.adminId);
    channelInfo = parseAndAuthorizeChannel(req.query.channel || req.get('x-chat-channel'), req.admin.adminId);
    if (channelInfo.participants) {
      const otherId =
        channelInfo.participants[0] === req.admin.adminId ? channelInfo.participants[1] : channelInfo.participants[0];
      const peer = q.get("SELECT id FROM admins WHERE id = ? AND status = 'active'", otherId);
      if (!peer) throw httpError(404, 'PEER_NOT_FOUND', '对方管理员不存在或已停用');
    }
    const rawCap = req.get('x-chat-caption') || req.query.body || '';
    try {
      caption = decodeURIComponent(String(rawCap));
    } catch {
      caption = String(rawCap);
    }
    caption = caption.replace(/\r\n/g, '\n').trim();
    if (caption.length > MAX_MESSAGE_LEN) {
      throw httpError(400, 'MESSAGE_TOO_LONG', `说明文字最多 ${MAX_MESSAGE_LEN} 字`);
    }
    const rawNameHeader = req.get('x-file-name') || req.query.filename || '';
    try {
      rawFilename = decodeURIComponent(String(rawNameHeader));
    } catch {
      rawFilename = String(rawNameHeader);
    }
    isPinned = req.query.pinned === '1' || req.get('x-chat-pinned') === '1' ? 1 : 0;
  } catch (err) {
    return next(err);
  }

  const maxHard = Math.max(config.adminChatImageMaxBytes, config.adminChatVideoMaxBytes);
  const contentLen = Number.parseInt(String(req.get('content-length') || '0'), 10);
  if (Number.isFinite(contentLen) && contentLen > maxHard) {
    return next(httpError(413, 'MEDIA_TOO_LARGE', `文件大小超过上限（视频最大 ${Math.round(config.adminChatVideoMaxBytes / 1048576)}MB）`));
  }

  const dir = ensureChatMediaDir();
  const token = crypto.randomBytes(16).toString('hex');
  const tmpPath = path.join(dir, `${token}.part`);
  const ws = fs.createWriteStream(tmpPath, { flags: 'wx' });

  let totalBytes = 0;
  let headerChunks = [];
  let headerLen = 0;
  let finished = false;

  function fail(err) {
    if (finished) return;
    finished = true;
    try { ws.destroy(); } catch { /* ignore */ }
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    next(err);
  }

  req.on('data', (chunk) => {
    if (finished) return;
    totalBytes += chunk.length;
    if (totalBytes > maxHard) {
      req.pause();
      return fail(httpError(413, 'MEDIA_TOO_LARGE', `文件大小超过上限（视频最大 ${Math.round(config.adminChatVideoMaxBytes / 1048576)}MB）`));
    }
    if (headerLen < 32) {
      headerChunks.push(chunk);
      headerLen += chunk.length;
    }
    if (!ws.write(chunk)) {
      req.pause();
      ws.once('drain', () => {
        if (!finished) req.resume();
      });
    }
  });

  req.on('aborted', () => fail(httpError(499, 'UPLOAD_ABORTED', '上传已取消')));
  req.on('error', (err) => fail(err));
  ws.on('error', (err) => fail(err));

  req.on('end', () => {
    if (finished) return;
    ws.end(() => {
      if (finished) return;
      try {
        if (totalBytes <= 0) {
          throw httpError(400, 'EMPTY_FILE', '上传文件为空');
        }
        const headBuf = Buffer.concat(headerChunks).subarray(0, 32);
        const detected = detectChatMedia(headBuf);
        if (!detected) {
          throw httpError(400, 'UNSUPPORTED_MEDIA', '仅支持 PNG/JPEG/GIF/WebP 图片或 MP4/WebM/MOV 视频');
        }
        if (detected.msgType === 'image' && totalBytes > config.adminChatImageMaxBytes) {
          throw httpError(413, 'IMAGE_TOO_LARGE', `单张图片不能超过 ${Math.round(config.adminChatImageMaxBytes / 1048576)}MB`);
        }
        if (detected.msgType === 'video' && totalBytes > config.adminChatVideoMaxBytes) {
          throw httpError(413, 'VIDEO_TOO_LARGE', `单个视频不能超过 ${Math.round(config.adminChatVideoMaxBytes / 1048576)}MB`);
        }

        const finalFile = `${token}${detected.ext}`;
        const finalPath = path.join(dir, finalFile);
        fs.renameSync(tmpPath, finalPath);

        const safeName = sanitizeMediaName(rawFilename, detected.ext);
        const now = new Date().toISOString();
        const info = q.run(
          `INSERT INTO admin_messages (channel, sender_id, sender_username, sender_name, sender_role, msg_type, body, media_file, media_mime, media_name, media_size, is_pinned, pinned_by, pinned_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          channelInfo.channel,
          req.admin.adminId,
          req.admin.username,
          req.admin.displayName || req.admin.username,
          req.admin.role || 'admin',
          detected.msgType,
          caption,
          finalFile,
          detected.mime,
          safeName,
          totalBytes,
          isPinned,
          isPinned ? req.admin.adminId : null,
          isPinned ? now : null,
          now
        );
        const row = q.get('SELECT * FROM admin_messages WHERE id = ?', Number(info.lastInsertRowid));
        const msg = formatMessage(row);
        finished = true;
        broadcastChatEvent(channelInfo.channel, channelInfo.participants, 'message', { message: msg });
        res.status(201).json({ message: msg });
      } catch (err) {
        fail(err);
      }
    });
  });
});

chatRouter.get('/media/:id', (req, res, next) => {
  try {
    const id = intId(req.params.id);
    const row = q.get('SELECT id, channel, media_file, media_mime, media_name FROM admin_messages WHERE id = ?', id);
    if (!row || !row.media_file || !SAFE_MEDIA_FILE_RE.test(row.media_file)) {
      throw notFound('媒体文件不存在');
    }
    parseAndAuthorizeChannel(row.channel, req.admin.adminId);

    const filePath = path.join(config.adminChatMediaDir, row.media_file);
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      throw notFound('媒体文件已清理或不存在');
    }

    const total = stat.size;
    res.setHeader('Content-Type', row.media_mime || 'application/octet-stream');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=3600');

    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
      if (!m) {
        res.setHeader('Content-Range', `bytes */${total}`);
        return res.status(416).end();
      }
      let start = m[1] === '' ? 0 : Number.parseInt(m[1], 10);
      let end = m[2] === '' ? total - 1 : Number.parseInt(m[2], 10);
      if (m[1] === '' && m[2] !== '') {
        const suffix = Number.parseInt(m[2], 10);
        start = Math.max(0, total - suffix);
        end = total - 1;
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
        res.setHeader('Content-Range', `bytes */${total}`);
        return res.status(416).end();
      }
      end = Math.min(end, total - 1);
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(end - start + 1));
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(total));
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    next(err);
  }
});

chatRouter.patch('/messages/:id/pin', express.json({ limit: '4kb' }), (req, res, next) => {
  try {
    const id = intId(req.params.id);
    const row = q.get('SELECT * FROM admin_messages WHERE id = ?', id);
    if (!row) throw notFound('消息不存在');
    const { participants } = parseAndAuthorizeChannel(row.channel, req.admin.adminId);
    const nextPinned = req.body && req.body.pinned !== undefined ? Boolean(req.body.pinned) : !row.is_pinned;
    const now = nextPinned ? new Date().toISOString() : null;
    q.run(
      'UPDATE admin_messages SET is_pinned = ?, pinned_by = ?, pinned_at = ? WHERE id = ?',
      nextPinned ? 1 : 0,
      nextPinned ? req.admin.adminId : null,
      now,
      id
    );
    const updated = q.get('SELECT * FROM admin_messages WHERE id = ?', id);
    const msg = formatMessage(updated);
    broadcastChatEvent(row.channel, participants, 'pin', {
      id: msg.id,
      channel: msg.channel,
      isPinned: msg.isPinned,
      pinnedAt: msg.pinnedAt,
    });
    res.json({ message: msg });
  } catch (err) {
    next(err);
  }
});

chatRouter.delete('/messages/:id', (req, res, next) => {
  try {
    const id = intId(req.params.id);
    const row = q.get('SELECT * FROM admin_messages WHERE id = ?', id);
    if (!row) throw notFound('消息不存在');
    const isOwner = row.sender_id !== null && Number(row.sender_id) === req.admin.adminId;
    if (!isOwner && !req.admin.isSuper) {
      throw httpError(403, 'FORBIDDEN', '只能撤回自己的消息，或由总管理员删除');
    }
    const { participants } = parseAndAuthorizeChannel(row.channel, isOwner ? req.admin.adminId : (row.sender_id || req.admin.adminId));
    q.run('DELETE FROM admin_messages WHERE id = ?', id);
    removeMediaFileQuiet(row.media_file);
    broadcastChatEvent(row.channel, participants, 'delete', { id, channel: row.channel });
    res.json({ ok: true, id });
  } catch (err) {
    next(err);
  }
});

chatRouter.get('/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  res.write(`event: ready\ndata: ${JSON.stringify({ adminId: req.admin.adminId })}\n\n`);

  const client = { adminId: req.admin.adminId, res };
  sseClients.add(client);
  const heartbeat = setInterval(() => {
    if (res.writableEnded) {
      clearInterval(heartbeat);
      sseClients.delete(client);
      return;
    }
    res.write(': ping\n\n');
  }, 25000);
  heartbeat.unref?.();

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(client);
  });
});

module.exports = {
  adminsRouter,
  chatRouter,
  dmChannelKey,
  purgeExpiredChatMessages,
  detectChatMedia,
};
