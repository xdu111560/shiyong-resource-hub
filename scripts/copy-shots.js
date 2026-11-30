#!/usr/bin/env node
'use strict';

/**
 * 公开页面桌面/手机视口截图（真实 CDP 设备模拟，避免 Chrome 最小窗口宽度裁切）。
 *
 * 用法：node scripts/copy-shots.js [--base http://127.0.0.1:4173]
 * 产出：evidence/copy-2026-11-29/<page>-desktop.png / -mobile.png
 */

const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'evidence', 'copy-2026-11-29');
const args = process.argv.slice(2);
const baseIndex = args.indexOf('--base');
const BASE = (baseIndex >= 0 ? args[baseIndex + 1] : 'http://127.0.0.1:4173').replace(/\/$/, '');

const PAGES = [
  ['home', '/'],
  ['websites', '/websites'],
  ['software', '/software'],
  ['about', '/about'],
  ['submit', '/submit'],
  ['404', '/definitely-not-a-real-page-copy-audit'],
  ['resource', '/resources/33'],
];
const VIEWPORTS = [
  ['desktop', 1440, 1000, false],
  ['mobile', 390, 844, true],
];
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
      /* 浏览器尚未就绪 */
    }
    await sleep(250);
  }
  throw new Error('无头浏览器调试端口未就绪');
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
      const timer = setTimeout(() => reject(new Error(`等待 ${method} 超时`)), timeout);
      const listener = (params) => {
        clearTimeout(timer);
        this.listeners.set(method, (this.listeners.get(method) || []).filter((item) => item !== listener));
        resolve(params);
      };
      this.listeners.set(method, [...(this.listeners.get(method) || []), listener]);
    });
  }
}

(async () => {
  const browser = findBrowser();
  if (!browser) throw new Error('未找到 Chrome/Edge');
  await fs.promises.mkdir(OUT, { recursive: true });
  const port = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shiyong-copy-shots-'));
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

    for (const [label, width, height, mobile] of VIEWPORTS) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile,
      });
      for (const [name, url] of PAGES) {
        const loaded = cdp.once('Page.loadEventFired');
        await cdp.send('Page.navigate', { url: `${BASE}${url}` });
        await loaded;
        await sleep(1200);
        if (label === 'desktop') {
          const rendered = await cdp.send('Runtime.evaluate', {
            expression: `JSON.stringify({
              title: document.title,
              tagline: ((document.querySelector('[data-site-tagline]') || {}).textContent || '').trim(),
              description: ((document.querySelector('[data-site-description]') || {}).textContent || '').trim(),
              meta: (document.querySelector('meta[name="description"]') || {}).content || '',
              h1: (document.querySelector('h1') || {}).innerText.trim(),
              nav: Array.from(document.querySelectorAll('.nav-links a')).map((link) => link.textContent.trim())
            })`,
            returnByValue: true,
          });
          if (name === 'home') console.log(`HOME_RENDERED ${rendered.result.value}`);
          console.log(`PAGE_META ${name} ${rendered.result.value}`);
          if (name === 'resource') {
            const detail = await cdp.send('Runtime.evaluate', {
              expression: `JSON.stringify({
                cta: Array.from(document.querySelectorAll('.download-panel .cta-row a')).map((link) => link.textContent.trim()),
                notice: Boolean(document.querySelector('.side-card .notice') && document.querySelector('.side-card').innerText.includes('即将前往第三方网站，请留意其内容与隐私说明'))
              })`,
              returnByValue: true,
            });
            console.log(`DETAIL_STATE ${detail.result.value}`);
          }
        }
        const shot = await cdp.send('Page.captureScreenshot', {
          format: 'png',
          fromSurface: true,
          captureBeyondViewport: false,
        });
        const file = path.join(OUT, `${name}-${label}.png`);
        await fs.promises.writeFile(file, Buffer.from(shot.data, 'base64'));
        console.log(`PASS  ${path.basename(file)}  ${width}x${height}`);
      }
    }
    ws.close();
  } finally {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
    await sleep(300);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* 浏览器可能仍占用临时目录 */ }
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
