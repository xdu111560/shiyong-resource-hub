#!/usr/bin/env node
'use strict';

/**
 * I8 浏览器端到端证据：真实的「选择图片 → 取消不变 / 保存生效」流程。
 *
 * 前置：本机已有可登录的本地实例（默认 http://127.0.0.1:4180，DATA_DIR 指向测试数据副本）。
 * 用法：
 *   node scripts/ui-icon-flow-evidence.js --base http://127.0.0.1:4180 --admin ui-admin --password <密码>
 *
 * 产出：evidence/admin-icon-management/08..11-*.png 与 ui-flow-result.json。
 * 说明：脚本只操作本地实例，不会连生产。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'evidence', 'admin-icon-management');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const DEBUG_PORT = 9334;

function assertLoopback(base) {
  let parsed;
  try { parsed = new URL(base); } catch { parsed = null; }
  const host = parsed ? parsed.hostname.toLowerCase() : '';
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) {
    console.error(`FAILED: --base 只允许本机回环地址（当前 ${host || base}）。该脚本会写入测试数据，拒绝连接远程实例。`);
    process.exit(2);
  }
}
function parseArgs(argv) {
  const out = { base: 'http://127.0.0.1:4180', admin: 'ui-admin', password: 'Ui-icon-flow-2026' };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--base') out.base = argv[(i += 1)];
    else if (token === '--admin') out.admin = argv[(i += 1)];
    else if (token === '--password') out.password = argv[(i += 1)];
  }
  return out;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (!msg.id || !this.pending.has(msg.id)) return;
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
      else resolve(msg.result);
    });
  }

  send(method, params, sessionId) {
    const id = (this.id += 1);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const message = { id, method, params: params || {} };
      // 扁平会话：sessionId 必须放在消息信封上，不能塞进 params。
      if (sessionId) message.sessionId = sessionId;
      this.ws.send(JSON.stringify(message));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (res.exceptionDetails) throw new Error(`页面脚本异常：${res.exceptionDetails.text}`);
    return res.result.value;
  }

  async shot(name) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(OUT_DIR, name);
    fs.writeFileSync(file, Buffer.from(res.data, 'base64'));
    return file;
  }
}

async function waitForDebugger() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
      if (res.ok) {
        const info = await res.json();
        return info.webSocketDebuggerUrl;
      }
    } catch {
      /* 还没起来 */
    }
    await sleep(250);
  }
  throw new Error('Chrome 调试端口没有就绪');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  assertLoopback(args.base);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'icon-flow-chrome-'));
  const chrome = cp.spawn(
    CHROME,
    ['--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, '--window-size=1440,900', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', 'about:blank'],
    { stdio: 'ignore' }
  );

  let browser = null;
  const result = { steps: [], screenshots: [], ok: false };
  try {
    const browserWs = await waitForDebugger();
    browser = new Cdp(browserWs);
    await browser.ready;
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
    const page = {
      send: (method, params) => browser.send(method, params || {}, sessionId),
      eval: async (expression) => {
        const res = await browser.send(
          'Runtime.evaluate',
          { expression, awaitPromise: true, returnByValue: true, userGesture: true },
          sessionId
        );
        if (res.exceptionDetails) throw new Error(`页面脚本异常：${res.exceptionDetails.text}`);
        return res.result.value;
      },
      shot: async (name) => {
        const res = await browser.send('Page.captureScreenshot', { format: 'png' }, sessionId);
        const file = path.join(OUT_DIR, name);
        fs.writeFileSync(file, Buffer.from(res.data, 'base64'));
        result.screenshots.push(name);
        return file;
      },
    };
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('DOM.enable');

    const step = async (name, fn) => {
      const detail = await fn();
      result.steps.push({ step: name, ok: true, detail });
      console.log(`PASS ${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
    };

    await step('登录并打开后台资源列表', async () => {
      await page.send('Page.navigate', { url: `${args.base}/admin` });
      await sleep(1200);
      const login = await page.eval(`(async () => {
        // 登录前的匿名态：服务端把 CSRF 令牌放在 csrf cookie 里，登录要求 header 与 cookie 一致。
        await fetch('/api/admin/session', { credentials: 'include' });
        const cookie = document.cookie.split(';').map((item) => item.trim()).find((item) => item.startsWith('csrf='));
        const csrf = cookie ? decodeURIComponent(cookie.slice('csrf='.length)) : '';
        const res = await fetch('/api/admin/login', {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
          body: JSON.stringify({ username: ${JSON.stringify(args.admin)}, password: ${JSON.stringify(args.password)}, csrfToken: null }),
        });
        return { status: res.status, body: await res.json().catch(() => null) };
      })()`);
      if (login.status !== 200) throw new Error(`登录失败 ${login.status} ${JSON.stringify(login.body)}`);
      await page.send('Page.navigate', { url: `${args.base}/admin` });
      await sleep(1200);
      const rows = await page.eval("document.querySelectorAll('#resources-body tr').length");
      if (!rows) throw new Error('资源列表没有行');
      await page.shot('08-browser-resource-list-1440.png');
      return { rows };
    });

    const openMissingIconResource = `(async () => {
      const rows = Array.from(document.querySelectorAll('#resources-body tr'));
      const target = rows.find((row) => row.querySelector('.cell-icon-missing'));
      if (!target) return { ok: false, reason: '没有待补图标资源' };
      const name = target.querySelector('td.cell-name')?.textContent?.trim() || target.querySelector('td')?.textContent?.trim();
      window.__iconFlowName = name;
      const buttons = Array.from(target.querySelectorAll('button'));
      const edit = buttons.find((btn) => /编辑/.test(btn.textContent || '')) || buttons[0];
      edit.click();
      await new Promise((r) => setTimeout(r, 700));
      const dialog = document.querySelector('#resource-modal');
      const nameInput = document.querySelector('#res-name');
      const opened = Boolean(dialog && dialog.open);
      if (opened && nameInput && nameInput.value.trim()) window.__iconFlowName = nameInput.value.trim();
      return { ok: opened, name: window.__iconFlowName || name, dialogOpen: opened };
    })()`;

    await step('选择图片后仅预览（未保存）', async () => {
      const picked = await page.eval(openMissingIconResource);
      if (!picked.ok) throw new Error(picked.reason || '打不开编辑弹窗');
      const shotBefore = await page.eval(`(() => {
        const box = document.querySelector('#res-icon-preview');
        return { display: getComputedStyle(box).display, src: box.getAttribute('src'), status: document.querySelector('#res-icon-status').textContent.trim() };
      })()`);
      // 临时生成一张测试图，走真实 file input 选择
      const sharp = require('sharp');
      const sample = path.join(profile, 'browser-icon.png');
      await sharp({ create: { width: 256, height: 256, channels: 4, background: '#2f6fed' } }).png().toBuffer()
        .then((buf) => fs.writeFileSync(sample, buf));
      const doc = await page.send('DOM.getDocument', { depth: 1 });
      const node = await page.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#res-icon-file' });
      if (!node.nodeId) throw new Error('找不到文件输入框');
      await page.send('DOM.setFileInputFiles', { nodeId: node.nodeId, files: [sample] });
      for (let i = 0; i < 40; i += 1) {
        const status = await page.eval("document.querySelector('#res-icon-status').textContent.trim()");
        if (/已就绪/.test(status)) break;
        await sleep(250);
      }
      const after = await page.eval(`(() => {
        const box = document.querySelector('#res-icon-preview');
        return {
          src: box.getAttribute('src'),
          status: document.querySelector('#res-icon-status').textContent.trim(),
          source: document.querySelector('#res-icon-source').textContent.trim(),
          restoreEnabled: !document.querySelector('#res-icon-restore').disabled,
        };
      })()`);
      if (!/^(blob:|(\/api\/admin\/icons\/stage\/|\/media\/icons\/|\/api\/admin\/icons\/))/.test(after.src || '')) {
        throw new Error(`预览没有换成刚选的图：${after.src}`);
      }
      if (!/已就绪/.test(after.status || '')) throw new Error(`临时图片没有就绪：${after.status}`);
      await page.shot('09-browser-icon-preview-1440.png');
      return { before: shotBefore, after };
    });

    await step('点“取消”后图标保持不变', async () => {
      const closed = await page.eval(`(() => {
        const btn = document.querySelector('#resource-modal .modal-foot [data-close]');
        btn.click();
        return true;
      })()`);
      if (!closed) throw new Error('没有取消按钮');
      await sleep(600);
      const reopened = await page.eval(openMissingIconResource);
      if (!reopened.ok) throw new Error('重新打开失败');
      const state = await page.eval(`(() => {
        const box = document.querySelector('#res-icon-preview');
        return {
          src: box.getAttribute('src'),
          display: getComputedStyle(box).display,
          status: document.querySelector('#res-icon-status').textContent.trim(),
          source: document.querySelector('#res-icon-source').textContent.trim(),
        };
      })()`);
      if (/^blob:/.test(state.src || '')) throw new Error('取消后仍然带着未保存的预览');
      if (state.status) throw new Error(`取消后状态栏应为空：${state.status}`);
      await page.shot('10-browser-icon-cancel-kept-1440.png');
      return state;
    });

    await step('再次选择并保存后图标生效', async () => {
      const sharp = require('sharp');
      const sample = path.join(profile, 'browser-icon-save.png');
      await sharp({ create: { width: 256, height: 256, channels: 4, background: '#c23b4a' } }).png().toBuffer()
        .then((buf) => fs.writeFileSync(sample, buf));
      const doc = await page.send('DOM.getDocument', { depth: 1 });
      const node = await page.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#res-icon-file' });
      await page.send('DOM.setFileInputFiles', { nodeId: node.nodeId, files: [sample] });
      for (let i = 0; i < 40; i += 1) {
        const status = await page.eval("document.querySelector('#res-icon-status').textContent.trim()");
        if (/已就绪/.test(status)) break;
        await sleep(250);
      }
      const submitted = await page.eval(`(() => {
        document.querySelector('#resource-submit').click();
        return true;
      })()`);
      if (!submitted) throw new Error('保存按钮不存在');
      await sleep(1500);
      const afterSave = await page.eval(`(async () => {
        const dialog = document.querySelector('#resource-modal');
        const wanted = window.__iconFlowName || '';
        const rows = Array.from(document.querySelectorAll('#resources-body tr'));
        const row = rows.find((item) => {
          const nameCell = item.querySelector('td.cell-name');
          return Boolean(nameCell && wanted && nameCell.textContent.includes(wanted));
        }) || rows.find((item) => item.querySelector('.cell-icon-img'));
        const img = row ? row.querySelector('.cell-icon-img') : null;
        return {
          dialogOpen: dialog ? dialog.open : false,
          thumbnail: img ? img.getAttribute('src') : null,
        };
      })()`);
      if (!afterSave.thumbnail || !/^(\/media\/icons\/|\/api\/admin\/icons\/)/.test(afterSave.thumbnail)) {
        throw new Error(`保存后列表缩略图没有生效：${JSON.stringify(afterSave)}`);
      }
      // 列表缩略图走后台预览地址；再确认前台公开地址已经可用（保存真的落库了）。
      const publicCheck = await page.eval(`(async () => {
        const fileName = ${JSON.stringify(afterSave.thumbnail)}.split('/').slice(-2)[0];
        const listRes = await fetch('/api/admin/resources?pageSize=50', { credentials: 'include' });
        const list = await listRes.json().catch(() => ({}));
        const items = list.resources || list.items || [];
        const wanted = window.__iconFlowName || null;
        const item = items.find((row) => {
          if (wanted && row.name === wanted) return true;
          if (!row.icon) return false;
          if (row.icon.fileName === fileName) return true;
          return typeof row.icon.previewUrl === 'string' && row.icon.previewUrl.includes(fileName);
        });
        if (!item) return { ok: false, reason: '列表里找不到刚保存的资源', fileName, wanted, count: items.length, total: list.total, listStatus: listRes.status, names: items.slice(0, 5).map((row) => row.name) };
        const detail = await (await fetch('/api/resources/' + item.id)).json();
        const url = (detail.resource || detail).iconUrl;
        const res = url ? await fetch(url) : null;
        return { ok: Boolean(url) && Boolean(res && res.ok), id: item.id, url, status: res ? res.status : null };
      })()`);
      if (!publicCheck.ok) throw new Error(`保存后前台公开图标不可用：${JSON.stringify(publicCheck)}`);
      await page.shot('11-browser-icon-saved-1440.png');
      return Object.assign({}, afterSave, { publicCheck });
    });

    await step('窄屏 390/320 打开编辑窗实测无横向溢出', async () => {
      const measure = async (width, shotName) => {
        await page.send('Emulation.setDeviceMetricsOverride', {
          width,
          height: 900,
          deviceScaleFactor: 1,
          mobile: width <= 420,
        });
        await sleep(500);
        const opened = await page.eval(openMissingIconResource);
        if (!opened.ok) throw new Error(`${width}px 下打开图标编辑窗失败：${JSON.stringify(opened)}`);
        await sleep(400);
        const metrics = await page.eval(`(() => {
          const dialog = document.querySelector('#resource-modal');
          const bay = document.querySelector('.icon-bays');
          const rect = dialog.getBoundingClientRect();
          return {
            innerWidth: window.innerWidth,
            docScrollWidth: document.documentElement.scrollWidth,
            bodyScrollWidth: document.body.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
            dialogRight: Math.round(rect.right),
            dialogWidth: Math.round(rect.width),
            dialogLeft: Math.round(rect.left),
            bayScrollWidth: bay ? bay.scrollWidth : null,
            bayClientWidth: bay ? bay.clientWidth : null,
            bayWraps: bay ? getComputedStyle(bay).flexWrap : null,
          };
        })()`);
        await page.shot(shotName);
        const closed = await page.eval(`(() => {
          const btn = document.querySelector('#resource-modal .modal-foot [data-close]');
          if (!btn) return false;
          btn.click();
          return true;
        })()`);
        if (!closed) throw new Error('关闭编辑窗失败');
        await sleep(500);
        return Object.assign({ viewport: width }, metrics);
      };
      const at390 = await measure(390, '12-browser-icon-390.png');
      const at320 = await measure(320, '13-browser-icon-320.png');
      for (const item of [at390, at320]) {
        const overflow = Math.max(item.docScrollWidth, item.bodyScrollWidth) - item.clientWidth;
        if (overflow > 0) throw new Error(`${item.viewport}px 页面横向溢出 ${overflow}px：${JSON.stringify(item)}`);
        if (item.dialogRight > item.clientWidth + 1) {
          throw new Error(`${item.viewport}px 编辑窗右侧越界 ${item.dialogRight} > ${item.clientWidth}`);
        }
        if (item.dialogLeft < -1) {
          throw new Error(`${item.viewport}px 编辑窗左侧越界 ${item.dialogLeft}`);
        }
        if (item.bayScrollWidth != null && item.bayScrollWidth - item.bayClientWidth > 1) {
          throw new Error(`${item.viewport}px 图标预览区内部溢出 ${JSON.stringify(item)}`);
        }
      }
      await page.send('Emulation.clearDeviceMetricsOverride');
      return { at390, at320 };
    });

    result.ok = true;
  } finally {
    try {
      if (browser) await browser.send('Browser.close');
    } catch {
      /* ignore */
    }
    try {
      chrome.kill('SIGKILL');
    } catch {
      /* ignore */
    }
    await sleep(500);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      /* Windows 上 Chrome 退出后可能仍占用临时目录，忽略即可 */
    }
    result.at = new Date().toISOString();
    fs.writeFileSync(path.join(OUT_DIR, 'ui-flow-result.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  }

  if (!result.ok) {
    console.error('浏览器流程未全部通过，见 ui-flow-result.json');
    process.exitCode = 1;
  } else {
    console.log(`浏览器端到端通过，截图：${result.screenshots.join(', ')}`);
  }
}

main().catch((error) => {
  console.error(error);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'ui-flow-result.json'), `${JSON.stringify({ ok: false, error: String(error && error.message) }, null, 2)}\n`, 'utf8');
  process.exitCode = 1;
});