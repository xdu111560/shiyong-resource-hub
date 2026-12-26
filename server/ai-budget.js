'use strict';
const { q, transaction } = require('./db');
const { httpError } = require('./errors');

const defaults = {
  enabled: true,
  newDaily: 5,
  daily: 5,
  monthly: 150,
  deviceDaily: 20,
  ipDaily: 60,
  siteDaily: 200,
  dayCents: 200,
  monthCents: 5000,
};

const dayOf = (at) => new Date(at + 8 * 3600000).toISOString().slice(0, 10);

function monthBounds(day) {
  const [yStr, mStr] = day.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const start = `${yStr}-${mStr}-01`;
  const nextY = m === 12 ? y + 1 : y;
  const nextM = m === 12 ? 1 : m + 1;
  const end = `${String(nextY).padStart(4, '0')}-${String(nextM).padStart(2, '0')}-01`;
  return { start, end };
}

function settings(id = 0) {
  const row = q.get('SELECT value FROM ai_settings WHERE id=?', id);
  return {
    ...(id ? { blocked: false, daily: 0, monthly: 0, bonus: 0, day: '' } : defaults),
    ...JSON.parse(row?.value || '{}'),
  };
}

function set(id, patch, actor) {
  const current = settings(id);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw httpError(400, 'AI_CONFIG', '配置无效');
  }
  const cleanPatch = { ...patch };
  for (const [key, value] of Object.entries(cleanPatch)) {
    if (
      !Object.hasOwn(current, key) ||
      key === 'day' ||
      (typeof current[key] === 'boolean'
        ? typeof value !== 'boolean'
        : !Number.isSafeInteger(value) || value < 0 || value > 1000000)
    ) {
      throw httpError(400, 'AI_CONFIG', '请检查额度和开关');
    }
  }
  if (id && !q.get('SELECT id FROM visitors WHERE id=?', id)) {
    throw httpError(404, 'AI_USER', '身份不存在');
  }
  if (id && Object.hasOwn(cleanPatch, 'bonus')) {
    cleanPatch.day = dayOf(Date.now());
  }
  transaction(() => {
    q.run('INSERT OR REPLACE INTO ai_settings(id,value) VALUES(?,?)', id, JSON.stringify({ ...current, ...cleanPatch }));
    q.run('INSERT INTO ai_events(at,actor,uid,change) VALUES(?,?,?,?)', Date.now(), String(actor), id, JSON.stringify(cleanPatch));
  });
}

function quota(user, now = Date.now()) {
  const day = dayOf(now);
  const { start, end } = monthBounds(day);
  const cfg = settings();
  const own = settings(user.id);
  const initial = now - Date.parse(user.created_at) < 86400000;
  const daily = (own.daily || (initial ? cfg.newDaily : cfg.daily)) + (own.day === day ? own.bonus : 0);
  const monthly = own.monthly || cfg.monthly;
  const { today, month } = q.get(
    'SELECT coalesce(sum(CASE WHEN day=? THEN units ELSE 0 END),0) today, coalesce(sum(units),0) month FROM ai_usage WHERE uid=? AND day>=? AND day<? AND cost>0',
    day,
    user.id,
    start,
    end
  );
  return {
    daily,
    monthly,
    today,
    month,
    left: Math.max(0, Math.min(daily - today, monthly - month)),
    blocked: own.blocked,
    enabled: cfg.enabled,
  };
}

function totals(day = dayOf(Date.now())) {
  const { start, end } = monthBounds(day);
  return q.get(
    'SELECT coalesce(sum(CASE WHEN day=? THEN cost ELSE 0 END),0) spentDay, coalesce(sum(cost),0) spentMonth, count(CASE WHEN day=? THEN 1 END) requests, count(distinct CASE WHEN day=? THEN uid END) users FROM ai_usage WHERE day>=? AND day<?',
    day,
    day,
    day,
    start,
    end
  );
}

function reserve(user, ip, device, topic, now = Date.now()) {
  return transaction(() => {
    const day = dayOf(now);
    const cfg = settings();
    const remaining = quota(user, now);
    const total = totals(day);
    const reject = (msg) => {
      throw httpError(429, 'AI_LIMIT', msg);
    };
    if (!cfg.enabled || remaining.blocked) {
      throw httpError(403, 'AI_DISABLED', 'AI 暂不可用，仍可使用普通搜索');
    }
    const rate = q.get(
      "SELECT count(CASE WHEN uid=? AND at>? THEN 1 END) AS mine, count(CASE WHEN ip=? AND at>? THEN 1 END) AS network, count(CASE WHEN state='pending' AND uid=? THEN 1 END) AS busy, count(CASE WHEN state='pending' THEN 1 END) AS active FROM ai_usage WHERE at>?",
      user.id,
      now - 60000,
      ip,
      now - 60000,
      user.id,
      now - 90000
    );
    if (rate.busy || rate.active >= 5) {
      reject('有回答正在生成，请稍后再试');
    }
    if (rate.mine >= 3 || rate.network >= 10) {
      reject('提问太快，请稍后再试');
    }
    const limits = q.get(
      'SELECT count(CASE WHEN device=? THEN 1 END) AS device, count(CASE WHEN ip=? THEN 1 END) AS ip FROM ai_usage WHERE day=?',
      device,
      ip,
      day
    );
    if (limits.device >= cfg.deviceDaily || limits.ip >= cfg.ipDaily) {
      reject('本设备或网络今日请求较多，请使用普通搜索');
    }
    if (total.requests >= cfg.siteDaily) reject('今日全站请求已达上限，请先使用普通搜索');
    const id = q.run(
      "INSERT INTO ai_usage(uid,at,day,device,ip,state,cost,units,topic) VALUES(?,?,?,?,?,'pending',?,0,?)",
      user.id,
      now,
      day,
      device,
      ip,
      0, // GLM-4.7-Flash is free, including when token counts are unavailable.
      topic
    ).lastInsertRowid;
    return { id, maxTokens: 800, maxCost: 0 };
  });
}

// Upgrade the same request atomically only when a paid fallback is needed.
function reserveFallback(job, user, bytes, now = Date.now()) {
  return transaction(() => {
    const cfg = settings();
    const day = dayOf(now);
    const remaining = quota(user, now);
    if (remaining.blocked || !cfg.enabled || !remaining.left) return null;
    const total = totals(day);
    const capDay = cfg.dayCents * 10000;
    const capMonth = cfg.monthCents * 10000;
    const maxTokens = total.spentDay >= capDay * 0.9 || total.spentMonth >= capMonth * 0.9 ? 400 : 800;
    const maxCost = (bytes + 1024) * 2 + maxTokens * 8;
    if (total.spentDay + maxCost > capDay || total.spentMonth + maxCost > capMonth) return null;
    const row = q.run(
      "UPDATE ai_usage SET cost=?,units=1 WHERE id=? AND uid=? AND state='pending' AND day=? AND units=0",
      maxCost, job.id, user.id, day
    );
    return row.changes ? { id: job.id, maxTokens, maxCost } : null;
  });
}

function settle(job, success, usage) {
  const input = usage?.prompt_tokens;
  const output = usage?.completion_tokens;
  const known = Number.isSafeInteger(input) && Number.isSafeInteger(output) && input >= 0 && output >= 0;
  q.run(
    "UPDATE ai_usage SET state=?,cost=?,tokens=?,units=? WHERE id=? AND state='pending'",
    success ? 'ok' : 'failed',
    job.maxCost && known ? input * 2 + output * 8 : job.maxCost,
    known ? input + output : 0,
    success && job.maxCost ? 1 : 0,
    job.id
  );
}

module.exports = {
  quota,
  settings,
  totals,
  reserve,
  reserveFallback,
  settle,
  set,
  dayOf,
  monthBounds,
};
