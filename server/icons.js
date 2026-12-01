'use strict';

/**
 * 后台图标服务：上传校验、临时区、绑定与持久文件。
 *
 * 安全边界：
 * - 只接受能实际解码的单帧 PNG/JPEG/WebP，统一用 sharp 重新编码为 WebP，剥离元数据；
 * - 上传先落 staging（不可公开访问），保存资源时才原子移动到正式目录并写 DB 绑定；
 * - 公开只暴露“已发布且未删除资源”的绑定文件，路径不含原始文件名，不可枚举。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const sharp = require('sharp');
const config = require('./config');
const { q } = require('./db');
const { transaction } = require('./db');
const { httpError } = require('./errors');

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_SIDE = 4096;
const MAX_PIXELS = 4096 * 4096;
const STAGE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_STAGED = 20;
const MAX_STAGED_BYTES = 40 * 1024 * 1024;
const MAX_CONCURRENT_ENCODES = 2;

// 有界的解码/重编码并发：超出的请求立刻 429，不排队消耗内存。
let activeEncodes = 0;

const rootDir = path.join(config.dataDir, 'resource-icons');
const stagingDir = path.join(rootDir, 'staging');

function ensureIconDirs() {
  fs.mkdirSync(rootDir, { recursive: true });
  fs.mkdirSync(stagingDir, { recursive: true });
}

function safeFileName(name) {
  return typeof name === 'string' && /^[a-f0-9]{32}\.(webp|png|jpe?g)$/i.test(name);
}

function iconPath(fileName) {
  if (!safeFileName(fileName)) throw httpError(400, 'INVALID_ICON_FILE', '图标文件名不合法');
  return path.join(rootDir, fileName);
}

function stagePath(token) {
  if (!/^[a-f0-9]{32}$/.test(token)) throw httpError(400, 'INVALID_ICON_TOKEN', '图标临时凭证不合法');
  return path.join(stagingDir, `${token}.webp`);
}

function publicUrl(fileName) {
  return `/media/icons/${fileName}`;
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/** 清理过期/超量的临时文件，只做有限扫描，不启动定时任务。 */
async function sweepStaging() {
  ensureIconDirs();
  let names;
  try {
    names = await fsp.readdir(stagingDir);
  } catch {
    return;
  }
  const now = Date.now();
  const entries = [];
  for (const name of names) {
    if (!/^[a-f0-9]{32}\.webp$/.test(name)) continue;
    const full = path.join(stagingDir, name);
    try {
      const stat = await fsp.stat(full);
      entries.push({ name, full, mtime: stat.mtimeMs, size: stat.size });
    } catch {
      /* 忽略并发删除 */
    }
  }
  entries.sort((a, b) => a.mtime - b.mtime);
  let totalBytes = entries.reduce((sum, entry) => sum + (entry.size || 0), 0);
  for (let i = 0; i < entries.length; i += 1) {
    const tooMany = entries.length - i > MAX_STAGED - 1;
    const tooBig = totalBytes > MAX_STAGED_BYTES;
    const stale = now - entries[i].mtime > STAGE_TTL_MS;
    if (!stale && !tooMany && !tooBig) continue;
    await fsp.unlink(entries[i].full).catch(() => {});
    totalBytes -= entries[i].size || 0;
  }
}

/**
 * 校验并重编码上传图片。任何失败都不落正式文件。
 * @param {Buffer} buffer
 */
async function validateAndEncode(buffer) {
  if (!buffer || !buffer.length) throw httpError(400, 'EMPTY_ICON', '没有收到图片内容');
  if (buffer.length > MAX_BYTES) {
    throw httpError(413, 'ICON_TOO_LARGE', '图标不能超过 2MB');
  }
  let meta;
  try {
    meta = await sharp(buffer, { limitInputPixels: MAX_PIXELS, animated: true }).metadata();
  } catch {
    throw httpError(415, 'UNSUPPORTED_ICON', '无法解码该图片，请上传 PNG、JPEG 或 WebP');
  }
  if (!['png', 'jpeg', 'webp'].includes(meta.format)) {
    throw httpError(415, 'UNSUPPORTED_ICON', '只接受 PNG、JPEG 或 WebP');
  }
  if ((meta.pages || 1) > 1) {
    throw httpError(415, 'ANIMATED_ICON', '不支持动图，请上传单帧图片');
  }
  if (!meta.width || !meta.height || meta.width > MAX_SIDE || meta.height > MAX_SIDE) {
    throw httpError(413, 'ICON_DIMENSIONS', '图标边长不能超过 4096px');
  }
  if (meta.width * meta.height > MAX_PIXELS) {
    throw httpError(413, 'ICON_DIMENSIONS', '图标像素总数过大');
  }
  let output;
  try {
    output = await sharp(buffer, { limitInputPixels: MAX_PIXELS })
      .rotate()
      .resize(MAX_SIDE, MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 88, effort: 4 })
      .toBuffer();
  } catch {
    throw httpError(415, 'UNSUPPORTED_ICON', '图片重新编码失败');
  }
  return {
    buffer: output,
    mime: 'image/webp',
    width: Math.min(meta.width, MAX_SIDE),
    height: Math.min(meta.height, MAX_SIDE),
    sha256: sha256(output),
    bytes: output.length,
  };
}

/** 上传到临时区，返回 token 与预览所需信息。 */
async function stageUpload(buffer) {
  if (activeEncodes >= MAX_CONCURRENT_ENCODES) {
    throw httpError(429, 'ICON_BUSY', '图标正在处理中，请稍后重试');
  }
  activeEncodes += 1;
  let encoded;
  try {
    await sweepStaging();
    encoded = await validateAndEncode(buffer);
  } finally {
    activeEncodes -= 1;
  }
  if (!encoded) throw httpError(400, 'EMPTY_ICON', '没有收到图片内容');
  const token = crypto.randomBytes(16).toString('hex');
  const finalPath = stagePath(token);
  const tmpPath = `${finalPath}.${process.pid}.part`;
  await fsp.writeFile(tmpPath, encoded.buffer, { mode: 0o600 });
  await fsp.rename(tmpPath, finalPath);
  await fsp.writeFile(path.join(stagingDir, `${token}.json`), JSON.stringify({ width: encoded.width, height: encoded.height, sha256: encoded.sha256, bytes: encoded.buffer.length }), { mode: 0o600 });
  return { token, ...encoded, stagedAt: new Date().toISOString() };
}

function readStaged(token) {
  const full = stagePath(token);
  if (!fs.existsSync(full)) throw httpError(400, 'ICON_TOKEN_EXPIRED', '图标临时文件已过期，请重新选择');
  const stat = fs.statSync(full);
  let meta = {};
  try {
    meta = JSON.parse(fs.readFileSync(path.join(stagingDir, `${token}.json`), 'utf8'));
  } catch {
    meta = {};
  }
  return { path: full, bytes: stat.size, ...meta };
}

/**
 * 在资源保存事务里绑定图标：移动 staging 文件到正式目录 + 写绑定。
 * 调用方必须在 transaction() 中执行；返回旧文件名供提交后清理。
 */
function bindStagedIcon(resourceId, token, source, actor) {
  const staged = readStaged(token);
  const fileName = `${token}.webp`;
  const finalPath = iconPath(fileName);
  const previous = q.get('SELECT * FROM resource_icons WHERE resource_id = ?', resourceId) || null;
  // 同一 token 重复提交时直接复用已移动的文件。
  if (!fs.existsSync(finalPath)) {
    fs.renameSync(staged.path, finalPath);
  } else {
    fs.rmSync(staged.path, { force: true });
  }
  const now = new Date().toISOString();
  const meta = q.get('SELECT * FROM resource_icons WHERE file_name = ?', fileName);
  if (!meta && !fs.existsSync(finalPath)) throw httpError(500, 'ICON_STORE_FAILED', '图标文件写入失败');
  try {
    q.run(
      `INSERT INTO resource_icons (resource_id, file_name, mime, bytes, width, height, sha256, source, created_at, updated_at)
       VALUES (?, ?, 'image/webp', ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(resource_id) DO UPDATE SET file_name = excluded.file_name, mime = excluded.mime, bytes = excluded.bytes,
         width = excluded.width, height = excluded.height, sha256 = excluded.sha256, source = excluded.source, updated_at = excluded.updated_at`,
      resourceId,
      fileName,
      staged.bytes,
      staged.width || 0,
      staged.height || 0,
      staged.sha256 || '',
      source,
      now,
      now
    );
  } catch (err) {
    // 事务失败时回收刚移入的文件，保持旧图可用且不留孤儿。
    if (!q.get('SELECT 1 AS hit FROM resource_icons WHERE file_name = ?', fileName)) {
      fs.rmSync(finalPath, { force: true });
    }
    throw err;
  }
  void actor;
  return previous;
}

/** 用已存在文件登记绑定（迁移用），保留原始字节。 */
function bindExistingFile(resourceId, fileName, info) {
  const now = new Date().toISOString();
  q.run(
    `INSERT INTO resource_icons (resource_id, file_name, mime, bytes, width, height, sha256, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(resource_id) DO UPDATE SET file_name = excluded.file_name, mime = excluded.mime, bytes = excluded.bytes,
       width = excluded.width, height = excluded.height, sha256 = excluded.sha256, source = excluded.source, updated_at = excluded.updated_at`,
    resourceId,
    fileName,
    info.mime,
    info.bytes,
    info.width,
    info.height,
    info.sha256,
    'legacy',
    now,
    now
  );
}

/** 记录“原有图标”（历史私有真实图标），只写一次，后续替换/移除都不改它。 */
function recordOriginal(resourceId, fileName, info) {
  q.run(
    `INSERT OR IGNORE INTO resource_icon_originals (resource_id, file_name, mime, bytes, width, height, sha256, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    resourceId,
    fileName,
    info.mime || 'image/webp',
    info.bytes || 0,
    info.width || 0,
    info.height || 0,
    info.sha256 || '',
    new Date().toISOString()
  );
}

function originalForResource(resourceId) {
  return q.get('SELECT * FROM resource_icon_originals WHERE resource_id = ?', resourceId) || null;
}

/** 把绑定改回原有图标；调用方负责事务与旧文件清理。 */
function restoreOriginalIcon(resourceId) {
  const original = originalForResource(resourceId);
  if (!original) throw httpError(400, 'NO_ORIGINAL_ICON', '该资源没有可恢复的原有图标');
  if (!fs.existsSync(iconPath(original.file_name))) {
    throw httpError(409, 'ORIGINAL_ICON_MISSING', '原有图标文件已不可用，无法恢复');
  }
  const previous = iconForResource(resourceId);
  bindExistingFile(resourceId, original.file_name, {
    mime: original.mime,
    bytes: original.bytes,
    width: original.width,
    height: original.height,
    sha256: original.sha256,
  });
  return previous;
}

function iconForResource(resourceId) {
  return q.get('SELECT * FROM resource_icons WHERE resource_id = ?', resourceId) || null;
}

function attachAdminIcon(row) {
  if (!row) return row;
  const icon = iconForResource(row.id);
  const original = originalForResource(row.id);
  const originalAvailable = Boolean(original) && iconFileExists(original.file_name);
  const hasOriginal = originalAvailable;
  if (!icon) {
    return Object.assign({}, row, {
      icon: {
        hasOriginal,
        originalPreviewUrl: originalAvailable ? `/api/admin/icons/${original.file_name}/preview` : null,
      },
      iconSource: 'none',
    });
  }
  const exists = fs.existsSync(iconPath(icon.file_name));
  return Object.assign({}, row, {
    icon: {
      fileName: icon.file_name,
      url: exists ? publicUrl(icon.file_name) : null,
      previewUrl: `/api/admin/icons/${icon.file_name}/preview`,
      mime: icon.mime,
      bytes: icon.bytes,
      width: icon.width,
      height: icon.height,
      source: icon.source,
      updatedAt: icon.updated_at,
      available: exists,
      hasOriginal,
      isOriginal: Boolean(original) && original.file_name === icon.file_name,
      originalPreviewUrl: originalAvailable ? `/api/admin/icons/${original.file_name}/preview` : null,
    },
    iconSource: exists ? icon.source : 'broken',
  });
}

/** 公开映射：只给已发布且未删除资源、文件确实存在时返回 URL。 */
function iconFileExists(fileName) {
  try {
    return Boolean(fileName) && fs.existsSync(iconPath(fileName));
  } catch {
    return false;
  }
}

function publicIconUrl(resource) {
  if (!resource || resource.status !== 'published' || resource.deleted_at) return null;
  const icon = iconForResource(resource.id);
  if (!icon) return null;
  const file = iconPath(icon.file_name);
  if (!fs.existsSync(file)) return null;
  return publicUrl(icon.file_name);
}

function removeIcon(resourceId) {
  const previous = iconForResource(resourceId);
  q.run('DELETE FROM resource_icons WHERE resource_id = ?', resourceId);
  return previous;
}

/** 提交后清理旧文件；共享/仍被引用的文件不动。 */
function cleanupIconFile(fileName) {
  if (!fileName) return;
  const used = q.get('SELECT 1 AS hit FROM resource_icons WHERE file_name = ?', fileName);
  if (used) return;
  // 被“原有图标”引用的文件永远保留，否则“恢复原有图标”会失效。
  const origin = q.get('SELECT 1 AS hit FROM resource_icon_originals WHERE file_name = ?', fileName);
  if (origin) return;
  try {
    fs.rmSync(iconPath(fileName), { force: true });
  } catch {
    /* 忽略清理失败，不影响已提交的数据 */
  }
}

/**
 * 一次性迁移：把 data/private-icons/icons.json 中按名称唯一的真实图标
 * 复制到持久目录并绑定资源 ID。重名/歧义/文件缺失只记录，不猜测。
 */
async function migrateLegacyIcons() {
  ensureIconDirs();
  const dir = config.privateIconsDir;
  const manifestPath = path.join(dir, 'icons.json');
  let manifest;
  try {
    manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
  } catch {
    return { migrated: 0, skipped: [], present: false };
  }
  const icons = manifest && manifest.icons && typeof manifest.icons === 'object' ? manifest.icons : {};
  const skipped = [];
  let migrated = 0;
  for (const [name, file] of Object.entries(icons)) {
    if (typeof file !== 'string' || !/^[A-Za-z0-9._-]{1,120}$/.test(file) || file.startsWith('.')) {
      skipped.push({ name, file, reason: '非法文件名' });
      continue;
    }
    const sourcePath = path.join(dir, file);
    let stat;
    try {
      stat = await fsp.stat(sourcePath);
      if (!stat.isFile()) throw new Error('not file');
    } catch {
      skipped.push({ name, file, reason: '文件不存在' });
      continue;
    }
    const matches = q.all('SELECT id, name FROM resources WHERE name = ?', name);
    if (matches.length !== 1) {
      skipped.push({ name, file, reason: matches.length ? '重名' : '无匹配资源' });
      continue;
    }
    const resourceId = matches[0].id;
    // 幂等：已经迁移过（原有图标已固定）就不再重复复制，重启不会改写绑定。
    if (originalForResource(resourceId)) {
      skipped.push({ name, file, reason: '已迁移原有图标' });
      continue;
    }
    const old = iconForResource(resourceId);
    if (old && old.source === 'uploaded') {
      skipped.push({ name, file, reason: '已有后台上传图标' });
      continue;
    }
    const ext = path.extname(file).toLowerCase();
    if (!['.png', '.webp', '.jpg', '.jpeg'].includes(ext)) {
      skipped.push({ name, file, reason: '不支持的扩展名' });
      continue;
    }
    let meta;
    try {
      meta = await sharp(sourcePath, { limitInputPixels: MAX_PIXELS }).metadata();
    } catch {
      skipped.push({ name, file, reason: '无法解码' });
      continue;
    }
    if (!['png', 'jpeg', 'webp'].includes(meta.format) || (meta.pages || 1) > 1) {
      skipped.push({ name, file, reason: '格式/动图不支持' });
      continue;
    }
    const bytes = await fsp.readFile(sourcePath);
    if (bytes.length > MAX_BYTES) {
      skipped.push({ name, file, reason: '超过 2MB' });
      continue;
    }
    const token = crypto.randomBytes(16).toString('hex');
    const targetName = `${token}${ext === '.jpeg' ? '.jpg' : ext}`;
    const target = iconPath(targetName);
    try {
      await fsp.copyFile(sourcePath, target);
      await fsp.chmod(target, 0o600);
    } catch {
      skipped.push({ name, file, reason: '复制失败' });
      continue;
    }
    const info = {
      mime: meta.format === 'jpeg' ? 'image/jpeg' : `image/${meta.format}`,
      bytes: bytes.length,
      width: meta.width || 0,
      height: meta.height || 0,
      sha256: sha256(bytes),
    };
    bindExistingFile(resourceId, targetName, info);
    recordOriginal(resourceId, targetName, info);
    migrated += 1;
  }
  return { migrated, skipped, present: true };
}

module.exports = {
  MAX_BYTES,
  MAX_SIDE,
  rootDir,
  ensureIconDirs,
  stageUpload,
  validateAndEncode,
  readStaged,
  bindStagedIcon,
  iconForResource,
  attachAdminIcon,
  publicIconUrl,
  iconFileExists,
  removeIcon,
  cleanupIconFile,
  migrateLegacyIcons,
  iconPath,
  publicUrl,
  safeFileName,
  originalForResource,
  recordOriginal,
  restoreOriginalIcon,
  MAX_STAGED_BYTES,
  STAGE_TTL_MS,
};
