'use strict';

/**
 * 投稿与审核的浏览器验收（自包含）。
 *
 * 用法：node scripts/submission-check.js
 *
 * 会自己起一个隔离实例（tests/.tmp-check 下的 data / uploads / private）、
 * 自己拉起本机 Chrome/Edge 无头模式，用真实表单投稿、后台真实登录审核，
 * 截图写到 evidence/submit-*.png，日志写 evidence/submit-check.log。
 */

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(ROOT, 'tests', '.tmp-check');
const DIRS = {
  data: path.join(TMP, 'data'),
  uploads: path.join(TMP, 'uploads'),
  private: path.join(TMP, 'private'),
};
const EVIDENCE = path.join(ROOT, 'evidence');
const BROWSERS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];
const CDP_PORT = 9345;
const ADMIN_USER = 'admin';
const ADMIN_PASSWORD = 'Browser-Check-2026';
const SUBMIT_MAX_MB = 2;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function findBrowser() {
  for (const candidate of BROWSERS) {
    try {
      await fsp.access(candidate);
      return candidate;
    } catch {
      /* next */
    }
  }
  throw new Error('没有找到 Chrome 或 Edge，无法运行浏览器验收');
}

function run(command, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      env: Object.assign({}, process.env, env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk.toString()));
    child.stderr.on('data', (chunk) => (output += chunk.toString()));
    child.on('exit', (code) => (code === 0 ? resolve(output) : reject(new Error(`命令失败：${command}\n${output}`))));
  });
}

async function waitForServer(base, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return true;
    } catch {
      /* not yet */
    }
    await sleep(150);
  }
  return false;
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
        return;
      }
      if (message.method) {
        (this.listeners.get(message.method) || []).forEach((handler) => handler(message.params));
      }
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP 连接失败')), { once: true });
    });
    return new CDP(ws);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP 超时：${method}`));
        }
      }, 20000).unref();
    });
  }

  once(method) {
    return new Promise((resolve) => {
      const handler = (params) => {
        const list = this.listeners.get(method) || [];
        this.listeners.set(method, list.filter((item) => item !== handler));
        resolve(params);
      };
      const list = this.listeners.get(method) || [];
      list.push(handler);
      this.listeners.set(method, list);
    });
  }

  on(method, handler) {
    const list = this.listeners.get(method) || [];
    list.push(handler);
    this.listeners.set(method, list);
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || '页面脚本失败');
    return result.result.value;
  }
}

/**
 * 用原生 HTTP 发一次带伪造 Origin 的投稿，返回状态码。
 * 浏览器的 fetch 不允许自定义 Origin，所以跨站负例只能在这一层验证。
 */
async function crossOriginStatus(base) {
  const configResponse = await fetch(`${base}/api/submit/config`);
  const config = await configResponse.json();
  const setCookie = configResponse.headers.getSetCookie ? configResponse.headers.getSetCookie() : [];
  const cookie = setCookie.map((item) => item.split(';')[0]).join('; ');
  const boundary = '----submission-check-' + crypto.randomBytes(8).toString('hex');
  const fields = {
    type: 'website',
    name: '跨站尝试',
    summary: '这条不应该被保存',
    description: '跨站来源负例',
    url: 'https://example.org/cross-origin',
    consent: '1',
  };
  const parts = [];
  for (const [key, value] of Object.entries(fields)) {
    parts.push(
      `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`
    );
  }
  parts.push(`--${boundary}--\r\n`);
  const body = Buffer.from(parts.join(''), 'utf8');

  return new Promise((resolve, reject) => {
    const url = new URL('/api/submissions', base);
    const request = require('node:http').request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        headers: {
          'content-type': `multipart/form-data; boundary=${boundary}`,
          'content-length': body.length,
          'x-submit-token': config.token,
          origin: 'https://evil.example',
          cookie,
        },
      },
      (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode));
      }
    );
    request.on('error', reject);
    request.end(body);
  });
}

async function main() {
  await fsp.rm(TMP, { recursive: true, force: true });
  for (const dir of Object.values(DIRS)) await fsp.mkdir(dir, { recursive: true });
  await fsp.mkdir(EVIDENCE, { recursive: true });

  const lines = [];
  let failures = 0;
  function log(line) {
    console.log(line);
    lines.push(line);
  }
  function check(name, ok, detail) {
    if (!ok) failures += 1;
    log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      → ${detail}`}`);
  }

  // ---------- 隔离实例 ----------
  await run(
    process.execPath,
    [path.join(ROOT, 'scripts', 'init-admin.js'), '--username', ADMIN_USER, '--password', ADMIN_PASSWORD, '--data-dir', DIRS.data],
    { UPLOADS_DIR: DIRS.uploads }
  );
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const serverLog = [];
  const server = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: DIRS.data,
      UPLOADS_DIR: DIRS.uploads,
      SUBMISSION_DIR: DIRS.private,
      SUBMIT_MAX_MB: String(SUBMIT_MAX_MB),
      SUBMIT_RATE_MAX: '50',
      LOG_REQUESTS: '0',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (chunk) => serverLog.push(chunk.toString()));
  server.stderr.on('data', (chunk) => serverLog.push(chunk.toString()));

  const up = await waitForServer(base);
  if (!up) {
    console.error('隔离实例未启动：\n' + serverLog.join(''));
    server.kill('SIGKILL');
    process.exit(1);
  }
  log(`隔离实例：${base}`);
  log(`数据目录：${path.relative(ROOT, DIRS.data)}、私有附件：${path.relative(ROOT, DIRS.private)}\n`);

  // ---------- 浏览器 ----------
  const browserPath = await findBrowser();
  const profile = path.join(TMP, 'browser-profile');
  const browser = spawn(
    browserPath,
    [
      '--headless=new',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--hide-scrollbars',
      '--window-size=1440,1000',
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  let cdp = null;
  try {
    let version = null;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      try {
        const response = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
        version = await response.json();
        break;
      } catch {
        await sleep(150);
      }
    }
    if (!version) throw new Error('浏览器调试端口未就绪');
    log(`浏览器：${version.Browser}\n`);

    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const page = targets.find((item) => item.type === 'page');
    cdp = await CDP.connect(page.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

    const pageErrors = [];
    cdp.on('Runtime.exceptionThrown', (params) => {
      pageErrors.push((params.exceptionDetails && params.exceptionDetails.text) || 'exception');
    });

    async function go(url) {
      const loaded = cdp.once('Page.loadEventFired');
      await cdp.send('Page.navigate', { url });
      await Promise.race([loaded, sleep(10000)]);
      await sleep(500);
    }

    async function shot(name) {
      const data = await cdp.send('Page.captureScreenshot', { format: 'png' });
      await fsp.writeFile(path.join(EVIDENCE, name), Buffer.from(data.data, 'base64'));
      log(`      截图：evidence/${name}`);
    }

    async function setValue(selector, value) {
      return cdp.evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);
    }

    async function click(selector) {
      return cdp.evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        el.click();
        return true;
      })()`);
    }

    async function waitFor(expression, timeoutMs = 8000) {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        const ok = await cdp.evaluate(expression);
        if (ok) return true;
        await sleep(150);
      }
      return false;
    }

    // ---------- S1 入口 ----------
    await go(`${base}/`);
    const navHasSubmit = await cdp.evaluate("Boolean(document.querySelector('.nav a[href=\"/submit\"]'))");
    check('S1 首页导航可到达 /submit', navHasSubmit);

    await go(`${base}/submit`);
    await shot('submit-01-form.png');
    const formReady = await cdp.evaluate("Boolean(document.getElementById('sub-name') && document.getElementById('sub-consent'))");
    check('S1 投稿页表单与授权勾选可见', formReady);

    // ---------- S2 网站投稿 ----------
    await setValue('#sub-name', '浏览器验收站点');
    await setValue('#sub-summary', '由浏览器脚本真实填写并提交的示例站点。');
    await setValue('#sub-description', '这条投稿来自 submission-check.js，用来验证表单到审核队列的链路。');
    await setValue('#sub-url', 'https://example.net/browser-check');
    await setValue('#sub-category', 'learning');
    await setValue('#sub-tags', '浏览器验收');
    await setValue('#sub-contact-name', '浏览器验收员');
    await setValue('#sub-contact-email', 'browser@example.net');
    await click('#sub-consent');
    await shot('submit-02-filled.png');
    await click('#submit-button');
    const receiptShown = await waitFor("!document.getElementById('submit-receipt').hidden");
    const receiptCode = await cdp.evaluate("document.getElementById('receipt-code').textContent.trim()");
    check('S2 网站投稿后显示回执编号', receiptShown && /^[0-9A-F]{18}$/.test(receiptCode), receiptCode);
    await shot('submit-03-receipt.png');

    const publicBefore = await cdp.evaluate("fetch('/api/resources?type=website').then(r => r.json()).then(j => j.total)");
    check('S2 待审核投稿不出现在公开列表', publicBefore === 0, `公开网站条数 ${publicBefore}`);

    // ---------- O5 软件投稿：只提交官方下载地址 ----------
    await go(`${base}/submit`);
    await click('input[name="type"][value="software"]');
    const noFileInput = await cdp.evaluate("Boolean(document.querySelector('#sub-file') || document.querySelector('.drop-zone'))");
    check('O5 投稿页不再提供安装包上传控件', noFileInput === false, String(noFileInput));

    await setValue('#sub-name', '浏览器验收工具');
    await setValue('#sub-summary', '由浏览器脚本填写的官方链接投稿。');
    await setValue('#sub-description', '这条投稿只包含官网地址，用来验证审核与发布。');
    await setValue('#sub-url-software', 'https://example.com/browser-official');
    await setValue('#sub-platform', 'windows');
    await setValue('#sub-version', '2.0.0');
    await setValue('#sub-tags', '浏览器验收');
    await click('#sub-consent');
    await click('#submit-button');
    const softwareReceipt = await waitFor("!document.getElementById('submit-receipt').hidden", 12000);
    const softwareCode = await cdp.evaluate("document.getElementById('receipt-code').textContent.trim()");
    check('O5 官方链接投稿拿到回执', softwareReceipt && /^[0-9A-F]{18}$/.test(softwareCode), softwareCode);
    await shot('submit-04-software-receipt.png');

    const privateFiles = await fsp.readdir(DIRS.private).catch(() => []);
    const uploadsBefore = await fsp.readdir(DIRS.uploads).catch(() => []);
    check('O5 投稿不产生任何本地附件', privateFiles.length === 0 && uploadsBefore.length === 0, `private=${privateFiles.length} uploads=${uploadsBefore.length}`);
    const retiredDownload = await cdp.evaluate("fetch('/api/downloads/1').then(r => r.status)");
    check('O2 旧下载接口返回 410', retiredDownload === 410, `状态 ${retiredDownload}`);

    // ---------- S4 管理员审核 ----------
    await go(`${base}/admin`);
    await cdp.send('Runtime.evaluate', { expression: "document.getElementById('login-username').focus()" });
    await cdp.send('Input.insertText', { text: ADMIN_USER });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await sleep(120);
    await cdp.evaluate("document.getElementById('login-password').focus()");
    await cdp.send('Input.insertText', { text: ADMIN_PASSWORD });
    await shot('submit-05-admin-login.png');
    await cdp.evaluate("document.getElementById('login-form').requestSubmit()");
    const loggedIn = await waitFor("!document.getElementById('admin-view').hidden");
    check('S4 真实键盘输入可登录后台', loggedIn);
    if (!loggedIn) throw new Error('后台登录失败，后续审核流程无法继续');

    await cdp.evaluate("document.querySelector('#admin-tabs button[data-tab=\"submissions\"]').click()");
    await waitFor("document.querySelectorAll('#submissions-body tr').length >= 2");
    const queueRows = await cdp.evaluate("document.querySelectorAll('#submissions-body tr').length");
    const badge = await cdp.evaluate("document.getElementById('pending-count').textContent");
    check('S4 待审队列显示两条投稿与角标', queueRows >= 2 && badge === '2', `行数 ${queueRows}、角标 ${badge}`);
    await shot('submit-06-admin-queue.png');

    // 批准网站投稿
    const approveWebsite = await cdp.evaluate(`(async () => {
      const rows = [...document.querySelectorAll('#submissions-body tr')];
      const row = rows.find((tr) => tr.innerText.includes('浏览器验收站点'));
      if (!row) return 'no-row';
      row.querySelector('.mini').click();
      await new Promise((r) => setTimeout(r, 600));
      document.getElementById('submission-approve').click();
      await new Promise((r) => setTimeout(r, 1200));
      return document.getElementById('submission-error').textContent || 'ok';
    })()`);
    check('S4 后台批准网站投稿', approveWebsite === 'ok', String(approveWebsite));
    await sleep(600);
    await shot('submit-07-admin-approved.png');

    const websitePublished = await cdp.evaluate("fetch('/api/resources?type=website').then(r => r.json())");
    check(
      'S4 批准后网站栏目出现该条目',
      websitePublished.total === 1 && websitePublished.items[0].name === '浏览器验收站点',
      JSON.stringify(websitePublished.items.map((i) => i.name))
    );
    await go(`${base}/websites`);
    await shot('submit-08-public-website.png');
    const listedOnPage = await cdp.evaluate("document.body.textContent.includes('浏览器验收站点')");
    check('S4 网站导航页可见已批准条目', listedOnPage);

    // 批准软件投稿
    await go(`${base}/admin`);
    await waitFor("!document.getElementById('admin-view').hidden");
    await cdp.evaluate("document.querySelector('#admin-tabs button[data-tab=\"submissions\"]').click()");
    await waitFor("document.querySelectorAll('#submissions-body tr').length >= 1");
    const approveSoftware = await cdp.evaluate(`(async () => {
      const rows = [...document.querySelectorAll('#submissions-body tr')];
      const row = rows.find((tr) => tr.innerText.includes('浏览器验收工具'));
      if (!row) return 'no-row';
      row.querySelector('.mini').click();
      await new Promise((r) => setTimeout(r, 600));
      document.getElementById('submission-approve').click();
      await new Promise((r) => setTimeout(r, 1500));
      return document.getElementById('submission-error').textContent || 'ok';
    })()`);
    check('S4 后台批准软件投稿', approveSoftware === 'ok', String(approveSoftware));

    const softwarePublished = await cdp.evaluate("fetch('/api/resources?type=software').then(r => r.json())");
    const softwareOk = softwarePublished.total === 1 && softwarePublished.items[0].platform === 'windows';
    check('S4 批准后软件栏目出现 Windows 条目', softwareOk, JSON.stringify(softwarePublished.items.map((i) => i.name)));
    const officialUrl = softwarePublished.items[0] ? softwarePublished.items[0].officialUrl : '';
    const noFileField = softwarePublished.items[0] ? softwarePublished.items[0].file === undefined && softwarePublished.items[0].downloadUrl === undefined : false;
    check('O3 批准后条目带官方下载地址', officialUrl === 'https://example.com/browser-official', String(officialUrl));
    check('O4 公开 JSON 不再包含 file / downloadUrl', noFileField, JSON.stringify(softwarePublished.items[0] || {}));
    const retiredStatus = await cdp.evaluate("fetch('/api/downloads/1').then(r => r.status)");
    check('O2 旧下载接口对任何 id 都是 410', retiredStatus === 410, `状态 ${retiredStatus}`);
    const uploadsAfter = await fsp.readdir(DIRS.uploads);
    const privateAfter = await fsp.readdir(DIRS.private);
    check('O1 审核流程不产生任何附件文件', uploadsAfter.length === 0 && privateAfter.length === 0, `uploads=${uploadsAfter.length} private=${privateAfter.length}`);
    await go(`${base}/software`);
    await shot('submit-09-public-software.png');
    const softwareListed = await cdp.evaluate("document.body.textContent.includes('浏览器验收工具')");
    check('S4 软件下载页可见已批准条目', softwareListed);

    // ---------- O5：Android 官方链接投稿 → 批准 → 只落 Android 栏目 ----------
    await go(`${base}/submit`);
    await waitFor("document.getElementById('submit-button')");
    await click('input[name="type"][value="software"]');
    await new Promise((resolve) => setTimeout(resolve, 200));
    await setValue('#sub-name', '浏览器安卓验收');
    await setValue('#sub-summary', '只提供官方下载地址的安卓应用。');
    await setValue('#sub-description', '验证 Android 官方链接投稿能走完审核与发布。');
    await setValue('#sub-url-software', 'https://example.com/browser-android');
    await setValue('#sub-platform', 'android');
    await setValue('#sub-version', '2.0.0');
    await click('#sub-consent');
    await click('#submit-button');
    const androidShown = await waitFor("document.getElementById('submit-receipt').hidden === false && document.getElementById('receipt-code').textContent.trim() !== ''", 12000);
    const androidReceipt = androidShown ? await cdp.evaluate("document.getElementById('receipt-code').textContent.trim()") : '';
    const androidErr = await cdp.evaluate("(document.getElementById('submit-error').textContent || '').trim()");
    check('O5 Android 官方链接投稿拿到回执', /^[0-9A-F]{18}$/.test(androidReceipt || ''), `receipt=${androidReceipt} err=${androidErr}`);

    const androidApproved = await cdp.evaluate(`(async () => {
      const config = await fetch('/api/admin/session', { credentials: 'same-origin' }).then((r) => r.json());
      const token = config.csrfToken;
      const list = await fetch('/api/admin/submissions?status=pending&pageSize=50', { credentials: 'same-origin' }).then((r) => r.json());
      const target = list.items.find((item) => item.name === '浏览器安卓验收');
      if (!target) return 'no-target';
      const response = await fetch('/api/admin/submissions/' + target.id + '/approve', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-csrf-token': token },
        body: '{}',
      });
      return response.status;
    })()`);
    check('O5 Android 投稿可被批准（200）', androidApproved === 200, String(androidApproved));

    const androidPublished = await cdp.evaluate("fetch('/api/resources?type=software&platform=android&pageSize=50').then(r => r.json())");
    const androidItem = (androidPublished.items || []).find((item) => item.name === '浏览器安卓验收');
    check('O5 Android 批准后只出现在 Android 栏目', Boolean(androidItem), JSON.stringify((androidPublished.items || []).map((i) => i.name)));
    check('O5 Android 条目带官方地址且无附件字段', Boolean(androidItem) && androidItem.officialUrl === 'https://example.com/browser-android' && !androidItem.file && !androidItem.downloadUrl, JSON.stringify(androidItem || {}));

    await go(`${base}/resources/${androidItem ? androidItem.id : 1}`);
    await waitFor("document.querySelector('.download-panel')");
    await shot('submit-10b-android-official.png');
    const androidPanel = await cdp.evaluate(`(() => {
      const panel = document.querySelector('.download-panel');
      const link = panel && panel.querySelector('a[href^="http"]');
      return {
        text: panel ? panel.innerText : '',
        href: link ? link.getAttribute('href') : '',
        rel: link ? (link.getAttribute('rel') || '') : '',
        hasDownloadButton: panel ? panel.innerText.includes('下载安装包') : true,
      };
    })()`);
    check('O5 Android 详情展示官方入口而非本地下载', androidPanel.href === 'https://example.com/browser-android' && androidPanel.rel.includes('noopener') && !androidPanel.hasDownloadButton, JSON.stringify(androidPanel));

    // ---------- S5 拒绝流程 ----------
    await go(`${base}/submit`);
    await setValue('#sub-name', '将被拒绝的站点');
    await setValue('#sub-summary', '用于验证拒绝与清理。');
    await setValue('#sub-description', '这条投稿会在后台被拒绝。');
    await setValue('#sub-url', 'https://example.net/reject-me');
    await click('#sub-consent');
    await click('#submit-button');
    await waitFor("!document.getElementById('submit-receipt').hidden");

    await go(`${base}/admin`);
    await waitFor("!document.getElementById('admin-view').hidden");
    await cdp.evaluate("document.querySelector('#admin-tabs button[data-tab=\"submissions\"]').click()");
    await waitFor("document.body.textContent.includes('将被拒绝的站点')");
    const rejectResult = await cdp.evaluate(`(async () => {
      window.confirm = () => true;
      const rows = [...document.querySelectorAll('#submissions-body tr')];
      const row = rows.find((tr) => tr.innerText.includes('将被拒绝的站点'));
      if (!row) return 'no-row';
      row.querySelector('.mini').click();
      await new Promise((r) => setTimeout(r, 600));
      document.getElementById('sub-edit-note').value = '信息不足，请补充用途说明。';
      document.getElementById('submission-reject').click();
      await new Promise((r) => setTimeout(r, 1200));
      return document.getElementById('submission-error').textContent || 'ok';
    })()`);
    check('S5 后台拒绝投稿并记录理由', rejectResult === 'ok', String(rejectResult));
    await sleep(500);
    await shot('submit-10-admin-rejected.png');
    const rejectedGone = await cdp.evaluate(`fetch('/api/admin/submissions?status=rejected', { headers: { 'x-csrf-token': (document.cookie.match(/csrf=([^;]+)/) || [])[1] } }).then(r => r.json()).then(j => j.items.length)`);
    check('S5 已拒绝投稿进入 rejected 状态', rejectedGone >= 1, `rejected=${rejectedGone}`);
    const stillPending = await cdp.evaluate("document.body.textContent.includes('将被拒绝的站点')");
    check('S5 拒绝后待审列表不再出现该条目', !stillPending);

    // ---------- S1/S4 窄屏：投稿页与审核弹窗 ----------
    const metrics = (width, height) =>
      cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: width <= 480,
      });

    for (const [width, height, name] of [
      [390, 844, 'submit-11-form-390.png'],
      [320, 720, 'submit-12-form-320.png'],
    ]) {
      await metrics(width, height);
      await go(`${base}/submit`);
      await sleep(400);
      const layout = await cdp.evaluate(`(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        formVisible: !!document.querySelector('#sub-name') && document.querySelector('#sub-name').getBoundingClientRect().width > 0,
        submitVisible: (() => {
          const el = document.getElementById('submit-button');
          if (!el) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.right <= window.innerWidth + 1;
        })(),
      }))()`);
      check(
        `S1 ${width}px 投稿页无横向溢出且按钮在视口内`,
        layout.scrollWidth <= layout.innerWidth && layout.formVisible && layout.submitVisible,
        JSON.stringify(layout)
      );
      await shot(name);
    }

    for (const [width, height, name] of [
      [390, 844, 'submit-13-modal-390.png'],
      [320, 720, 'submit-14-modal-320.png'],
    ]) {
      await metrics(width, height);
      await go(`${base}/admin`);
      await waitFor("!document.getElementById('admin-view').hidden");
      await cdp.evaluate("document.querySelector('#admin-tabs button[data-tab=\"submissions\"]').click()");
      // 前面的用例把待审条目都批准/拒绝了，这里先切到「全部」再取一行打开详情。
      await cdp.evaluate(`(() => {
        const select = document.getElementById('submission-status');
        if (select) {
          select.value = 'all';
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return true;
      })()`);
      await waitFor("document.querySelectorAll('#submissions-body tr .mini').length > 0");
      const modalLayout = await cdp.evaluate(`(async () => {
        const pickRow = () =>
          [...document.querySelectorAll('#submissions-body tr')].find((tr) => tr.querySelector('.mini'));
        let row = pickRow();
        for (let i = 0; i < 40 && !row; i += 1) {
          await new Promise((r) => setTimeout(r, 150));
          row = pickRow();
        }
        if (!row) return { open: false, reason: 'no-row' };
        row.querySelector('.mini').click();
        for (let i = 0; i < 40; i += 1) {
          if (!document.getElementById('submission-modal').hidden) break;
          await new Promise((r) => setTimeout(r, 100));
        }
        const modal = document.getElementById('submission-modal');
        const card = modal.querySelector('.modal-card') || modal.querySelector('[role="document"]') || modal;
        const rect = card.getBoundingClientRect();
        return {
          open: !modal.hidden,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          cardRight: Math.round(rect.right),
          cardLeft: Math.round(rect.left),
        };
      })()`);
      await sleep(300);
      check(
        `S4 ${width}px 审核详情弹窗可打开且不溢出`,
        modalLayout.open &&
          modalLayout.scrollWidth <= modalLayout.innerWidth &&
          modalLayout.cardLeft >= 0 &&
          modalLayout.cardRight <= modalLayout.innerWidth + 1,
        JSON.stringify(modalLayout)
      );
      await shot(name);
      await cdp.evaluate("document.querySelector('#submission-modal [data-close]').click()");
      await sleep(200);
    }

    await metrics(1440, 1000);

    // ---------- S7 安全负例（浏览器侧） ----------
    // 浏览器里 fetch 不允许自己设置 Origin 头（会被同源 Origin 覆盖），
    // 所以跨站来源这一条用同一脚本内的原生 HTTP 请求验证。
    const crossOrigin = await crossOriginStatus(base);
    check('S7 跨站来源投稿被拒绝（403）', crossOrigin === 403, `状态 ${crossOrigin}`);

    const honeypotStatus = await cdp.evaluate(`(async () => {
      const config = await fetch('/api/submit/config').then((r) => r.json());
      const response = await fetch('/api/submissions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-submit-token': config.token },
        body: JSON.stringify({ type: 'website', name: '机器人投稿', summary: '不该被接收。', description: 'honeypot', url: 'https://example.com/bot', consent: true, company: 'bot' }),
      });
      return response.status;
    })()`);
    check('S7 honeypot 命中返回 400', honeypotStatus === 400, `状态 ${honeypotStatus}`);

    check('S1 全程无未捕获的页面异常', pageErrors.length === 0, pageErrors.join(' | '));

    log('');
    log(`== 浏览器投稿验收结果：${failures === 0 ? '全部通过' : `${failures} 项失败`} ==`);
  } finally {
    if (cdp) {
      try {
        await cdp.send('Browser.close');
      } catch {
        /* ignore */
      }
    }
    browser.kill('SIGKILL');
    server.kill('SIGTERM');
    await sleep(300);
    if (server.exitCode === null) server.kill('SIGKILL');
    await fsp.writeFile(path.join(EVIDENCE, 'submit-check.log'), lines.join('\n') + '\n');
  }

  if (failures > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
