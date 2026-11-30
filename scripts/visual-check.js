'use strict';

/**
 * 多视口视觉与布局自检（使用本机已安装的 Chrome/Edge，通过 CDP 驱动）。
 *
 * 用法：node scripts/visual-check.js [--base http://127.0.0.1:4173]
 * 产出：evidence/*.png 与 evidence/visual-check.log
 * 判定：每个断点记录文档 scrollWidth 与视口宽度之差，>0 视为横向溢出。
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const EVIDENCE = path.join(ROOT, 'evidence');

const BROWSERS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];

const args = process.argv.slice(2);
function argValue(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const BASE = argValue('--base', 'http://127.0.0.1:4173');
const PORT = 9333;
const WIDTHS = [1440, 1024, 768, 390, 320];
const PAGES = [
  { path: '/', name: 'home' },
  { path: '/websites', name: 'websites' },
  { path: '/software', name: 'software' },
  { path: '/about', name: 'about' },
  { path: '/resources/999', name: 'not-found' },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function findBrowser() {
  for (const candidate of BROWSERS) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      /* 继续找下一个 */
    }
  }
  throw new Error('没有找到 Chrome 或 Edge');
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
        if (message.error) reject(new Error(`${message.error.message} (${message.error.code})`));
        else resolve(message.result);
        return;
      }
      if (message.method) {
        const handlers = this.listeners.get(message.method) || [];
        handlers.forEach((handler) => handler(message.params));
      }
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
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
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text || '页面脚本执行失败');
    }
    return result.result.value;
  }
}

async function main() {
  await fs.mkdir(EVIDENCE, { recursive: true });
  const browserPath = await findBrowser();
  const userDataDir = path.join(ROOT, 'tests', '.tmp', 'browser-profile');
  await fs.rm(userDataDir, { recursive: true, force: true });

  const child = spawn(
    browserPath,
    [
      '--headless=new',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--hide-scrollbars',
      '--window-size=1440,900',
      'about:blank',
    ],
    { stdio: 'ignore', detached: false }
  );

  const logs = [];
  const lines = [];
  function log(line) {
    console.log(line);
    lines.push(line);
    logs.push(line);
  }

  let failures = 0;
  function check(name, ok, detail) {
    if (!ok) failures += 1;
    log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      → ${detail}`}`);
  }

  try {
    let version = null;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      try {
        const response = await fetch(`http://127.0.0.1:${PORT}/json/version`);
        version = await response.json();
        break;
      } catch {
        await sleep(150);
      }
    }
    if (!version) throw new Error('浏览器调试端口未就绪');
    log(`浏览器：${version.Browser}`);
    log(`站点：${BASE}\n`);

    const pages = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const target = pages.find((item) => item.type === 'page');
    const cdp = await CDP.connect(target.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    const pageIssues = [];
    cdp.on('Runtime.exceptionThrown', (params) => {
      pageIssues.push(`exception: ${(params.exceptionDetails && params.exceptionDetails.text) || ''}`);
    });
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type !== 'error') return;
      pageIssues.push(`console.error: ${(params.args || []).map((item) => item.value || item.description || '').join(' ').slice(0, 120)}`);
    });
    cdp.on('Log.entryAdded', (params) => {
      const entry = params.entry || {};
      if (entry.level !== 'error') return;
      // 自检故意访问不存在的资源页 /resources/999，其 404 属于预期，不计入错误。
      if (entry.url && entry.url.includes('/resources/999')) return;
      const where = entry.url ? ` @ ${entry.url}` : '';
      pageIssues.push(`log: ${String(entry.text || '').slice(0, 100)}${where}`);
    });

    async function go(url) {
      const loaded = cdp.once('Page.loadEventFired');
      await cdp.send('Page.navigate', { url });
      await Promise.race([loaded, sleep(10000)]);
      await sleep(400);
    }

    async function shot(name) {
      const data = await cdp.send('Page.captureScreenshot', { format: 'png' });
      await fs.writeFile(path.join(EVIDENCE, name), Buffer.from(data.data, 'base64'));
    }
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

    for (const page of PAGES) {
      for (const width of WIDTHS) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width,
          height: 900,
          deviceScaleFactor: 1,
          mobile: width <= 480,
        });
        const loaded = cdp.once('Page.loadEventFired');
        await cdp.send('Page.navigate', { url: `${BASE}${page.path}` });
        await Promise.race([loaded, sleep(8000)]);
        await sleep(400);

        // 截图前等动画与首屏逐字揭示结束，避免把过程帧当成成品。
        await cdp.evaluate(`window.scrollTo({ top: 0, behavior: 'instant' })`);
        for (let settle = 0; settle < 60; settle += 1) {
          const ready = await cdp.evaluate(`(() => {
            if (document.readyState !== 'complete') return false;
            const chars = [...document.querySelectorAll('.hero h1 .ch')];
            if (chars.length && !chars.every((node) => {
              const style = getComputedStyle(node);
              return parseFloat(style.opacity) > 0.99 && (style.filter === 'none' || /blur\\(0(\\.0+)?px\\)/.test(style.filter));
            })) return false;
            const status = document.getElementById('list-status');
            if (status && status.textContent.indexOf('正在读取') === 0) return false;
            return true;
          })()`);
          if (ready) break;
          await sleep(100);
        }
        await sleep(220);

        const metrics = await cdp.evaluate(`(() => {
          const doc = document.documentElement;
          const wide = [...document.querySelectorAll('body *')]
            .filter((el) => {
              const rect = el.getBoundingClientRect();
              const style = getComputedStyle(el);
              if (style.position === 'fixed' || style.visibility === 'hidden' || style.display === 'none') return false;
              return rect.width > 0 && rect.right > window.innerWidth + 1;
            })
            .slice(0, 5)
            .map((el) => el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).join('.') : '') + ' right=' + Math.round(el.getBoundingClientRect().right));
          const toggle = document.querySelector('.nav-toggle');
          const toggleRect = toggle ? toggle.getBoundingClientRect() : null;
          return {
            width: window.innerWidth,
            scrollWidth: Math.max(doc.scrollWidth, document.body.scrollWidth),
            overflow: Math.max(doc.scrollWidth, document.body.scrollWidth) - window.innerWidth,
            wide,
            title: document.title,
            toggle: toggle
              ? { width: Math.round(toggleRect.width), right: Math.round(toggleRect.right), display: getComputedStyle(toggle).display }
              : null,
          };
        })()`);

        const suffix = String(width).padStart(4, '0');
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        await fs.writeFile(path.join(EVIDENCE, `${page.name}-${suffix}.png`), Buffer.from(shot.data, 'base64'));

        check(
          `R16 ${page.path} @ ${width}px 无横向溢出（scrollWidth ${metrics.scrollWidth} / 视口 ${metrics.width}）`,
          metrics.overflow <= 0,
          metrics.wide.length ? `溢出元素：${metrics.wide.join(' · ')}` : ''
        );
        if (width <= 860) {
          check(
            `R16 ${page.path} @ ${width}px 折叠菜单按钮完整可见（右边界 ${metrics.toggle && metrics.toggle.right} / 视口 ${metrics.width}）`,
            Boolean(metrics.toggle) && metrics.toggle.display !== 'none' && metrics.toggle.width > 0 && metrics.toggle.right <= metrics.width + 1,
            JSON.stringify(metrics.toggle)
          );
        }
      }
    }

    // ---------- 三幕首页（R2）：固定 1440 宽，按滚动位置逐幕取证 ----------
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await go(`${BASE}/`);
    await sleep(1600);
    const acts = [
      { name: 'home-act1-1440.png', selector: null },
      { name: 'home-act2-1440.png', selector: '.statement' },
      { name: 'home-act3-1440.png', selector: '.split' },
    ];
    for (const act of acts) {
      const target = act.selector
        ? `window.scrollTo({ top: Math.round(document.querySelector('${act.selector}').offsetTop - 84), behavior: 'instant' })`
        : "window.scrollTo({ top: 0, behavior: 'instant' })";
      await cdp.evaluate(target);
      await sleep(1400);
      const data = await cdp.send('Page.captureScreenshot', { format: 'png' });
      await fs.writeFile(path.join(EVIDENCE, act.name), Buffer.from(data.data, 'base64'));
    }
    const actsState = await cdp.evaluate(`(() => {
      const stmt = document.querySelector('.statement');
      const split = document.querySelector('.split');
      const cta = document.querySelector('.nav-cta');
      return {
        hasStatement: !!stmt,
        hasSplit: !!split,
        splitColumns: split ? getComputedStyle(split).gridTemplateColumns.split(' ').length : 0,
        ctaOn: cta ? cta.classList.contains('is-on') : null,
        canvas: (() => { const c = document.getElementById('hero-canvas'); return c ? c.width + 'x' + c.height : null; })(),
      };
    })()`);
    check(
      'R2 首页三幕结构齐全（声明幕 + 深蓝分栏 + 低分辨率画布）',
      actsState.hasStatement && actsState.hasSplit && actsState.splitColumns === 2 && actsState.canvas === '96x60',
      JSON.stringify(actsState)
    );

    // ---------- reduced-motion ----------
    check('R16 公开页面加载期间无控制台错误 / CSP 报错', pageIssues.length === 0, pageIssues.slice(0, 4).join(' | '));
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const reducedLoaded = cdp.once('Page.loadEventFired');
    await cdp.send('Page.navigate', { url: `${BASE}/` });
    await Promise.race([reducedLoaded, sleep(8000)]);
    await sleep(500);
    const reduced = await cdp.evaluate(`(() => {
      const h1 = document.querySelector('.hero h1');
      const spans = h1 ? h1.querySelectorAll('.ch').length : -1;
      const style = h1 ? getComputedStyle(h1) : null;
      return {
        text: h1 ? h1.textContent.replace(/\\s+/g, '') : '',
        spans,
        opacity: style ? style.opacity : null,
        filter: style ? style.filter : null,
      };
    })()`);
    const emphasis = await cdp.evaluate(`(() => {
      const el = document.querySelector('.hero h1');
      return el ? { visible: getComputedStyle(el).visibility, opacity: getComputedStyle(el).opacity } : null;
    })()`);
    check(
      'R17 reduced-motion：标题文字完整可见、未被拆成逐字 span',
      reduced.spans === 0 && reduced.text.length > 8 && reduced.opacity === '1',
      JSON.stringify(reduced)
    );
    check(
      'R17 reduced-motion：主标题容器 visibility/opacity 正常',
      emphasis && emphasis.visible === 'visible' && emphasis.opacity === '1',
      JSON.stringify(emphasis)
    );
    const reducedShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(EVIDENCE, 'home-reduced-motion-1440.png'), Buffer.from(reducedShot.data, 'base64'));

    // ---------- canvas 低分辨率与限帧 ----------
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    const canvasLoaded = cdp.once('Page.loadEventFired');
    await cdp.send('Page.navigate', { url: `${BASE}/` });
    await Promise.race([canvasLoaded, sleep(8000)]);
    await sleep(800);
    const canvas = await cdp.evaluate(`(() => {
      const el = document.getElementById('hero-canvas');
      return el ? { width: el.width, height: el.height, cssWidth: el.clientWidth, cssHeight: el.clientHeight } : null;
    })()`);
    check(
      'R17 hero 画布使用低分辨率位图再由 CSS 拉伸',
      canvas && canvas.width === 96 && canvas.height === 60 && canvas.cssWidth > 900,
      JSON.stringify(canvas)
    );

    const frames = await cdp.evaluate(`new Promise((resolve) => {
      let count = 0;
      const started = performance.now();
      function tick() {
        count += 1;
        if (performance.now() - started < 1000) requestAnimationFrame(tick);
        else resolve(count);
      }
      requestAnimationFrame(tick);
    })`);
    const heroSource = await fs.readFile(path.join(ROOT, 'public', 'assets', 'site.js'), 'utf8');
    check(
      'R17 hero 动画限帧 30fps 且在页面隐藏时暂停（源码断言）',
      /const FRAME = 1000 \/ 30;/.test(heroSource) && /document\.hidden/.test(heroSource),
      '没有找到 FRAME 限帧常量或 document.hidden 判断'
    );
    log(`INFO  无头浏览器 1 秒内 rAF 回调 ${frames} 次（无头模式会主动节流，不能用它判断 30fps 上限）`);

    // ---------- 键盘可达性 ----------
    const focusOrder = [];
    await cdp.send('Runtime.evaluate', { expression: 'document.body.focus(); window.scrollTo(0, 0);' });
    for (let i = 0; i < 6; i += 1) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 9, key: 'Tab', code: 'Tab' });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 9, key: 'Tab', code: 'Tab' });
      await sleep(80);
      const active = await cdp.evaluate(`(() => {
        const el = document.activeElement;
        if (!el) return '';
        const label = (el.getAttribute('aria-label') || el.textContent || el.value || '').trim().slice(0, 24);
        return el.tagName.toLowerCase() + ':' + label + ':' + (el.matches(':focus-visible') ? 'focus-visible' : 'focus');
      })()`);
      focusOrder.push(active);
    }
    check(
      'R16 键盘 Tab 可依次到达跳转链接与导航项',
      focusOrder.length === 6 && focusOrder.every((item) => item && !item.startsWith(':')),
      focusOrder.join(' | ')
    );

    // ---------- 后台：手机视口 + 真实键盘 + 真实上传 ----------
    const ADMIN_USER = argValue('--admin-user', '');
    const ADMIN_PASS = argValue('--admin-pass', '');
    if (!ADMIN_USER || !ADMIN_PASS) {
      log('INFO  未提供 --admin-user / --admin-pass，跳过后台移动端与键盘流程（正式库此时未初始化管理员）');
    } else {
      async function pressKey(key, code, virtualKeyCode) {
        await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: virtualKeyCode });
        if (key === 'Enter') await cdp.send('Input.dispatchKeyEvent', { type: 'char', key, code, text: '\r', windowsVirtualKeyCode: virtualKeyCode });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: virtualKeyCode });
        await sleep(80);
      }

      async function activeId() {
        return cdp.evaluate('document.activeElement ? (document.activeElement.id || document.activeElement.tagName) : ""');
      }

      async function go(url) {
        const loaded = cdp.once('Page.loadEventFired');
        await cdp.send('Page.navigate', { url });
        await Promise.race([loaded, sleep(10000)]);
        await sleep(400);
      }

      async function shot(name) {
        const data = await cdp.send('Page.captureScreenshot', { format: 'png' });
        await fs.writeFile(path.join(EVIDENCE, name), Buffer.from(data.data, 'base64'));
      }

      async function overflow() {
        return cdp.evaluate('Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth');
      }

      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await go(`${BASE}/admin`);
      await cdp.evaluate('document.body.focus(); window.scrollTo(0, 0);');

      // 只用键盘：Tab 到用户名 → 输入 → Tab → 输入密码 → Tab 到登录按钮 → Enter。
      let reached = false;
      for (let i = 0; i < 8; i += 1) {
        await pressKey('Tab', 'Tab', 9);
        if ((await activeId()) === 'login-username') {
          reached = true;
          break;
        }
      }
      check('R18 后台登录可用键盘 Tab 聚焦用户名输入框', reached, `最多 8 次 Tab 后焦点为 ${await activeId()}`);
      await cdp.send('Input.insertText', { text: ADMIN_USER });
      await pressKey('Tab', 'Tab', 9);
      const onPassword = await activeId();
      check('R18 键盘 Tab 从用户名移到密码框', onPassword === 'login-password', `实际焦点 ${onPassword}`);
      await cdp.send('Input.insertText', { text: ADMIN_PASS });
      await pressKey('Tab', 'Tab', 9);
      const onSubmit = await activeId();
      await pressKey('Enter', 'Enter', 13);
      let loggedIn = false;
      for (let i = 0; i < 40; i += 1) {
        loggedIn = await cdp.evaluate("(() => { const view = document.getElementById('admin-view'); return !!view && !view.hidden; })()");
        if (loggedIn) break;
        await sleep(150);
      }
      check('R18 键盘 Tab 到登录按钮并按回车即可登录', loggedIn, `回车前焦点 ${onSubmit}`);
      await sleep(500);
      await shot('admin-dashboard-0390.png');
      check('R16 后台概览 @ 390px 无横向溢出', (await overflow()) <= 0, `溢出 ${await overflow()}px`);

      // 资源编辑弹窗
      await cdp.evaluate("document.querySelector('#admin-tabs button[data-tab=\"resources\"]').click(); document.getElementById('btn-new-resource').click();");
      let modalOpen = false;
      for (let i = 0; i < 30; i += 1) {
        modalOpen = await cdp.evaluate("(() => { const m = document.getElementById('resource-modal'); return !!m && m.open; })()");
        if (modalOpen) break;
        await sleep(100);
      }
      check('R16 后台资源弹窗在手机上可以打开', modalOpen);
      await sleep(300);
      await shot('admin-resource-modal-0390.png');
      check('R16 后台资源弹窗 @ 390px 无横向溢出', (await overflow()) <= 0, `溢出 ${await overflow()}px`);
      await cdp.evaluate("document.querySelector('#resource-modal [data-close]').click()");
      await sleep(300);

      // 安装包上传（真实 File + change 事件 + 真实按钮点击）
      await cdp.evaluate("document.querySelector('#admin-tabs button[data-tab=\"files\"]').click()");
      await sleep(300);
      const uploadSetup = await cdp.evaluate(`(() => {
        const input = document.getElementById('file-input');
        if (!input) return 'no-input';
        const header = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
        const rest = new Uint8Array(2048).fill(0x41);
        const bytes = new Uint8Array(header.length + rest.length);
        bytes.set(header, 0);
        bytes.set(rest, header.length);
        const file = new File([bytes], 'VisualCheck-1.0.exe', { type: 'application/octet-stream' });
        const transfer = new DataTransfer();
        transfer.items.add(file);
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return file.size;
      })()`);
      check('R16 后台可选择本地 .exe 安装包', typeof uploadSetup === 'number' && uploadSetup > 0, String(uploadSetup));
      await cdp.evaluate("document.getElementById('btn-upload').click()");
      let uploaded = false;
      for (let i = 0; i < 60; i += 1) {
        uploaded = await cdp.evaluate("(() => document.body.textContent.includes('VisualCheck-1.0.exe'))()");
        if (uploaded) break;
        await sleep(150);
      }
      check('R16 后台真实上传 .exe 成功并出现在列表', uploaded);
      await shot('admin-files-0390.png');

      // 设置页在 320px
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 720, deviceScaleFactor: 1, mobile: true });
      await cdp.evaluate("document.querySelector('#admin-tabs button[data-tab=\"settings\"]').click()");
      await sleep(500);
      await shot('admin-settings-0320.png');
      check('R16 后台设置页 @ 320px 无横向溢出', (await overflow()) <= 0, `溢出 ${await overflow()}px`);
      // 设置 -> 前台生效（R3）：只有显式要求时才改隔离实例的站点设置。
      if (args.includes('--settings-check')) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
        await cdp.evaluate("document.querySelector('#admin-tabs button[data-tab=\"settings\"]').click()");
        await sleep(400);
        await cdp.evaluate(`(() => {
          const marker = '拾用自检站';
          const set = (id, value) => {
            const el = document.getElementById(id);
            el.value = value;
            el.dispatchEvent(new Event('input', { bubbles: true }));
          };
          set('set-siteName', marker);
          set('set-tagline', '自检标语：来自后台设置。');
          set('set-description', '自检简介：首页首屏应当显示这段文字。');
          set('set-announcement', '自检公告：公开页面顶部应当出现这条。');
          document.querySelector('#settings-form button[type="submit"]').click();
        })()`);
        await sleep(1200);
        await go(`${BASE}/`);
        await sleep(1400);
        const applied = await cdp.evaluate(`(() => ({
          title: document.title,
          brand: (document.querySelector('[data-site-name]') || {}).textContent || '',
          lede: (document.querySelector('.hero .lede') || {}).textContent || '',
          announce: document.querySelector('[data-announcement]') ? document.querySelector('[data-announcement]').textContent : '',
          footer: (document.querySelector('[data-site-tagline]') || {}).textContent || '',
        }))()`);
        check('R3 后台改站名后：首页品牌与页面标题同步变化', applied.brand.includes('拾用自检站') && applied.title.includes('拾用自检站'), JSON.stringify(applied).slice(0, 160));
        check('R3 后台简介与公告在公开页面渲染', applied.lede.includes('自检简介') && applied.announce.includes('自检公告'), JSON.stringify(applied).slice(0, 200));
        check('R3 页脚标语来自设置接口', applied.footer.includes('自检标语'), applied.footer);
        await shot('home-settings-applied.png');
      }

      // 资源 CRUD（R9）：真实表单创建 → 公开页可见 → 确认删除 → 公开页消失
      if (args.includes('--crud-check')) {
        cdp.on('Page.javascriptDialogOpening', () => {
          cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
        });
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
        const crudName = `自检条目-${Date.now().toString().slice(-6)}`;
        await go(`${BASE}/admin`);
        await sleep(1200);
        await cdp.evaluate("document.querySelector('#admin-tabs button[data-tab=\"resources\"]').click(); document.getElementById('btn-new-resource').click();");
        await sleep(500);
        await cdp.evaluate(`(() => {
          const set = (id, value) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.value = value;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          };
          set('res-type', 'website');
          set('res-name', ${JSON.stringify(crudName)});
          set('res-summary', '由视觉自检脚本通过真实表单创建。');
          set('res-description', '用于验证后台新建 → 公开页可见 → 删除的完整链路。');
          set('res-url', 'https://example.com/self-check');
          set('res-status', 'published');
          document.getElementById('resource-submit').click();
        })()`);
        let created = false;
        for (let i = 0; i < 50; i += 1) {
          created = await cdp.evaluate(`document.body.textContent.includes(${JSON.stringify(crudName)})`);
          if (created) break;
          await sleep(150);
        }
        check('R9 后台表单真实填写后可新建并发布网站条目', created, crudName);
        await shot('admin-resource-created.png');

        await go(`${BASE}/websites?q=${encodeURIComponent(crudName)}`);
        await sleep(1200);
        const visible = await cdp.evaluate(`(() => ({
          cards: document.querySelectorAll('#results .res').length,
          hasName: document.body.textContent.includes(${JSON.stringify(crudName)}),
        }))()`);
        check('R9 新建的已发布条目出现在公开列表', visible.cards === 1 && visible.hasName, JSON.stringify(visible));
        await shot('public-created-resource.png');

        await go(`${BASE}/admin`);
        await sleep(1000);
        await cdp.evaluate("document.querySelector('#admin-tabs button[data-tab=\"resources\"]').click()");
        await sleep(800);
        const deleted = await cdp.evaluate(`(() => {
          const rows = [...document.querySelectorAll('#resources-body tr')];
          const row = rows.find((tr) => tr.textContent.includes(${JSON.stringify(crudName)}));
          if (!row) return 'row-missing';
          const button = row.querySelector('.mini.danger');
          if (!button) return 'no-button';
          button.click();
          return 'clicked';
        })()`);
        await sleep(1500);
        const stillListed = await cdp.evaluate(`[...document.querySelectorAll('#resources-body tr')].some((tr) => tr.textContent.includes(${JSON.stringify(crudName)}))`);
        check('R9 后台删除（确认对话框）后列表不再出现', deleted === 'clicked' && stillListed === false, `${deleted} / listed=${stillListed}`);
        await go(`${BASE}/websites?q=${encodeURIComponent(crudName)}`);
        await sleep(1000);
        const publicCount = await cdp.evaluate("document.querySelectorAll('#results .res').length");
        check('R9 删除后公开页面同步消失', publicCount === 0, `仍有 ${publicCount} 条`);
      }

      // 列表分页与请求竞态（R5）
      if (args.includes('--list-check')) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
        await go(`${BASE}/websites`);
        await sleep(1600);
        const page1 = await cdp.evaluate(`(() => ({
          status: document.getElementById('list-status').textContent.trim(),
          cards: document.querySelectorAll('#results .res').length,
        }))()`);
        check('R5 列表首屏显示总数与分页（每页 12 条）', /共 \d+ 条/.test(page1.status) && page1.cards === 12, JSON.stringify(page1));
        const clicked = await cdp.evaluate(`(() => {
          const link = [...document.querySelectorAll('#pagination a')].find((a) => (a.getAttribute('href') || '').includes('page=2'));
          if (!link) return 'no-link';
          link.click();
          return 'ok';
        })()`);
        await sleep(1400);
        const page2 = await cdp.evaluate(`(() => ({
          url: location.search,
          cards: document.querySelectorAll('#results .res').length,
          status: document.getElementById('list-status').textContent.trim(),
        }))()`);
        check('R5 点击第 2 页：URL 带 page=2 且条目与页码同步', clicked === 'ok' && page2.url.includes('page=2') && page2.cards > 0 && page2.status.includes('第 2'), JSON.stringify(page2));

        const race = await cdp.evaluate(`(async () => {
          const select = document.getElementById('sort');
          for (const value of ['name', 'created', 'name', 'created', 'updated']) {
            select.value = value;
            select.dispatchEvent(new Event('change', { bubbles: true }));
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          await new Promise((resolve) => setTimeout(resolve, 1600));
          const params = new URLSearchParams(location.search);
          params.set('pageSize', '12');
          const expected = await (await fetch('/api/resources?' + params.toString())).json();
          const actual = [...document.querySelectorAll('#results .res h3')].map((node) => node.textContent.trim());
          return {
            match: JSON.stringify(expected.items.map((item) => item.name)) === JSON.stringify(actual),
            url: location.search,
            cards: actual.length,
          };
        })()`);
        check('R5 快速连续切换筛选后，列表结果与最终条件一致（旧请求不覆盖新结果）', race.match === true, JSON.stringify(race));
        await shot('list-pagination.png');
      }

      check('R16 后台流程未产生控制台错误 / CSP 报错', pageIssues.length === 0, pageIssues.slice(0, 4).join(' | '));
    }

    // ---------- 资源详情：官网 / 教程入口与窄屏（I4） ----------
    if (args.includes('--detail-check')) {
      const listing = await (await fetch(`${BASE}/api/resources?pageSize=1&type=software&platform=windows`)).json();
      const target = listing.items && listing.items[0];
      if (!target) {
        check('I4 详情页检查需要一个已发布软件条目', false, '接口没有返回软件资源');
      } else {
        const widths = [
          [1440, 1000, 'detail-1440.png'],
          [390, 844, 'detail-0390.png'],
          [320, 720, 'detail-0320.png'],
        ];
        for (const [width, height, name] of widths) {
          await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
          await go(`${BASE}/resources/${target.id}`);
          await sleep(900);
          const info = await cdp.evaluate(`(() => {
            const tutorialLink = document.querySelector('.tutorial-card a');
            const officialLink = [...document.querySelectorAll('.side-card a')].find((a) => /打开官网|访问官网/.test(a.textContent));
            const download = document.querySelector('a[href^="/api/downloads/"]');
            const card = tutorialLink ? tutorialLink.closest('.tutorial-card') : null;
            const cardText = card ? card.textContent : '';
            return {
              title: document.title,
              official: officialLink ? officialLink.getAttribute('href') : null,
              officialRel: officialLink ? officialLink.getAttribute('rel') : null,
              tutorial: tutorialLink ? tutorialLink.getAttribute('href') : null,
              tutorialRel: tutorialLink ? tutorialLink.getAttribute('rel') : null,
              hasLikes: /点赞\\s*[\\d,]+/.test(cardText),
              hasChecked: /核查于\\s*\\d{4}-\\d{2}-\\d{2}/.test(cardText),
              download: download ? download.getAttribute('href') : null,
              overflow: document.documentElement.scrollWidth - window.innerWidth,
            };
          })()`);
          const linksOk = /^https:\/\//.test(info.official || '') && /^https:\/\/www\.bilibili\.com\/video\/BV/.test(info.tutorial || '');
          const relOk = info.officialRel === 'noopener noreferrer' && info.tutorialRel === 'noopener noreferrer';
          check(
            `I4 详情页 ${width}px：官网与教程外链可点、带 noopener、点赞与核查日期可见、无横向溢出`,
            linksOk && relOk && info.hasLikes && info.hasChecked && info.overflow <= 0 && Boolean(info.download),
            JSON.stringify(info)
          );
          await shot(name);
        }
      }
    }

    log(`\n== 视觉自检结果：${failures === 0 ? '全部通过' : `${failures} 项未通过`} ==`);
    const logName = argValue('--log-name', 'visual-check.log');
    await fs.writeFile(path.join(EVIDENCE, logName), `${logs.join('\n')}\n`, 'utf8');
  } finally {
    try {
      child.kill('SIGKILL');
    } catch {
      /* 已经退出 */
    }
  }

  process.exitCode = failures ? 1 : 0;
}

main().catch((error) => {
  console.error('视觉自检中断：', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
