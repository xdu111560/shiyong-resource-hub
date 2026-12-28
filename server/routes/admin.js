'use strict';

const fs = require('node:fs');
const express = require('express');
const config = require('../config');
const { q, getSettings, setSettings, DEFAULT_SETTINGS } = require('../db');
const {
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
  checkLoginRate,
  recordLoginFailure,
  clearLoginFailures,
} = require('../security');
const { httpError, notFound } = require('../errors');
const { stageUpload, readStaged, safeFileName, iconPath, MAX_BYTES } = require('../icons');
const {
  listResources,
  getAdminResource,
  createResource,
  updateResource,
  deleteResource,
  restoreResource,
  stats,
} = require('../resources');
const { listAudit } = require('../audit');
const { listAdminComments, reviewComment, setCommentReply } = require('../comments');
const {
  listAdminVisitors,
  setVisitorStatus,
  resetVisitorProfile,
  renameVisitor,
  reissueVisitorRecovery,
} = require('../visitors');
const { saveUpload, publicFileMeta, diskPathFor } = require('../files');
const {
  listSubmissions,
  getSubmissionById,
  adminSubmission,
  updateSubmissionContent,
  approveSubmission,
  rejectSubmission,
  deleteRejectedSubmission,
  privatePathFor,
  countSubmissions,
} = require('../submissions');
const { cleanText, intId, normalizeSlug, normalizeSettings, LIMITS } = require('../validate');

const SESSION_COOKIE = 'sid';
const CSRF_COOKIE = 'csrf';

const router = express.Router();

function sessionCookie(value, maxAge) {
  return serializeCookie(SESSION_COOKIE, value, {
    httpOnly: true,
    sameSite: 'Strict',
    secure: config.cookieSecure,
    path: '/',
    maxAge,
  });
}

function csrfCookie(value, maxAge) {
  return serializeCookie(CSRF_COOKIE, value, {
    httpOnly: false,
    sameSite: 'Strict',
    secure: config.cookieSecure,
    path: '/',
    maxAge,
  });
}

function requireAdmin(req, res, next) {
  const session = getSession(req);
  if (!session) {
    next(httpError(401, 'UNAUTHENTICATED', '请先登录管理后台'));
    return;
  }
  req.admin = session;
  next();
}

// 同源校验：浏览器发出的写请求一定带 Origin（或 Referer）。带了却不一致直接拒绝；
// 两者都缺失的只可能是非浏览器客户端（curl / 测试 / CLI），它们没有自动携带凭证的能力，
// 仍由 CSRF 令牌与会话 Cookie 把关。
function requireSameOrigin(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  const host = String(req.headers.host || '');
  const candidates = [req.headers.origin, req.headers.referer].filter(Boolean);
  const sameHost = (raw) => {
    try {
      return new URL(raw).host === host;
    } catch {
      return false;
    }
  };
  if (candidates.length && !candidates.every(sameHost)) {
    next(httpError(403, 'CROSS_ORIGIN_BLOCKED', '跨站请求被拒绝'));
    return;
  }
  next();
}

function requireCsrf(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  const header = String(req.get('x-csrf-token') || '');
  const expected = req.admin ? req.admin.csrf : parseCookies(req.headers.cookie)[CSRF_COOKIE] || '';
  if (!header || !expected || !safeEqual(header, expected)) {
    next(httpError(403, 'CSRF_FAILED', 'CSRF 校验失败，请刷新页面后重试'));
    return;
  }
  next();
}

router.use(express.json({ limit: config.maxJsonBytes }));

router.get('/session', (req, res) => {
  const session = getSession(req);
  if (session) {
    res.setHeader('Set-Cookie', csrfCookie(session.csrf, config.sessionTtlMs));
    res.json({
      authenticated: true,
      adminId: session.adminId,
      username: session.username,
      displayName: session.displayName,
      role: session.role,
      isSuper: session.isSuper,
      csrfToken: session.csrf,
    });
    return;
  }
  const anonymous = `anon-${randomToken(18)}`;
  res.setHeader('Set-Cookie', csrfCookie(anonymous, 60 * 60 * 1000));
  res.json({ authenticated: false, csrfToken: null });
});

router.post('/login', (req, res, next) => {
  try {
    const cookieToken = parseCookies(req.headers.cookie)[CSRF_COOKIE] || '';
    const headerToken = String(req.get('x-csrf-token') || '');
    if (!cookieToken || !headerToken || !safeEqual(cookieToken, headerToken)) {
      throw httpError(403, 'CSRF_FAILED', 'CSRF 校验失败，请刷新页面后重试');
    }
    const body = req.body || {};
    const username = cleanText(body.username, { max: 40, field: 'username', required: true });
    const password = typeof body.password === 'string' ? body.password : '';
    if (!password || password.length > 200) throw httpError(401, 'INVALID_CREDENTIALS', '用户名或密码不正确');

    const rate = checkLoginRate(req, username);
    if (rate.blocked) {
      res.setHeader('Retry-After', String(Math.ceil((rate.retryAfterMs || 0) / 1000)));
      throw httpError(429, 'TOO_MANY_ATTEMPTS', '登录失败次数过多，请稍后再试');
    }

    const admin = q.get('SELECT * FROM admins WHERE username = ?', username);
    if (!admin || !verifyPassword(password, admin.password_hash)) {
      recordLoginFailure(req, username);
      throw httpError(401, 'INVALID_CREDENTIALS', '用户名或密码不正确');
    }
    if (admin.status && admin.status !== 'active') {
      throw httpError(403, 'ACCOUNT_DISABLED', '该管理员账号已被总管理员停用');
    }
    clearLoginFailures(req, username);
    purgeExpiredSessions();
    q.run('UPDATE admins SET last_login_at = ? WHERE id = ?', new Date().toISOString(), admin.id);
    const session = createSession(admin.id);
    const isSuper = admin.role === 'super' || String(admin.username || '').toLowerCase() === 'admin';
    res.setHeader('Set-Cookie', [
      sessionCookie(session.id, config.sessionTtlMs),
      csrfCookie(session.csrf, config.sessionTtlMs),
    ]);
    res.json({
      ok: true,
      adminId: admin.id,
      username: admin.username,
      displayName: admin.display_name || admin.username,
      role: isSuper ? 'super' : (admin.role || 'admin'),
      isSuper,
      csrfToken: session.csrf,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/logout', requireAdmin, requireCsrf, (req, res) => {
  destroySession(req.admin.id);
  res.setHeader('Set-Cookie', [sessionCookie('', 0), csrfCookie('', 0)]);
  res.json({ ok: true });
});

router.post('/password', requireAdmin, requireCsrf, (req, res, next) => {
  try {
    const body = req.body || {};
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const admin = q.get('SELECT * FROM admins WHERE id = ?', req.admin.adminId);
    if (!admin || !verifyPassword(currentPassword, admin.password_hash)) {
      throw httpError(401, 'INVALID_CREDENTIALS', '当前密码不正确');
    }
    const problems = passwordProblems(newPassword);
    if (problems.length) throw httpError(400, 'WEAK_PASSWORD', '新密码不符合要求', problems);
    q.run(
      'UPDATE admins SET password_hash = ?, updated_at = ? WHERE id = ?',
      hashPassword(newPassword),
      new Date().toISOString(),
      admin.id
    );
    destroyAllSessions(admin.id);
    res.setHeader('Set-Cookie', [sessionCookie('', 0), csrfCookie('', 0)]);
    res.json({ ok: true, relogin: true });
  } catch (err) {
    next(err);
  }
});

router.use(requireAdmin, requireSameOrigin, requireCsrf);
router.get('/traffic', (req,res)=>{
  res.set('Cache-Control','private, no-store');
  const days=Number(req.query.days||7);
  if (![1,7,30,90].includes(days)) return res.sendStatus(400);
  res.json(require('../traffic').report(days));
});
router.use('/ai', require('../ai').admin);
router.use('/agent', require('../admin-agent').router);
const adminTeam = require('../admin-team');
router.use('/admins', adminTeam.adminsRouter);
router.use('/chat', adminTeam.chatRouter);
router.use('/reports', require('./engagement').adminRouter);
router.use('/commercial', require('./commercial').adminRouter);
router.get('/search-misses', (_req,res) => res.set('Cache-Control','no-store').json(require('../discovery').stats()));
router.get('/gaps', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(require('../gaps').listAdminGaps({ status: req.query.status, minHits: req.query.minHits }));
});
router.patch('/gaps/:id', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(require('../gaps').updateAdminGap(req.params.id, req.body || {}));
});

router.get('/maintenance', (_req,res) => {
  res.set('Cache-Control','no-store');
  res.json(require('../maintenance-status').status());
});

router.get('/stats', (req, res) => {
  res.json({ stats: stats() });
});

router.get('/audit', requireAdmin, (req, res) => {
  res.json(listAudit(req.query));
});


// ----- icons -----
const iconDiscovery = require('../icon-discovery');
const linkImport = require('../link-import');
const iconFetchRate = new Map();
let activeIconFetches = 0;
function discoveryHandler(action) { return async (req,res,next) => {
  res.setHeader('Cache-Control','no-store');
  const now=Date.now(),ownerId=req.admin.adminId;
  for(const [key,value] of iconFetchRate)if(value.until<=now)iconFetchRate.delete(key);
  const rate=iconFetchRate.get(ownerId)||{count:0,until:now+60000};
  if(rate.count>=5){res.setHeader('Retry-After',String(Math.ceil((rate.until-now)/1000)));return next(httpError(429,'ICON_FETCH_RATE','每分钟最多抓取5次，请稍后再试'));}
  if(activeIconFetches>=2)return next(httpError(429,'ICON_FETCH_BUSY','正在处理其他图标，请稍后重试'));
  rate.count++;iconFetchRate.set(ownerId,rate);activeIconFetches++;
  const controller=new AbortController();let result;
  res.on('close',()=>{if(!res.writableEnded)controller.abort();});
  try{
    result=await action(req.body?.url,{ownerId,signal:controller.signal});
    if(controller.signal.aborted){for(const candidate of result.candidates)require('../icons').discardIconArtifacts(null,candidate.token);return;}
    res.json(result);
  }catch(error){if(!controller.signal.aborted)next(error);}finally{activeIconFetches--;}
}; }
router.post('/icons/discover', discoveryHandler((url,options)=>iconDiscovery.discover(url,options)));
router.post('/resources/import-preview', discoveryHandler((url,options)=>linkImport.preview(url,options)));
router.post('/resources/import', (req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.status(201).json({resource:linkImport.save(req.body||{},()=>resourceMeta(req))});
});
router.get('/resources/:id/export', (req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.attachment(`shiyong-resource-${Number(req.params.id)||'item'}.json`).json(linkImport.exportResource(req.params.id));
});
router.post('/icons/discard',(req,res,next)=>{
  res.setHeader('Cache-Control','no-store');
  const tokens=req.body?.tokens;
  if(!Array.isArray(tokens)||tokens.length>10||tokens.some(t=>typeof t!=='string'||!/^[a-f0-9]{32}$/.test(t)))return next(httpError(400,'INVALID_ICON_TOKEN','图标临时凭证不合法'));
  for(const token of tokens){try{const meta=readStaged(token);if(meta.ownerId===req.admin.adminId)require('../icons').discardIconArtifacts(null,token);}catch{/* Expired or saved: never remove a bound image. */}}
  res.json({ok:true});
});
router.post('/icons/stage', express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: MAX_BYTES }), async (req, res, next) => {
  try {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw httpError(400, 'EMPTY_UPLOAD', '请选择图片文件');
    const out = await stageUpload(req.body,{ownerId:req.admin.adminId});
    res.status(201).json({
      token: out.token,
      width: out.width,
      height: out.height,
      bytes: out.bytes,
      previewUrl: `/api/admin/icons/stage/${out.token}/preview`,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/icons/stage/:token/preview', (req, res) => {
  const staged = readStaged(req.params.token);
  if (staged.ownerId !== undefined && staged.ownerId !== req.admin.adminId) throw httpError(403,'ICON_OWNER','该临时图标不属于当前管理员');
  res.setHeader('Cache-Control', 'no-store');
  res.type('image/webp');
  res.sendFile(staged.path);
});

router.get('/icons/:file/preview', (req, res) => {
  if (!safeFileName(req.params.file)) throw notFound('图标不存在');
  const filePath = iconPath(req.params.file);
  if (!fs.existsSync(filePath)) throw notFound('图标不存在');
  res.setHeader('Cache-Control', 'no-store');
  res.type(req.params.file.endsWith('.png') ? 'image/png' : req.params.file.endsWith('.webp') ? 'image/webp' : 'image/jpeg');
  res.sendFile(filePath);
});

// ----- resources -----
router.get('/resources', (req, res) => {
  res.json(listResources({ ...req.query, status: req.query.status || 'all' }, { admin: true }));
});

router.get('/resources/:id', (req, res) => {
  res.json({ resource: getAdminResource(req.params.id) });
});

function resourceMeta(req) {
  const token = req.body && req.body.iconToken ? String(req.body.iconToken) : '';
  if (token && !/^[a-f0-9]{32}$/.test(token)) throw httpError(400, 'INVALID_ICON_TOKEN', '图标临时凭证不合法', { field: 'iconToken' });
  if (token) {
    const staged=readStaged(token);
    if(staged.ownerId !== undefined && staged.ownerId !== req.admin.adminId) throw httpError(403,'ICON_OWNER','该临时图标不属于当前管理员');
  }
  return { actor: req.admin.username, source: 'admin', iconToken: token || undefined };
}

router.post('/resources', (req, res) => {
  res.status(201).json({ resource: createResource(req.body, resourceMeta(req)) });
});

router.put('/resources/:id', (req, res) => {
  res.json({ resource: updateResource(req.params.id, req.body, resourceMeta(req)) });
});

router.patch('/resources/:id', (req, res) => {
  res.json({ resource: updateResource(req.params.id, req.body, resourceMeta(req)) });
});

router.delete('/resources/:id', (req, res) => {
  res.json(deleteResource(req.params.id, { actor: req.admin.username, source: 'admin' }));
});

router.post('/resources/:id/restore', (req, res) => {
  res.json(restoreResource(req.params.id, { actor: req.admin.username, source: 'admin' }));
});

// ----- comments（C4：留言管理）-----
router.get('/comments', (req, res) => {
  res.json(listAdminComments(req.query));
});

router.post('/comments/:id/status', (req, res) => {
  const body = req.body || {};
  const comment = reviewComment(req.params.id, body.action, {
    actor: req.admin.username,
    note: body.note,
  });
  res.json({ comment });
});

router.post('/comments/:id/reply', (req, res) => {
  const comment = setCommentReply(req.params.id, (req.body || {}).reply, { actor: req.admin.username });
  res.json({ comment });
});

// ----- visitors（V7：访客管理）-----
router.get('/visitors', (req, res) => {
  res.json(listAdminVisitors(req.query));
});

router.post('/visitors/:id/status', (req, res) => {
  const body = req.body || {};
  const action = body.action === 'ban' ? 'ban' : body.action === 'unban' ? 'unban' : null;
  if (!action) throw httpError(400, 'VALIDATION_ERROR', 'action 只能是 ban 或 unban', { field: 'action' });
  const visitor = setVisitorStatus(req.params.id, action, {
    actor: req.admin.username,
    note: body.note,
  });
  res.json({ visitor });
});

router.post('/visitors/:id/reset', (req, res) => {
  const body = req.body || {};
  const field = body.field === 'avatar' ? 'avatar' : body.field === 'bio' ? 'bio' : null;
  if (!field) throw httpError(400, 'VALIDATION_ERROR', 'field 只能是 avatar 或 bio', { field: 'field' });
  const visitor = resetVisitorProfile(req.params.id, field, { actor: req.admin.username, note: body.note });
  res.json({ visitor });
});

router.post('/visitors/:id/rename', (req, res) => {
  const visitor = renameVisitor(req.params.id, (req.body || {}).nickname, { actor: req.admin.username });
  res.json({ visitor });
});

// R2：补发恢复凭证。只允许 POST；GET/HEAD 不注册路由，天然不会生成新凭证。
router.post('/visitors/:id/recovery', (req, res, next) => {
  try {
    const body = req.body || {};
    const result = reissueVisitorRecovery(req, req.admin, req.params.id, {
      currentPassword: body.currentPassword,
      note: body.note,
    });
    // 明文只出现在本次响应里，禁止任何缓存/中间层留存。
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.json({ recovery: result.recovery, visitor: result.visitor });
  } catch (err) {
    if (err && err.retryAfterMs) res.setHeader('Retry-After', String(Math.ceil(err.retryAfterMs / 1000)));
    next(err);
  }
});

// ----- categories -----
router.get('/categories', (req, res) => {
  const rows = q.all('SELECT id, name, slug, sort_order AS sortOrder FROM categories ORDER BY sort_order ASC, id ASC');
  const counts = new Map(
    q.all('SELECT category_id, COUNT(*) AS n FROM resources GROUP BY category_id').map((r) => [r.category_id, r.n])
  );
  res.json({ items: rows.map((row) => ({ ...row, count: counts.get(row.id) || 0 })) });
});

function categoryPayload(body, existing) {
  const merged = { ...(existing || {}), ...(body || {}) };
  const name = cleanText(merged.name, { max: LIMITS.categoryName, field: 'name', required: true });
  const slug = normalizeSlug(merged.slug || name);
  const sortOrder =
    merged.sortOrder === undefined || merged.sortOrder === '' ? 0 : Number.parseInt(String(merged.sortOrder), 10);
  if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 9999) {
    throw httpError(400, 'VALIDATION_ERROR', 'sortOrder 需为 0–9999 的整数', { field: 'sortOrder' });
  }
  return { name, slug, sortOrder };
}

router.post('/categories', (req, res) => {
  const data = categoryPayload(req.body, null);
  if (q.get('SELECT id FROM categories WHERE slug = ?', data.slug)) {
    throw httpError(409, 'SLUG_TAKEN', '该 slug 已被使用');
  }
  const result = q.run(
    'INSERT INTO categories (name, slug, sort_order, created_at) VALUES (?, ?, ?, ?)',
    data.name,
    data.slug,
    data.sortOrder,
    new Date().toISOString()
  );
  res.status(201).json({ category: { id: Number(result.lastInsertRowid), ...data } });
});

router.put('/categories/:id', (req, res) => {
  const id = intId(req.params.id);
  const existing = q.get('SELECT id, name, slug, sort_order AS sortOrder FROM categories WHERE id = ?', id);
  if (!existing) throw notFound('分类不存在');
  const data = categoryPayload(req.body, existing);
  if (q.get('SELECT id FROM categories WHERE slug = ? AND id <> ?', data.slug, id)) {
    throw httpError(409, 'SLUG_TAKEN', '该 slug 已被使用');
  }
  q.run('UPDATE categories SET name = ?, slug = ?, sort_order = ? WHERE id = ?', data.name, data.slug, data.sortOrder, id);
  res.json({ category: { id, ...data } });
});

router.delete('/categories/:id', (req, res) => {
  const id = intId(req.params.id);
  if (!q.get('SELECT id FROM categories WHERE id = ?', id)) throw notFound('分类不存在');
  const used = q.get('SELECT COUNT(*) AS n FROM resources WHERE category_id = ?', id).n;
  if (used > 0) throw httpError(409, 'CATEGORY_IN_USE', `该分类下还有 ${used} 条资源，无法删除`);
  q.run('DELETE FROM categories WHERE id = ?', id);
  res.json({ id, deleted: true });
});

// ----- files（O5：已停用，不再接收或服务安装包） -----
const filesRetired = (req, res) => {
  res.status(410).json({
    error: {
      code: 'UPLOAD_RETIRED',
      message: '本站已不再接收安装包：软件条目改为填写官方下载地址。',
    },
  });
};
router.get('/files', filesRetired);
router.post('/files', filesRetired);
router.delete('/files/:id', filesRetired);

// ----- settings -----
/* 后台设置也只回白名单：内部键（如留言签名密钥）不随任何接口外泄。 */
const ADMIN_SETTING_KEYS = ['siteName', 'tagline', 'description', 'announcement'];

function pickSettings(source) {
  const out = {};
  for (const key of ADMIN_SETTING_KEYS) out[key] = source[key];
  return out;
}

router.get('/settings', (req, res) => {
  res.json({ settings: pickSettings(getSettings()), defaults: DEFAULT_SETTINGS });
});

router.put('/settings', (req, res) => {
  const patch = normalizeSettings(req.body || {});
  res.json({ settings: pickSettings(setSettings(patch)) });
});

// ----- submissions（个人投稿审核） -----
router.get('/submissions', (req, res) => {
  res.json(listSubmissions({ status: req.query.status, page: req.query.page, pageSize: req.query.pageSize }));
});

router.get('/submissions/counts', (req, res) => {
  res.json({ counts: countSubmissions() });
});

router.get('/submissions/:id', (req, res) => {
  res.json({ submission: adminSubmission(getSubmissionById(req.params.id)) });
});

router.get('/submissions/:id/file', (req, res) => {
  const row = getSubmissionById(req.params.id);
  const full = privatePathFor(row);
  if (!full || !row.file_path || !fs.existsSync(full)) throw notFound('投稿附件不存在');
  const fallback = 'submission' + (row.file_ext || '');
  const asciiSafe = String(row.file_name || fallback).replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Length', String(row.file_size));
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${asciiSafe}"; filename*=UTF-8''${encodeURIComponent(row.file_name || fallback)}`
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Download-SHA256', row.file_sha256 || '');
  fs.createReadStream(full).pipe(res);
});

router.patch('/submissions/:id', (req, res) => {
  res.json({ submission: updateSubmissionContent(req.params.id, req.body || {}) });
});

router.post('/submissions/:id/approve', async (req, res, next) => {
  try {
    const body = req.body || {};
    const overrides = {};
    for (const key of ['name', 'summary', 'description', 'url', 'platform', 'version', 'categorySlug', 'tags', 'reviewNote']) {
      if (body[key] !== undefined) overrides[key] = body[key];
    }
    const result = await approveSubmission(req.params.id, {
      reviewer: req.admin ? req.admin.username : 'admin',
      overrides,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/submissions/:id/reject', async (req, res, next) => {
  try {
    const note = (req.body || {}).note;
    const submission = await rejectSubmission(req.params.id, {
      reviewer: req.admin ? req.admin.username : 'admin',
      note,
    });
    res.json({ submission });
  } catch (err) {
    next(err);
  }
});

router.delete('/submissions/:id', async (req, res, next) => {
  try {
    res.json(await deleteRejectedSubmission(req.params.id));
  } catch (err) {
    next(err);
  }
});

module.exports = { router, SESSION_COOKIE, CSRF_COOKIE };
