'use strict';

/**
 * 私有真实图标（不随仓库分发）
 *
 * 目录结构（目录本身在仓库外，例如 <DATA_DIR>/private-icons）：
 *   icons.json   { "schema": 1, "icons": { "资源名称": "文件.png" } }
 *   *.png        真实产品图标文件（png/webp/jpg/avif）
 *
 * 仓库里只有自制 SVG 回退图。运行时若私有目录存在且映射有效，
 * /assets/icons/manifest.json 会把对应名称指向 /assets/icons/real/<文件>；
 * 缺失或未映射的名称继续使用仓库内 SVG。文件缺失不会导致 500。
 */

const fs = require('node:fs');
const path = require('node:path');

const MANIFEST_FILE = 'icons.json';
const ALLOWED_EXTENSIONS = new Set(['.png', '.webp', '.jpg', '.jpeg', '.avif']);
const MAX_FILE_NAME = 120;

function isSafeFileName(name) {
  if (typeof name !== 'string' || !name || name.length > MAX_FILE_NAME) return false;
  if (name !== path.basename(name)) return false;
  if (name.startsWith('.')) return false;
  return ALLOWED_EXTENSIONS.has(path.extname(name).toLowerCase());
}

function emptyResult(dir) {
  return { dir, icons: {}, present: [], missing: [], error: null, manifestFound: false };
}

/**
 * 读取私有图标目录，返回可用映射与缺失项。
 * 任何异常都降级为空映射（站点仍可回退到自制 SVG）。
 */
function loadPrivateIcons(dir) {
  const result = emptyResult(dir);
  if (!dir) return result;
  let raw;
  try {
    raw = fs.readFileSync(path.join(dir, MANIFEST_FILE), 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') result.error = err.message;
    return result;
  }
  result.manifestFound = true;
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    result.error = `icons.json 不是合法 JSON：${err.message}`;
    return result;
  }
  const icons = data && typeof data === 'object' ? data.icons : null;
  if (!icons || typeof icons !== 'object' || Array.isArray(icons)) {
    result.error = 'icons.json 缺少对象类型的 icons 字段';
    return result;
  }
  for (const [name, file] of Object.entries(icons)) {
    const label = String(name).trim();
    if (!label) continue;
    if (!isSafeFileName(file)) {
      result.missing.push({ name: label, file: String(file), reason: '非法文件名' });
      continue;
    }
    let stat;
    try {
      stat = fs.statSync(path.join(dir, file));
    } catch {
      result.missing.push({ name: label, file, reason: '文件不存在' });
      continue;
    }
    if (!stat.isFile()) {
      result.missing.push({ name: label, file, reason: '不是普通文件' });
      continue;
    }
    result.icons[label] = `/assets/icons/real/${encodeURIComponent(file)}`;
    result.present.push({ name: label, file, bytes: stat.size });
  }
  return result;
}

/** 按 icons.json 的 mtime/size 缓存，避免每个请求都读盘。 */
function createPrivateIconsCache(dir) {
  let cached = null;
  let stamp = null;
  return function getPrivateIcons() {
    let nextStamp = 'missing';
    try {
      const stat = fs.statSync(path.join(dir, MANIFEST_FILE));
      nextStamp = `${stat.mtimeMs}:${stat.size}`;
    } catch {
      nextStamp = 'missing';
    }
    if (!cached || stamp !== nextStamp) {
      cached = loadPrivateIcons(dir);
      stamp = nextStamp;
    }
    return cached;
  };
}

module.exports = {
  ALLOWED_EXTENSIONS,
  MANIFEST_FILE,
  isSafeFileName,
  loadPrivateIcons,
  createPrivateIconsCache,
};
