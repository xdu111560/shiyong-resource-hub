'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const busboy = require('busboy');
const config = require('../config');
const { q } = require('../db');
const { httpError, notFound } = require('../errors');
const { serializeCookie, parseCookies, randomToken } = require('../security');
const {
  checkSubmitRate,
  recordSubmitHit,
  clientIp,
  reserveSlot,
  normalizeSubmission,
  rejectControlFields,
  newPrivateName,
  createSubmission,
  publicReceipt,
  inspectName,
  verifyMagic,
} = require('../submissions');
const { listCategories } = require('../resources');

const SUBMIT_TOKEN_COOKIE = 'submit_token';

function sameOrigin(req) {
  const host = req.headers.host || '';
  const candidates = [req.headers.origin, req.headers.referer].filter(Boolean);
  if (!candidates.length) return false;
  return candidates.every((raw) => {
    try {
      const parsed = new URL(raw);
      return parsed.host === host;
    } catch {
      return false;
    }
  });
}

function submitToken(req) {
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SUBMIT_TOKEN_COOKIE] || '';
  const headerToken = String(req.headers['x-submit-token'] || '');
  if (!cookieToken || !headerToken) return false;
  if (cookieToken.length !== headerToken.length) return false;
  return crypto.timingSafeEqual(Buffer.from(cookieToken), Buffer.from(headerToken));
}

function setTokenCookie(res, token) {
  res.setHeader(
    'Set-Cookie',
    serializeCookie(SUBMIT_TOKEN_COOKIE, token, {
      path: '/',
      maxAge: 2 * 60 * 60 * 1000,
      httpOnly: false,
      sameSite: 'Strict',
      secure: config.cookieSecure,
    })
  );
}

function unlinkQuiet(filePath) {
  return fsp.rm(filePath, { force: true }).catch(() => {});
}

/** 把 multipart 请求体解析成 {fields, file}；任何失败都会清理临时文件。 */
function parseMultipart(req, tmpName) {
  return new Promise((resolve, reject) => {
    let bb;
    try {
      bb = busboy({
        headers: req.headers,
        preservePath: true,
        limits: {
          fileSize: config.submitMaxBytes,
          files: 1,
          fields: config.submitMaxFields,
          fieldSize: 20000,
          parts: config.submitMaxParts,
        },
      });
    } catch {
      reject(httpError(400, 'INVALID_MULTIPART', '投稿请求格式不正确'));
      return;
    }
    const fields = {};
    let fileInfo = null;
    let tooLarge = false;
    let fileStream = null;
    let settled = false;
    const tempPath = path.join(config.privateUploadsDir, tmpName);

    function settleFail(err) {
      if (settled) return;
      settled = true;
      if (fileStream) fileStream.destroy();
      // 主动把剩余请求体读空，避免客户端还在发送时连接被挂住。
      try {
        req.unpipe(bb);
      } catch {
        /* ignore */
      }
      req.resume();
      unlinkQuiet(tempPath).then(() => reject(err));
    }

    function fail(err) {
      settleFail(err);
    }

    bb.on('field', (name, value, info) => {
      if (settled) return;
      if (info && info.valueTruncated) {
        // 字段被 busboy 截断时不能当成正常内容保存，否则投稿会被静默改写。
        fail(httpError(400, 'FIELD_TOO_LONG', `字段「${name}」超出长度限制，请精简后重试`));
        return;
      }
      fields[name] = value;
    });

    bb.on('file', (name, stream, info) => {
      if (settled) return;
      if (name !== 'file') {
        stream.resume();
        return;
      }
      let rule;
      try {
        rule = inspectName(info.filename || '');
      } catch (err) {
        stream.resume();
        fail(err);
        return;
      }
      const hash = crypto.createHash('sha256');
      let size = 0;
      fileStream = fs.createWriteStream(tempPath, { flags: 'wx', mode: 0o600 });
      fileInfo = { originalName: rule.originalName, ext: rule.ext, storedName: null, size: 0, sha256: '', tempPath };
      stream.on('data', (chunk) => {
        size += chunk.length;
        hash.update(chunk);
      });
      stream.on('limit', () => {
        tooLarge = true;
      });
      stream.on('error', () => fail(httpError(400, 'UPLOAD_FAILED', '上传中断，请重试')));
      fileStream.on('error', () => fail(httpError(400, 'UPLOAD_FAILED', '附件写入失败，请重试')));
      stream.pipe(fileStream);
      fileStream.on('close', () => {
        fileInfo.size = size;
        fileInfo.sha256 = hash.digest('hex');
      });
    });

    bb.on('error', () => fail(httpError(400, 'INVALID_MULTIPART', '投稿请求格式不正确')));
    bb.on('filesLimit', () => fail(httpError(400, 'TOO_MANY_FILES', '一次只能投稿一个安装包')));
    bb.on('fieldsLimit', () => fail(httpError(400, 'TOO_MANY_FIELDS', '投稿字段数量超出限制，请检查表单后重试')));
    bb.on('partsLimit', () => fail(httpError(400, 'TOO_MANY_PARTS', '投稿表单分段过多，请减少字段后重试')));
    req.on('aborted', () => fail(httpError(400, 'UPLOAD_ABORTED', '上传已中断，请重试')));

    function finish() {
      if (settled) return;
      settled = true;
      if (tooLarge) {
        unlinkQuiet(tempPath).then(() =>
          reject(httpError(413, 'FILE_TOO_LARGE', `单个文件不能超过 ${Math.floor(config.submitMaxBytes / 1024 / 1024)} MiB`))
        );
        return;
      }
      if (!fileInfo) {
        resolve({ fields, file: null });
        return;
      }
      if (!fileInfo.size) {
        unlinkQuiet(tempPath).then(() => reject(httpError(400, 'EMPTY_FILE', '上传的附件是空文件')));
        return;
      }
      if (fileInfo.storedName === null) fileInfo.storedName = path.basename(tempPath);
      resolve({ fields, file: fileInfo });
    }

    bb.on('close', () => {
      // busboy 的 close 早于写盘流 close：等附件真正落盘、拿到 size 与哈希后再收尾。
      if (!fileStream || fileStream.closed) {
        finish();
        return;
      }
      fileStream.once('close', finish);
      fileStream.once('error', () => {
        if (settled) return;
        settleFail(httpError(400, 'UPLOAD_FAILED', '附件写入失败，请重试'));
      });
    });

    req.pipe(bb);
  });
}

async function handleSubmission(req, res) {
  const rate = checkSubmitRate(req);
  if (rate.blocked) {
    const retryAfter = Math.max(1, Math.ceil((rate.retryAfterMs || 0) / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    throw httpError(429, 'SUBMISSION_RATE_LIMITED', '投稿过于频繁，请稍后再试');
  }
  // 每次尝试都计数（含失败），避免用失败请求刷配额探测。
  recordSubmitHit(req);

  if (!submitToken(req)) {
    throw httpError(403, 'SUBMIT_TOKEN_INVALID', '投稿凭证已失效，请刷新页面后重试');
  }
  const hasOrigin = Boolean(req.headers.origin || req.headers.referer);
  if (hasOrigin && !sameOrigin(req)) {
    throw httpError(403, 'CROSS_ORIGIN_SUBMISSION', '只接受来自本站页面的投稿');
  }

  const declared = Number(req.headers['content-length']);
  const headroom = 64 * 1024;
  if (Number.isFinite(declared) && declared > config.submitMaxBytes + headroom) {
    throw httpError(413, 'FILE_TOO_LARGE', `单个文件不能超过 ${Math.floor(config.submitMaxBytes / 1024 / 1024)} MiB`);
  }

  const contentType = String(req.headers['content-type'] || '');
  let fields = {};
  let file = null;
  let release = null;
  const tmpName = `.tmp-${crypto.randomBytes(8).toString('hex')}.part`;

  try {
    const reserveBytes = Number.isFinite(declared) && declared > 0 ? Math.min(declared, config.submitMaxBytes) : config.submitMaxBytes;
    release = reserveSlot(reserveBytes);

    if (contentType.includes('multipart/form-data')) {
      // 本站已不接收安装包：multipart 一律在入口拒绝，连临时文件都不创建。
      throw httpError(410, 'UPLOAD_RETIRED', '本站已不再接收安装包，请直接填写官方下载地址');
    }
    if (contentType.includes('application/json')) {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > config.maxJsonBytes) throw httpError(413, 'PAYLOAD_TOO_LARGE', '投稿内容过长');
        chunks.push(chunk);
      }
      try {
        fields = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        throw httpError(400, 'INVALID_JSON', '投稿内容不是合法 JSON');
      }
    } else {
      throw httpError(415, 'UNSUPPORTED_MEDIA_TYPE', '请用表单提交投稿');
    }

    if (Object.prototype.hasOwnProperty.call(fields, 'company') && String(fields.company).trim() !== '') {
      throw httpError(400, 'BOT_DETECTED', '投稿未通过人机校验');
    }
    rejectControlFields(fields);

    const normalized = normalizeSubmission(fields, { partial: false });
    /* O5：不再接收安装包；任何二进制附件都按已停止的旧端点处理。 */
    if (file) {
      throw httpError(410, 'UPLOAD_RETIRED', '本站已不再接收安装包，请直接填写官方下载地址');
    }

    const ipHash = crypto.createHash('sha256').update(`submission|${clientIp(req)}`).digest('hex').slice(0, 32);
    const row = createSubmission({ fields: normalized, file, ipHash });
    res.status(201).json({ submission: publicReceipt(row) });
  } catch (err) {
    if (file && file.storedName) {
      await unlinkQuiet(path.join(config.privateUploadsDir, file.storedName));
    }
    if (file && file.tempPath) await unlinkQuiet(file.tempPath);
    throw err;
  } finally {
    if (release) release();
  }
}

function mountSubmitRoutes(router) {
  router.get('/submit/config', (req, res) => {
    const token = randomToken(16);
    setTokenCookie(res, token);
    res.json({
      token,
      maxFileBytes: config.submitMaxBytes,
      maxFileMb: Math.floor(config.submitMaxBytes / 1024 / 1024),
      quotaBytes: config.submitQuotaBytes,
      categories: listCategories({ withCounts: false }).map((c) => ({ slug: c.slug, name: c.name })),    });
  });

  router.post('/submissions', (req, res, next) => {
    handleSubmission(req, res).catch(next);
  });

  // 公开侧不提供任何投稿查询/附件读取：只有拿到一次性编号的投稿人能看到回执。
  router.get('/submissions/:anything', () => {
    throw notFound('投稿不提供公开查询');
  });
  router.get('/submissions', () => {
    throw notFound('投稿不提供公开查询');
  });
}

module.exports = { mountSubmitRoutes, SUBMIT_TOKEN_COOKIE };
