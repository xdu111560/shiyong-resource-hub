'use strict';

/**
 * 后台真实图标（raster icons）端到端校验。
 *
 * 全程使用隔离目录 tests/.tmp-icons（含 data / uploads / private-icons），
 * 不触碰正式库 data/shiyong.db，也不访问任何外网。
 *
 * 用法：node tests/icon-admin-test.js
 */

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const sharp = require('sharp');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(__dirname, '.tmp-icons');
const DATA_DIR = path.join(TMP, 'data');
const UPLOADS_DIR = path.join(TMP, 'uploads');
const PRIVATE_ICONS_DIR = path.join(TMP, 'private-icons');

fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(PRIVATE_ICONS_DIR, { recursive: true });

// 必须在 require 任何 server 模块之前固定环境变量（config 读取后不会变）。
process.env.DATA_DIR = DATA_DIR;
process.env.UPLOADS_DIR = UPLOADS_DIR;
process.env.PRIVATE_ICONS_DIR = PRIVATE_ICONS_DIR;

const { initDb, q, closeDb } = require('../server/db');
const { hashPassword } = require('../server/security');
const { migrateLegacyIcons, iconPath } = require('../server/icons');
const app = require('../server/app');

const USERNAME = 'tester';
const PASSWORD = 'Icons-Admin-2026';

let checks = 0;
let failures = 0;
async function check(name, fn) {
  checks += 1;
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL  ${name}\n      → ${error && error.message ? error.message : error}`);
  }
}
function assert(condition, message) { if (!condition) throw new Error(message || '断言失败'); }
function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message || '值不相等'}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}

// ---------- HTTP 客户端（带 cookie 罐） ----------
class Client {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
    this.csrf = '';
  }

  store(response) {
    let list = [];
    if (typeof response.headers.getSetCookie === 'function') {
      list = response.headers.getSetCookie();
    } else {
      const merged = response.headers.get('set-cookie');
      // 兜底：老版本 undici 没有 getSetCookie，按“逗号 + cookie 名=”切分。
      if (merged) list = merged.split(/,(?=\s*[A-Za-z0-9_-]+=)/);
    }
    for (const raw of list) {
      const pair = raw.split(';')[0];
      const index = pair.indexOf('=');
      if (index < 0) continue;
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (!value || /Max-Age=0/i.test(raw)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  cookieHeader() {
    return Array.from(this.cookies.entries())
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
  }

  async raw(method, url, options = {}) {
    const headers = Object.assign({}, options.headers || {});
    const cookie = this.cookieHeader();
    if (cookie) headers.cookie = cookie;
    if (this.csrf && !options.omitCsrf && method !== 'GET' && method !== 'HEAD') {
      headers['x-csrf-token'] = this.csrf;
    }
    let body;
    if (Buffer.isBuffer(options.body)) {
      body = options.body;
      if (!headers['content-type']) headers['content-type'] = 'application/octet-stream';
    } else if (options.body !== undefined) {
      body = JSON.stringify(options.body);
      headers['content-type'] = 'application/json';
    }
    const response = await fetch(`${this.base}${url}`, { method, headers, body, redirect: 'manual' });
    this.store(response);
    const buffer = Buffer.from(await response.arrayBuffer());
    const type = response.headers.get('content-type') || '';
    let json = null;
    if (type.includes('application/json')) {
      try { json = JSON.parse(buffer.toString('utf8')); } catch { json = null; }
    }
    return { status: response.status, headers: response.headers, buffer, json, text: buffer.toString('utf8') };
  }

  get(url, options) { return this.raw('GET', url, options); }
  post(url, body, options) { return this.raw('POST', url, Object.assign({ body }, options)); }
  put(url, body, options) { return this.raw('PUT', url, Object.assign({ body }, options)); }
  delete(url, options) { return this.raw('DELETE', url, options); }
}

// ---------- 测试图片夹具（运行时用 sharp 生成） ----------
function buildGif({ width = 2, height = 2, frames = 1 } = {}) {
  const bytes = [];
  const u16 = (n) => { bytes.push(n & 0xff, (n >> 8) & 0xff); };
  for (const ch of 'GIF89a') bytes.push(ch.charCodeAt(0));
  u16(width); u16(height);
  bytes.push(0xf0, 0x00, 0x00); // 全局调色板 2 色
  bytes.push(0x00, 0x00, 0x00, 0xff, 0xff, 0xff);
  const pixels = width * height;
  for (let frame = 0; frame < frames; frame += 1) {
    bytes.push(0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00); // 图形控制扩展
    bytes.push(0x2c);
    u16(0); u16(0); u16(width); u16(height);
    bytes.push(0x00);
    bytes.push(0x02); // 最小 LZW 码长
    // 每个像素前都发 Clear 码，保证码宽固定为 3 bit，解码器无需建表。
    const codes = [];
    for (let i = 0; i < pixels; i += 1) codes.push(4, i % 2);
    codes.push(5);
    const packed = [];
    let acc = 0;
    let bits = 0;
    for (const code of codes) {
      acc |= code << bits;
      bits += 3;
      while (bits >= 8) { packed.push(acc & 0xff); acc >>= 8; bits -= 8; }
    }
    if (bits > 0) packed.push(acc & 0xff);
    bytes.push(packed.length, ...packed);
    bytes.push(0x00);
  }
  bytes.push(0x3b);
  return Buffer.from(bytes);
}

// ---------- 启动隔离服务 ----------
initDb();
const now = new Date().toISOString();
q.run(
  'INSERT INTO admins (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)',
  USERNAME,
  hashPassword(PASSWORD),
  now,
  now
);
const category = q.get("SELECT id FROM categories WHERE slug = 'development'") || q.get('SELECT id FROM categories LIMIT 1');
const CATEGORY_ID = category.id;

const server = app.listen(0, '127.0.0.1');
let port = null;
const listening = new Promise((resolve) => {
  if (server.listening) { port = server.address().port; resolve(); return; }
  server.once('listening', () => { port = server.address().port; resolve(); });
});
const base = () => `http://127.0.0.1:${port}`;

const STAGING_DIR = path.join(DATA_DIR, 'resource-icons', 'staging');
const ICON_ROOT = path.join(DATA_DIR, 'resource-icons');

function stagingFiles() {
  try { return fs.readdirSync(STAGING_DIR); } catch { return []; }
}

/** 超大请求体单独走 node:http，服务端可能先回 413 再断开连接。 */
function postOversize(urlPath, buffer, headers) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
    const target = new URL(base() + urlPath);
    const req = http.request({
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method: 'POST',
      headers: Object.assign({
        'content-type': 'image/png',
        'content-length': String(buffer.length),
      }, headers || {}),
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { json = null; }
        finish({ status: res.statusCode, json });
      });
      res.on('error', () => finish({ status: res.statusCode, json: null }));
    });
    req.on('error', () => finish({ status: 0, json: null, aborted: true }));
    // 服务端可能在读取过程中提前响应 413，加超时避免用例挂死。
    const timer = setTimeout(() => finish({ status: -1, json: null, timeout: true }), 5000);
    if (typeof timer.unref === 'function') timer.unref();
    req.end(buffer);
  });
}

function errorCode(res) {
  return res.json && res.json.error ? res.json.error.code : undefined;
}
function detailField(res) {
  return res.json && res.json.error && res.json.error.details ? res.json.error.details.id || res.json.error.details.field : undefined;
}

(async () => {
  await listening;

  const png256 = await sharp({ create: { width: 256, height: 256, channels: 4, background: '#3366ff' } }).png().toBuffer();
  const pngReplacement = await sharp({ create: { width: 128, height: 128, channels: 4, background: '#ff6633' } }).png().toBuffer();
  const jpeg256 = await sharp({ create: { width: 256, height: 256, channels: 3, background: '#3366ff' } }).jpeg().toBuffer();
  const webp256 = await sharp({ create: { width: 256, height: 256, channels: 4, background: '#3366ff' } }).webp().toBuffer();
  const widePng = await sharp({ create: { width: 5000, height: 10, channels: 4, background: '#3366ff' } }).png().toBuffer();
  const staticGif = buildGif({ frames: 1 });
  const animatedGif = buildGif({ frames: 2 });
  const svgBytes = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#3366ff"/></svg>',
    'utf8'
  );
  const corruptBytes = Buffer.from('not an image', 'utf8');
  const oversizeBytes = Buffer.alloc(2 * 1024 * 1024 + 1, 0x89);

  const client = new Client(base());
  const anon = new Client(base());
  let published = null; // 带图标的已发布资源
  let draft = null; // 草稿 → 发布 → 回收站
  let broken = null; // 磁盘文件被删的资源
  let plain = null; // 无图标资源
  let legacy = null; // 迁移得到的资源

  async function stage(c, buffer, contentType, options = {}) {
    return c.raw('POST', '/api/admin/icons/stage', {
      body: buffer,
      headers: Object.assign({ 'content-type': contentType }, options.headers || {}),
      omitCsrf: options.omitCsrf === true,
    });
  }

  function websitePayload(name, overrides = {}) {
    return Object.assign({
      type: 'website',
      name,
      url: `https://example.test/${encodeURIComponent(name)}`,
      summary: `${name} 摘要`,
      description: `${name} 描述`,
      categoryId: CATEGORY_ID,
      status: 'draft',
    }, overrides);
  }

  console.log('\n--- 上传与校验 ---');

  await check('匿名上传图标返回 401', async () => {
    const res = await stage(anon, png256, 'image/png');
    assertEqual(res.status, 401, '未登录应被拒绝');
  });

  const session = await client.get('/api/admin/session');
  const csrfFromCookie = client.cookies.get('csrf');
  assertEqual(session.status, 200, '会话接口应可用');
  assert(csrfFromCookie, '匿名会话也应下发 csrf cookie');

  await check('登录成功并取得会话与 CSRF', async () => {
    client.csrf = csrfFromCookie;
    const res = await client.post('/api/admin/login', { username: USERNAME, password: PASSWORD });
    assertEqual(res.status, 200, `登录失败 ${res.text.slice(0, 160)}`);
    assert(res.json && res.json.csrfToken, '登录应返回 csrfToken');
    assert(client.cookies.get('sid'), '登录应下发 sid');
    client.csrf = res.json.csrfToken;
  });

  let stagedToken = '';

  await check('已登录但缺少 x-csrf-token 的上传返回 403 且不写临时文件', async () => {
    const before = stagingFiles().length;
    const res = await stage(client, png256, 'image/png', { omitCsrf: true });
    assertEqual(res.status, 403, `缺少 CSRF 头应被拒绝，实际 ${res.status}`);
    assertEqual(errorCode(res), 'CSRF_FAILED', '错误码');
    assertEqual(stagingFiles().length, before, '被拒绝的上传不应写入临时文件');
  });

  await check('跨站 Origin 的上传返回 403 且不写临时文件', async () => {
    const before = stagingFiles().length;
    const res = await stage(client, png256, 'image/png', { headers: { origin: 'https://evil.example.com' } });
    assertEqual(res.status, 403, `跨站写请求应被拒绝，实际 ${res.status}`);
    assertEqual(errorCode(res), 'CROSS_ORIGIN_BLOCKED', '错误码');
    assertEqual(stagingFiles().length, before, '被拒绝的上传不应写入临时文件');
  });

  await check('同源 Origin 的上传被接受', async () => {
    const origin = new URL(client.base).origin;
    const res = await stage(client, png256, 'image/png', { headers: { origin } });
    assertEqual(res.status, 201, `同源应被接受，实际 ${res.status} ${res.text.slice(0, 160)}`);
  });

  await check('跨站 Origin 的资源更新被拒绝且不改动数据', async () => {
    const created = await client.post('/api/admin/resources', websitePayload('跨站写入防护资源'));
    assertEqual(created.status, 201, `创建失败 ${created.text.slice(0, 160)}`);
    const id = created.json.resource.id;
    const res = await client.put(`/api/admin/resources/${id}`, websitePayload('跨站写入防护资源', { summary: '被篡改', iconAction: 'remove' }), {
      headers: { origin: 'https://evil.example.com' },
    });
    assertEqual(res.status, 403, `跨站更新应被拒绝，实际 ${res.status}`);
    assertEqual(errorCode(res), 'CROSS_ORIGIN_BLOCKED', '错误码');
    const detail = await client.get(`/api/admin/resources/${id}`);
    assert(!/被篡改/.test(detail.json.resource.summary || ''), '被拒绝的更新不应写入');
  });

  await check('PNG 上传成功并返回尺寸信息', async () => {
    const res = await stage(client, png256, 'image/png');
    assertEqual(res.status, 201, `实际 ${res.status} ${res.text.slice(0, 160)}`);
    const body = res.json;
    assert(/^[a-f0-9]{32}$/.test(body.token), 'token 应为 32 位十六进制');
    assertEqual(body.width, 256, '宽度');
    assertEqual(body.height, 256, '高度');
    assert(body.bytes > 0, 'bytes 应大于 0');
    assertEqual(body.previewUrl, `/api/admin/icons/stage/${body.token}/preview`, 'previewUrl');
    stagedToken = body.token;
  });

  await check('舞台预览返回 webp 且禁止缓存', async () => {
    const res = await client.get(`/api/admin/icons/stage/${stagedToken}/preview`);
    assertEqual(res.status, 200, `实际 ${res.status}`);
    assert(/^image\/webp/.test(res.headers.get('content-type') || ''), `content-type=${res.headers.get('content-type')}`);
    assertEqual(res.headers.get('cache-control'), 'no-store', 'Cache-Control');
    assert(res.buffer.length > 0, '预览应有内容');
  });

  await check('非法舞台 token 预览返回 400 INVALID_ICON_TOKEN', async () => {
    const res = await client.get('/api/admin/icons/stage/not-a-token/preview');
    assertEqual(res.status, 400, `实际 ${res.status}`);
    assertEqual(errorCode(res), 'INVALID_ICON_TOKEN', '错误码');
  });

  await check('JPEG 上传成功', async () => {
    const res = await stage(client, jpeg256, 'image/jpeg');
    assertEqual(res.status, 201, `实际 ${res.status} ${res.text.slice(0, 120)}`);
    assertEqual(res.json.width, 256, '宽度');
  });

  await check('WebP 上传成功', async () => {
    const res = await stage(client, webp256, 'image/webp');
    assertEqual(res.status, 201, `实际 ${res.status} ${res.text.slice(0, 120)}`);
    assertEqual(res.json.height, 256, '高度');
  });

  await check('空请求体返回 400 EMPTY_UPLOAD', async () => {
    const res = await stage(client, Buffer.alloc(0), 'image/png');
    assertEqual(res.status, 400, `实际 ${res.status}`);
    assertEqual(errorCode(res), 'EMPTY_UPLOAD', '错误码');
  });

  await check('错误 Content-Type 返回 400 EMPTY_UPLOAD', async () => {
    const res = await stage(client, png256, 'application/octet-stream');
    assertEqual(res.status, 400, `实际 ${res.status}`);
    assertEqual(errorCode(res), 'EMPTY_UPLOAD', '错误码');
  });

  await check('损坏字节返回 415 UNSUPPORTED_ICON', async () => {
    const res = await stage(client, corruptBytes, 'image/png');
    assertEqual(res.status, 415, `实际 ${res.status}`);
    assertEqual(errorCode(res), 'UNSUPPORTED_ICON', '错误码');
  });

  await check('静态 GIF 伪装 PNG 返回 415', async () => {
    const res = await stage(client, staticGif, 'image/png');
    assertEqual(res.status, 415, `实际 ${res.status}`);
    assertEqual(errorCode(res), 'UNSUPPORTED_ICON', '错误码');
  });

  await check('SVG 伪装 PNG 返回 415', async () => {
    const res = await stage(client, svgBytes, 'image/png');
    assertEqual(res.status, 415, `实际 ${res.status}`);
    assertEqual(errorCode(res), 'UNSUPPORTED_ICON', '错误码');
  });

  // 注意：GIF 会更早被格式白名单拦下（UNSUPPORTED_ICON），所以“动图”分支要用多帧 WebP 触发。
  // 当前 sharp 0.33 不能输出动画 WebP，这里按 RIFF 规范手工拼一个 2 帧 WebP：
  // VP8X(含动画位) + ANIM + 两个 ANMF（帧内复用静态 VP8L 位流）。
  function u24(value) {
    const buf = Buffer.alloc(3);
    buf.writeUIntLE(value, 0, 3);
    return buf;
  }
  function u32(value) {
    const buf = Buffer.alloc(4);
    buf.writeUInt32LE(value >>> 0, 0);
    return buf;
  }
  function riffChunk(tag, payload) {
    const parts = [Buffer.from(tag, 'ascii'), u32(payload.length), payload];
    if (payload.length % 2) parts.push(Buffer.alloc(1));
    return Buffer.concat(parts);
  }
  async function buildAnimatedWebp(frames = 2, size = 64) {
    const still = await sharp({ create: { width: size, height: size, channels: 4, background: '#22aa66' } })
      .webp({ lossless: true })
      .toBuffer();
    assertEqual(still.toString('ascii', 0, 4), 'RIFF', '静态 WebP 应为 RIFF 容器');
    let offset = 12;
    let imageChunk = null;
    while (offset + 8 <= still.length) {
      const tag = still.toString('ascii', offset, offset + 4);
      const len = still.readUInt32LE(offset + 4);
      if (tag === 'VP8L' || tag === 'VP8 ') imageChunk = { tag, payload: still.subarray(offset + 8, offset + 8 + len) };
      offset += 8 + len + (len % 2);
    }
    assert(imageChunk, '静态 WebP 应含 VP8L/VP8 位流');
    const vp8x = riffChunk('VP8X', Buffer.concat([Buffer.from([0x02, 0, 0, 0]), u24(size - 1), u24(size - 1)]));
    const anim = riffChunk('ANIM', Buffer.from([0, 0, 0, 0, 0, 0]));
    const frameChunks = [];
    for (let i = 0; i < frames; i += 1) {
      const inner = riffChunk(imageChunk.tag, imageChunk.payload);
      frameChunks.push(riffChunk('ANMF', Buffer.concat([u24(0), u24(0), u24(size - 1), u24(size - 1), u24(100), Buffer.from([0x02]), inner])));
    }
    const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), vp8x, anim, ...frameChunks]);
    return Buffer.concat([Buffer.from('RIFF', 'ascii'), u32(body.length), body]);
  }
  let animatedWebp = null;
  try {
    const candidate = await buildAnimatedWebp(2);
    const candidateMeta = await sharp(candidate, { animated: true }).metadata();
    if (candidateMeta.format === 'webp' && (candidateMeta.pages || 1) > 1) animatedWebp = candidate;
  } catch {
    animatedWebp = null;
  }

  await check('动图夹具可被识别为多帧（失败归因用）', async () => {
    const meta = await sharp(animatedGif, { animated: true }).metadata();
    assertEqual(meta.format, 'gif', '格式');
    assertEqual(meta.pages, 2, 'GIF 帧数');
    assert(animatedWebp, '未能生成多帧 WebP 夹具');
    const builtMeta = await sharp(animatedWebp, { animated: true }).metadata();
    assertEqual(builtMeta.pages, 2, '手工 WebP 帧数');
  });

  await check('动图 WebP 返回 415 ANIMATED_ICON', async () => {
    const res = await stage(client, animatedWebp || Buffer.alloc(0), 'image/webp');
    assertEqual(res.status, 415, `实际 ${res.status}`);
    assertEqual(errorCode(res), 'ANIMATED_ICON', '错误码');
  });

  await check('超大边长返回 413 ICON_DIMENSIONS', async () => {
    const res = await stage(client, widePng, 'image/png');
    assertEqual(res.status, 413, `实际 ${res.status}`);
    assertEqual(errorCode(res), 'ICON_DIMENSIONS', '错误码');
  });

  await check('超过 2MiB 返回 413', async () => {
    const res = await postOversize('/api/admin/icons/stage', oversizeBytes, {
      cookie: client.cookieHeader(),
      'x-csrf-token': client.csrf,
    });
    assertEqual(res.status, 413, `实际 ${res.status}`);
    assert(res.json && res.json.error && res.json.error.code === 'PAYLOAD_TOO_LARGE', `错误码 ${errorCode(res)}`);
  });

  await check('被拒绝的上传不新增临时文件', async () => {
    const before = stagingFiles();
    await stage(client, corruptBytes, 'image/png');
    await stage(client, animatedGif, 'image/png');
    await stage(client, widePng, 'image/png');
    const after = stagingFiles();
    assertEqual(after.length, before.length, '临时文件数量发生变化');
    assert(!after.some((name) => name.endsWith('.part')), '不应残留 .part 文件');
  });

  console.log('\n--- 绑定、发布与公开可见性 ---');

  await check('创建带图标资源在同一事务中绑定成功', async () => {
    const res = await client.post('/api/admin/resources', Object.assign(websitePayload('图标已发布资源', { status: 'published' }), { iconToken: stagedToken }));
    assertEqual(res.status, 201, `实际 ${res.status} ${res.text.slice(0, 200)}`);
    published = res.json.resource;
    assert(published.icon, '应返回 icon 对象');
    assertEqual(published.icon.available, true, 'icon.available');
    assert(published.iconUrl, 'iconUrl 应存在');
  });

  await check('管理员资源 JSON 图标字段完整', async () => {
    const icon = published.icon;
    for (const key of ['fileName', 'url', 'previewUrl', 'mime', 'bytes', 'width', 'height', 'source', 'available', 'hasOriginal', 'isOriginal', 'originalPreviewUrl']) {
      assert(Object.prototype.hasOwnProperty.call(icon, key), `缺少字段 ${key}`);
    }
    assert(/^[a-f0-9]{32}\.webp$/.test(icon.fileName), `fileName=${icon.fileName}`);
    assertEqual(icon.url, `/media/icons/${icon.fileName}`, 'url');
    assertEqual(icon.source, 'uploaded', 'source');
    assertEqual(icon.mime, 'image/webp', 'mime');
    assertEqual(icon.available, true, 'available');
    assertEqual(icon.hasOriginal, false, 'hasOriginal');
    assertEqual(icon.isOriginal, false, 'isOriginal');
    assertEqual(icon.originalPreviewUrl, null, 'originalPreviewUrl');
    assertEqual(published.iconSource, 'uploaded', 'iconSource');
    assertEqual(published.iconUrl, icon.url, 'iconUrl 应与 icon.url 一致');
  });

  await check('已发布图标公开可访问且带长期缓存', async () => {
    const res = await anon.get(published.icon.url);
    assertEqual(res.status, 200, `实际 ${res.status}`);
    assert(/^image\/webp/.test(res.headers.get('content-type') || ''), `content-type=${res.headers.get('content-type')}`);
    assertEqual(res.headers.get('cache-control'), 'public, max-age=31536000, immutable', 'Cache-Control');
    assert(res.buffer.length > 0, '应返回图片字节');
  });

  await check('公开资源 JSON 使用相对图标地址', async () => {
    const res = await anon.get(`/api/resources/${published.id}`);
    assertEqual(res.status, 200, `实际 ${res.status}`);
    assertEqual(res.json.resource.iconUrl, published.icon.url, '公开 iconUrl');
    assert(/^\/media\/icons\/[a-f0-9]{32}\.webp$/.test(res.json.resource.iconUrl), 'iconUrl 应为相对路径');
  });

  await check('草稿图标公开 404 而后台预览 200', async () => {
    const staged = await stage(client, pngReplacement, 'image/png');
    assertEqual(staged.status, 201, '草稿图标上传失败');
    const res = await client.post('/api/admin/resources', Object.assign(websitePayload('图标草稿资源'), { iconToken: staged.json.token }));
    assertEqual(res.status, 201, `实际 ${res.status} ${res.text.slice(0, 160)}`);
    draft = res.json.resource;
    const publicRes = await anon.get(draft.icon.url);
    assertEqual(publicRes.status, 404, '草稿图标不应公开');
    const preview = await anon.get(draft.icon.previewUrl);
    assertEqual(preview.status, 401, '未登录不应能访问后台预览');
    const adminPreview = await client.get(draft.icon.previewUrl);
    assertEqual(adminPreview.status, 200, `后台预览实际 ${adminPreview.status}`);
    assert(/^image\/webp/.test(adminPreview.headers.get('content-type') || ''), '预览 content-type');
  });

  await check('发布后图标公开可访问', async () => {
    const res = await client.put(`/api/admin/resources/${draft.id}`, { status: 'published' });
    assertEqual(res.status, 200, `实际 ${res.status} ${res.text.slice(0, 160)}`);
    draft = res.json.resource;
    const publicRes = await anon.get(draft.icon.url);
    assertEqual(publicRes.status, 200, `实际 ${publicRes.status}`);
  });

  await check('回收站资源图标公开 404', async () => {
    const removed = await client.delete(`/api/admin/resources/${draft.id}`);
    assertEqual(removed.status, 200, `实际 ${removed.status}`);
    const publicRes = await anon.get(draft.icon.url);
    assertEqual(publicRes.status, 404, '回收站图标不应公开');
  });

  console.log('\n--- 替换 / 移除 / 恢复 ---');

  await check('替换图标生成新文件与新地址', async () => {
    const staged = await stage(client, pngReplacement, 'image/png');
    assertEqual(staged.status, 201, '替换图标上传失败');
    const before = published.icon;
    const res = await client.put(`/api/admin/resources/${published.id}`, { iconToken: staged.json.token });
    assertEqual(res.status, 200, `实际 ${res.status} ${res.text.slice(0, 160)}`);
    published = res.json.resource;
    assert(published.icon.fileName !== before.fileName, '替换后文件名应变化');
    assert(published.icon.url !== before.url, '替换后 URL 应变化');
    assertEqual(published.icon.source, 'uploaded', 'source');
    const publicRes = await anon.get(published.icon.url);
    assertEqual(publicRes.status, 200, `新地址实际 ${publicRes.status}`);
    const oldRes = await anon.get(before.url);
    assertEqual(oldRes.status, 404, '旧图标地址应失效');
  });

  await check('移除图标后绑定消失且 iconSource 为 none', async () => {
    const oldUrl = published.icon.url;
    const res = await client.put(`/api/admin/resources/${published.id}`, { iconAction: 'remove' });
    assertEqual(res.status, 200, `实际 ${res.status} ${res.text.slice(0, 160)}`);
    published = res.json.resource;
    assertEqual(published.iconSource, 'none', 'iconSource');
    assertEqual(published.icon.hasOriginal, false, 'hasOriginal');
    assert(!published.icon.fileName, '移除后不应再有 fileName');
    assertEqual(published.iconUrl, null, 'iconUrl');
    const publicRes = await anon.get(oldUrl);
    assertEqual(publicRes.status, 404, `原地址实际 ${publicRes.status}`);
  });

  await check('没有原有图标的资源恢复返回 400 NO_ORIGINAL_ICON', async () => {
    const res = await client.put(`/api/admin/resources/${published.id}`, { iconAction: 'restore' });
    assertEqual(res.status, 400, `实际 ${res.status}`);
    assertEqual(errorCode(res), 'NO_ORIGINAL_ICON', '错误码');
    const after = await client.get(`/api/admin/resources/${published.id}`);
    assertEqual(after.json.resource.iconSource, 'none', '失败的恢复不应改变绑定');
  });

  await check('磁盘文件缺失时标记 broken 且公开 404', async () => {
    const staged = await stage(client, png256, 'image/png');
    const res = await client.post('/api/admin/resources', Object.assign(websitePayload('图标文件损坏资源'), { iconToken: staged.json.token }));
    assertEqual(res.status, 201, `实际 ${res.status} ${res.text.slice(0, 160)}`);
    broken = res.json.resource;
    fs.rmSync(iconPath(broken.icon.fileName), { force: true });
    const admin = await client.get(`/api/admin/resources/${broken.id}`);
    assertEqual(admin.status, 200, '后台读取失败');
    const icon = admin.json.resource.icon;
    assertEqual(icon.available, false, 'available');
    assertEqual(icon.url, null, 'url 应为 null');
    assertEqual(admin.json.resource.iconSource, 'broken', 'iconSource');
    const publicRes = await anon.get(broken.icon.url || `/media/icons/${broken.icon.fileName}`);
    assertEqual(publicRes.status, 404, `公开实际 ${publicRes.status}`);
  });

  await check('创建无图标资源返回 iconSource none', async () => {
    const res = await client.post('/api/admin/resources', websitePayload('无图标资源'));
    assertEqual(res.status, 201, `实际 ${res.status} ${res.text.slice(0, 160)}`);
    plain = res.json.resource;
    assertEqual(plain.iconSource, 'none', 'iconSource');
    assertEqual(plain.iconUrl, null, 'iconUrl');
  });

  console.log('\n--- 后台列表筛选 ---');

  await check('非法图标筛选返回 400 且 details.field 为 icon', async () => {
    const res = await client.get('/api/admin/resources?icon=bogus');
    assertEqual(res.status, 400, `实际 ${res.status}`);
    assert(res.json && res.json.error && res.json.error.details, '应带 details');
    assertEqual(res.json.error.details.field, 'icon', 'details.field');
  });

  let allTotal = 0;
  await check('icon=all 返回全部资源且分页字段齐全', async () => {
    const res = await client.get('/api/admin/resources?icon=all&pageSize=50');
    assertEqual(res.status, 200, `实际 ${res.status}`);
    // 后台列表默认隐藏回收站资源（deleted 参数未指定时按 deleted_at IS NULL 过滤）。
    const expected = q.get('SELECT COUNT(*) AS n FROM resources WHERE deleted_at IS NULL').n;
    assertEqual(res.json.total, expected, 'total 应等于资源总数');
    assertEqual(res.json.items.length, expected, 'items 数量');
    assertEqual(res.json.page, 1, 'page');
    assertEqual(res.json.pageSize, 50, 'pageSize');
    assertEqual(res.json.totalPages, Math.max(1, Math.ceil(expected / 50)), 'totalPages');
    allTotal = res.json.total;
  });

  await check('configured 只包含磁盘文件存在的图标', async () => {
    const rows = q.all('SELECT r.name AS name, ri.file_name AS file_name FROM resources r JOIN resource_icons ri ON ri.resource_id = r.id WHERE r.deleted_at IS NULL');
    const expected = new Set(rows.filter((row) => fs.existsSync(iconPath(row.file_name))).map((row) => row.name));
    const res = await client.get('/api/admin/resources?icon=configured&pageSize=50');
    assertEqual(res.status, 200, `实际 ${res.status}`);
    const names = res.json.items.map((item) => item.name).sort();
    assertEqual(names.join('|'), Array.from(expected).sort().join('|'), 'configured 集合');
    assertEqual(res.json.total, expected.size, 'total');
    for (const item of res.json.items) {
      assertEqual(item.icon.available, true, `${item.name} 的 available`);
      assert(item.iconSource !== 'broken', `${item.name} 不应为 broken`);
    }
  });

  await check('missing 包含无图标与文件丢失的资源', async () => {
    const rows = q.all('SELECT r.name AS name, ri.file_name AS file_name FROM resources r LEFT JOIN resource_icons ri ON ri.resource_id = r.id WHERE r.deleted_at IS NULL');
    const expected = new Set(rows.filter((row) => !row.file_name || !fs.existsSync(iconPath(row.file_name))).map((row) => row.name));
    const res = await client.get('/api/admin/resources?icon=missing&pageSize=50');
    assertEqual(res.status, 200, `实际 ${res.status}`);
    const names = new Set(res.json.items.map((item) => item.name));
    assertEqual(Array.from(names).sort().join('|'), Array.from(expected).sort().join('|'), 'missing 集合');
    assertEqual(res.json.total, expected.size, 'total');
    assert(names.has('图标文件损坏资源'), '文件被删的资源应出现在 missing');
    assert(names.has('无图标资源'), '无图标资源应出现在 missing');
    assert(!names.has('图标草稿资源'), '已配置资源不应出现在 missing');
  });

  await check('configured + missing 覆盖全部资源', async () => {
    const configured = await client.get('/api/admin/resources?icon=configured&pageSize=50');
    const missing = await client.get('/api/admin/resources?icon=missing&pageSize=50');
    assertEqual(configured.json.total + missing.json.total, allTotal, '两类之和');
  });

  console.log('\n--- 历史图标迁移 ---');

  const legacyPng = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#22aa66' } }).png().toBuffer();
  fs.writeFileSync(path.join(PRIVATE_ICONS_DIR, 'legacy-one.png'), legacyPng);
  fs.writeFileSync(path.join(PRIVATE_ICONS_DIR, 'legacy-two.png'), legacyPng);
  fs.writeFileSync(path.join(PRIVATE_ICONS_DIR, 'legacy-five.png'), legacyPng);
  fs.writeFileSync(path.join(PRIVATE_ICONS_DIR, 'legacy-four.gif'), staticGif);
  fs.writeFileSync(
    path.join(PRIVATE_ICONS_DIR, 'icons.json'),
    JSON.stringify({
      icons: {
        迁移图标资源甲: 'legacy-one.png',
        重名资源: 'legacy-two.png',
        缺失文件资源: 'missing.png',
        扩展名资源: 'legacy-four.gif',
        无匹配资源名: 'legacy-five.png',
      },
    })
  );

  const legacyCreate = await client.post('/api/admin/resources', websitePayload('迁移图标资源甲', { status: 'published' }));
  assertEqual(legacyCreate.status, 201, `迁移夹具创建失败 ${legacyCreate.text.slice(0, 160)}`);
  legacy = legacyCreate.json.resource;
  for (let i = 0; i < 2; i += 1) {
    const dup = await client.post('/api/admin/resources', websitePayload('重名资源'));
    assertEqual(dup.status, 201, `重名夹具创建失败 ${dup.text.slice(0, 160)}`);
  }
  const extRes = await client.post('/api/admin/resources', websitePayload('扩展名资源'));
  assertEqual(extRes.status, 201, `扩展名夹具创建失败 ${extRes.text.slice(0, 160)}`);

  let firstMigration = null;
  await check('迁移只绑定唯一匹配的真实图标', async () => {
    firstMigration = await migrateLegacyIcons();
    assertEqual(firstMigration.present, true, 'present');
    assertEqual(firstMigration.migrated, 1, `迁移数量（skipped=${JSON.stringify(firstMigration.skipped)}）`);
    const reasons = new Map(firstMigration.skipped.map((item) => [item.name, item.reason]));
    assertEqual(reasons.get('重名资源'), '重名', '重名跳过原因');
    assertEqual(reasons.get('缺失文件资源'), '文件不存在', '缺文件跳过原因');
    assertEqual(reasons.get('扩展名资源'), '不支持的扩展名', '扩展名跳过原因');
    assertEqual(reasons.get('无匹配资源名'), '无匹配资源', '无匹配资源跳过原因');
  });

  await check('第二次迁移幂等且标记为已迁移', async () => {
    const second = await migrateLegacyIcons();
    assertEqual(second.migrated, 0, '重复迁移不应再迁移');
    const hit = second.skipped.find((item) => item.name === '迁移图标资源甲');
    assert(hit, '应记录已跳过的条目');
    assertEqual(hit.reason, '已迁移原有图标', '跳过原因');
  });

  await check('迁移后的图标是原有图标且按 png 公开', async () => {
    const res = await client.get(`/api/admin/resources/${legacy.id}`);
    assertEqual(res.status, 200, `实际 ${res.status}`);
    legacy = res.json.resource;
    assertEqual(legacy.icon.source, 'legacy', 'source');
    assertEqual(legacy.icon.isOriginal, true, 'isOriginal');
    assertEqual(legacy.icon.hasOriginal, true, 'hasOriginal');
    assertEqual(legacy.icon.available, true, 'available');
    assert(/^[a-f0-9]{32}\.png$/.test(legacy.icon.fileName), `fileName=${legacy.icon.fileName}`);
    assert(legacy.icon.originalPreviewUrl, 'originalPreviewUrl 应存在');
    const publicRes = await anon.get(legacy.icon.url);
    assertEqual(publicRes.status, 200, `实际 ${publicRes.status}`);
    assert(/^image\/png/.test(publicRes.headers.get('content-type') || ''), `content-type=${publicRes.headers.get('content-type')}`);
  });

  await check('重命名资源后图标仍保持绑定', async () => {
    const fileName = legacy.icon.fileName;
    const res = await client.put(`/api/admin/resources/${legacy.id}`, { name: '迁移图标资源甲（改名）' });
    assertEqual(res.status, 200, `实际 ${res.status} ${res.text.slice(0, 160)}`);
    legacy = res.json.resource;
    assertEqual(legacy.name, '迁移图标资源甲（改名）', 'name');
    assertEqual(legacy.icon.fileName, fileName, '图标绑定不应随改名丢失');
    assertEqual(legacy.icon.available, true, 'available');
    const publicRes = await anon.get(legacy.icon.url);
    assertEqual(publicRes.status, 200, `公开地址实际 ${publicRes.status}`);
  });

  await check('替换原有图标后可恢复原有图标', async () => {
    const originalFile = legacy.icon.fileName;
    const staged = await stage(client, pngReplacement, 'image/png');
    const replaced = await client.put(`/api/admin/resources/${legacy.id}`, { iconToken: staged.json.token });
    assertEqual(replaced.status, 200, `实际 ${replaced.status} ${replaced.text.slice(0, 160)}`);
    legacy = replaced.json.resource;
    assert(legacy.icon.fileName !== originalFile, '替换后文件名应变化');
    assertEqual(legacy.icon.isOriginal, false, '替换后 isOriginal');
    assertEqual(legacy.icon.hasOriginal, true, '替换后仍应保留原有图标');
    const restored = await client.put(`/api/admin/resources/${legacy.id}`, { iconAction: 'restore' });
    assertEqual(restored.status, 200, `实际 ${restored.status} ${restored.text.slice(0, 160)}`);
    legacy = restored.json.resource;
    assertEqual(legacy.icon.fileName, originalFile, '应恢复原有文件');
    assertEqual(legacy.icon.isOriginal, true, '恢复后 isOriginal');
    assertEqual(legacy.icon.source, 'legacy', '恢复后 source');
  });

  await check('移除后仍可恢复原有图标', async () => {
    const originalFile = legacy.icon.fileName;
    const removed = await client.put(`/api/admin/resources/${legacy.id}`, { iconAction: 'remove' });
    assertEqual(removed.status, 200, `实际 ${removed.status}`);
    assertEqual(removed.json.resource.iconSource, 'none', '移除后 iconSource');
    assertEqual(removed.json.resource.icon.hasOriginal, true, '移除后仍应保留原有图标');
    const restored = await client.put(`/api/admin/resources/${legacy.id}`, { iconAction: 'restore' });
    assertEqual(restored.status, 200, `实际 ${restored.status} ${restored.text.slice(0, 160)}`);
    legacy = restored.json.resource;
    assertEqual(legacy.iconSource, 'legacy', 'iconSource');
    assertEqual(legacy.icon.fileName, originalFile, '应恢复原有文件');
    assertEqual(legacy.icon.available, true, 'available');
  });

  console.log('\n--- 权限、预览与路径安全 ---');

  await check('无会话的图标管理写操作与筛选返回 401', async () => {
    const removeRes = await anon.put(`/api/admin/resources/${legacy.id}`, { iconAction: 'remove' });
    assertEqual(removeRes.status, 401, `PUT 实际 ${removeRes.status}`);
    const listRes = await anon.get('/api/admin/resources?icon=configured');
    assertEqual(listRes.status, 401, `GET 实际 ${listRes.status}`);
    const stageRes = await stage(anon, png256, 'image/png');
    assertEqual(stageRes.status, 401, `POST stage 实际 ${stageRes.status}`);
  });

  await check('缺失或非法文件名的后台预览返回 404', async () => {
    const missing = await client.get(`/api/admin/icons/${'a'.repeat(32)}.webp/preview`);
    assertEqual(missing.status, 404, `缺失文件实际 ${missing.status}`);
    const unsafe = await client.get('/api/admin/icons/not-a-file/preview');
    assertEqual(unsafe.status, 404, `非法文件名实际 ${unsafe.status}`);
  });

  await check('公开路径穿越与未知文件均返回 404', async () => {
    const traversal = await anon.get('/media/icons/%2e%2e%2f%2e%2e%2fshiyong.db');
    assertEqual(traversal.status, 404, `穿越实际 ${traversal.status}`);
    const nested = await anon.get('/media/icons/..%2ficons.json');
    assertEqual(nested.status, 404, `嵌套实际 ${nested.status}`);
    const unknown = await anon.get(`/media/icons/${'0'.repeat(32)}.webp`);
    assertEqual(unknown.status, 404, `未知文件实际 ${unknown.status}`);
  });

  console.log('\n--- 事务与回滚 ---');

  await check('非法 iconToken 格式返回 400 且绑定不变', async () => {
    const before = legacy.icon.fileName;
    const res = await client.put(`/api/admin/resources/${legacy.id}`, { iconToken: 'not-a-token' });
    assertEqual(res.status, 400, `实际 ${res.status}`);
    assertEqual(errorCode(res), 'INVALID_ICON_TOKEN', '错误码');
    assertEqual(res.json.error.details.field, 'iconToken', 'details.field');
    const after = await client.get(`/api/admin/resources/${legacy.id}`);
    assertEqual(after.json.resource.icon.fileName, before, '绑定不应改变');
  });

  await check('未登记的 iconToken 在事务内失败并回滚名称与绑定', async () => {
    const before = await client.get(`/api/admin/resources/${legacy.id}`);
    const beforeName = before.json.resource.name;
    const beforeFile = before.json.resource.icon.fileName;
    const res = await client.put(`/api/admin/resources/${legacy.id}`, {
      name: '事务回滚不应生效的名称',
      iconToken: 'b'.repeat(32),
    });
    assertEqual(res.status, 400, `实际 ${res.status} ${res.text.slice(0, 160)}`);
    assertEqual(errorCode(res), 'ICON_TOKEN_EXPIRED', '错误码');
    const after = await client.get(`/api/admin/resources/${legacy.id}`);
    assertEqual(after.json.resource.name, beforeName, '名称应被回滚');
    assertEqual(after.json.resource.icon.fileName, beforeFile, '图标绑定应被回滚');
    assert(fs.existsSync(iconPath(beforeFile)), '原图标文件应仍在磁盘上');
  });

  await check('非法 iconAction 返回 400 且 details.field 为 iconAction', async () => {
    const res = await client.put(`/api/admin/resources/${legacy.id}`, { iconAction: 'boom' });
    assertEqual(res.status, 400, `实际 ${res.status}`);
    assertEqual(res.json.error.details.field, 'iconAction', 'details.field');
  });

  await check('后台与公开 JSON 不泄露私有绝对路径', async () => {
    const bodies = [];
    const list = await client.get('/api/admin/resources?icon=all&pageSize=50');
    bodies.push(list.text);
    const detail = await client.get(`/api/admin/resources/${legacy.id}`);
    bodies.push(detail.text);
    const publicDetail = await anon.get(`/api/resources/${legacy.id}`);
    bodies.push(publicDetail.text);
    for (const text of bodies) {
      assert(!text.includes('resource-icons'), '响应含私有目录名 resource-icons');
      assert(!text.includes('private-icons'), '响应含私有目录名 private-icons');
      assert(!text.includes(DATA_DIR), '响应含 DATA_DIR 绝对路径');
      assert(!/[A-Za-z]:\\\\/.test(text), '响应含 Windows 绝对路径');
    }
    assert(list.text.includes('/media/icons/'), '后台列表应使用 /media/icons/ 地址');
  });

  console.log('\n--- 旧私有图标公开过滤 ---');

  const realIcon = (file) => anon.get(`/assets/icons/real/${file}`);
  const iconManifest = async () => {
    const res = await anon.get('/assets/icons/manifest.json');
    assertEqual(res.status, 200, `manifest 状态 ${res.status}`);
    return res.json;
  };
  const setStatus = async (id, status) => {
    const res = await client.put(`/api/admin/resources/${id}`, { status });
    assertEqual(res.status, 200, `切换状态失败 ${res.status} ${res.text.slice(0, 160)}`);
    return res.json.resource;
  };

  await check('已发布资源绑定的旧图标仍然公开（品牌保留）', async () => {
    const real = await realIcon('legacy-one.png');
    assertEqual(real.status, 200, `实际 ${real.status}`);
    assert(/^image\/png/.test(real.headers.get('content-type') || ''), `content-type=${real.headers.get('content-type')}`);
    const manifest = await iconManifest();
    assert(manifest.icons['迁移图标资源甲'], '清单应保留该名称');
  });

  await check('草稿资源的旧图标不再公开', async () => {
    await setStatus(legacy.id, 'draft');
    const real = await realIcon('legacy-one.png');
    assertEqual(real.status, 404, `草稿 real 实际 ${real.status}`);
    const manifest = await iconManifest();
    assert(!manifest.icons['迁移图标资源甲'], '草稿不应出现在清单');
    await setStatus(legacy.id, 'published');
  });

  await check('移除图标后旧图不再公开，公开 JSON 也不回退到 legacy', async () => {
    const removed = await client.put(`/api/admin/resources/${legacy.id}`, { iconAction: 'remove' });
    assertEqual(removed.status, 200, `实际 ${removed.status}`);
    legacy = removed.json.resource;
    assertEqual(legacy.iconSource, 'none', 'iconSource');
    const real = await realIcon('legacy-one.png');
    assertEqual(real.status, 404, `移除后 real 实际 ${real.status}`);
    const manifest = await iconManifest();
    assert(!manifest.icons['迁移图标资源甲'], '移除后不应出现在清单');
    const pub = await anon.get(`/api/resources/${legacy.id}`);
    assertEqual(pub.status, 200, `公开详情实际 ${pub.status}`);
    const body = pub.json.resource || pub.json;
    assert(!body.iconUrl, `移除后公开 JSON 不应有 iconUrl：${JSON.stringify(body.iconUrl)}`);
    // 恢复原有，后续用例继续使用
    const back = await client.put(`/api/admin/resources/${legacy.id}`, { iconAction: 'restore' });
    assertEqual(back.status, 200, `恢复失败 ${back.status}`);
    legacy = back.json.resource;
    assertEqual((await realIcon('legacy-one.png')).status, 200, '恢复后应重新公开');
  });

  await check('回收站资源的旧图标不再公开', async () => {
    const removed = await client.delete(`/api/admin/resources/${legacy.id}`);
    assertEqual(removed.status, 200, `实际 ${removed.status}`);
    const real = await realIcon('legacy-one.png');
    assertEqual(real.status, 404, `回收站 real 实际 ${real.status}`);
    const manifest = await iconManifest();
    assert(!manifest.icons['迁移图标资源甲'], '回收站不应出现在清单');
  });

  console.log('\n--- 审计失败与临时区治理 ---');

  const webpFiles = () => new Set(fs.readdirSync(ICON_ROOT).filter((name) => name.endsWith('.webp')));
  const FAIL_TRIGGER = "CREATE TRIGGER t_fail_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'injected audit failure'); END";

  await check('审计写入失败时创建带图标资源整体回滚并回收文件', async () => {
    const before = webpFiles();
    const staged = await stage(client, pngReplacement, 'image/png');
    assertEqual(staged.status, 201, `上传失败 ${staged.status}`);
    q.run(FAIL_TRIGGER);
    let res;
    try {
      res = await client.post('/api/admin/resources', Object.assign(websitePayload('审计失败资源'), { iconToken: staged.json.token }));
    } finally {
      q.run('DROP TRIGGER t_fail_audit');
    }
    assert(res.status >= 500, `预期 5xx，实际 ${res.status}`);
    assert(!q.get('SELECT id FROM resources WHERE name = ?', '审计失败资源'), '资源不应被创建');
    const added = Array.from(webpFiles()).filter((name) => !before.has(name));
    assertEqual(added.length, 0, `回滚后仍留下文件 ${added.join(',')}`);
    assert(!stagingFiles().some((name) => name.startsWith(staged.json.token)), '临时文件未清理');
  });

  await check('审计写入失败时更新图标整体回滚并保留旧图', async () => {
    // 用独立资源做基准，避免被前面的“移除/恢复”用例改变状态。
    const firstStage = await stage(client, pngReplacement, 'image/png');
    assertEqual(firstStage.status, 201, `基准图标上传失败 ${firstStage.status}`);
    const created = await client.post(
      '/api/admin/resources',
      Object.assign(websitePayload('审计回滚基准资源'), { iconToken: firstStage.json.token })
    );
    assertEqual(created.status, 201, `基准资源创建失败 ${created.status} ${created.text.slice(0, 160)}`);
    const targetId = created.json.resource.id;
    const before = await client.get(`/api/admin/resources/${targetId}`);
    const beforeName = before.json.resource.name;
    const beforeFile = before.json.resource.icon.fileName;
    assert(/^[a-f0-9]{32}\./.test(beforeFile || ''), `基准图标文件名异常 ${beforeFile}`);
    const staged = await stage(client, jpeg256, 'image/jpeg');
    assertEqual(staged.status, 201, `上传失败 ${staged.status}`);
    q.run(FAIL_TRIGGER);
    let res;
    try {
      res = await client.put(`/api/admin/resources/${targetId}`, { name: '审计失败应回滚的名称', iconToken: staged.json.token });
    } finally {
      q.run('DROP TRIGGER t_fail_audit');
    }
    assert(res.status >= 500, `预期 5xx，实际 ${res.status}`);
    const after = await client.get(`/api/admin/resources/${targetId}`);
    assertEqual(after.json.resource.name, beforeName, '名称应回滚');
    assertEqual(after.json.resource.icon.fileName, beforeFile, '绑定应回滚');
    assert(fs.existsSync(iconPath(beforeFile)), '旧图文件应仍在');
    assert(!fs.existsSync(iconPath(`${staged.json.token}.webp`)), '新文件应被回收');
    assert(!stagingFiles().some((name) => name.startsWith(staged.json.token)), '临时文件未清理');
  });

  /** 用独立子进程跑 icons 模块，才能为配额/清理类环境变量取到互不干扰的初值。 */
  function runIconsScript(source, env) {
    const file = path.join(TMP, `probe-${crypto.randomBytes(4).toString('hex')}.js`);
    fs.writeFileSync(file, source);
    const result = cp.spawnSync(process.execPath, [file], {
      cwd: ROOT,
      env: Object.assign({}, process.env, {
        ICONS_MODULE: path.join(ROOT, 'server/icons'),
        DB_MODULE: path.join(ROOT, 'server/db'),
        SHARP_MODULE: require.resolve('sharp'),
      }, env || {}),
      encoding: 'utf8',
    });
    fs.rmSync(file, { force: true });
    return result;
  }
  function readProbe(result) {
    assertEqual(result.status, 0, `子进程退出 ${result.status}：${result.stderr}`);
    const lines = String(result.stdout || '').trim().split('\n').filter(Boolean);
    return JSON.parse(lines[lines.length - 1]);
  }

  await check('临时区条数配额在编码前同步预留（并发立即拒绝）', () => {
    const dir = path.join(TMP, 'probe-quota');
    fs.rmSync(dir, { recursive: true, force: true });
    const result = runIconsScript(`
      const icons = require(process.env.ICONS_MODULE);
      const sharp = require(process.env.SHARP_MODULE);
      (async () => {
        const buf = await sharp({ create: { width: 32, height: 32, channels: 4, background: '#123456' } }).png().toBuffer();
        const out = {};
        out.first = Boolean((await icons.stageUpload(buf)).token);
        try { await icons.stageUpload(buf); out.second = 'accepted'; } catch (e) { out.second = e.code; }
        const parallel = await Promise.allSettled([icons.stageUpload(buf), icons.stageUpload(buf)]);
        out.parallel = parallel.map((item) => (item.status === 'fulfilled' ? 'ok' : item.reason && item.reason.code));
        out.groups = icons.stagedGroups().length;
        console.log(JSON.stringify(out));
      })().catch((error) => { console.error(error); process.exit(1); });
    `, { DATA_DIR: dir, UPLOADS_DIR: path.join(dir, 'uploads'), PRIVATE_ICONS_DIR: path.join(dir, 'private'), SHIYONG_ICON_MAX_STAGED: '1' });
    const out = readProbe(result);
    assertEqual(out.first, true, '第一次上传应成功');
    assertEqual(out.second, 'ICON_QUOTA', `配额满应拒绝，实际 ${out.second}`);
    assertEqual(JSON.stringify(out.parallel), JSON.stringify(['ICON_QUOTA', 'ICON_QUOTA']), `并发结果 ${JSON.stringify(out.parallel)}`);
    assertEqual(out.groups, 1, `临时组数 ${out.groups}`);
  });

  await check('临时区字节配额在编码前同步预留', () => {
    const dir = path.join(TMP, 'probe-bytes');
    fs.rmSync(dir, { recursive: true, force: true });
    const result = runIconsScript(`
      const icons = require(process.env.ICONS_MODULE);
      const sharp = require(process.env.SHARP_MODULE);
      const crypto = require('node:crypto');
      (async () => {
        const raw = crypto.randomBytes(256 * 256 * 3);
        const buf = await sharp(raw, { raw: { width: 256, height: 256, channels: 3 } }).png().toBuffer();
        try { await icons.stageUpload(buf); console.log(JSON.stringify({ result: 'accepted' })); }
        catch (e) { console.log(JSON.stringify({ result: e.code })); }
      })().catch((error) => { console.error(error); process.exit(1); });
    `, { DATA_DIR: dir, UPLOADS_DIR: path.join(dir, 'uploads'), PRIVATE_ICONS_DIR: path.join(dir, 'private'), SHIYONG_ICON_MAX_STAGED_BYTES: '1024' });
    const out = readProbe(result);
    assertEqual(out.result, 'ICON_QUOTA', `字节配额应拒绝，实际 ${out.result}`);
  });

  await check('过期与残缺的临时文件会被清理（含 .json/.part）', () => {
    const dir = path.join(TMP, 'probe-sweep');
    fs.rmSync(dir, { recursive: true, force: true });
    const result = runIconsScript(`
      const fs = require('node:fs');
      const path = require('node:path');
      const icons = require(process.env.ICONS_MODULE);
      icons.ensureIconDirs();
      const staging = icons.stagingDir;
      const old = new Date(Date.now() - 60 * 60 * 1000);
      const write = (name, body, mtime) => {
        const file = path.join(staging, name);
        fs.writeFileSync(file, body);
        if (mtime) fs.utimesSync(file, mtime, mtime);
      };
      const token = (ch) => ch.repeat(32);
      write(\`\${token('a')}.webp\`, 'x', old);
      write(\`\${token('a')}.json\`, '{}', old);
      write(\`\${token('b')}.part\`, 'x', old);
      write(\`\${token('c')}.json\`, '{}');
      write(\`\${token('d')}.webp\`, 'x');
      write(\`\${token('d')}.json\`, '{}');
      const swept = icons.sweepStaging();
      const left = fs.readdirSync(staging).sort();
      console.log(JSON.stringify({ swept, left, keep: [\`\${token('d')}.json\`, \`\${token('d')}.webp\`].sort() }));
    `, { DATA_DIR: dir, UPLOADS_DIR: path.join(dir, 'uploads'), PRIVATE_ICONS_DIR: path.join(dir, 'private'), SHIYONG_ICON_STAGE_TTL_MS: '1000' });
    const out = readProbe(result);
    assertEqual(JSON.stringify(out.left), JSON.stringify(out.keep), `剩余文件 ${JSON.stringify(out.left)}`);
    assertEqual(out.swept.tokens, 1, `清理后剩余组数 ${out.swept.tokens}`);
  });

  await check('正式目录累计配额超限时拒绝绑定且不落文件', () => {
    const dir = path.join(TMP, 'probe-store');
    fs.rmSync(dir, { recursive: true, force: true });
    const result = runIconsScript(`
      const fs = require('node:fs');
      const db = require(process.env.DB_MODULE);
      db.initDb();
      const icons = require(process.env.ICONS_MODULE);
      icons.ensureIconDirs();
      const sharp = require(process.env.SHARP_MODULE);
      const mkRes = (name) => {
        const now = new Date().toISOString();
        db.q.run('INSERT INTO resources (name, type, url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
          name, 'website', 'https://' + name + '.test', 'published', now, now);
        return db.q.get('SELECT last_insert_rowid() AS id').id;
      };
      (async () => {
        const shot = (color) => sharp({ create: { width: 32, height: 32, channels: 4, background: color } }).png().toBuffer();
        const out = {};
        const id1 = mkRes('quota-one');
        const first = await icons.stageUpload(await shot('#111111'));
        db.transaction(() => icons.bindStagedIcon(id1, first.token, 'uploaded'));
        out.first = 'ok';
        const id2 = mkRes('quota-two');
        const second = await icons.stageUpload(await shot('#222222'));
        try { db.transaction(() => icons.bindStagedIcon(id2, second.token, 'uploaded')); out.second = 'ok'; }
        catch (e) { out.second = e.code; }
        out.files = fs.readdirSync(icons.rootDir).filter((name) => name.endsWith('.webp')).length;
        db.closeDb();
        console.log(JSON.stringify(out));
      })().catch((error) => { console.error(error); process.exit(1); });
    `, { DATA_DIR: dir, UPLOADS_DIR: path.join(dir, 'uploads'), PRIVATE_ICONS_DIR: path.join(dir, 'private'), SHIYONG_ICON_MAX_FILES: '1' });
    const out = readProbe(result);
    assertEqual(out.first, 'ok', '首个绑定应成功');
    assertEqual(out.second, 'ICON_STORAGE_FULL', `超限应拒绝，实际 ${out.second}`);
    assertEqual(out.files, 1, `正式目录文件数 ${out.files}`);
  });

  await check('65 条以上资源下图标三态筛选的服务端分页与总数准确', async () => {
    const readTotals = async () => {
      const [all, configured, missing] = await Promise.all([
        client.get('/api/admin/resources?pageSize=1'),
        client.get('/api/admin/resources?pageSize=1&icon=configured'),
        client.get('/api/admin/resources?pageSize=1&icon=missing'),
      ]);
      assertEqual(all.status, 200, '全部列表应可用');
      return { all: all.json.total, configured: configured.json.total, missing: missing.json.total };
    };
    const before = await readTotals();
    assertEqual(before.configured + before.missing, before.all, '筛选合计应等于总数');

    const total = 65;
    const withIcon = 22;
    for (let index = 0; index < total; index += 1) {
      const name = `批量图标资源-${String(index + 1).padStart(2, '0')}`;
      const created = await client.post('/api/admin/resources', websitePayload(name));
      assertEqual(created.status, 201, `批量创建第 ${index + 1} 条失败 ${created.text.slice(0, 140)}`);
      if (index % 3 === 0 && index / 3 < withIcon) {
        const staged = await stage(client, png256, 'image/png');
        assertEqual(staged.status, 201, `批量第 ${index + 1} 条上传图标失败`);
        const updated = await client.put(`/api/admin/resources/${created.json.resource.id}`, websitePayload(name, { iconToken: staged.json.token }));
        assertEqual(updated.status, 200, `批量第 ${index + 1} 条绑定图标失败 ${updated.text.slice(0, 140)}`);
      }
    }

    const after = await readTotals();
    assertEqual(after.all, before.all + total, '全部总数应增加 65');
    assertEqual(after.configured, before.configured + withIcon, '已配置总数应增加 22');
    assertEqual(after.missing, before.missing + (total - withIcon), '待补总数应增加 43');
    assertEqual(after.configured + after.missing, after.all, '筛选合计仍应等于总数');

    // 服务端分页：按每页 20 取最后一页，条数应等于剩余数量，且 total 不受分页影响
    const lastPage = Math.max(1, Math.ceil(after.all / 20));
    const allPage = await client.get(`/api/admin/resources?pageSize=20&page=${lastPage}`);
    assertEqual(allPage.status, 200, '全部最后一页应可用');
    assertEqual(allPage.json.items.length, after.all - (lastPage - 1) * 20, '全部最后一页条数');
    assertEqual(allPage.json.total, after.all, '最后一页 total 应等于总数');

    // 已配置：每页 10 的第 3 页，条数按剩余数量计算
    const confPage3 = await client.get('/api/admin/resources?pageSize=10&page=3&icon=configured');
    const confExpected = Math.max(0, Math.min(10, after.configured - 20));
    assertEqual(confPage3.json.items.length, confExpected, '已配置第 3 页条数');
    assertEqual(confPage3.json.total, after.configured, '已配置 total');
    assert(confPage3.json.items.every((item) => item.icon && item.icon.previewUrl), '已配置页每行都应带图标');

    // 待补：每页 20 的第 2 页与最后一页条数、total 一致
    const missingPage2 = await client.get('/api/admin/resources?pageSize=20&page=2&icon=missing');
    const missingExpected = Math.max(0, Math.min(20, after.missing - 20));
    assertEqual(missingPage2.json.items.length, missingExpected, '待补第 2 页条数');
    assertEqual(missingPage2.json.total, after.missing, '待补 total');
    assert(missingPage2.json.items.every((item) => !item.icon || !item.icon.previewUrl), '待补页每行都不应带图标');

    // 超出末页返回空数组但仍给总数，前端不会误判
    const overflow = await client.get(`/api/admin/resources?pageSize=20&page=${Math.ceil(after.missing / 20) + 2}&icon=missing`);
    assertEqual(overflow.status, 200, '超出末页仍应 200');
    assertEqual(overflow.json.items.length, 0, '超出末页应为空');
    assertEqual(overflow.json.total, after.missing, '超出末页 total 仍应准确');
  });

  // 主动断开 keep-alive 连接，避免 server.close 等不到回调。
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 3000);
    if (typeof timer.unref === 'function') timer.unref();
    server.close(() => { clearTimeout(timer); resolve(); });
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });
  closeDb();

  await check('清理隔离临时目录', async () => {
    fs.rmSync(TMP, { recursive: true, force: true });
    assert(!fs.existsSync(TMP), '临时目录应被删除');
  });

  console.log(`\n== 结果：${checks - failures}/${checks} 通过，${failures} 失败 ==`);
  process.exitCode = failures === 0 ? 0 : 1;
})().catch((error) => {
  console.error(error);
  try { server.close(); } catch { /* ignore */ }
  try { closeDb(); } catch { /* ignore */ }
  process.exitCode = 1;
});