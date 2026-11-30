#!/usr/bin/env node
'use strict';

/**
 * P2 隔离库真实浏览器流程：登录 → 资源新增/编辑/删除 → 站点设置保存/恢复 →
 * 投稿空态 → 退出。凭据只从环境变量读取，不写入仓库或输出。
 *
 *   $env:P2_ADMIN_PASSWORD = Get-Content <私密文件> -Raw
 *   node scripts/p2-flow.js --base http://127.0.0.1:4174 --out evidence/p2-2026-11-30
 */

const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const val = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const BASE = val('--base', 'http://127.0.0.1:4174').replace(/\/$/, '');
const OUT = path.resolve(val('--out', path.join(ROOT, 'evidence', 'p2-2026-11-30')));
const USER = process.env.P2_ADMIN_USER || 'auditor';
const PASSWORD = process.env.P2_ADMIN_PASSWORD || '';
const NAME = process.env.P2_TEST_NAME || 'P2 浏览器验收条目';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findBrowser() {
  return [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ].find((item) => fs.existsSync(item));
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

async function waitForDebug(port) {
  for (let i = 0; i < 80; i += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return;
    } catch {
      /* booting */
    }
    await sleep(250);
  }
  throw new Error('browser debug timeout');
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result);
        return;
      }
      if (message.method) for (const listener of this.listeners.get(message.method) || []) listener(message.params);
    };
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  once(method, timeout = 20000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), timeout);
      const listener = (params) => {
        clearTimeout(timer);
        this.listeners.set(method, (this.listeners.get(method) || []).filter((item) => item !== listener));
        resolve(params);
      };
      this.listeners.set(method, [...(this.listeners.get(method) || []), listener]);
    });
  }
}

async function main() {
  if (!PASSWORD) throw new Error('P2_ADMIN_PASSWORD is required');
  const browser = findBrowser();
  if (!browser) throw new Error('Chrome/Edge not found');
  await fs.promises.mkdir(OUT, { recursive: true });
  const port = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shiyong-p2-flow-'));
  const child = spawn(browser, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--force-prefers-reduced-motion', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: 'ignore' });

  const report = { base: BASE, steps: [], failures: [] };
  const step = (name, ok, detail) => {
    const record = { name, ok, detail };
    report.steps.push(record);
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
    if (!ok) report.failures.push(name);
  };

  try {
    await waitForDebug(port);
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = targets.find((target) => target.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const cdp = new CDP(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    const evaluate = async (expression) => {
      const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'evaluate failed');
      return result.result.value;
    };
    const waitFor = async (expression, timeout = 12000) => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        if (await evaluate(expression)) return true;
        await sleep(250);
      }
      return false;
    };
    const shot = async (name) => {
      const data = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      await fs.promises.writeFile(path.join(OUT, `${name}.png`), Buffer.from(data.data, 'base64'));
    };
    const navigate = async (url) => {
      const loaded = cdp.once('Page.loadEventFired', 20000).catch(() => null);
      await cdp.send('Page.navigate', { url });
      await loaded;
      await waitFor('document.readyState === "complete"');
      await sleep(900);
    };
    const fill = async (selector, value) => evaluate(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      if (!input) return false;
      const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    const click = async (selector) => evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) return false; node.click(); return true; })()`);
    const checkbox = async (selector, checked) => evaluate(`(() => { const n=document.querySelector(${JSON.stringify(selector)}); if(!n) return false; n.checked=${checked ? 'true' : 'false'}; n.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`);

    await navigate(`${BASE}/admin`);
    await fill('#login-username', USER);
    await evaluate('document.querySelector("#login-password").focus(); true');
    await cdp.send('Input.insertText', { text: PASSWORD });
    await click('#login-submit');
    const loggedIn = await waitFor('!document.querySelector("#admin-view").hidden', 12000);
    step('登录进入后台', loggedIn, loggedIn ? 'admin-view visible' : await evaluate('(document.querySelector("#login-error")||{}).textContent||""'));
    if (!loggedIn) throw new Error('login failed');
    await sleep(800);
    step('概览显示 31 条资源', (await evaluate('document.querySelector("#stat-grid").textContent.includes("31")')));
    await shot('flow-01-dashboard');

    await click('#admin-tabs button[data-tab="resources"]');
    await sleep(700);
    await click('#btn-new-resource');
    await waitFor('document.querySelector("#resource-modal")?.open === true', 8000);
    await fill('#res-name', NAME);
    await fill('#res-summary', '隔离库浏览器验收，不应出现在正式站点。');
    await fill('#res-url', 'https://example.com/p2-flow');
    await evaluate('document.querySelector("#res-status").value = "draft"; document.querySelector("#res-status").dispatchEvent(new Event("change",{bubbles:true})); true');
    await click('#resource-submit');
    const created = await waitFor(`document.querySelector('#resources-body').textContent.includes(${JSON.stringify(NAME)})`, 12000);
    step('新建草稿资源', created);
    await shot('flow-02-created');

    if (created) {
      await evaluate(`(() => {
        const row = [...document.querySelectorAll('#resources-body tr')].find((tr) => tr.textContent.includes(${JSON.stringify(NAME)}));
        const button = row && [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === '编辑');
        if (button) button.click();
        return !!button;
      })()`);
      await waitFor('document.querySelector("#resource-modal")?.open === true', 8000);
      await fill('#res-summary', '已通过浏览器编辑的简介。');
      await click('#resource-submit');
      await waitFor('document.querySelector("#resource-modal")?.open === false', 12000);
      await evaluate(`(() => {
        const row = [...document.querySelectorAll('#resources-body tr')].find((tr) => tr.textContent.includes(${JSON.stringify(NAME)}));
        const button = row && [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === '编辑');
        if (button) button.click();
        return !!button;
      })()`);
      await waitFor('document.querySelector("#resource-modal")?.open === true', 8000);
      await sleep(500);
      const edited = (await evaluate('document.querySelector("#res-summary").value')) === '已通过浏览器编辑的简介。';
      step('编辑资源并保存', edited);
      await click('#resource-modal [data-close]');
      await waitFor('document.querySelector("#resource-modal")?.open === false', 5000);

      await evaluate('window.confirm = () => true; true');
      await evaluate(`(() => {
        const row = [...document.querySelectorAll('#resources-body tr')].find((tr) => tr.textContent.includes(${JSON.stringify(NAME)}));
        const button = row && [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === '删除');
        if (button) button.click();
        return !!button;
      })()`);
      const deleted = await waitFor(`!document.querySelector('#resources-body').textContent.includes(${JSON.stringify(NAME)})`, 12000);
      step('删除测试资源', deleted);
      await shot('flow-03-deleted');
    }

    await click('#admin-tabs button[data-tab="settings"]');
    await sleep(800);
    const original = await evaluate('document.querySelector("#set-announcement").value');
    await fill('#set-announcement', 'P2 隔离库设置校验');
    await click('#settings-form button[type="submit"]');
    await sleep(1200);
    await click('#admin-tabs button[data-tab="settings"]');
    await sleep(600);
    const saved = await evaluate('document.querySelector("#set-announcement").value');
    step('站点设置保存并回读', saved === 'P2 隔离库设置校验', saved);
    await fill('#set-announcement', original || '');
    await click('#settings-form button[type="submit"]');
    await sleep(1000);
    const restored = await evaluate('document.querySelector("#set-announcement").value');
    step('恢复原设置', restored === (original || ''), restored);

    await click('#admin-tabs button[data-tab="submissions"]');
    await sleep(800);
    const submissions = await evaluate('document.querySelector("[data-panel=submissions]").textContent');
    step('投稿审核页可打开', submissions.includes('投稿') || submissions.includes('暂无'), submissions.trim().slice(0, 40));
    await shot('flow-04-submissions');

    await click('#btn-logout');
    const loggedOut = await waitFor('!document.querySelector("#login-view").hidden', 10000);
    step('退出登录回到登录页', loggedOut);
  } finally {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
    await sleep(300);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  await fs.promises.writeFile(path.join(OUT, 'flow-report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`== P2 流程：${report.steps.length - report.failures.length}/${report.steps.length} 通过 ==`);
  if (report.failures.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
