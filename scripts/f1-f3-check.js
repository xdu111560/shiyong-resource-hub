#!/usr/bin/env node
'use strict';

/**
 * F1–F3 浏览器级回归检查：密码可见性眼睛按钮 + 公开页脚免责声明/联系邮箱。
 *
 * 用法（先启动站点，例如 npm run dev）：
 *   node scripts/f1-f3-check.js --base http://127.0.0.1:4173
 *
 * 依赖本机 Chrome 或 Edge 的无头模式，不需要额外 npm 包。
 * 本脚本只读页面，不写数据库；会临时启动一次无头浏览器。
 */

const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const args = process.argv.slice(2);
const baseIndex = args.indexOf('--base');
const BASE = (baseIndex >= 0 ? args[baseIndex + 1] : 'http://127.0.0.1:4173').replace(/\/$/, '');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      → ${detail}`}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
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

function findBrowser() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const candidates = process.platform === 'win32'
    ? [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      ]
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
  return candidates.find((item) => fs.existsSync(item)) || null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

  once(method, timeout = 15000) {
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

async function openBrowser() {
  const browser = findBrowser();
  if (!browser) throw new Error('未找到 Chrome/Edge，可用 CHROME_PATH 指定');
  const port = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shiyong-f1-f3-'));
  const child = spawn(browser, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ], { stdio: 'ignore' });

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
  return {
    cdp,
    async close() {
      try { ws.close(); } catch { /* ignore */ }
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      await sleep(200);
      try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

async function main() {
  let server;
  try {
    const response = await fetch(`${BASE}/`);
    assert(response.ok, `站点不可达：${BASE}`);
  } catch (error) {
    throw new Error(`无法访问 ${BASE}，请先启动站点（npm run dev）。${error.message}`);
  }

  const browser = await openBrowser();
  const { cdp } = browser;

  const evaluate = async (expression) => {
    const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };

  const navigate = async (url, width) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height: 900,
      deviceScaleFactor: 1,
      mobile: width <= 480,
    });
    const loaded = cdp.once('Page.loadEventFired');
    await cdp.send('Page.navigate', { url });
    await loaded;
    await sleep(200);
  };

  try {
    await navigate(`${BASE}/websites`, 390);
    const resourceHref = await evaluate(`document.querySelector('a[href^="/resources/"]')?.getAttribute('href') || ''`);
    assert(resourceHref, '网站列表没有资源详情链接，无法检查资源详情页页脚');

    const pages = [
      ['首页', '/'],
      ['找网站', '/websites'],
      ['找软件', '/software'],
      ['关于拾用', '/about'],
      ['推荐资源', '/submit'],
      ['404', '/definitely-not-a-real-page-xyz'],
      ['资源详情', resourceHref],
    ];

    const footerProbe = `(() => {
      const footer = document.querySelector('.footer .foot-disclaimer');
      const link = footer && footer.querySelector('a');
      const rect = footer ? footer.getBoundingClientRect() : null;
      return {
        width: innerWidth,
        docScroll: document.documentElement.scrollWidth,
        text: footer ? footer.innerText.replace(/\\s+/g, ' ').trim() : '',
        linkText: link ? link.innerText.trim() : '',
        href: link ? link.getAttribute('href') : '',
        visible: !!footer && rect.width > 0 && rect.height > 0,
        right: rect ? Math.round(rect.right) : 0,
      };
    })()`;

    const footerChecks = [];
    for (const width of [390, 320]) {
      for (const [name, url] of pages) {
        await navigate(BASE + url, width);
        footerChecks.push({ name, width, data: await evaluate(footerProbe) });
      }
    }

    for (const { name, width, data } of footerChecks) {
      try {
        assert(data.visible, '页脚免责声明不可见');
        assert(data.text.includes('免责声明'), '缺少“免责声明”标题');
        assert(data.text.includes('资源仅供个人学习与交流'), '缺少学习交流限定');
        assert(data.text.includes('未经授权请勿用于商业用途'), '缺少禁止商用说明');
        assert(data.text.includes('本站提供介绍与官方链接'), '缺少只提供官方链接说明');
        assert(data.text.includes('不托管安装包'), '缺少不托管安装包说明');
        assert(data.text.includes('后果由使用者自行承担'), '缺少后果自负说明');
        assert(data.text.includes('本站不承担相关责任'), '缺少本站不承担责任说明');
        assert(data.text.includes('合作与交流'), '缺少合作文案');
        assert(data.linkText === 'mse320769@gmail.com', `邮箱文字不正确：${data.linkText}`);
        assert(data.href === 'mailto:mse320769@gmail.com', `mailto 目标不正确：${data.href}`);
        assert(data.docScroll <= data.width, `页面横向溢出：scrollWidth=${data.docScroll}, viewport=${data.width}`);
        assert(data.right <= data.width, `免责声明超出视口：right=${data.right}, viewport=${data.width}`);
        check(`F2/F3 ${name} @${width}px 页脚声明与邮箱`, true);
      } catch (error) {
        check(`F2/F3 ${name} @${width}px 页脚声明与邮箱`, false, error.message);
      }
    }

    // 投稿联系人隐私说明必须保持原文
    await navigate(`${BASE}/submit`, 390);
    const privacyCopy = await evaluate(`Array.from(document.querySelectorAll('.hint')).find((element) => element.textContent.includes('昵称与邮箱仅用于审核联系'))?.innerText.trim() || ''`);
    check(
      'F3 投稿联系人隐私说明保持定稿',
      privacyCopy === '昵称与邮箱仅用于审核联系，不会公开',
      `实际文案：${privacyCopy}`
    );

    // F1：登录框 + 改密弹窗三个密码框
    await navigate(`${BASE}/admin`, 390);
    const toggleIds = [
      ['login-password', '登录密码'],
      ['pw-current', '当前密码'],
      ['pw-new', '新密码'],
      ['pw-confirm', '确认密码'],
    ];
    await evaluate(`(() => {
      window.__f1Submits = 0;
      for (const id of ['login-form', 'password-form']) {
        const form = document.getElementById(id);
        if (form) form.addEventListener('submit', () => { window.__f1Submits += 1; }, true);
      }
      return true;
    })()`);

    const state = (id) => evaluate(`(() => {
      const input = document.getElementById('${id}');
      const button = document.querySelector('[data-pw-toggle="${id}"]');
      return {
        type: input.type,
        pressed: button.getAttribute('aria-pressed'),
        label: button.getAttribute('aria-label'),
        buttonType: button.type,
        submits: window.__f1Submits,
      };
    })()`);

    const pressSpace = async (id) => {
      await evaluate(`document.querySelector('[data-pw-toggle="${id}"]').focus(); true`);
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
      await sleep(100);
    };

    for (const [index, [id, label]] of toggleIds.entries()) {
      try {
        if (index === 1) {
          await evaluate(`(() => {
            for (const element of document.querySelectorAll('[hidden]')) element.hidden = false;
            document.getElementById('btn-password').click();
            return true;
          })()`);
        }
        const initial = await state(id);
        await evaluate(`document.querySelector('[data-pw-toggle="${id}"]').click(); true`);
        const shown = await state(id);
        await evaluate(`document.querySelector('[data-pw-toggle="${id}"]').click(); true`);
        const hidden = await state(id);
        await pressSpace(id);
        const spaceShown = await state(id);
        await pressSpace(id);
        const spaceHidden = await state(id);
        assert(initial.type === 'password', '初始不是隐藏状态');
        assert(initial.buttonType === 'button', '眼睛按钮不是 type=button');
        assert(initial.label === `显示${label}`, `初始无障碍标签不正确：${initial.label}`);
        assert(shown.type === 'text' && shown.pressed === 'true' && shown.label === `隐藏${label}`, '点击后未切换明文或无障碍状态');
        assert(hidden.type === 'password' && hidden.pressed === 'false' && hidden.label === `显示${label}`, '再次点击未恢复隐藏');
        assert(spaceShown.type === 'text' && spaceShown.pressed === 'true', '键盘 Space 未切换明文');
        assert(spaceHidden.type === 'password' && spaceHidden.pressed === 'false', '键盘 Space 未恢复隐藏');
        assert(shown.submits === 0 && spaceShown.submits === 0, `切换触发了表单提交：${shown.submits}/${spaceShown.submits}`);
        check(`F1 ${label}眼睛按钮点击/键盘/不提交`, true);
      } catch (error) {
        check(`F1 ${label}眼睛按钮点击/键盘/不提交`, false, error.message);
      }
    }

    // 改密弹窗重新打开后，三个密码框必须全部复位为隐藏
    try {
      await evaluate(`(() => {
        for (const id of ['pw-current', 'pw-new', 'pw-confirm']) {
          const button = document.querySelector('[data-pw-toggle="' + id + '"]');
          if (button.getAttribute('aria-pressed') !== 'true') button.click();
        }
        return true;
      })()`);
      const visibleBefore = await Promise.all(['pw-current', 'pw-new', 'pw-confirm'].map((id) => state(id)));
      assert(visibleBefore.every((item) => item.type === 'text'), '复位测试前未能全部显示');
      await evaluate(`(() => {
        document.getElementById('password-modal').close();
        document.getElementById('btn-password').click();
        return true;
      })()`);
      const afterReopen = await Promise.all(['pw-current', 'pw-new', 'pw-confirm'].map((id) => state(id)));
      assert(afterReopen.every((item) => item.type === 'password' && item.pressed === 'false'), '重开弹窗后仍有密码处于显示状态');
      check('F1 重开改密弹窗眼睛状态复位', true);
    } catch (error) {
      check('F1 重开改密弹窗眼睛状态复位', false, error.message);
    }

    // 320 宽度弹窗不溢出
    try {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 900, deviceScaleFactor: 1, mobile: true });
      await sleep(150);
      const dialog = await evaluate(`(() => {
        const element = document.getElementById('password-modal');
        const rect = element.getBoundingClientRect();
        return {
          open: element.open,
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          docScroll: document.documentElement.scrollWidth,
          innerWidth,
        };
      })()`);
      assert(dialog.open, '改密弹窗未打开');
      assert(dialog.left >= 0 && dialog.right <= dialog.innerWidth, `弹窗超出 320 视口：${dialog.left}–${dialog.right}`);
      assert(dialog.docScroll <= dialog.innerWidth, `320 宽度横向溢出：${dialog.docScroll}`);
      check('F1 改密弹窗 @320px 不溢出', true);
    } catch (error) {
      check('F1 改密弹窗 @320px 不溢出', false, error.message);
    }

    const failed = results.filter((item) => !item.ok);
    console.log(`\n== F1–F3 浏览器检查：${results.length - failed.length}/${results.length} 通过，${failed.length} 失败 ==`);
    if (failed.length) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error('\n检查中断：', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
