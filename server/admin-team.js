'use strict';

const express = require('express');
const { q, transaction } = require('./db');
const { hashPassword, passwordProblems, destroyAllSessions } = require('./security');
const { recordAudit } = require('./audit');
const { httpError, notFound } = require('./errors');
const { cleanText, intId } = require('./validate');

const adminsRouter = express.Router();
const chatRouter = express.Router();

const USERNAME_RE = /^[a-zA-Z0-9_-]{3,32}$/;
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

function formatMessage(row) {
  return {
    id: Number(row.id),
    channel: row.channel,
    senderId: row.sender_id === null ? null : Number(row.sender_id),
    senderUsername: row.sender_username,
    senderName: row.sender_name || row.sender_username,
    senderRole: row.sender_role || 'admin',
    body: row.body,
    createdAt: row.created_at,
  };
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
      'SELECT id, sender_name, body, created_at FROM admin_messages WHERE channel = ? ORDER BY id DESC LIMIT 1',
      key
    );
    const total = q.get('SELECT COUNT(*) AS n FROM admin_messages WHERE channel = ?', key)?.n || 0;
    return {
      messageCount: total,
      lastMessage: last
        ? { id: Number(last.id), senderName: last.sender_name, preview: last.body.slice(0, 48), createdAt: last.created_at }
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
    peers,
    channels,
  });
});

chatRouter.get('/messages', (req, res, next) => {
  try {
    const { channel } = parseAndAuthorizeChannel(req.query.channel, req.admin.adminId);
    const afterId = Math.max(0, Number.parseInt(String(req.query.afterId || '0'), 10) || 0);
    const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit || '60'), 10) || 60));

    let rows;
    if (afterId > 0) {
      rows = q.all(
        'SELECT * FROM admin_messages WHERE channel = ? AND id > ? ORDER BY id ASC LIMIT ?',
        channel,
        afterId,
        limit
      );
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

    const now = new Date().toISOString();
    const info = q.run(
      `INSERT INTO admin_messages (channel, sender_id, sender_username, sender_name, sender_role, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      channel,
      req.admin.adminId,
      req.admin.username,
      req.admin.displayName || req.admin.username,
      req.admin.role || 'admin',
      body,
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
};
