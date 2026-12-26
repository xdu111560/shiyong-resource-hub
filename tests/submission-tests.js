'use strict';

/**
 * 投稿与审核（S1–S10）隔离端到端测试。
 *
 * 用法：node tests/submission-tests.js
 * 自带独立服务进程与独立目录（tests/.tmp-sub），不接触正式库 data/、uploads/、private-submissions/。
 */

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(__dirname, '.tmp-sub');
const MAIN = {
  data: path.join(TMP, 'main', 'data'),
  uploads: path.join(TMP, 'main', 'uploads'),
  private: path.join(TMP, 'main', 'private'),
};
const EDGE = {
  data: path.join(TMP, 'edge', 'data'),
  uploads: path.join(TMP, 'edge', 'uploads'),
  private: path.join(TMP, 'edge', 'private'),
};
const MIGRATE = {
  data: path.join(TMP, 'migrate', 'data'),
  uploads: path.join(TMP, 'migrate', 'uploads'),
  private: path.join(TMP, 'migrate', 'private'),
};

const ADMIN_USER = 'admin';
const ADMIN_PASSWORD = 'Submit-Test-2026';
const MAX_UPLOAD_MB = 1;
const SUBMIT_MAX_MB = 1;

let checks = 0;
let failures = 0;

function record(name, ok, detail) {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      → ${detail}`}`);
}

function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then((value) => record(name, value !== false, value === false ? '返回 false' : ''))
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
    let body = options.body;
    if (body && !Buffer.isBuffer(body) && !(body instanceof FormData)) {
      body = JSON.stringify(body);
      if (!headers['content-type']) headers['content-type'] = 'application/json';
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

  patch(url, body, options) {
    return this.raw('PATCH', url, Object.assign({ body }, options));
  }

  delete(url, options) {
    return this.raw('DELETE', url, options);
  }
}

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

function startServer(port, dirs, env = {}) {
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT,
    env: Object.assign(
      {},
      process.env,
      {
        PORT: String(port),
        HOST: '127.0.0.1',
        DATA_DIR: dirs.data,
        UPLOADS_DIR: dirs.uploads,
        SUBMISSION_DIR: dirs.private,
        MAX_UPLOAD_MB: String(MAX_UPLOAD_MB),
        SUBMIT_MAX_MB: String(SUBMIT_MAX_MB),
        LOG_REQUESTS: '0',
      },
      env
    ),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs = [];
  child.stdout.on('data', (chunk) => logs.push(chunk.toString()));
  child.stderr.on('data', (chunk) => logs.push(chunk.toString()));
  return { child, logs };
}

async function waitForServer(base, timeoutMs = 60000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return true;
    } catch {
      /* not up yet */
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

function initAdmin(dirs) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [path.join(ROOT, 'scripts', 'init-admin.js'), '--username', ADMIN_USER, '--password', ADMIN_PASSWORD, '--data-dir', dirs.data],
      { cwd: ROOT, env: Object.assign({}, process.env, { UPLOADS_DIR: dirs.uploads }), stdio: 'ignore' }
    );
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`init-admin 退出码 ${code}`))));
  });
}

async function listDir(dir) {
  try {
    return await fsp.readdir(dir);
  } catch {
    return [];
  }
}

function exeBytes(seed = 'exe', size = 2048) {
  const head = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
  const body = Buffer.alloc(Math.max(8, size - head.length - seed.length), 0x62);
  return Buffer.concat([head, Buffer.from(seed, 'utf8'), body]);
}

function apkBytes(seed = 'apk', size = 2048) {
  const head = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00]);
  const body = Buffer.alloc(Math.max(8, size - head.length - seed.length), 0x61);
  return Buffer.concat([head, Buffer.from(seed, 'utf8'), body]);
}

function msiBytes(seed = 'msi', size = 2048) {
  const head = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const body = Buffer.alloc(Math.max(8, size - head.length - seed.length), 0x6d);
  return Buffer.concat([head, Buffer.from(seed, 'utf8'), body]);
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/** 拿投稿凭证；返回 token 与最新的客户端 cookie。 */
async function submitConfig(client) {
  const response = await client.get('/api/submit/config');
  assertEqual(response.status, 200, 'GET /api/submit/config 状态');
  return response.json;
}

/** 手工拼 multipart 请求体，便于构造越界/慢速请求。 */
function multipartBody(fields, files, boundary) {
  const chunks = [];
  for (const [key, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`, 'utf8'));
  }
  for (const item of files) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${item.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
        'utf8'
      )
    );
    chunks.push(item.buffer);
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return Buffer.concat(chunks);
}

/** 用原生 http 发一次 multipart 投稿，返回 {status, json, buffered}。 */
function rawSubmit(base, { fields, files = [], token, cookie, headers = {}, pathname = '/api/submissions' }) {
  const http = require('node:http');
  const boundary = '----test-' + crypto.randomBytes(8).toString('hex');
  const body = multipartBody(fields, files, boundary);
  const url = new URL(pathname, base);
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        headers: Object.assign(
          {
            'content-type': `multipart/form-data; boundary=${boundary}`,
            'content-length': body.length,
            'x-submit-token': token,
            ...(cookie ? { cookie } : {}),
          },
          headers
        ),
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          const buffered = Buffer.concat(chunks);
          let json = null;
          try {
            json = JSON.parse(buffered.toString('utf8'));
          } catch {
            json = null;
          }
          resolve({ status: response.statusCode, json, text: buffered.toString('utf8') });
        });
      }
    );
    request.on('error', reject);
    request.end(body);
  });
}

/** 慢速 chunked 投稿：先发一部分，保持连接，直到调用 finish() 或 abort()。 */
function slowChunkedSubmit(base, { fields, file, token, cookie, sendBytes }) {
  const http = require('node:http');
  const boundary = '----slow-' + crypto.randomBytes(8).toString('hex');
  const preamble = Buffer.from(
    Object.entries(fields)
      .map(([key, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`)
      .join('') +
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    'utf8'
  );
  const url = new URL('/api/submissions', base);
  let request;
  const responsePromise = new Promise((resolve, reject) => {
    request = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        headers: {
          'content-type': `multipart/form-data; boundary=${boundary}`,
          'transfer-encoding': 'chunked',
          'x-submit-token': token,
          ...(cookie ? { cookie } : {}),
        },
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          const buffered = Buffer.concat(chunks);
          let json = null;
          try {
            json = JSON.parse(buffered.toString('utf8'));
          } catch {
            json = null;
          }
          resolve({ status: response.statusCode, json, text: buffered.toString('utf8') });
        });
      }
    );
    request.on('error', (error) => {
      if (error.code === 'ECONNRESET' || error.code === 'EPIPE') resolve({ status: 0, json: null, text: error.code, aborted: true });
      else reject(error);
    });
  });
  request.write(preamble);
  request.write(file.buffer.subarray(0, Math.min(sendBytes, file.buffer.length)));
  return {
    response: responsePromise,
    finish() {
      request.write(file.buffer.subarray(Math.min(sendBytes, file.buffer.length)));
      request.end(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));
    },
    abort() {
      request.destroy();
    },
  };
}

/** 组成 multipart 表单并投稿。 */
function submissionForm(fields, file) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    form.append(key, String(value));
  }
  if (file) form.append('file', new Blob([file.buffer], { type: 'application/octet-stream' }), file.name);
  return form;
}

async function submit(client, token, fields, file, extraHeaders = {}) {
  // 本站只接收链接：正常投稿走 JSON；如果调用方传了 file，则刻意用 multipart 验证 410。
  if (file) {
    const form = submissionForm(fields, file);
    return client.raw('POST', '/api/submissions', {
      body: form,
      headers: Object.assign({ 'x-submit-token': token }, extraHeaders),
    });
  }
  return client.post('/api/submissions', fields, {
    headers: Object.assign({ 'x-submit-token': token }, extraHeaders),
  });
}

function websiteFields(overrides = {}) {
  return Object.assign(
    {
      type: 'website',
      name: '投稿验收站点',
      summary: '用于自动化验收的示例站点。',
      description: '这是一条隔离测试投稿。',
      url: 'https://example.org/acceptance',
      categorySlug: 'productivity',
      tags: '验收,示例',
      contactName: '验收员',
      contactEmail: 'accept@example.org',
      consent: '1',
    },
    overrides
  );
}

function softwareFields(overrides = {}) {
  return Object.assign(
    {
      type: 'software',
      name: '投稿验收工具',
      summary: '用于自动化验收的示例安装包。',
      description: '隔离测试用的占位安装包。',
      platform: 'windows',
      version: '1.0.0',
      categorySlug: 'system',
      tags: '验收',
      consent: '1',
    },
    overrides
  );
}

async function adminLogin(client) {
  const session = await client.get('/api/admin/session');
  // 未登录时后端只下发匿名 csrf cookie，登录用的令牌要与 cookie 一致（双提交）。
  const csrf = (session.json && session.json.csrfToken) || client.cookies.get('csrf') || '';
  const login = await client.post(
    '/api/admin/login',
    { username: ADMIN_USER, password: ADMIN_PASSWORD },
    { headers: { 'x-csrf-token': csrf } }
  );
  assertEqual(login.status, 200, '管理员登录状态');
  return login.json.csrfToken;
}

async function adminGet(client, csrf, url) {
  return client.get(url, { headers: { 'x-csrf-token': csrf } });
}

async function main() {
  await fsp.rm(TMP, { recursive: true, force: true });
  for (const dirs of [MAIN, EDGE, MIGRATE]) {
    await fsp.mkdir(dirs.data, { recursive: true });
    await fsp.mkdir(dirs.uploads, { recursive: true });
    await fsp.mkdir(dirs.private, { recursive: true });
  }
  await initAdmin(MAIN);

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const server = startServer(port, MAIN, { SUBMIT_RATE_MAX: '200', SUBMIT_QUOTA_MB: '6' });
  const up = await waitForServer(base);
  if (!up) {
    console.error('服务未能在超时内启动：');
    console.error(server.logs.join(''));
    process.exit(1);
  }

  const guest = new Client(base);
  const admin = new Client(base);

  try {
    // ---------- S1 投稿入口 ----------
    await check('S1 /submit 页面可匿名访问且带真实表单', async () => {
      const page = await guest.get('/submit');
      assertEqual(page.status, 200, '状态码');
      for (const id of ['sub-name', 'sub-summary', 'sub-description', 'sub-consent', 'submit-button']) {
        assert(page.text.includes(`id="${id}"`), `缺少控件 #${id}`);
      }
      assert(page.text.includes('company'), '缺少 honeypot 字段');
    });

    await check('S1 全站导航/页脚都能到达 /submit', async () => {
      for (const page of ['/', '/websites', '/software', '/about', '/resources/999']) {
        const response = await guest.get(page);
        assert(response.text.includes('href="/submit"'), `${page} 缺少投稿入口`);
      }
    });

    await check('S1 投稿配置接口下发 token 与上限、分类', async () => {
      const config = await submitConfig(guest);
      assert(typeof config.token === 'string' && config.token.length >= 16, 'token 长度不足');
      assert(config.maxFileMb === SUBMIT_MAX_MB, `maxFileMb 应为 ${SUBMIT_MAX_MB}`);
      assert(Array.isArray(config.categories) && config.categories.length >= 3, '分类列表为空');
      assert(guest.cookies.get('submit_token') === config.token, 'submit_token cookie 未下发');
    });

    // ---------- S2 匿名投稿 ----------
    let websiteCode = '';
    await check('S2 网站投稿保存但不出现在公开资源库', async () => {
      const config = await submitConfig(guest);
      const response = await submit(guest, config.token, websiteFields());
      assertEqual(response.status, 201, `投稿状态（${response.text.slice(0, 160)}）`);
      websiteCode = response.json.submission.code;
      assert(/^[0-9A-F]{18}$/.test(websiteCode), `回执编号格式异常：${websiteCode}`);
      assertEqual(response.json.submission.status, 'pending', '新投稿应为待审核');
      const list = await guest.get('/api/resources?type=website');
      assertEqual(list.json.total, 0, '待审核投稿不应出现在公开列表');
    });

    await check('S2 回执不提供公开查询接口', async () => {
      for (const url of ['/api/submissions', `/api/submissions/${websiteCode}`, '/api/submissions/1', '/api/submissions?code=' + websiteCode]) {
        const response = await guest.get(url);
        assertEqual(response.status, 404, `${url} 应 404`);
        assert(!response.text.includes('投稿验收站点'), `${url} 泄露了投稿内容`);
      }
    });

    await check('S2 访客不能写正式资源、管理文件或设置', async () => {
      const resource = await guest.post('/api/admin/resources', { type: 'website', name: 'x' });
      assertEqual(resource.status, 401, '资源写入应 401');
      const files = await guest.post('/api/admin/files?name=a.exe', Buffer.from('x'));
      assertEqual(files.status, 401, '文件写入应 401');
      const settings = await guest.put('/api/admin/settings', { siteName: 'x' });
      assertEqual(settings.status, 401, '设置写入应 401');
    });

    // ---------- S3 软件附件私有 ----------
    let softwareCode = '';
    let softwareFileBuffer = exeBytes('private', 3000);
    let softwarePrivateName = '';


    // ---------- S4 管理员审核 ----------
    let adminCsrf = '';
    await check('S4 投稿审核接口需要登录', async () => {
      for (const url of ['/api/admin/submissions', '/api/admin/submissions/1', '/api/admin/submissions/1/file']) {
        const response = await guest.get(url);
        assertEqual(response.status, 401, `${url} 未登录应 401`);
      }
    });

    await check('S4 登录后可见待审队列与私有联系方式', async () => {
      adminCsrf = await adminLogin(admin);
      const list = await adminGet(admin, adminCsrf, '/api/admin/submissions?status=pending');
      assertEqual(list.status, 200, '列表状态');
      assert(list.json.items.length >= 1, '待审核数量不足');
      assert(list.json.counts.pending >= 1, 'counts.pending 不正确');
      const website = list.json.items.find((item) => item.type === 'website');
      assert(website, '缺少网站投稿');
      assertEqual(website.contact.email, 'accept@example.org', '私有邮箱未返回给管理员');
      const json = JSON.stringify(list.json);
      assert(!json.includes(MAIN.private.replace(/\\/g, '\\\\')), '列表泄露了私有磁盘路径');
    });


    await check('S4 审核可编辑补充内容（PATCH 仅待审）', async () => {
      const list = await adminGet(admin, adminCsrf, '/api/admin/submissions?status=pending');
      const website = list.json.items.find((item) => item.type === 'website');
      const patched = await admin.patch(
        `/api/admin/submissions/${website.id}`,
        { summary: '管理员补充后的简介。' },
        { headers: { 'x-csrf-token': adminCsrf } }
      );
      assertEqual(patched.status, 200, `PATCH 状态（${patched.text.slice(0, 120)}）`);
      assertEqual(patched.json.submission.summary, '管理员补充后的简介。', '简介未更新');
    });

    await check('S4 待审列表分页可用（13 条稿件）', async () => {
      const config = await submitConfig(guest);
      for (let i = 1; i <= 13; i += 1) {
        const response = await submit(guest, config.token, websiteFields({ name: `批量投稿 ${String(i).padStart(2, '0')}` }));
        assert(response.status === 201, `第 ${i} 条投稿失败：${response.text.slice(0, 120)}`);
      }
      const page1 = await adminGet(admin, adminCsrf, '/api/admin/submissions?status=pending&pageSize=10');
      const page2 = await adminGet(admin, adminCsrf, '/api/admin/submissions?status=pending&pageSize=10&page=2');
      assertEqual(page1.json.items.length, 10, '第 1 页数量');
      assert(page1.json.total >= 14, `待审总数应 ≥14，实际 ${page1.json.total}`);
      assert(page2.json.items.length >= 4, '第 2 页数量');
      assert(page2.json.totalPages >= 2, 'totalPages 不正确');
    });


    await check('O5 Android 官方链接投稿批准后只落 Android 栏目且无附件', async () => {
      const config = await submitConfig(guest);
      const created = await submit(guest, config.token, softwareFields({
        name: '安卓官方链接验收',
        summary: '只提供官方下载地址的安卓应用。',
        description: '用来验证 Android 官方链接投稿的审批链路。',
        platform: 'android',
        url: 'https://example.org/android/official',
        tags: '验收, 安卓',
      }));
      assertEqual(created.status, 201, created.text.slice(0, 200));
      const code = created.json.submission.code;
      const list = await adminGet(admin, adminCsrf, '/api/admin/submissions?status=pending&pageSize=50');
      const target = list.json.items.find((item) => item.code === code);
      assert(target, '后台待审列表缺少该投稿');
      const approved = await admin.post(`/api/admin/submissions/${target.id}/approve`, {}, { headers: { 'x-csrf-token': adminCsrf } });
      assertEqual(approved.status, 200, approved.text.slice(0, 200));
      const published = await guest.get('/api/resources?type=software&platform=android&pageSize=50');
      const item = published.json.items.find((row) => row.name === '安卓官方链接验收');
      assert(item, 'Android 栏目缺少该条目');
      assertEqual(item.platform, 'android', '平台不是 android');
      assertEqual(item.officialUrl, 'https://example.org/android/official', '官方地址未沿用');
      assert(!item.file, '不应返回 file 字段');
      assert(!item.downloadUrl, '不应返回 downloadUrl 字段');
      const detail = await guest.get(`/api/resources/${item.id}`);
      assertEqual(detail.json.resource.officialUrl, 'https://example.org/android/official', '详情官方地址不一致');
      assert(!detail.json.resource.file, '详情不应返回附件');
    });

    await check('O5 Windows 官方链接投稿批准后只落 Windows 栏目且无附件', async () => {
      const config = await submitConfig(guest);
      const created = await submit(guest, config.token, softwareFields({
        name: 'Windows 官方链接验收',
        summary: '只提供官方下载地址的桌面软件。',
        description: '用来验证 Windows 官方链接投稿的审批链路。',
        platform: 'windows',
        url: 'https://example.org/windows/official',
      }));
      assertEqual(created.status, 201, created.text.slice(0, 200));
      const code = created.json.submission.code;
      const list = await adminGet(admin, adminCsrf, '/api/admin/submissions?status=pending&pageSize=50');
      const target = list.json.items.find((item) => item.code === code);
      assert(target, '后台待审列表缺少 Windows 投稿');
      const approved = await admin.post(`/api/admin/submissions/${target.id}/approve`, {}, { headers: { 'x-csrf-token': adminCsrf } });
      assertEqual(approved.status, 200, approved.text.slice(0, 200));
      const published = await guest.get('/api/resources?type=software&platform=windows&pageSize=50');
      const item = published.json.items.find((row) => row.name === 'Windows 官方链接验收');
      assert(item, 'Windows 栏目缺少该条目');
      assertEqual(item.platform, 'windows', '平台不是 windows');
      assertEqual(item.officialUrl, 'https://example.org/windows/official', '官方地址未沿用');
      assert(!item.file && !item.downloadUrl, '不应返回附件字段');
    });
    await check('S5 批准网站投稿后只创建一个已发布资源并落网站栏目', async () => {
      const list = await adminGet(admin, adminCsrf, '/api/admin/submissions?status=pending');
      const website = list.json.items.find((item) => item.code === websiteCode);
      const approved = await admin.post(`/api/admin/submissions/${website.id}/approve`, {}, { headers: { 'x-csrf-token': adminCsrf } });
      assertEqual(approved.status, 200, `批准状态（${approved.text.slice(0, 160)}）`);
      assertEqual(approved.json.submission.status, 'approved', '状态未变为 approved');
      assert(approved.json.submission.resourceId, '缺少 resourceId');
      const published = await guest.get('/api/resources?type=website');
      assertEqual(published.json.total, 1, '网站栏目应只有这一条');
      assertEqual(published.json.items[0].name, '投稿验收站点', '标题不一致');
      assertEqual(published.json.items[0].category.slug, 'productivity', '分类未沿用建议分类');
    });

    await check('S5 重复批准返回 409 且不重复创建', async () => {
      const list = await adminGet(admin, adminCsrf, '/api/admin/submissions?status=approved');
      const approved = list.json.items[0];
      const again = await admin.post(`/api/admin/submissions/${approved.id}/approve`, {}, { headers: { 'x-csrf-token': adminCsrf } });
      assertEqual(again.status, 409, '重复批准状态');
      const published = await guest.get('/api/resources?type=website');
      assertEqual(published.json.total, 1, '重复批准不应新增资源');
    });

    await check('S5 并发批准同一投稿只成功一次', async () => {
      const list = await adminGet(admin, adminCsrf, '/api/admin/submissions?status=pending&pageSize=50');
      const target = list.json.items.find((item) => item.type === 'website');
      const [a, b] = await Promise.all([
        admin.post(`/api/admin/submissions/${target.id}/approve`, {}, { headers: { 'x-csrf-token': adminCsrf } }),
        admin.post(`/api/admin/submissions/${target.id}/approve`, {}, { headers: { 'x-csrf-token': adminCsrf } }),
      ]);
      const statuses = [a.status, b.status].sort();
      assertEqual(statuses[0], 200, '应有一次成功');
      assertEqual(statuses[1], 409, '另一次应为 409');
      const published = await guest.get('/api/resources?type=website');
      assertEqual(published.json.total, 2, '并发批准不应产生重复条目');
    });




    await check('S6 已批准资源不受删除投稿影响（删除被拒绝）', async () => {
      const list = await adminGet(admin, adminCsrf, '/api/admin/submissions?status=approved&pageSize=50');
      const software = list.json.items.find((item) => item.type === 'software') || list.json.items[0];
      const beforeResources = await guest.get('/api/resources?type=software');
      const removed = await admin.delete(`/api/admin/submissions/${software.id}`, { headers: { 'x-csrf-token': adminCsrf } });
      assertEqual(removed.status, 409, '已批准投稿删除应 409');
      const published = await guest.get('/api/resources?type=software');
      assertEqual(published.json.total, beforeResources.json.total, '资源不应被删除');
    });

    // ---------- S5 拒绝与清理 ----------

    await check('S6 已拒绝投稿不能批准，可删除记录', async () => {
      // 先造一条待审稿并拒绝，确保这条用例不依赖其它用例的残留状态。
      const config = await submitConfig(guest);
      const created = await submit(guest, config.token, websiteFields({ name: '待拒绝的站点', description: '' }));
      assertEqual(created.status, 201, created.text.slice(0, 120));
      const pendingList = await adminGet(admin, adminCsrf, '/api/admin/submissions?status=pending&pageSize=50');
      const target = pendingList.json.items.find((item) => item.name === '待拒绝的站点');
      await admin.post(`/api/admin/submissions/${target.id}/reject`, { note: '用途与收录标准不符，抱歉。' }, { headers: { 'x-csrf-token': adminCsrf } });

      const list = await adminGet(admin, adminCsrf, '/api/admin/submissions?status=rejected');
      const rejected = list.json.items[0];
      const approve = await admin.post(`/api/admin/submissions/${rejected.id}/approve`, {}, { headers: { 'x-csrf-token': adminCsrf } });
      assertEqual(approve.status, 409, '已拒绝投稿批准应 409');
      const removed = await admin.delete(`/api/admin/submissions/${rejected.id}`, { headers: { 'x-csrf-token': adminCsrf } });
      assertEqual(removed.status, 200, `删除状态（${removed.text.slice(0, 120)}）`);
      const after = await adminGet(admin, adminCsrf, '/api/admin/submissions?status=rejected');
      assert(!after.json.items.some((item) => item.id === rejected.id), '删除后仍能查到');
    });

    // ---------- S6 鉴权 / CSRF / 控制字段 ----------

  /* ---------- O5：投稿只收官方链接（不再接收安装包） ----------
   * 替换关系：S3/S4/S5 的附件链路 → 「带文件投稿 410」「管理员上传端点 410」；
   * S8 的扩展名/魔数/配额/并发上传负例 → 「任何二进制在入口就被拒绝」。
   */
  await check('O5 带文件的投稿在入口被 410 拒绝', async () => {
    const config = await submitConfig(guest);
    const form = new FormData();
    form.set('type', 'software');
    form.set('name', '不应被受理的安装包');
    form.set('summary', '带文件投稿应当被拒绝。');
    form.set('url', 'https://example.com/not-accepted');
    form.set('consent', 'true');
    form.append('file', new Blob([new Uint8Array([0x4d, 0x5a, 0x90])], { type: 'application/octet-stream' }), 'bad.exe');
    const response = await guest.post('/api/submissions', form, { headers: { 'x-submit-token': config.token } });
    assertEqual(response.status, 410, response.text.slice(0, 200));
    assertEqual(response.json.error.code, 'UPLOAD_RETIRED');
  });

  await check('O5 管理员上传端点已下线（410）', async () => {
    const response = await admin.post('/api/admin/files?name=x.exe', Buffer.from('MZ'), {
      headers: { 'x-csrf-token': adminCsrf },
    });
    assertEqual(response.status, 410, response.text.slice(0, 200));
    assertEqual(response.json.error.code, 'UPLOAD_RETIRED');
  });


    await check('S7 管理接口需要 CSRF token', async () => {
      const response = await admin.post('/api/admin/submissions/1/approve', {});
      assertEqual(response.status, 403, '缺少 CSRF 应 403');
    });

    await check('S7 投稿不能注入管理字段', async () => {
      const config = await submitConfig(guest);
      const response = await submit(
        guest,
        config.token,
        websiteFields({ name: '注入尝试', status: 'published', featured: '1', reviewer: 'admin', resourceId: '1' })
      );
      assertEqual(response.status, 400, '控制字段应被拒绝');
      const listed = await adminGet(admin, adminCsrf, '/api/admin/submissions?status=pending&pageSize=50');
      assert(!listed.json.items.some((item) => item.name === '注入尝试'), '注入投稿不应落库');
    });

    await check('S7 跨站来源投稿被拒绝', async () => {
      const config = await submitConfig(guest);
      const response = await submit(guest, config.token, websiteFields({ name: '跨站尝试' }), null, {
        origin: 'https://evil.example',
        referer: 'https://evil.example/form',
      });
      assertEqual(response.status, 403, '跨站应 403');
      assert(response.json && response.json.error.code === 'CROSS_ORIGIN_SUBMISSION', '错误码不正确');
    });

    await check('S7 缺少或错误 token 被拒绝', async () => {
      const config = await submitConfig(guest);
      const missing = await submit(guest, '', websiteFields({ name: '无 token' }), null);
      assertEqual(missing.status, 403, '缺少 token 应 403');
      const wrong = await submit(guest, 'deadbeef'.repeat(4), websiteFields({ name: '错 token' }), null);
      assertEqual(wrong.status, 403, '错误 token 应 403');
      assert(config.token, '配置 token 缺失');
    });

    // ---------- S7 文件校验 / 限速 / 配额 ----------




    // ---------- S8 独立边缘实例：限速与配额 ----------
    const edgePort = await freePort();
    const edgeBase = `http://127.0.0.1:${edgePort}`;
    const edgeServer = startServer(edgePort, EDGE, { SUBMIT_RATE_MAX: '3', SUBMIT_QUOTA_MB: '1' });
    const edgeUp = await waitForServer(edgeBase);
    await check('S8 独立实例启动成功（限速 3 次/小时，配额 1MiB）', async () => {
      assert(edgeUp, '边缘实例未启动');
    });

    if (edgeUp) {
      const edgeGuest = new Client(edgeBase);
      await check('S8 同一 IP 第 4 次投稿返回 429 并带 Retry-After', async () => {
        for (let i = 1; i <= 3; i += 1) {
          const config = await submitConfig(edgeGuest);
          const response = await submit(edgeGuest, config.token, websiteFields({ name: `限速样例 ${i}` }));
          assertEqual(response.status, 201, `第 ${i} 次投稿应成功（${response.text.slice(0, 120)}）`);
        }
        const config = await submitConfig(edgeGuest);
        const blocked = await submit(edgeGuest, config.token, websiteFields({ name: '第 4 次' }));
        assertEqual(blocked.status, 429, '第 4 次应 429');
        assert(Number(blocked.headers.get('retry-after')) > 0, '缺少 Retry-After');
        assert(blocked.json.error.code === 'SUBMISSION_RATE_LIMITED', '错误码不正确');
      });

      await check('S8 伪造 X-Forwarded-For 无法绕过限速', async () => {
        const config = await submitConfig(edgeGuest);
        const spoofed = await submit(edgeGuest, config.token, websiteFields({ name: '伪造 IP' }), null, {
          'x-forwarded-for': '203.0.113.9',
        });
        assertEqual(spoofed.status, 429, '伪造 IP 仍应 429');
      });

    }
    // ---------- S8 慢速 chunked 并发 / 配额预留 / 断开释放 / busboy 限制 ----------
    const concPort = await freePort();
    const concBase = `http://127.0.0.1:${concPort}`;
    const concDirs = {
      data: path.join(TMP, 'conc', 'data'),
      uploads: path.join(TMP, 'conc', 'uploads'),
      private: path.join(TMP, 'conc', 'private'),
    };
    for (const dir of Object.values(concDirs)) await fsp.mkdir(dir, { recursive: true });
    const concServer = startServer(concPort, concDirs, {
      SUBMIT_RATE_MAX: '200',
      SUBMIT_QUOTA_MB: '6',
      SUBMIT_MAX_MB: '1',
      SUBMIT_CONCURRENCY: '2',
    });
    try {
      const concUp = await waitForServer(concBase);


    } finally {
      await stopServer(concServer);
    }

    const limitPort = await freePort();
    const limitBase = `http://127.0.0.1:${limitPort}`;
    const limitDirs = {
      data: path.join(TMP, 'limits', 'data'),
      uploads: path.join(TMP, 'limits', 'uploads'),
      private: path.join(TMP, 'limits', 'private'),
    };
    for (const dir of Object.values(limitDirs)) await fsp.mkdir(dir, { recursive: true });
    const limitServer = startServer(limitPort, limitDirs, {
      SUBMIT_RATE_MAX: '200',
      SUBMIT_QUOTA_MB: '6',
      SUBMIT_MAX_MB: '2',
      SUBMIT_MAX_FIELDS: '30',
      SUBMIT_MAX_PARTS: '5',
    });
    try {
      const limitUp = await waitForServer(limitBase);



    } finally {
      await stopServer(limitServer);
    }

    await stopServer(edgeServer);

    // ---------- S9 添加式迁移 ----------
    await check('S9 旧库升级：保留管理员、资源、附件，新增 submissions 表', async () => {
      const { DatabaseSync } = require('node:sqlite');
      const legacyDb = path.join(MIGRATE.data, 'shiyong.db');
      await fsp.mkdir(MIGRATE.uploads, { recursive: true });
      // 手工造一个“第一版”库：没有 submissions 表，user_version = 1。
      const legacy = new DatabaseSync(legacyDb);
      legacy.exec(`
        CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')));
        CREATE TABLE admins (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
        CREATE TABLE sessions (id TEXT PRIMARY KEY, admin_id INTEGER NOT NULL, csrf TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
        CREATE TABLE files (id TEXT PRIMARY KEY, original_name TEXT NOT NULL, stored_name TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, ext TEXT NOT NULL, mime TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
        CREATE TABLE resources (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, name TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', url TEXT, platform TEXT, version TEXT, category_id INTEGER, tags TEXT NOT NULL DEFAULT '[]', featured INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'draft', file_id TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
        PRAGMA user_version = 1;
      `);
      const now = new Date().toISOString();
      legacy.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('siteName', '旧库站点');
      legacy.prepare('INSERT INTO categories (name, slug, sort_order) VALUES (?, ?, ?)').run('系统工具', 'system', 10);
      legacy.prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)').run('legacy-admin', 'scrypt$16384$8$1$deadbeef$deadbeef');
      legacy
        .prepare('INSERT INTO resources (type, name, summary, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('website', '旧库站点条目', '迁移前的资源', 'published', now, now);
      legacy.close();

      const migratePort = await freePort();
      const migrateBase = `http://127.0.0.1:${migratePort}`;
      const migrateServer = startServer(migratePort, MIGRATE, { SUBMIT_RATE_MAX: '50' });
      try {
        const ok = await waitForServer(migrateBase);
        assert(ok, '迁移实例未启动');
        const upgraded = new DatabaseSync(legacyDb);
        const version = upgraded.prepare('PRAGMA user_version').get();
        const table = upgraded.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='submissions'").get();
        const resourceColumns = upgraded.prepare('PRAGMA table_info(resources)').all().map((row) => row.name);
        const admins = upgraded.prepare('SELECT username FROM admins').all();
        const resources = upgraded.prepare('SELECT name FROM resources').all();
        const settings = upgraded.prepare('SELECT value FROM settings WHERE key = ?').get('siteName');
        upgraded.close();
        assert(table, '未创建 submissions 表');
        assertEqual(version.user_version, 15, 'user_version 未升级');
        for (const column of [
          'official_url',
          'tutorial_url',
          'tutorial_title',
          'tutorial_author',
          'tutorial_likes',
          'tutorial_checked_at',
          'version_source',
          'tutorial_kind',
        ]) {
          assert(resourceColumns.includes(column), `resources 缺新列 ${column}`);
        }
        assertEqual(admins.length, 1, '原有管理员丢失');
        assertEqual(admins[0].username, 'legacy-admin', '管理员账号被改写');
        assertEqual(resources.length, 1, '原有资源丢失');
        assertEqual(settings.value, '旧库站点', '原有设置丢失');
        const client = new Client(migrateBase);
        const page = await client.get('/api/resources');
        assertEqual(page.json.total, 1, '迁移后公开资源数量');
        const submitPage = await client.get('/submit');
        assertEqual(submitPage.status, 200, '迁移后投稿页不可用');
      } finally {
        await stopServer(migrateServer);
      }
    });

    // ---------- S10 文档 ----------
    await check('S10 README 记录投稿功能、环境变量与测试命令', async () => {
      const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
      assert(readme.includes('/submit'), 'README 未提到 /submit');
      assert(readme.includes('SUBMIT_MAX_MB'), 'README 未记录 SUBMIT_MAX_MB');
      assert(readme.includes('SUBMIT_QUOTA_MB'), 'README 未记录 SUBMIT_QUOTA_MB');
      assert(readme.includes('submission-tests.js'), 'README 未记录投稿测试');
      const envSample = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
      assert(envSample.includes('SUBMIT_MAX_MB'), '.env.example 未记录 SUBMIT_MAX_MB');
      assert(envSample.includes('SUBMISSION_DIR'), '.env.example 未记录 SUBMISSION_DIR');
    });
  } finally {
    await stopServer(server);
  }

  console.log(`\n== 结果：${checks - failures}/${checks} 通过，${failures} 失败 ==`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
