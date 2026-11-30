#!/usr/bin/env node
'use strict';

/**
 * P1/P2 布局检查：公开页 + 后台各标签页在 5 档宽度下的溢出、截图与关键交互。
 *
 * 用法：
 *   node scripts/layout-check.js --base http://127.0.0.1:4173
 *   $env:P2_ADMIN_PASSWORD 由调用方从私有文件注入；脚本绝不打印。
 *   node scripts/layout-check.js --base http://127.0.0.1:4174 --admin
 */

const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const BASE = argValue('--base', 'http://127.0.0.1:4173').replace(/\/$/, '');
const OUT = path.resolve(argValue('--out', path.join(ROOT, 'evidence', 'p1-2026-11-30')));
const WITH_ADMIN = args.includes('--admin');
const ADMIN_USER = process.env.P2_ADMIN_USER || 'auditor';
const ADMIN_PASSWORD = process.env.P2_ADMIN_PASSWORD || '';
const WIDTHS = [
  ['1440', 1440, 1000],
  ['1024', 1024, 768],
  ['768', 768, 900],
  ['390', 390, 844],
  ['320', 320, 720],
];
const PUBLIC_PAGES = [
  ['home', '/'],
  ['websites', '/websites'],
  ['software', '/software'],
  ['resource', '/resources/33'],
  ['about', '/about'],
  ['submit', '/submit'],
  ['404', '/not-a-real-layout-page'],
];
const ADMIN_TABS = ['dashboard', 'resources', 'categories', 'submissions', 'settings'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findBrowser() {
  return [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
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
      /* browser booting */
    }
    await sleep(250);
  }
  throw new Error('browser debug port timeout');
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
      if (message.method) {
        for (const listener of this.listeners.get(message.method) || []) listener(message.params);
      }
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
  if (WITH_ADMIN && !ADMIN_PASSWORD) throw new Error('P2_ADMIN_PASSWORD is required for --admin');
  const browser = findBrowser();
  if (!browser) throw new Error('Chrome/Edge not found');
  await fs.promises.mkdir(OUT, { recursive: true });
  const port = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shiyong-layout-'));
  const child = spawn(browser, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--force-prefers-reduced-motion',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ], { stdio: 'ignore' });

  const report = { base: BASE, generatedAt: new Date().toISOString(), pages: [], admin: [], failures: [] };
  try {
    await waitForDebug(port);
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = targets.find((target) => target.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });
    const cdp = new CDP(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    const evaluate = async (expression) => {
      const result = await cdp.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'evaluate failed');
      return result.result.value;
    };
    const waitFor = async (expression, timeout = 12000) => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        if (await evaluate(expression)) return true;
        await sleep(300);
      }
      return false;
    };
    const navigate = async (url) => {
      const loaded = cdp.once('Page.loadEventFired', 20000).catch(() => null);
      await cdp.send('Page.navigate', { url });
      await loaded;
      await waitFor('document.readyState === "complete"');
      await sleep(900);
    };
    const viewport = async (width, height) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: width <= 500,
      });
    };
    const capture = async (name) => {
      const result = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      const file = path.join(OUT, `${name}.png`);
      await fs.promises.writeFile(file, Buffer.from(result.data, 'base64'));
      return file;
    };
    const metrics = () => evaluate(`({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      bodyScrollWidth: document.body ? document.body.scrollWidth : 0,
      title: document.title
    })`);

    for (const [label, url] of PUBLIC_PAGES) {
      for (const [size, width, height] of WIDTHS) {
        await viewport(width, height);
        await navigate(`${BASE}${url}`);
        await waitFor('document.fonts && document.fonts.status === "loaded"', 8000);
        const m = await metrics();
        const overflow = m.scrollWidth > m.innerWidth + 1 || m.bodyScrollWidth > m.innerWidth + 1;
        const file = await capture(`public-${label}-${size}`);
        const item = { page: label, url, size, ...m, overflow, screenshot: path.relative(ROOT, file) };
        report.pages.push(item);
        if (overflow) report.failures.push(`public ${label} ${size}: scrollWidth ${m.scrollWidth} > ${m.innerWidth}`);
      }
    }

    if (WITH_ADMIN) {
      await viewport(1440, 1000);
      await navigate(`${BASE}/admin`);
      const filled = await evaluate(`(() => {
        const user = document.querySelector('#login-username');
        const pass = document.querySelector('#login-password');
        if (!user || !pass) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(user, ${JSON.stringify(ADMIN_USER)});
        user.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      if (!filled) throw new Error('login form missing');
      await cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const pass = document.querySelector('#login-password');
          pass.focus();
          return true;
        })()`,
        returnByValue: true,
      });
      await cdp.send('Input.insertText', { text: ADMIN_PASSWORD });
      await evaluate(`document.querySelector('#login-submit').click(); true`);
      const loggedIn = await waitFor('!document.querySelector("#admin-view").hidden', 12000);
      if (!loggedIn) {
        const error = await evaluate('(document.querySelector("#login-error") || {}).textContent || "login failed"');
        throw new Error(`admin login failed: ${error}`);
      }
      await sleep(700);

      for (const [size, width, height] of WIDTHS) {
        await viewport(width, height);
        for (const tab of ADMIN_TABS) {
          await evaluate(`(() => {
            const button = document.querySelector('#admin-tabs button[data-tab="${tab}"]');
            if (button) button.click();
            return true;
          })()`);
          await sleep(750);
          const m = await metrics();
          const overflow = m.scrollWidth > m.innerWidth + 1 || m.bodyScrollWidth > m.innerWidth + 1;
          const file = await capture(`admin-${tab}-${size}`);
          const item = { tab, size, ...m, overflow, screenshot: path.relative(ROOT, file) };
          report.admin.push(item);
          if (overflow) report.failures.push(`admin ${tab} ${size}: scrollWidth ${m.scrollWidth} > ${m.innerWidth}`);
        }
      }

      await viewport(1440, 1000);
      await evaluate(`document.querySelector('#admin-tabs button[data-tab="resources"]').click(); true`);
      await sleep(500);
      await evaluate(`document.querySelector('#btn-new-resource')?.click(); true`);
      await sleep(800);
      const modal = await evaluate(`!!document.querySelector('dialog#resource-modal[open]')`);
      report.adminModalOpened = modal;
      await capture('admin-resource-modal-1440');
    }
  } finally {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
    await sleep(300);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  await fs.promises.writeFile(path.join(OUT, 'layout-report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`pages=${report.pages.length} admin=${report.admin.length} failures=${report.failures.length}`);
  for (const failure of report.failures) console.log(`FAIL ${failure}`);
  if (!WITH_ADMIN) console.log('admin=SKIP');
  if (report.failures.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
