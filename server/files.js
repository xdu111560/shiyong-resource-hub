'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { once } = require('node:events');
const config = require('./config');
const { q } = require('./db');
const { httpError } = require('./errors');

const ALLOWED = new Map([
  [
    '.apk',
    {
      platform: 'android',
      mime: 'application/vnd.android.package-archive',
      magic: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      label: 'APK（ZIP 容器）',
    },
  ],
  [
    '.exe',
    {
      platform: 'windows',
      mime: 'application/octet-stream',
      magic: Buffer.from([0x4d, 0x5a]),
      label: 'EXE（MZ 头）',
    },
  ],
  [
    '.msi',
    {
      platform: 'windows',
      mime: 'application/x-msi',
      // MSI 是 OLE 复合文档：D0 CF 11 E0 A1 B1 1A E1
      magic: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      label: 'MSI（OLE 复合文档）',
    },
  ],
]);

const FORBIDDEN_EXTS = new Set(['.html', '.htm', '.xhtml', '.js', '.mjs', '.cjs', '.svg', '.php', '.jsp', '.asp', '.sh', '.bat', '.cmd', '.ps1']);

// 出现在安装包名内部的“第二扩展名”，用于识别 evil.apk.exe 这类伪装。
const DISGUISE_EXTS = new Set(['.apk', '.exe', '.zip', '.rar', '.7z', '.tar', '.gz', '.jar', '.msi', '.scr', '.com', '.vbs', '.hta']);

/**
 * 只接受裸文件名：带目录、上跳或 NUL 的名称直接判 400，而不是悄悄裁剪后继续。
 */
function baseName(rawName) {
  const raw = String(rawName === undefined || rawName === null ? '' : rawName);
  if (raw.trim() === '') throw httpError(400, 'INVALID_FILENAME', '缺少文件名');
  if (raw.includes('\u0000')) throw httpError(400, 'INVALID_FILENAME', '文件名包含非法字符');
  if (raw.includes('/') || raw.includes('\\')) {
    throw httpError(400, 'INVALID_FILENAME', '文件名不能包含目录分隔符');
  }
  if (raw === '.' || raw === '..' || raw.includes('..')) {
    throw httpError(400, 'INVALID_FILENAME', '文件名不能包含上跳路径');
  }
  if (raw.length > 180) throw httpError(400, 'INVALID_FILENAME', '文件名过长');
  return raw;
}

function inspectName(rawName) {
  const originalName = baseName(rawName);
  const ext = path.extname(originalName).toLowerCase();
  if (FORBIDDEN_EXTS.has(ext)) {
    throw httpError(415, 'UNSUPPORTED_TYPE', `不允许上传 ${ext} 类型的文件，只接受 .apk、.exe 与 .msi`);
  }
  const rule = ALLOWED.get(ext);
  if (!rule) throw httpError(415, 'UNSUPPORTED_TYPE', '只接受 .apk、.exe 与 .msi 安装包');
  // 双扩展名伪装：evil.apk.exe / setup.html.exe 一律拒绝。
  const stem = originalName.slice(0, originalName.length - ext.length);
  const inner = path.extname(stem).toLowerCase();
  if (inner && (FORBIDDEN_EXTS.has(inner) || DISGUISE_EXTS.has(inner))) {
    throw httpError(415, 'UNSUPPORTED_TYPE', `文件名包含可疑的双扩展名 ${inner}${ext}`);
  }
  return { originalName, ext, rule };
}

function tmpPath() {
  return path.join(config.uploadsDir, `.upload-${crypto.randomBytes(8).toString('hex')}.part`);
}

async function unlinkQuiet(filePath) {
  if (!filePath) return;
  try {
    await fsp.unlink(filePath);
  } catch {
    /* nothing to clean */
  }
}

/**
 * 把原始请求体流式写进临时文件，同时计算 SHA-256 并执行大小上限。
 * 超限时停止读取请求体、回 413，并保证临时文件被删除；客户端中断同样清理。
 */
function receiveBody(req, dest, maxBytes) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(dest, { flags: 'wx', mode: 0o600 });
    let size = 0;
    let settled = false;

    function cleanup() {
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
      req.removeListener('aborted', onAborted);
    }

    function fail(error) {
      if (settled) return;
      settled = true;
      cleanup();
      out.destroy();
      fsp.rm(dest, { force: true }).then(
        () => reject(error),
        () => reject(error)
      );
    }

    function onData(chunk) {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        req.pause();
        fail(httpError(413, 'PAYLOAD_TOO_LARGE', `文件超过 ${Math.floor(maxBytes / 1024 / 1024)} MiB 上限`));
        return;
      }
      hash.update(chunk);
      if (!out.write(chunk)) {
        req.pause();
        out.once('drain', () => {
          if (!settled) req.resume();
        });
      }
    }

    function onEnd() {
      if (settled) return;
      if (size === 0) {
        fail(httpError(400, 'EMPTY_FILE', '空文件不能上传'));
        return;
      }
      settled = true;
      cleanup();
      const sha256 = hash.digest('hex');
      out.end(() => resolve({ size, sha256 }));
    }

    function onError() {
      fail(httpError(400, 'UPLOAD_FAILED', '上传中断，请重试'));
    }

    function onAborted() {
      fail(httpError(400, 'UPLOAD_ABORTED', '上传已中断，请重试'));
    }

    out.on('error', () => {
      fail(httpError(400, 'UPLOAD_FAILED', '安装包写入失败，请重试'));
    });
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
  });
}

async function readMagic(filePath) {
  const fh = await fsp.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(8);
    const { bytesRead } = await fh.read(buf, 0, 8, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

function magicMatches(header, magic) {
  if (header.length < magic.length) return false;
  return header.subarray(0, magic.length).equals(magic);
}

async function verifyMagic(filePath, ext) {
  const rule = ALLOWED.get(ext);
  const header = await readMagic(filePath);
  if (!rule || !magicMatches(header, rule.magic)) {
    throw httpError(422, 'FILE_SIGNATURE_MISMATCH', `文件内容与扩展名不符：${ext} 需要 ${rule ? rule.label : '有效文件头'}`);
  }
}

/**
 * Persist an uploaded installer.
 * @returns {{id:string,originalName:string,size:number,sha256:string,ext:string,createdAt:string}}
 */
async function saveUpload(req, rawName) {
  const { originalName, ext, rule } = inspectName(rawName);
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > config.maxUploadBytes) {
    // 声明长度已超限：不落盘、不读取请求体，直接 413。
    throw httpError(413, 'PAYLOAD_TOO_LARGE', `文件超过 ${Math.floor(config.maxUploadBytes / 1024 / 1024)} MiB 上限`);
  }
  const tmp = tmpPath();
  let finalPath = null;
  try {
    const { size, sha256 } = await receiveBody(req, tmp, config.maxUploadBytes);
    await verifyMagic(tmp, ext);
    const id = crypto.randomBytes(16).toString('hex');
    finalPath = path.join(config.uploadsDir, `${id}${ext}`);
    await fsp.rename(tmp, finalPath);
    const createdAt = new Date().toISOString();
    q.run(
      'INSERT INTO files (id, original_name, size, sha256, ext, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      originalName,
      size,
      sha256,
      ext,
      createdAt
    );
    return { id, originalName, size, sha256, ext, createdAt, platform: rule.platform };
  } catch (err) {
    await unlinkQuiet(tmp);
    if (finalPath) await unlinkQuiet(finalPath);
    if (err && err.status) throw err;
    throw httpError(400, 'UPLOAD_FAILED', '上传失败，请重试');
  }
}

function diskPathFor(file) {
  return path.join(config.uploadsDir, `${file.id}${file.ext}`);
}

function fileExists(file) {
  try {
    return fs.statSync(diskPathFor(file)).isFile();
  } catch {
    return false;
  }
}

function publicFileMeta(file) {
  if (!file) return null;
  return {
    name: file.original_name,
    size: file.size,
    sha256: file.sha256,
    ext: file.ext,
    mime: (ALLOWED.get(file.ext) || {}).mime || 'application/octet-stream',
  };
}

async function removeStaleUploads(maxAgeMs = 60 * 60 * 1000) {
  let entries;
  try {
    entries = await fsp.readdir(config.uploadsDir);
  } catch {
    return 0;
  }
  const now = Date.now();
  let removed = 0;
  for (const entry of entries) {
    if (!entry.startsWith('.upload-') || !entry.endsWith('.part')) continue;
    const full = path.join(config.uploadsDir, entry);
    try {
      const stat = await fsp.stat(full);
      if (now - stat.mtimeMs > maxAgeMs) {
        await fsp.unlink(full);
        removed += 1;
      }
    } catch {
      /* ignore */
    }
  }
  return removed;
}

module.exports = {
  ALLOWED,
  FORBIDDEN_EXTS,
  inspectName,
  saveUpload,
  diskPathFor,
  fileExists,
  publicFileMeta,
  removeStaleUploads,
  verifyMagic,
};
