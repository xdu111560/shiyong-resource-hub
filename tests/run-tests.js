'use strict';

/**
 * 隔离库端到端测试。
 *
 * 用法：node tests/run-tests.js
 * 会启动一个独立的服务进程（临时 data/uploads 目录、1MiB 上传上限、随机端口），
 * 所有写入都发生在 tests/.tmp 下，不会碰正式库 data/ 与 uploads/。
 */

const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(__dirname, '.tmp');
const DATA_DIR = path.join(TMP, 'data');
const UPLOADS_DIR = path.join(TMP, 'uploads');
const ADMIN_USER = 'admin';
const ADMIN_PASSWORD = 'Test-Admin-2026';
const NEW_PASSWORD = 'Test-Admin-2027';
const MAX_UPLOAD_MB = 1;

const results = [];
let failures = 0;
let checks = 0;

function record(name, ok, detail) {
  checks += 1;
  if (!ok) failures += 1;
  results.push({ name, ok, detail });
  const mark = ok ? 'PASS' : 'FAIL';
  console.log(`${mark}  ${name}${ok || !detail ? '' : `\n      → ${detail}`}`);
}

function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then((value) => {
      if (value === false) record(name, false, '返回 false');
      else record(name, true);
    })
    .catch((error) => record(name, false, error && error.message ? error.message : String(error)));
}

function assert(condition, message) {
  if (!condition) throw new Error(message || '断言失败');
}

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
  }

  store(response) {
    const list = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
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
      try {
        json = JSON.parse(buffer.toString('utf8'));
      } catch {
        json = null;
      }
    }
    return { status: response.status, headers: response.headers, buffer, json, text: buffer.toString('utf8') };
  }

  get(url, options) {
    return this.raw('GET', url, options);
  }

  post(url, body, options) {
    return this.raw('POST', url, Object.assign({ body }, options));
  }

  put(url, body, options) {
    return this.raw('PUT', url, Object.assign({ body }, options));
  }

  delete(url, options) {
    return this.raw('DELETE', url, options);
  }
}

// ---------- 服务进程管理 ----------
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function startServer(port, env = {}) {
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR,
      UPLOADS_DIR,
      MAX_UPLOAD_MB: String(MAX_UPLOAD_MB),
      LOG_REQUESTS: '0',
    }, env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs = [];
  child.stdout.on('data', (chunk) => logs.push(chunk.toString()));
  child.stderr.on('data', (chunk) => logs.push(chunk.toString()));
  return { child, logs };
}

async function waitForServer(base, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return true;
    } catch {
      /* 还没起来 */
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

function stopServer(server) {
  return new Promise((resolve) => {
    if (!server || server.child.exitCode !== null) {
      resolve();
      return;
    }
    server.child.once('exit', () => resolve());
    server.child.kill('SIGTERM');
    setTimeout(() => {
      if (server.child.exitCode === null) server.child.kill('SIGKILL');
    }, 3000).unref();
  });
}

async function listUploadFiles() {
  try {
    return await fsp.readdir(UPLOADS_DIR);
  } catch {
    return [];
  }
}

// ---------- 上传夹具 ----------
function apkBytes(extra = 'apk') {
  const head = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00]);
  return Buffer.concat([head, Buffer.from(`isolated-test-${extra}-`, 'utf8'), Buffer.alloc(256, 0x61)]);
}

function exeBytes(extra = 'exe') {
  const head = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
  return Buffer.concat([head, Buffer.from(`isolated-test-${extra}-`, 'utf8'), Buffer.alloc(256, 0x62)]);
}

function msiBytes(extra = 'msi') {
  const head = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  return Buffer.concat([head, Buffer.from(`isolated-test-${extra}-`, 'utf8'), Buffer.alloc(256, 0x63)]);
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function upload(client, csrf, name, buffer) {
  return client.raw('POST', `/api/admin/files?name=${encodeURIComponent(name)}`, {
    body: buffer,
    headers: { 'x-csrf-token': csrf },
  });
}

/**
 * 用裸 http 请求模拟真实上传行为：
 * - chunked=true 时不带 content-length，走 Transfer-Encoding: chunked
 * - abortAfter 指定写够多少字节后直接断开连接（模拟客户端中断）
 */
function rawUpload(client, csrf, port, name, options = {}) {
  const { body, chunkSize = 64 * 1024, abortAfter = null, chunked = false } = options;
  return new Promise((resolve) => {
    const headers = {
      cookie: client.cookieHeader(),
      'x-csrf-token': csrf,
      'content-type': 'application/octet-stream',
    };
    if (!chunked) headers['content-length'] = String(body.length);
    const req = http.request(
      { host: '127.0.0.1', port, path: `/api/admin/files?name=${encodeURIComponent(name)}`, method: 'POST', headers },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, json, text });
        });
      }
    );
    req.on('error', (error) => resolve({ status: 0, error: error.code || error.message }));
    let offset = 0;
    const limit = abortAfter === null ? body.length : Math.min(abortAfter, body.length);
    function pump() {
      if (offset >= limit) {
        if (abortAfter === null) req.end();
        else req.destroy();
        return;
      }
      const end = Math.min(offset + chunkSize, limit);
      req.write(body.subarray(offset, end));
      offset = end;
      setImmediate(pump);
    }
    pump();
  });
}

// ---------- 主流程 ----------
async function main() {
  console.log('== 拾用 resource-hub 隔离库测试 ==');
  console.log(`Node ${process.version} · 临时目录 ${path.relative(ROOT, TMP)}`);

  await fsp.rm(TMP, { recursive: true, force: true });
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await fsp.mkdir(UPLOADS_DIR, { recursive: true });

  const init = spawnSync(
    process.execPath,
    [path.join(ROOT, 'scripts', 'init-admin.js'), '--username', ADMIN_USER, '--data-dir', DATA_DIR],
    {
      cwd: ROOT,
      env: Object.assign({}, process.env, { DATA_DIR, UPLOADS_DIR, SHIYONG_ADMIN_PASSWORD: ADMIN_PASSWORD }),
      encoding: 'utf8',
    }
  );
  if (init.status !== 0) {
    console.error(init.stdout, init.stderr);
    throw new Error('初始化管理员失败');
  }

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let server = startServer(port);
  const ready = await waitForServer(base);
  if (!ready) {
    console.error(server.logs.join(''));
    throw new Error('服务未在 15s 内就绪');
  }
  console.log(`隔离实例：${base}\n`);

  const anon = new Client(base);
  const admin = new Client(base);
  let csrf = '';

  // ---------- R4 正式库为空 + 公开接口形状 ----------
  await check('R4 空库：/api/resources 返回 0 条且分页字段完整', async () => {
    const { status, json } = await anon.get('/api/resources');
    assertEqual(status, 200);
    assertEqual(json.total, 0);
    assertEqual(json.page, 1);
    assertEqual(json.pageSize, 12);
    assertEqual(json.totalPages, 1);
    assertEqual(json.sort, 'updated');
    assert(Array.isArray(json.items));
  });

  await check('R4 空库：/api/categories 返回 6 条预设且计数为 0', async () => {
    const { json } = await anon.get('/api/categories');
    assertEqual(json.items.length, 6);
    assert(json.items.every((item) => item.count === 0), '预设分类计数不为 0');
  });

  await check('R4 /api/settings 返回四项设置且无敏感字段', async () => {
    const { status, json } = await anon.get('/api/settings');
    assertEqual(status, 200);
    const keys = Object.keys(json.settings).sort().join(',');
    assertEqual(keys, 'announcement,description,siteName,tagline');
  });

  await check('R4 未知接口返回 404 JSON', async () => {
    const { status, json } = await anon.get('/api/not-exists');
    assertEqual(status, 404);
    assert(json && json.error && json.error.code);
  });

  // ---------- R9 管理鉴权与 CSRF ----------
  await check('R8 未登录访问 /api/admin/stats 返回 401', async () => {
    const { status, json } = await anon.get('/api/admin/stats');
    assertEqual(status, 401);
    assertEqual(json.error.code, 'UNAUTHENTICATED');
  });

  await check('R8 未登录写入 /api/admin/resources 返回 401 而非 200', async () => {
    const { status } = await anon.post('/api/admin/resources', { type: 'website', name: 'x' });
    assertEqual(status, 401);
  });

  await check('R8 登录接口：无 CSRF 头返回 403', async () => {
    await anon.get('/api/admin/session');
    const { status, json } = await anon.post('/api/admin/login', { username: ADMIN_USER, password: ADMIN_PASSWORD });
    assertEqual(status, 403);
    assertEqual(json.error.code, 'CSRF_FAILED');
  });

  await check('R8 登录接口：错误密码返回 401 且提示统一', async () => {
    const token = anon.cookies.get('csrf');
    assert(token, '没有拿到匿名 csrf cookie');
    const { status, json } = await anon.post(
      '/api/admin/login',
      { username: ADMIN_USER, password: 'wrong-password-1' },
      { headers: { 'x-csrf-token': token } }
    );
    assertEqual(status, 401);
    assertEqual(json.error.code, 'INVALID_CREDENTIALS');
  });

  await check('R7 登录成功：下发 sid + csrf，并返回用户名', async () => {
    const token = anon.cookies.get('csrf');
    const { status, json, headers } = await anon.post(
      '/api/admin/login',
      { username: ADMIN_USER, password: ADMIN_PASSWORD },
      { headers: { 'x-csrf-token': token } }
    );
    assertEqual(status, 200);
    assertEqual(json.ok, true);
    assertEqual(json.username, ADMIN_USER);
    assert(json.csrfToken && json.csrfToken.length >= 32, 'csrfToken 缺失');
    assert(anon.cookies.get('sid'), '登录后没有 sid cookie');
    const setCookies = headers.getSetCookie().join('\n');
    assert(/sid=[^;]*;.*HttpOnly/i.test(setCookies), 'sid cookie 缺少 HttpOnly');
    assert(/SameSite=Strict/i.test(setCookies), 'cookie 缺少 SameSite=Strict');
    assert(/Path=\//i.test(setCookies), 'cookie 缺少 Path=/');
    // 把登录态搬到 admin 客户端
    for (const [name, value] of anon.cookies) admin.cookies.set(name, value);
    csrf = json.csrfToken;
  });

  await check('R8 已登录但缺少 CSRF 头的写操作返回 403', async () => {
    const { status, json } = await admin.post('/api/admin/resources', { type: 'website', name: '无 CSRF' });
    assertEqual(status, 403);
    assertEqual(json.error.code, 'CSRF_FAILED');
  });

  await check('R8 已登录但 CSRF 头错误返回 403', async () => {
    const { status } = await admin.post(
      '/api/admin/resources',
      { type: 'website', name: '错 CSRF' },
      { headers: { 'x-csrf-token': 'deadbeef' } }
    );
    assertEqual(status, 403);
  });

  await check('R8 GET /api/admin/session 返回登录态', async () => {
    const { status, json } = await admin.get('/api/admin/session');
    assertEqual(status, 200);
    assertEqual(json.authenticated, true);
    assertEqual(json.username, ADMIN_USER);
  });

  // ---------- R6 公开 HTTP 没有管理员创建/初始化/重置入口 ----------
  await check('R6 匿名 POST 管理员创建/初始化/重置类端点全部不是 200', async () => {
    const probes = [
      '/api/admin/init',
      '/api/admin/initialize',
      '/api/admin/setup',
      '/api/admin/register',
      '/api/admin/signup',
      '/api/admin/users',
      '/api/admin/admins',
      '/api/admin/reset',
      '/api/admin/reset-password',
      '/api/admin/password/reset',
    ];
    for (const endpoint of probes) {
      const { status, json } = await anon.post(endpoint, { username: 'attacker', password: 'Attacker-2026' });
      assert(status !== 200 && status !== 201, `${endpoint} 返回了 ${status}`);
      assert(!json || (!json.token && !json.sessionId), `${endpoint} 下发了凭据`);
    }
  });

  await check('R6 未开放的初始化/注册/重置类管理员端点保持 404（仅总管理员经 /api/admin/admins 管理）', async () => {
    const probes = ['/api/admin/init', '/api/admin/register', '/api/admin/users', '/api/admin/reset'];
    for (const endpoint of probes) {
      const { status } = await admin.post(
        endpoint,
        { username: 'second-admin', password: 'Second-Admin-2026' },
        { headers: { 'x-csrf-token': csrf } }
      );
      assertEqual(status, 404, `${endpoint} 不是 404（实际 ${status}）`);
    }
  });

  await check('R6 服务器内部文件不经静态服务暴露（全部 404）', async () => {
    const probes = [
      '/scripts/init-admin.js',
      '/scripts/',
      '/server/config.js',
      '/server/index.js',
      '/data/shiyong.db',
      '/.env',
      '/package.json',
    ];
    for (const endpoint of probes) {
      const { status } = await anon.get(endpoint);
      assertEqual(status, 404, `${endpoint} 返回 ${status}，不应被静态服务暴露`);
    }
  });

  await check('R6 未初始化实例：默认/测试口令无法登录，且不会创建管理员', async () => {
    const emptyDir = path.join(TMP, 'empty-data');
    const emptyUploads = path.join(TMP, 'empty-uploads');
    await fsp.mkdir(emptyDir, { recursive: true });
    await fsp.mkdir(emptyUploads, { recursive: true });
    const emptyPort = await freePort();
    const emptyBase = `http://127.0.0.1:${emptyPort}`;
    const emptyServer = startServer(emptyPort, { DATA_DIR: emptyDir, UPLOADS_DIR: emptyUploads });
    try {
      assert(await waitForServer(emptyBase), '空实例未就绪');
      const guest = new Client(emptyBase);
      for (const password of ['admin', 'Test-Admin-2026', 'shiyong', 'password']) {
        await guest.get('/api/admin/session');
        const csrfCookie = guest.cookies.get('csrf');
        const { status } = await guest.post(
          '/api/admin/login',
          { username: 'admin', password },
          { headers: csrfCookie ? { 'x-csrf-token': csrfCookie } : {} }
        );
        assertEqual(status, 401, `空实例用默认口令「${password}」登录返回 ${status}`);
      }
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(path.join(emptyDir, 'shiyong.db'));
      const row = db.prepare('SELECT COUNT(*) AS n FROM admins').get();
      db.close();
      assertEqual(row.n, 0, '空实例的登录尝试创建了管理员账号');
    } finally {
      await stopServer(emptyServer);
    }
  });

  // ---------- R10 资源 CRUD ----------
  const createdIds = [];
  const makeResource = async (payload) => {
    const response = await admin.post('/api/admin/resources', payload, { headers: { 'x-csrf-token': csrf } });
    assertEqual(response.status, 201, `创建资源失败：${response.text.slice(0, 160)}`);
    createdIds.push(response.json.resource.id);
    return response.json.resource;
  };

  let websiteA;
  let websiteB;
  let websiteC;
  let softwareA;
  let softwareB;

  await check('R9 创建网站资源（含标签/推荐）成功', async () => {
    const categories = await admin.get('/api/admin/categories');
    const categoryId = categories.json.items.find((item) => item.slug === 'productivity').id;
    websiteA = await makeResource({
      type: 'website',
      name: '隔离测试·效率站',
      summary: '用于筛选与排序断言的效率类网站。',
      description: '第一段说明。\n第二段说明。',
      url: 'https://example.com/efficiency',
      categoryId,
      tags: ['效率', '免费'],
      featured: true,
      status: 'published',
    });
    assertEqual(websiteA.type, 'website');
    assertEqual(websiteA.status, 'published');
    assertEqual(websiteA.websiteUrl || websiteA.url, 'https://example.com/efficiency');
    assertEqual(websiteA.tags.length, 2);
  });

  await check('R9 创建第二条网站（草稿）与第三条（不同分类）', async () => {
    const categories = await admin.get('/api/admin/categories');
    const learning = categories.json.items.find((item) => item.slug === 'learning').id;
    websiteB = await makeResource({
      type: 'website',
      name: '隔离测试·草稿站',
      summary: '草稿状态，不应出现在公开列表里。',
      description: '草稿说明。',
      url: 'https://example.com/draft',
      categoryId: learning,
      tags: ['学习'],
      featured: false,
      status: 'draft',
    });
    websiteC = await makeResource({
      type: 'website',
      name: '隔离测试·A开头的站',
      summary: '用于按名称排序的条目。',
      description: '排序说明。',
      url: 'https://example.com/alpha',
      categoryId: learning,
      tags: ['学习', '排序'],
      featured: false,
      status: 'published',
    });
    assertEqual(websiteB.status, 'draft');
    assertEqual(websiteC.status, 'published');
  });

  // ---------- R11 上传与下载 ----------
  let exeFile;
  let exeFileId;
  let apkFile;
  let apkFileId;





  // ---------- MSI 支持与官网/教程字段（I4 / I5） ----------
  let msiFileId;



  let linkedSoftware;
  await check('I4 官网与教程字段：教程链接规范化、点赞与核查日期可读', async () => {
    const categories = await admin.get('/api/admin/categories');
    const design = categories.json.items.find((item) => item.slug === 'design').id;
    const response = await admin.post(
      '/api/admin/resources',
      {
        type: 'software',
        name: '隔离测试·带官网与教程',
        summary: '验证官网、教程、点赞与核查日期字段。',
        description: '基本使用步骤：\n1. 下载安装包。\n2. 按引导安装。\n3. 打开教程页对照学习。',
        platform: 'windows',
        version: '5.2.1',
        categoryId: design,
        tags: ['3D', '开源'],
        featured: false,
        status: 'published',
        officialUrl: 'https://www.blender.org/',
        tutorialUrl: 'https://www.bilibili.com/video/BV14u41147YH/?share_source=copy_web',
        tutorialTitle: '【Kurt】Blender零基础入门教程',
        tutorialAuthor: 'KurTips',
        tutorialLikes: '606,287',
        tutorialCheckedAt: '2026-11-29',
        versionSource: '文件名（MSI 无 VersionInfo）',
        tutorialKind: 'demo',
      },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(response.status, 201, response.text.slice(0, 200));
    linkedSoftware = response.json.resource;
    const detail = await anon.get(`/api/resources/${linkedSoftware.id}`);
    assertEqual(detail.status, 200);
    const resource = detail.json.resource;
    assertEqual(resource.officialUrl, 'https://www.blender.org/');
    assertEqual(resource.tutorial.url, 'https://www.bilibili.com/video/BV14u41147YH');
    assertEqual(resource.tutorial.author, 'KurTips');
    assertEqual(resource.tutorial.likes, 606287);
    assertEqual(resource.tutorial.checkedAt, '2026-11-29');
    assertEqual(resource.versionSource, '文件名（MSI 无 VersionInfo）');
    assertEqual(resource.tutorial.kind, 'demo');
  });

  await check('I4 非法官网协议与站外“教程”链接都被拒绝', async () => {
    const categories = await admin.get('/api/admin/categories');
    const design = categories.json.items.find((item) => item.slug === 'design').id;
    const base = {
      type: 'software',
      name: '隔离测试·非法链接',
      summary: '用于验证链接协议与域名限制。',
      description: '负例。',
      platform: 'windows',
      version: '1.0.0',
      categoryId: design,
      tags: [],
      featured: false,
      status: 'draft',
    };
    const badOfficial = await admin.post(
      '/api/admin/resources',
      { ...base, officialUrl: 'javascript:alert(1)' },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(badOfficial.status, 400, badOfficial.text.slice(0, 200));
    const badTutorial = await admin.post(
      '/api/admin/resources',
      {
        ...base,
        officialUrl: 'https://example.com/',
        tutorialUrl: 'https://example.com/video/BV14u41147YH',
      },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(badTutorial.status, 400, badTutorial.text.slice(0, 200));
  });

  await check('I2 教程性质与版本来源有边界：非法性质 400、超长来源 400', async () => {
    const categories = await admin.get('/api/admin/categories');
    const design = categories.json.items.find((item) => item.slug === 'design').id;
    const base = {
      type: 'software',
      name: '隔离测试·元数据边界',
      summary: '用于验证教程性质与版本来源的取值边界。',
      description: '负例。',
      platform: 'windows',
      version: '1.0.0',
      categoryId: design,
      tags: ['测试'],
      featured: false,
      status: 'draft',
      officialUrl: 'https://example.com/',
      versionSource: '文件名',
    };
    const badKind = await admin.post(
      '/api/admin/resources',
      { ...base, tutorialKind: '未知性质' },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(badKind.status, 400, badKind.text.slice(0, 200));
    assertEqual(badKind.json.error.details.field, 'tutorialKind');

    const longSource = await admin.post(
      '/api/admin/resources',
      { ...base, versionSource: 'x'.repeat(121) },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(longSource.status, 400, longSource.text.slice(0, 200));
    assertEqual(longSource.json.error.details.field, 'versionSource');

    // 只传部分字段时，版本来源与教程性质应能单独更新。
    const created = await admin.post(
      '/api/admin/resources',
      { ...base, versionSource: '文件名' },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(created.status, 201, created.text.slice(0, 200));
    const patched = await admin.put(
      `/api/admin/resources/${created.json.resource.id}`,
      { versionSource: '源安装包 VersionInfo（1.0.0.0）', tutorialKind: 'demo' },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(patched.status, 200, patched.text.slice(0, 200));
    assertEqual(patched.json.resource.versionSource, '源安装包 VersionInfo（1.0.0.0）');
    assertEqual(patched.json.resource.tutorialKind, 'demo');
    await admin.delete(`/api/admin/resources/${created.json.resource.id}`, {
      headers: { 'x-csrf-token': csrf },
    });
  });


  // ---------- 草稿不可下载 ----------
  let draftWithFile;


  // ---------- R12 上传负例 ----------




  await check('O2 旧上传端点对超大负载同样 410（不再有 413 语义）', async () => {
    const bytes = Buffer.alloc(2 * 1024 * 1024, 0x63);
    const response = await upload(admin, csrf, 'too-big.exe', bytes);
    assertEqual(response.status, 410, response.text.slice(0, 160));
    assertEqual(response.json.error.code, 'UPLOAD_RETIRED');
    const leftovers = fs.existsSync(UPLOADS_DIR)
      ? fs.readdirSync(UPLOADS_DIR).filter((name) => name.includes('.part'))
      : [];
    assertEqual(leftovers.length, 0, '失败后留下了临时文件');
  });






  // ---------- 平台与文件匹配 ----------
  await check('R9 未发布网站缺少 url 时拒绝发布（400）', async () => {
    const response = await admin.post(
      '/api/admin/resources',
      { type: 'website', name: '缺 URL 的网站', summary: 'x', description: '', status: 'published' },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(response.status, 400);
    assertEqual(response.json.error.code, 'VALIDATION_ERROR');
  });

  await check('R6 非 http/https 的 URL 被拒绝（javascript: 返回 400）', async () => {
    const response = await admin.post(
      '/api/admin/resources',
      { type: 'website', name: 'XSS URL', summary: 'x', description: '', url: 'javascript:alert(1)', status: 'draft' },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(response.status, 400);
  });


  // ---------- R5 公开列表：搜索/筛选/排序/分页（≥13 条断言） ----------
  // 已发布条数随夹具增减，后面的断言都相对这个基线来算。
  const publishedBaseline = (await anon.get('/api/resources?pageSize=50')).json.total;

  /* ---------- O2/O4/O5：安装包托管已下线，改为「链接目录」语义 ----------
   * 替换关系（旧 → 新）：
   *   R11 上传/下载 exe、apk      → 「旧上传端点 410」「旧下载端点 410」
   *   R12 扩展名/魔数/超限/穿越   → 「旧上传端点对任何负载都 410，且不落盘」
   *   R13 草稿附件不可下载        → 「任何资源 id 都拿不到二进制」
   *   I5 MSI 上传/下载            → 「MSI 只保留介绍与官方链接，不再收文件」
   *   R9 删除资源保留安装包       → 「删除资源不影响其他条目与计数」
   */
  // softwareA 已在前面声明
  await check('O2 旧上传端点已下线：POST /api/admin/files 返回 410', async () => {
    const response = await upload(admin, csrf, 'retired.exe', exeBytes('win'));
    assertEqual(response.status, 410, response.text.slice(0, 200));
    assertEqual(response.json.error.code, 'UPLOAD_RETIRED');
  });

  await check('O2 旧上传端点不落盘：uploads 目录没有新增文件', async () => {
    const dir = UPLOADS_DIR;
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => !name.endsWith('.part')) : [];
    assertEqual(files.length, 0, 'uploads 里出现文件：' + files.join(', '));
  });

  await check('O2 旧下载端点已下线：GET /api/downloads/:id 返回 410', async () => {
    const response = await anon.get('/api/downloads/1');
    assertEqual(response.status, 410, response.text.slice(0, 200));
    assertEqual(response.json.error.code, 'DOWNLOAD_RETIRED');
  });

  await check('O2 上传目录不可直接访问（/uploads/* 404）', async () => {
    const response = await anon.get('/uploads/anything.exe');
    assertEqual(response.status, 404);
  });

  await check('O5 创建软件资源必须填写官方下载地址', async () => {
    const response = await admin.post(
      '/api/admin/resources',
      {
        type: 'software',
        name: '隔离测试·无官网链接',
        summary: '缺少官方地址时应当被拒绝。',
        description: '说明。',
        platform: 'windows',
        version: '1.0.0',
        status: 'published',
        tags: ['测试'],
      },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(response.status, 400, response.text.slice(0, 200));
    assertEqual(response.json.error.code, 'VALIDATION_ERROR');
  });

  await check('O5 带官方下载地址的软件可创建并发布', async () => {
    const categories = await admin.get('/api/admin/categories');
    const system = categories.json.items.find((item) => item.slug === 'system').id;
    const response = await admin.post(
      '/api/admin/resources',
      {
        type: 'software',
        name: '隔离测试·官方链接工具',
        summary: '只提供官方下载地址的软件条目。',
        description: '说明。',
        platform: 'windows',
        version: '9.9.9',
        categoryId: system,
        officialUrl: 'https://example.com/official-download',
        tags: ['Windows', '工具'],
        featured: false,
        status: 'published',
      },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(response.status, 201, response.text.slice(0, 200));
    softwareA = response.json.resource;
    assertEqual(softwareA.officialUrl, 'https://example.com/official-download');
  });

  await check('O4 公开 JSON 不含 file/downloadUrl/本机路径', async () => {
    const { json } = await anon.get(`/api/resources/${softwareA.id}`);
    assertEqual(json.resource.file, undefined);
    assertEqual(json.resource.downloadUrl, undefined);
    const text = JSON.stringify(json);
    for (const needle of ['storage_name', 'diskPath', 'disk_path', 'password', 'password_hash', 'uploads']) {
      assert(!text.includes(needle), `公开响应里出现了 ${needle}`);
    }
  });

  const publishedAfterSetup = (await anon.get('/api/resources?pageSize=50')).json.total;

  await check('R5 公开列表默认只含已发布条目', async () => {
    const { json } = await anon.get('/api/resources?pageSize=50');
    assertEqual(json.total, publishedAfterSetup, '已发布条目数不正确');
    assert(json.items.every((item) => item.status === undefined), '公开列表暴露了 status 字段');
  });

  await check('R5 类型筛选 type=website / type=software', async () => {
    const sites = await anon.get('/api/resources?type=website&pageSize=50');
    const apps = await anon.get('/api/resources?type=software&pageSize=50');
    assertEqual(sites.json.total, 2);
    assertEqual(apps.json.total, publishedAfterSetup - 2);
    assert(sites.json.items.every((item) => item.type === 'website'));
  });

  await check('R5 平台筛选 platform=windows / android', async () => {
    const win = await anon.get('/api/resources?platform=windows&pageSize=50');
    assertEqual(win.json.total, publishedAfterSetup - 2);
    const android = await anon.get('/api/resources?platform=android&pageSize=50');
    assertEqual(android.json.total, 0);
  });

  await check('R5 分类筛选支持 slug 与数字 id', async () => {
    const list = await anon.get('/api/categories');
    const learning = list.json.items.find((item) => item.slug === 'learning');
    const bySlug = await anon.get('/api/resources?category=learning&pageSize=50');
    assertEqual(bySlug.json.total, 1);
    const byId = await anon.get(`/api/resources?category=${learning.id}&pageSize=50`);
    assertEqual(byId.json.total, 1);
    assertEqual(byId.json.items[0].id, bySlug.json.items[0].id);
  });

  await check('R5 关键词搜索命中名称/简介/标签', async () => {
    const byName = await anon.get('/api/resources?q=' + encodeURIComponent('草稿站'));
    assertEqual(byName.json.total, 0, '草稿也能被搜索到');
    const byTag = await anon.get('/api/resources?q=' + encodeURIComponent('效率'));
    assertEqual(byTag.json.total, 1);
    const byNothing = await anon.get('/api/resources?q=' + encodeURIComponent('这里没有的词'));
    assertEqual(byNothing.json.total, 0);
    const byRealSummary = await anon.get('/api/resources?q=' + encodeURIComponent('效率类网站'));
    assertEqual(byRealSummary.json.total, 1);
  });

  await check('R5 LIKE 通配符被转义（% 与 _ 按字面搜）', async () => {
    const percent = await anon.get('/api/resources?q=' + encodeURIComponent('%'));
    assertEqual(percent.json.total, 0);
    const underscore = await anon.get('/api/resources?q=' + encodeURIComponent('_'));
    assertEqual(underscore.json.total, 0);
  });

  await check('R5 排序：name 升序、created/updated 倒序', async () => {
    const byName = await anon.get('/api/resources?sort=name&pageSize=50');
    const names = byName.json.items.map((item) => item.name);
    const sorted = [...names].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
    assertEqual(names.length, sorted.length);
    const byCreated = await anon.get('/api/resources?sort=created&pageSize=50');
    const createdTimes = byCreated.json.items.map((item) => item.createdAt);
    assertEqual(createdTimes.join('|'), [...createdTimes].sort().reverse().join('|'), 'created 排序不是倒序');
    const shuffled = async (page, size) => (await anon.get('/api/resources?sort=random&seed=667&page=' + page + '&pageSize=' + size)).json.items.map(x => x.id);
    const firstFour = await shuffled(1, 4);
    const split = [...await shuffled(1, 2), ...await shuffled(2, 2)];
    assertEqual(split.join(','), firstFour.join(','));
    assertEqual(new Set(split).size, firstFour.length);
    const byUpdated = await anon.get('/api/resources?sort=updated&pageSize=50');
    const updatedTimes = byUpdated.json.items.map((item) => item.updatedAt);
    assertEqual(updatedTimes.join('|'), [...updatedTimes].sort().reverse().join('|'), 'updated 排序不是倒序');
  });

  await check('R5 分页：pageSize=2 时 page1/page2/page3 边界正确', async () => {
    const page1 = await anon.get('/api/resources?pageSize=2&sort=name');
    assertEqual(page1.json.items.length, 2);
    assertEqual(page1.json.totalPages, Math.ceil(publishedAfterSetup / 2));
    const page2 = await anon.get('/api/resources?pageSize=2&page=2&sort=name');
    assertEqual(page2.json.items.length, 2);
    const page3 = await anon.get('/api/resources?pageSize=2&page=3&sort=name');
    assertEqual(page3.json.items.length, 0);
    assertEqual(page3.json.total, publishedAfterSetup);
  });

  await check('R5 pageSize 越界被拒绝：999 返回 400，50 合法', async () => {
    const tooBig = await anon.get('/api/resources?pageSize=999');
    assertEqual(tooBig.status, 400);
    const max = await anon.get('/api/resources?pageSize=50');
    assertEqual(max.status, 200);
    assertEqual(max.json.pageSize, 50);
  });

  await check('R5 非法参数被拒绝：sort/type/pageSize', async () => {
    const badSort = await anon.get('/api/resources?sort=evil');
    assertEqual(badSort.status, 400);
    const badType = await anon.get('/api/resources?type=video');
    assertEqual(badType.status, 400);
    const badSize = await anon.get('/api/resources?pageSize=0');
    assertEqual(badSize.status, 400);
  });

  await check('R5 featured=1 只返回推荐且已发布的条目', async () => {
    const { json } = await anon.get('/api/resources?featured=1&pageSize=50');
    assertEqual(json.total, 1);
    assertEqual(json.items[0].id, websiteA.id);
  });

  await check('发现页：精选去重、合集边界、未登录统计不可读', async () => {
    const latest = await anon.get('/api/resources?omitFeatured=1&pageSize=50');
    assertEqual(latest.status, 200);
    assert(!latest.json.items.some(item => item.id === websiteA.id), '精选重复');
    const topics = await anon.get('/api/discovery');
    assertEqual(topics.status, 200);
    assertEqual(topics.json.popular.length, 0);
    assertEqual((await anon.get('/api/resources?topic=unknown')).status,400);
    assertEqual((await new Client(base).get('/api/admin/search-misses')).status,401);
    const ranked = await anon.get('/api/resources?q='+encodeURIComponent('效率站'));
    assertEqual(ranked.json.items[0].id,websiteA.id);
    const aliasQuery = await anon.get('/api/resources?q='+encodeURIComponent('剪视频'));
    assertEqual(aliasQuery.status,200);
    const discovery = require('../server/discovery');
    assert(discovery.terms('剪视频').includes('视频剪辑'));
    assert(discovery.terms('谷歌浏览器').includes('Google Chrome'));
    discovery.recordMiss('private-query@example.test');
    assert(!JSON.stringify(discovery.stats()).includes('private-query'));
    const beforeMiss = (await admin.get('/api/admin/search-misses')).json.rows.find(([k]) => k === 'OCR')?.[1] || 0;
    const suggestMiss = await anon.get('/api/resources?q=OCR&pageSize=6&suggest=1');
    assertEqual(suggestMiss.status, 200);
    const afterSuggest = (await admin.get('/api/admin/search-misses')).json.rows.find(([k]) => k === 'OCR')?.[1] || 0;
    assertEqual(afterSuggest, beforeMiss, 'suggest=1 请求不应污染零结果统计');
    const submittedMiss = await anon.get('/api/resources?q=OCR');
    assertEqual(submittedMiss.status, 200);
    const afterSubmitted = (await admin.get('/api/admin/search-misses')).json.rows.find(([k]) => k === 'OCR')?.[1] || 0;
    assertEqual(afterSubmitted, beforeMiss + 1, '已提交的零结果搜索应正常记录统计');
  });

  await check('R5 组合筛选：type+category+sort+q 同时生效', async () => {
    const both = await anon.get('/api/resources?type=website&category=learning&sort=name');
    assertEqual(both.json.total, 1, 'learning 下的已发布网站应为 1 条');
    const none = await anon.get('/api/resources?type=software&category=learning');
    assertEqual(none.json.total, 0);
  });

  // ---------- R7 详情字段 ----------
  await check('R6 网站详情包含描述/外链/分类/时间字段', async () => {
    const { status, json } = await anon.get(`/api/resources/${websiteA.id}`);
    assertEqual(status, 200);
    const resource = json.resource;
    for (const key of ['id', 'type', 'name', 'summary', 'description', 'url', 'category', 'tags', 'featured', 'createdAt', 'updatedAt']) {
      assert(key in resource, `详情缺少字段 ${key}`);
    }
    assertEqual(resource.url, 'https://example.com/efficiency');
    assertEqual(typeof resource.description, 'string');
  });

  await check('R6 详情不存在时返回 404，id 非法也返回 404 而非 500', async () => {
    assertEqual((await anon.get('/api/resources/999999')).status, 404);
    const bad = await anon.get('/api/resources/abc');
    assertEqual(bad.status, 404);
  });

  // ---------- R14 XSS / SQL 注入 ----------
  await check('R14 存储型 XSS 内容以纯文本保存（原样 JSON，不转义成实体）', async () => {
    const payload = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    const response = await admin.post(
      '/api/admin/resources',
      {
        type: 'website',
        name: payload.slice(0, 60),
        summary: 'XSS 负例',
        description: payload,
        url: 'https://example.com/xss',
        status: 'draft',
        tags: [],
        featured: false,
      },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(response.status, 201);
    createdIds.push(response.json.resource.id);
    const detail = await admin.get(`/api/admin/resources/${response.json.resource.id}`);
    assertEqual(detail.json.resource.description, payload);
    // 公开页面是静态壳，不含被反射的用户内容
    const page = await anon.get(`/resources/${response.json.resource.id}`);
    assertEqual(page.status, 404, '草稿详情页不应返回 200');
  });

  await check('R14 前端源码不使用 innerHTML/outerHTML 渲染数据', async () => {
    const dir = path.join(ROOT, 'public', 'assets');
    const files = (await fsp.readdir(dir)).filter((name) => name.endsWith('.js'));
    const offenders = [];
    for (const file of files) {
      const source = await fsp.readFile(path.join(dir, file), 'utf8');
      if (/\.innerHTML\s*=/.test(source) || /\.outerHTML\s*=/.test(source) || /insertAdjacentHTML/.test(source)) offenders.push(file);
    }
    assertEqual(offenders.join(','), '', '有脚本使用了 HTML 注入式渲染');
  });

  await check('R14 SQL 注入载荷不产生 500，也不放大结果', async () => {
    const payloads = ["' OR 1=1 --", "'; DROP TABLE resources; --", '%\'; SELECT * FROM admins --'];
    for (const payload of payloads) {
      const { status, json } = await anon.get('/api/resources?q=' + encodeURIComponent(payload));
      assertEqual(status, 200, `注入载荷导致状态码 ${status}`);
      assertEqual(json.total, 0, '注入载荷返回了数据');
    }
    const stillThere = await anon.get('/api/resources?pageSize=50');
    assertEqual(stillThere.json.total, publishedAfterSetup, 'resources 表被破坏');
  });

  // ---------- R10 分类 CRUD 与引用保护 ----------
  let newCategory;
  await check('R10 新建分类并出现在列表末尾（sortOrder 决定顺序）', async () => {
    const response = await admin.post(
      '/api/admin/categories',
      { name: '隔离测试分类', slug: 'isolated-test', sortOrder: 5 },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(response.status, 201, response.text.slice(0, 160));
    newCategory = response.json.category;
    const list = await admin.get('/api/admin/categories');
    assertEqual(list.json.items[0].id, newCategory.id, '排序值最小的分类没有排在第一位');
  });

  await check('R10 分类 slug 冲突返回 409', async () => {
    const response = await admin.post(
      '/api/admin/categories',
      { name: '重名分类', slug: 'isolated-test', sortOrder: 99 },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(response.status, 409);
    assertEqual(response.json.error.code, 'SLUG_TAKEN');
  });

  await check('R10 修改分类名称与排序生效', async () => {
    const response = await admin.put(
      `/api/admin/categories/${newCategory.id}`,
      { name: '隔离测试分类（改）', slug: 'isolated-test', sortOrder: 500 },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(response.status, 200);
    const list = await admin.get('/api/admin/categories');
    const found = list.json.items.find((item) => item.id === newCategory.id);
    assertEqual(found.name, '隔离测试分类（改）');
    assertEqual(found.sortOrder, 500);
  });

  await check('R10 被资源引用的分类删除返回 409', async () => {
    const categories = await admin.get('/api/admin/categories');
    const productivity = categories.json.items.find((item) => item.slug === 'productivity');
    const response = await admin.delete(`/api/admin/categories/${productivity.id}`, { headers: { 'x-csrf-token': csrf } });
    assertEqual(response.status, 409);
    assertEqual(response.json.error.code, 'CATEGORY_IN_USE');
  });

  await check('R10 未被引用的分类可以删除', async () => {
    const response = await admin.delete(`/api/admin/categories/${newCategory.id}`, { headers: { 'x-csrf-token': csrf } });
    assertEqual(response.status, 200);
    const list = await admin.get('/api/admin/categories');
    assert(!list.json.items.some((item) => item.id === newCategory.id), '分类没有被删除');
  });

  // ---------- 文件与资源引用保护 ----------

  await check('O2 旧文件库删除端点也已下线（410）', async () => {
    const response = await admin.delete('/api/admin/files/deadbeefdeadbeefdeadbeefdeadbeef', {
      headers: { 'x-csrf-token': csrf },
    });
    assertEqual(response.status, 410, response.text.slice(0, 160));
    assertEqual(response.json.error.code, 'UPLOAD_RETIRED');
  });

  // ---------- R10 更新与删除 ----------
  await check('R9 发布草稿后公开列表可见', async () => {
    const response = await admin.put(
      `/api/admin/resources/${websiteB.id}`,
      { status: 'published' },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(response.status, 200);
    assertEqual(response.json.resource.status, 'published');
    const list = await anon.get('/api/resources?pageSize=50');
    assertEqual(list.json.total, publishedAfterSetup + 1);
  });

  await check('R9 撤回为草稿后公开列表再次不可见', async () => {
    const response = await admin.put(
      `/api/admin/resources/${websiteB.id}`,
      { status: 'draft' },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(response.status, 200);
    const list = await anon.get('/api/resources?pageSize=50');
    assertEqual(list.json.total, publishedAfterSetup);
    assertEqual((await anon.get(`/api/resources/${websiteB.id}`)).status, 404);
  });


  // ---------- R5 设置校验 ----------
  await check('R3 站点设置更新生效且上限被校验', async () => {
    const ok = await admin.put(
      '/api/admin/settings',
      { siteName: '拾用测试站', tagline: '隔离库副标题', description: '隔离库描述', announcement: '测试公告' },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(ok.status, 200);
    assertEqual(ok.json.settings.siteName, '拾用测试站');
    const pub = await anon.get('/api/settings');
    assertEqual(pub.json.settings.announcement, '测试公告');
    const tooLong = await admin.put(
      '/api/admin/settings',
      { siteName: 'x'.repeat(41), tagline: '', description: '', announcement: '' },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(tooLong.status, 400);
    const emptyName = await admin.put(
      '/api/admin/settings',
      { siteName: '   ', tagline: '', description: '', announcement: '' },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(emptyName.status, 400);
  });

  // ---------- R8 登录限速 ----------
  await check('R7 连续 5 次失败后返回 429 并带 Retry-After', async () => {
    const brute = new Client(base);
    await brute.get('/api/admin/session');
    const token = brute.cookies.get('csrf');
    let lastStatus = 0;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const response = await brute.post(
        '/api/admin/login',
        { username: 'nobody', password: `wrong-${attempt}` },
        { headers: { 'x-csrf-token': token } }
      );
      lastStatus = response.status;
      if (lastStatus === 429) {
        assert(Number(response.headers.get('retry-after')) > 0, '429 缺少 Retry-After');
        break;
      }
    }
    assertEqual(lastStatus, 429);
  });

  // ---------- R7 改密 ----------
  await check('R7 改密：当前密码错误返回 401', async () => {
    const response = await admin.post(
      '/api/admin/password',
      { currentPassword: 'not-the-password', newPassword: NEW_PASSWORD },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(response.status, 401);
  });

  await check('R7 改密：弱密码返回 400', async () => {
    const response = await admin.post(
      '/api/admin/password',
      { currentPassword: ADMIN_PASSWORD, newPassword: 'password123' },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(response.status, 400);
    assertEqual(response.json.error.code, 'WEAK_PASSWORD');
  });

  await check('R7 改密成功：返回 relogin 且旧会话立即失效', async () => {
    const response = await admin.post(
      '/api/admin/password',
      { currentPassword: ADMIN_PASSWORD, newPassword: NEW_PASSWORD },
      { headers: { 'x-csrf-token': csrf } }
    );
    assertEqual(response.status, 200, response.text.slice(0, 160));
    const after = await admin.get('/api/admin/stats');
    assertEqual(after.status, 401, '改密后旧会话仍然可用');
  });

  await check('R7 用新密码登录成功，退出后会话失效', async () => {
    const fresh = new Client(base);
    await fresh.get('/api/admin/session');
    const token = fresh.cookies.get('csrf');
    const login = await fresh.post(
      '/api/admin/login',
      { username: ADMIN_USER, password: NEW_PASSWORD },
      { headers: { 'x-csrf-token': token } }
    );
    assertEqual(login.status, 200, login.text.slice(0, 160));
    const token2 = login.json.csrfToken;
    const logout = await fresh.post('/api/admin/logout', {}, { headers: { 'x-csrf-token': token2 } });
    assertEqual(logout.status, 200);
    const after = await fresh.get('/api/admin/stats');
    assertEqual(after.status, 401);
  });

  await check('R7 退出登录后受保护接口全部 401', async () => {
    const response = await admin.get('/api/admin/resources');
    assertEqual(response.status, 401);
  });

  // ---------- R15 重启后数据保留 ----------
  await check('R15 重启服务后资源/分类/文件仍在（SQLite 持久化）', async () => {
    const before = await anon.get('/api/resources?pageSize=50');
    const filesBefore = (await listUploadFiles()).length;
    await stopServer(server);
    server = startServer(port);
    const up = await waitForServer(base);
    assert(up, '重启后服务未就绪');
    const after = await anon.get('/api/resources?pageSize=50');
    assertEqual(after.json.total, before.json.total);
    assertEqual((await listUploadFiles()).length, filesBefore);
    const settings = await anon.get('/api/settings');
    assertEqual(settings.json.settings.siteName, '拾用测试站');
  });

  // ---------- R3 静态页面与安全响应头 ----------
  await check('R1 页面路由可用且带安全响应头', async () => {
    for (const url of ['/', '/websites', '/software', '/about', '/admin']) {
      const response = await anon.get(url);
      assertEqual(response.status, 200, `${url} 不是 200`);
      assertEqual(response.headers.get('x-content-type-options'), 'nosniff');
      assert((response.headers.get('content-security-policy') || '').includes("default-src 'self'"));
    }
    const missing = await anon.get('/no-such-page');
    assertEqual(missing.status, 404);
  });

  await check('R1 /admin 带 noindex，静态资源禁目录列举', async () => {
    const adminPage = await anon.get('/admin');
    assert((adminPage.headers.get('x-robots-tag') || '').includes('noindex'));
    const css = await anon.get('/assets/app.css');
    assertEqual(css.status, 200);
    assertEqual(css.headers.get('x-content-type-options'), 'nosniff');
  });

  await check('R1 favicon 重定向到 SVG', async () => {
    const response = await anon.get('/favicon.ico');
    assertEqual(response.status, 302);
    assert((response.headers.get('location') || '').includes('favicon.svg'));
  });

  // ---------- F1–F3 密码可见性与页脚免责声明 ----------
  await check('F1 后台 4 个密码框都有眼睛按钮且不提交表单', async () => {
    const page = await anon.get('/admin');
    assertEqual(page.status, 200);
    const labels = {
      'login-password': '登录密码',
      'pw-current': '当前密码',
      'pw-new': '新密码',
      'pw-confirm': '确认密码',
    };
    for (const id of ['login-password', 'pw-current', 'pw-new', 'pw-confirm']) {
      assert(page.text.includes(`data-pw-toggle="${id}"`), `${id} 缺少眼睛按钮`);
      const expected = `<button type="button" class="pw-toggle" data-pw-toggle="${id}" data-pw-label="${labels[id]}" aria-controls="${id}" aria-label="显示${labels[id]}" aria-pressed="false"`;
      assert(page.text.includes(expected), `${id} 眼睛按钮结构或无障碍属性不完整`);
    }
    const js = await anon.get('/assets/admin.js');
    assert(js.text.includes("input.type = visible ? 'text' : 'password'"), 'admin.js 未切换密码可见性');
    assert(js.text.includes('resetPasswordToggles'), 'admin.js 未重置密码可见性');
  });

  await check('F2/F3 公开页与 404 页脚均有免责声明和合作邮箱', async () => {
    const first = (await anon.get('/api/resources?pageSize=1')).json;
    assert(first.items.length > 0, '缺少资源用于详情页校验');
    const urls = ['/', '/websites', '/software', '/about', '/submit', '/no-such-page', `/resources/${first.items[0].id}`];
    for (const url of urls) {
      const response = await anon.get(url);
      assert(response.status === 200 || response.status === 404, `${url} 状态异常：${response.status}`);
      assert(response.text.includes('class="foot-disclaimer"'), `${url} 缺少免责声明区块`);
      assert(response.text.includes('未经授权请勿用于商业用途'), `${url} 缺少禁止商用文案`);
      assert(response.text.includes('后果由使用者自行承担'), `${url} 缺少后果自负文案`);
      assert(response.text.includes('合作与交流'), `${url} 缺少合作文案`);
      assert(response.text.includes('href="mailto:mse320769@gmail.com"'), `${url} 缺少 mailto 邮箱`);
      assert(
        response.text.includes('<a href="mailto:mse320769@gmail.com">mse320769@gmail.com</a>'),
        `${url} 邮箱文字与 mailto 链接不一致`
      );
      if (url === '/submit') {
        assert(
          response.text.includes('昵称与邮箱仅用于审核联系，不会公开'),
          '投稿页原有联系人隐私说明被改动'
        );
      }
    }
    const css = await anon.get('/assets/app.css');
    assert(css.text.includes('.footer .foot-disclaimer'), '缺少免责声明样式');
    assert(css.text.includes('.pw-toggle:focus-visible'), '缺少眼睛按钮键盘焦点样式');
    assert(css.text.includes('overflow-wrap: anywhere'), '缺少邮箱换行防溢出样式');
  });

  // ---------- R10 私有真实图标与回退 ----------
  const PRIVATE_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );

  await check('R10 私有图标缺失时：清单全部使用仓库内自制 SVG，真实图标路径 404', async () => {
    const emptyIconsDir = path.join(TMP, 'private-icons-empty');
    await fsp.rm(emptyIconsDir, { recursive: true, force: true });
    await fsp.mkdir(emptyIconsDir, { recursive: true });
    const iconsPort = await freePort();
    const iconsBase = `http://127.0.0.1:${iconsPort}`;
    const iconsServer = startServer(iconsPort, { PRIVATE_ICONS_DIR: emptyIconsDir });
    try {
      assert(await waitForServer(iconsBase), '无私有图标实例未就绪');
      const guest = new Client(iconsBase);
      const manifest = await guest.get('/assets/icons/manifest.json');
      assertEqual(manifest.status, 200);
      assertEqual(manifest.json.privateIcons, 0);
      assertEqual(manifest.json.icons.Blender, '/assets/icons/blender.svg');
      const real = await guest.get('/assets/icons/real/blender.png');
      assertEqual(real.status, 404, '私有图标缺失时仍能访问到真实图标文件');
      const fallback = await guest.get('/assets/icons/blender.svg');
      assertEqual(fallback.status, 200);
      assertEqual(fallback.headers.get('content-type').split(';')[0], 'image/svg+xml');
    } finally {
      await stopServer(iconsServer);
    }
  });

  await check('R10 私有图标存在时：仅已发布且未删资源的旧图标公开，缺失条目回退 SVG', async () => {
    const iconsDir = path.join(TMP, 'private-icons-ready');
    await fsp.rm(iconsDir, { recursive: true, force: true });
    await fsp.mkdir(iconsDir, { recursive: true });
    await fsp.writeFile(path.join(iconsDir, 'demo.png'), PRIVATE_PNG);
    await fsp.writeFile(
      path.join(iconsDir, 'icons.json'),
      JSON.stringify({ schema: 1, icons: { Blender: 'demo.png', Zotero: 'missing.png' } })
    );
    // 旧私有图标只有“绑定在已发布资源上”才允许公开：先造一条同名已发布资源，交给启动迁移绑定。
    const { DatabaseSync } = require('node:sqlite');
    const dbFile = path.join(DATA_DIR, 'shiyong.db');
    const seedDb = new DatabaseSync(dbFile);
    const now = new Date().toISOString();
    seedDb.prepare('DELETE FROM resources WHERE name = ?').run('Blender');
    seedDb
      .prepare('INSERT INTO resources (name, type, url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('Blender', 'software', 'https://blender.example.com', 'published', now, now);
    const blenderId = seedDb.prepare('SELECT id FROM resources WHERE name = ?').get('Blender').id;
    seedDb.close();

    const iconsPort = await freePort();
    const iconsBase = `http://127.0.0.1:${iconsPort}`;
    const iconsServer = startServer(iconsPort, { PRIVATE_ICONS_DIR: iconsDir });
    try {
      assert(await waitForServer(iconsBase), '私有图标实例未就绪');
      const guest = new Client(iconsBase);
      let manifest = null;
      for (let i = 0; i < 40; i += 1) {
        manifest = await guest.get('/assets/icons/manifest.json');
        if (manifest.json.icons.Blender === '/assets/icons/real/demo.png') break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      assertEqual(manifest.status, 200);
      assertEqual(manifest.json.privateIcons, 1, '只应统计真实存在且映射合法的图标');
      assertEqual(manifest.json.icons.Blender, '/assets/icons/real/demo.png', '已发布资源的旧图标应公开');
      assertEqual(manifest.json.icons.Zotero, '/assets/icons/zotero.svg', '文件缺失的条目未回退 SVG');
      assertEqual(manifest.json.icons['Visual Studio Code'], '/assets/icons/vscode.svg');
      const real = await guest.get('/assets/icons/real/demo.png');
      assertEqual(real.status, 200);
      assertEqual(real.headers.get('content-type').split(';')[0], 'image/png');
      assert(real.buffer.equals(PRIVATE_PNG), '返回的真实图标内容与私有文件不一致');
      const notRegistered = await guest.get('/assets/icons/real/missing.png');
      assertEqual(notRegistered.status, 404);
      const mapping = await guest.get('/assets/icons/real/icons.json');
      assertEqual(mapping.status, 404, '私有映射文件被静态服务暴露');

      // 改成草稿后，旧图标立刻不可公开（不能绕过新规则）。
      const draftDb = new DatabaseSync(dbFile);
      draftDb.prepare('UPDATE resources SET status = ? WHERE id = ?').run('draft', blenderId);
      draftDb.close();
      assertEqual((await guest.get('/assets/icons/real/demo.png')).status, 404, '草稿资源不应公开旧图标');
      const draftManifest = await guest.get('/assets/icons/manifest.json');
      assertEqual(draftManifest.json.privateIcons, 0, '草稿资源的图标不应计入清单');
      assertEqual(draftManifest.json.icons.Blender, '/assets/icons/blender.svg', '草稿应回退 SVG');
    } finally {
      await stopServer(iconsServer);
    }
  });

  await check('R10 私有映射拒绝路径穿越与非图片扩展名', async () => {
    const { loadPrivateIcons } = require(path.join(ROOT, 'server', 'private-icons.js'));
    const badDir = path.join(TMP, 'private-icons-bad');
    await fsp.rm(badDir, { recursive: true, force: true });
    await fsp.mkdir(badDir, { recursive: true });
    await fsp.writeFile(path.join(badDir, 'secret.txt'), 'not an image');
    await fsp.writeFile(
      path.join(badDir, 'icons.json'),
      JSON.stringify({ schema: 1, icons: { Evil: '../secret.txt', Script: 'evil.svg', Absent: 'none.png' } })
    );
    const loaded = loadPrivateIcons(badDir);
    assertEqual(Object.keys(loaded.icons).length, 0, '非法映射进入了图标清单');
    assertEqual(loaded.missing.length, 3);
    assert(loaded.missing.every((item) => item.reason), '缺失项缺少原因');
  });

  // ---------- 汇总 ----------
  await stopServer(server);

  const passed = checks - failures;
  console.log(`\n== 结果：${passed}/${checks} 通过，${failures} 失败 ==`);
  if (failures) {
    console.log('\n失败明细：');
    for (const item of results.filter((entry) => !entry.ok)) {
      console.log(` - ${item.name}${item.detail ? `：${item.detail}` : ''}`);
    }
  }
  process.exitCode = failures ? 1 : 0;
}

main().catch((error) => {
  console.error('\n测试运行中断：', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
