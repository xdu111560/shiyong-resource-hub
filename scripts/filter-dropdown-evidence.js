'use strict';
/* 后台筛选下拉（filter-select.js）真实浏览器回归：D1–D4 的自动化部分。
 * 用系统 Chrome 的 CDP 驱动，无需额外依赖；断言失败即以非 0 退出码结束。 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'evidence', 'admin-filter-dropdown');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const DEBUG_PORT = 9336;

function parseArgs(argv) {
  const args = { base: 'http://127.0.0.1:4191', admin: 'admin', password: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--base') args.base = argv[++i];
    else if (item === '--admin') args.admin = argv[++i];
    else if (item === '--password') args.password = argv[++i];
    else if (item === '--out') args.out = argv[++i];
  }
  return args;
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
  const outDir = args.out || OUT_DIR;
  fs.mkdirSync(outDir, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'filter-dd-chrome-'));
  const chrome = cp.spawn(
    CHROME,
    ['--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, '--window-size=1440,900', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', 'about:blank'],
    { stdio: 'ignore' }
  );

  const result = { base: args.base, startedAt: new Date().toISOString(), steps: [], screenshots: [], ok: false };
  let browser = null;
  try {
    const browserWs = await waitForDebugger();
    browser = new Cdp(browserWs);
    await browser.ready;
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
    const page = {
      send: (method, params) => browser.send(method, params || {}, sessionId),
      async eval(expression) {
        const res = await browser.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId);
        if (res.exceptionDetails) throw new Error(`页面脚本异常：${res.exceptionDetails.text}`);
        return res.result.value;
      },
      async shot(name) {
        const res = await browser.send('Page.captureScreenshot', { format: 'png' }, sessionId);
        fs.writeFileSync(path.join(outDir, name), Buffer.from(res.data, 'base64'));
        result.screenshots.push(name);
        return name;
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

    const gotoAdmin = async () => {
      await page.send('Page.navigate', { url: `${args.base}/admin` });
      await sleep(1200);
    };
    const openResourcesPanel = `(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      for (let i = 0; i < 40; i += 1) {
        if (document.querySelectorAll('.select-trigger').length >= 5) break;
        await wait(150);
      }
      const tab = Array.from(document.querySelectorAll('.admin-tabs a, .admin-tabs button')).find((el) => /资源/.test(el.textContent || ''));
      if (tab) tab.click();
      await wait(400);
      return {
        triggers: document.querySelectorAll('.select-trigger').length,
        rows: document.querySelectorAll('#resources-body tr').length,
      };
    })()`;
    const openMenu = (index) => `(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const trigger = document.querySelectorAll('.select-trigger')[${index}];
      trigger.click();
      await wait(200);
      const panel = document.getElementById(trigger.getAttribute('aria-controls'));
      const rect = panel.getBoundingClientRect();
      const triggerRect = trigger.getBoundingClientRect();
      const styles = getComputedStyle(panel);
      const options = Array.from(panel.querySelectorAll('.select-option'));
      return {
        label: trigger.querySelector('.select-trigger-label').textContent,
        expanded: trigger.getAttribute('aria-expanded'),
        role: trigger.getAttribute('role'),
        ariaLabel: trigger.getAttribute('aria-label'),
        activedescendant: trigger.getAttribute('aria-activedescendant'),
        panel: {
          hidden: panel.hidden,
          role: panel.getAttribute('role'),
          position: styles.position,
          background: styles.backgroundColor,
          radius: styles.borderRadius,
          shadow: styles.boxShadow,
          border: styles.borderColor,
          padding: styles.padding,
          width: Math.round(rect.width),
          gap: Math.round(rect.top - triggerRect.bottom),
          top: Math.round(rect.top),
          bottom: Math.round(rect.bottom),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          inViewport: rect.top >= 0 && rect.left >= 0 && rect.right <= document.documentElement.clientWidth && rect.bottom <= window.innerHeight,
        },
        optionCount: options.length,
        sourceOptions: document.querySelectorAll('select[data-filter-select]')[${index}].options.length,
        triggerWidth: Math.round(triggerRect.width),
        optionHeight: options.length ? Math.round(options[0].getBoundingClientRect().height) : 0,
        selected: options.filter((o) => o.getAttribute('aria-selected') === 'true').map((o) => o.textContent.trim()),
        activeCount: options.filter((o) => o.classList.contains('is-active')).length,
      };
    })()`;

    await step('登录并进入后台资源列表', async () => {
      await gotoAdmin();
      const login = await page.eval(`(async () => {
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
      await gotoAdmin();
      const opened = await page.eval(openResourcesPanel);
      if (opened.triggers < 5) throw new Error(`自绘触发器只有 ${opened.triggers} 个`);
      if (!opened.rows) throw new Error('资源列表没有行');
      return opened;
    });

    await step('D1/D3 五个筛选器都是自绘下拉且语义完整', async () => {
      const info = await page.eval(`(() => {
        const triggers = Array.from(document.querySelectorAll('.select-trigger'));
        const selects = Array.from(document.querySelectorAll('select[data-filter-select]'));
        return {
          triggers: triggers.map((t) => ({ role: t.getAttribute('role'), label: t.getAttribute('aria-label'), controls: t.getAttribute('aria-controls'), expanded: t.getAttribute('aria-expanded') })),
          selects: selects.map((s) => ({ id: s.id, hidden: s.tabIndex === -1 && s.getAttribute('aria-hidden') === 'true', nativeVisible: s.getBoundingClientRect().width > 2 })),
          panelsAppendedToBody: triggers.every((t) => document.body.contains(document.getElementById(t.getAttribute('aria-controls')))),
          nativePopupPossible: selects.some((s) => s.getBoundingClientRect().width > 2),
        };
      })()`);
      if (info.triggers.length !== 5) throw new Error(`触发器数量 ${info.triggers.length}`);
      if (!info.triggers.every((t) => t.role === 'combobox' && t.controls && t.expanded === 'false')) throw new Error(`触发器语义不完整 ${JSON.stringify(info.triggers)}`);
      if (!info.selects.every((s) => s.hidden && !s.nativeVisible)) throw new Error('原生 select 仍然可见，会出现两个控件');
      if (!info.panelsAppendedToBody) throw new Error('面板没有挂到 body 上');
      return { triggers: info.triggers.map((t) => t.label), selects: info.selects.map((s) => s.id) };
    });

    const menus = [
      { index: 0, id: 'filter-status', shot: '01-filter-status-1440.png' },
      { index: 1, id: 'filter-type', shot: '02-filter-type-1440.png' },
      { index: 2, id: 'filter-category', shot: '03-filter-category-1440.png' },
      { index: 3, id: 'filter-icon', shot: '04-filter-icon-1440.png' },
      { index: 4, id: 'filter-page-size', shot: '05-filter-page-size-1440.png' },
    ];

    for (const menu of menus) {
      await step(`D1 打开「${menu.id}」菜单：样式、行高、位置与选中态`, async () => {
        const detail = await page.eval(openMenu(menu.index));
        if (detail.expanded !== 'true' || detail.panel.hidden) throw new Error('菜单没有展开');
        if (detail.panel.role !== 'listbox') throw new Error('面板缺少 listbox 语义');
        if (detail.panel.position !== 'fixed') throw new Error(`面板定位应为 fixed，实际 ${detail.panel.position}`);
        if (detail.panel.background !== 'rgb(255, 255, 255)') throw new Error(`面板底色应为白色，实际 ${detail.panel.background}`);
        if (parseFloat(detail.panel.radius) < 12) throw new Error(`圆角应 ≥12px，实际 ${detail.panel.radius}`);
        if (!detail.panel.shadow || detail.panel.shadow === 'none') throw new Error('面板缺少柔和阴影');
        if (detail.panel.gap < 6 || detail.panel.gap > 8) throw new Error(`面板与触发器间距应为 6–8px，实际 ${detail.panel.gap}`);
        if (detail.optionHeight < 40) throw new Error(`选项行高应 ≥40px，实际 ${detail.optionHeight}`);
        if (detail.panel.width < detail.triggerWidth) throw new Error(`面板宽 ${detail.panel.width} 小于触发器宽 ${detail.triggerWidth}`);
        if (detail.panel.width > 220) throw new Error(`面板宽 ${detail.panel.width} 超过 220px 上限`);
        if (!detail.panel.inViewport) throw new Error('面板超出视口');
        if (detail.optionCount !== detail.sourceOptions) {
          throw new Error(`面板选项数 ${detail.optionCount} 与原生 select 不一致（${detail.sourceOptions}）`);
        }
        if (detail.activeCount !== 1) throw new Error('打开时应有一个键盘焦点项');
        if (!detail.selected.length) throw new Error('没有标记选中项');
        await page.shot(menu.shot);
        return { label: detail.label, options: detail.optionCount, selected: detail.selected[0], height: detail.optionHeight, gap: detail.panel.gap, width: detail.panel.width };
      });
      // 关闭，进入下一个
      await page.eval("document.querySelectorAll('.select-trigger')[" + menu.index + "].click()");
      await sleep(150);
    }

    await step('D4 1440 宽：页面无横向溢出，展开面板不越界', async () => {
      const detail = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const trigger = document.querySelectorAll('.select-trigger')[2];
        trigger.scrollIntoView({ block: 'center' });
        await wait(150);
        trigger.click();
        await wait(220);
        const panel = document.getElementById(trigger.getAttribute('aria-controls'));
        const rect = panel.getBoundingClientRect();
        const detail = {
          vw: document.documentElement.clientWidth,
          docScrollWidth: document.documentElement.scrollWidth,
          bodyScrollWidth: document.body.scrollWidth,
          panelLeft: Math.round(rect.left),
          panelRight: Math.round(rect.right),
          panelInViewport: rect.left >= 0 && rect.right <= document.documentElement.clientWidth,
        };
        trigger.click();
        await wait(120);
        return detail;
      })()`);
      if (detail.vw < 1400) throw new Error(`当前视口不是 1440（vw=${detail.vw}）`);
      if (detail.docScrollWidth > detail.vw || detail.bodyScrollWidth > detail.vw) {
        throw new Error(`1440 出现横向溢出：doc=${detail.docScrollWidth} body=${detail.bodyScrollWidth} vw=${detail.vw}`);
      }
      if (!detail.panelInViewport) throw new Error(`1440 面板越界：left=${detail.panelLeft} right=${detail.panelRight}`);
      return detail;
    });

    await step('D1 分类菜单一次完整可见 6 项以上，且最长中文分类名不被截断', async () => {
      const top = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const trigger = document.querySelectorAll('.select-trigger')[2];
        const panel = document.getElementById(trigger.getAttribute('aria-controls'));
        if (panel.hidden) { trigger.click(); await wait(260); }
        panel.scrollTop = 0;
        await wait(160);
        const panelBox = panel.getBoundingClientRect();
        const rows = Array.from(panel.querySelectorAll('.select-option'));
        const visible = rows.filter((row) => {
          const box = row.getBoundingClientRect();
          return box.top >= panelBox.top - 1 && box.bottom <= panelBox.bottom + 1;
        });
        return {
          count: rows.length,
          visibleCount: visible.length,
          visibleLabels: visible.map((row) => row.textContent.trim()),
          maxHeight: Math.round(panelBox.height),
          scrollable: panel.scrollHeight > panel.clientHeight,
        };
      })()`);
      if (top.count < 14) throw new Error(`分类菜单只有 ${top.count} 项，预期 14 项（含长名分类）`);
      if (top.visibleCount < 6) throw new Error(`面板一次只完整显示 ${top.visibleCount} 项，少于 6 项：${top.visibleLabels.join('、')}`);
      if (top.maxHeight > 282) throw new Error(`面板高度应 ≤280px，实际 ${top.maxHeight}`);
      await page.shot('12-filter-six-visible-1440.png');

      const longest = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const trigger = document.querySelectorAll('.select-trigger')[2];
        const panel = document.getElementById(trigger.getAttribute('aria-controls'));
        if (panel.hidden) { trigger.click(); await wait(260); }
        const texts = Array.from(panel.querySelectorAll('.select-option-text'));
        const target = texts.slice().sort((a, b) => b.textContent.length - a.textContent.length)[0];
        const row = target.closest('.select-option');
        panel.scrollTop = Math.max(0, row.offsetTop - 4);
        await wait(180);
        const panelBox = panel.getBoundingClientRect();
        const box = row.getBoundingClientRect();
        return {
          text: target.textContent,
          fullyVisible: box.top >= panelBox.top - 1 && box.bottom <= panelBox.bottom + 1,
          truncated: texts.filter((t) => t.scrollWidth > t.clientWidth + 1).map((t) => t.textContent),
          checkVisible: Boolean(panel.querySelector('.select-option.is-selected .select-option-check')),
        };
      })()`);
      if (longest.truncated.length) throw new Error(`分类名被截断：${longest.truncated.join('、')}`);
      if (!longest.fullyVisible) throw new Error(`最长的分类名没有完整显示：${longest.text}`);
      if (!longest.checkVisible) throw new Error('选中项没有显示勾选标记');
      await page.shot('06-filter-category-long-list-1440.png');
      await page.eval(`(() => { const trigger = document.querySelectorAll('.select-trigger')[2]; trigger.click(); return true; })()`);
      return { count: top.count, visibleCount: top.visibleCount, maxHeight: top.maxHeight, longest: longest.text };
    });

    await step('D3 键盘（合成事件）：方向键只移动不提交，Enter 提交一次，Escape 取消', async () => {
      const detail = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const trigger = document.querySelectorAll('.select-trigger')[1];
        const select = document.getElementById('filter-type');
        const calls = [];
        const origin = window.fetch;
        window.fetch = (input, init) => { calls.push(String(input)); return origin(input, init); };
        trigger.click();
        await wait(150);
        const panel = document.getElementById(trigger.getAttribute('aria-controls'));
        const activeId = () => trigger.getAttribute('aria-activedescendant');
        const start = activeId();
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        const afterDown = { active: activeId(), value: select.value, expanded: trigger.getAttribute('aria-expanded') };
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        const afterSecond = activeId();
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        const afterEnd = activeId();
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        const afterHome = activeId();
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        const afterEscape = { expanded: trigger.getAttribute('aria-expanded'), value: select.value, focused: document.activeElement === trigger };
        await wait(200);
        const callsAfterEscape = calls.filter((url) => url.includes('/resources'));
        // 再次打开并 Enter 确认
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        await wait(150);
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await wait(600);
        window.fetch = origin;
        await wait(300);
        return {
          start, afterDown, afterSecond, afterEnd, afterHome, afterEscape,
          callsAfterEscape,
          committed: { value: select.value, expanded: trigger.getAttribute('aria-expanded'), label: trigger.querySelector('.select-trigger-label').textContent, requests: calls.filter((url) => url.includes('/resources')) },
          panelHidden: document.getElementById(trigger.getAttribute('aria-controls')).hidden,
        };
      })()`);
      if (detail.afterDown.value !== detail.start && detail.afterDown.value !== '') {
        throw new Error('方向键移动时就把值提交了');
      }
      if (!detail.afterDown.expanded) throw new Error('方向键把菜单关掉了');
      if (detail.callsAfterEscape.length) throw new Error('方向键/关闭不应该触发筛选请求');
      if (!detail.afterEscape.focused) throw new Error('Escape 后焦点没有回到触发器');
      if (detail.afterEscape.expanded === 'true') throw new Error('Escape 没有关闭菜单');
      if (detail.committed.requests.length !== 1) throw new Error(`Enter 确认应只发一次请求，实际 ${detail.committed.requests.length}`);
      if (detail.committed.expanded === 'true' || !detail.panelHidden) throw new Error('确认后菜单没有关闭');
      if (!detail.committed.requests[0].includes(`type=${detail.committed.value}`)) throw new Error('请求里的类型参数与选中值不一致');
      return { value: detail.committed.value, label: detail.committed.label, requests: detail.committed.requests };
    });

    await step('D3 真实按键（CDP Input.dispatchKeyEvent）：Space 打开、方向键移动、Enter 提交一次、Escape 取消', async () => {
      const VK = { Space: 32, ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27, Home: 36, End: 35 };
      const press = async (key) => {
        const code = key === 'Space' ? 'Space' : key;
        await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: key === 'Space' ? ' ' : key, code, windowsVirtualKeyCode: VK[key], nativeVirtualKeyCode: VK[key] });
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: key === 'Space' ? ' ' : key, code, windowsVirtualKeyCode: VK[key], nativeVirtualKeyCode: VK[key] });
        await sleep(160);
      };
      const state = () => page.eval(`(() => {
        const trigger = document.querySelectorAll('.select-trigger')[0];
        const select = document.getElementById('filter-status');
        return {
          active: trigger.getAttribute('aria-activedescendant'),
          value: select.value,
          expanded: trigger.getAttribute('aria-expanded') === 'true',
          label: trigger.querySelector('.select-trigger-label').textContent,
          panelHidden: document.getElementById(trigger.getAttribute('aria-controls')).hidden,
          focused: document.activeElement === trigger,
          requests: (window.__realKeyReqs || []).slice(),
        };
      })()`);

      await page.eval(`(() => {
        window.__realKeyReqs = [];
        if (!window.__realKeyHook) {
          window.__realKeyHook = true;
          const origin = window.fetch;
          window.fetch = (input, init) => {
            const url = String(input);
            if (url.includes('/api/admin/resources')) window.__realKeyReqs.push(url);
            return origin(input, init);
          };
        }
        const trigger = document.querySelectorAll('.select-trigger')[0];
        trigger.focus();
        return true;
      })()`);

      await press('Space');
      const afterSpace = await state();
      if (!afterSpace.expanded) throw new Error('Space 没有打开菜单（真实按键）');
      await press('ArrowDown');
      const afterDown = await state();
      if (afterDown.value !== afterSpace.value) throw new Error('方向键移动时就把值提交了（真实按键）');
      if (afterDown.requests.length) throw new Error('方向键不应触发筛选请求（真实按键）');
      if (afterDown.active === afterSpace.active) throw new Error('方向键没有移动高亮项（真实按键）');
      await press('ArrowUp');
      const afterSecond = await state();
      if (afterSecond.active !== afterSpace.active) throw new Error('方向键上移没有回到原高亮项（真实按键）');
      if (afterSecond.value !== afterSpace.value) throw new Error('方向键上移时就把值提交了（真实按键）');
      await press('ArrowDown');
      const beforeEnter = await state();
      if (beforeEnter.active === afterSpace.active) throw new Error('确认前没有移到新值（真实按键）');
      await press('Enter');
      const afterEnter = await state();
      if (afterEnter.value === afterSpace.value) throw new Error('Enter 没有提交新的值（真实按键）');
      if (afterEnter.expanded || !afterEnter.panelHidden) throw new Error('Enter 确认后菜单没有关闭（真实按键）');
      if (afterEnter.requests.length !== 1) throw new Error(`Enter 确认应只发一次请求，实际 ${afterEnter.requests.length}（真实按键）`);
      if (!afterEnter.requests[0].includes(`status=${afterEnter.value}`)) throw new Error('真实按键提交的请求参数与选中值不一致');

      await page.eval(`(() => { const trigger = document.querySelectorAll('.select-trigger')[0]; trigger.focus(); trigger.click(); return true; })()`);
      await sleep(200);
      await press('Escape');
      const afterEscape = await state();
      if (afterEscape.expanded) throw new Error('Escape 没有关闭菜单（真实按键）');
      if (!afterEscape.focused) throw new Error('Escape 后焦点没有回到触发器（真实按键）');
      if (afterEscape.requests.length !== afterEnter.requests.length) throw new Error('Escape 不应触发筛选请求（真实按键）');
      // 复位到默认值，避免影响后续「五类筛选各发一次请求」的用例
      await page.eval(`(() => {
        const select = document.getElementById('filter-status');
        select.value = 'all';
        const trigger = document.querySelectorAll('.select-trigger')[0];
        trigger.querySelector('.select-trigger-label').textContent = '全部状态';
        return select.value;
      })()`);
      return { openedBySpace: afterSpace.expanded, moved: afterDown.active, back: afterSecond.active, committed: afterEnter.value, label: afterEnter.label, requests: afterEnter.requests.length, escapeClosed: !afterEscape.expanded, focused: afterEscape.focused };
    });

    await step('D1 选项悬停有淡灰蓝反馈，移出后复原', async () => {
      const start = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const trigger = document.querySelectorAll('.select-trigger')[3];
        trigger.click();
        await wait(200);
        const panel = document.getElementById(trigger.getAttribute('aria-controls'));
        const row = Array.from(panel.querySelectorAll('.select-option')).find((item) => item.dataset.value === 'configured');
        const rect = row.getBoundingClientRect();
        return {
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2),
          before: getComputedStyle(row).backgroundColor,
          hoverRule: Array.from(document.styleSheets).some((sheet) => {
            try {
              return Array.from(sheet.cssRules).some((rule) => String(rule.selectorText || '').includes('.select-option') && String(rule.selectorText).includes(':hover'));
            } catch { return false; }
          }),
        };
      })()`);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x, y: start.y, button: 'none' });
      await sleep(200);
      const hoveredColor = await page.eval(`(() => {
        const panel = document.querySelector('.select-panel:not([hidden])');
        const row = Array.from(panel.querySelectorAll('.select-option')).find((item) => item.dataset.value === 'configured');
        return getComputedStyle(row).backgroundColor;
      })()`);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4, button: 'none' });
      await sleep(200);
      const restored = await page.eval(`(() => {
        const panel = document.querySelector('.select-panel:not([hidden])');
        const row = Array.from(panel.querySelectorAll('.select-option')).find((item) => item.dataset.value === 'configured');
        return getComputedStyle(row).backgroundColor;
      })()`);
      await page.eval("document.querySelectorAll('.select-trigger')[3].click()");
      await sleep(120);
      if (!start.hoverRule) throw new Error('样式表里没有 .select-option:hover 规则');
      if (hoveredColor === start.before) throw new Error(`悬停没有改变底色（${start.before}）`);
      if (restored !== start.before) throw new Error(`移出后底色没有复原（${restored} vs ${start.before}）`);
      return { before: start.before, hovered: hoveredColor, restored };
    });

    await step('D3 Tab 关闭菜单且不困住焦点，隐藏面板不可聚焦', async () => {
      const focusInfo = await page.eval(`(() => {
        const trigger = document.querySelectorAll('.select-trigger')[3];
        trigger.focus();
        const panel = document.getElementById(trigger.getAttribute('aria-controls'));
        return {
          focused: document.activeElement === trigger,
          focusables: panel.querySelectorAll('button, a, input, select, textarea, [tabindex]:not([tabindex="-1"])').length,
        };
      })()`);
      const key = async (name, code, vk) => {
        await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
      };
      await key('ArrowDown', 'ArrowDown', 40);
      await sleep(200);
      const opened = await page.eval(`(() => {
        const trigger = document.querySelectorAll('.select-trigger')[3];
        const panel = document.getElementById(trigger.getAttribute('aria-controls'));
        return { expanded: trigger.getAttribute('aria-expanded'), hidden: panel.hidden };
      })()`);
      await key('Tab', 'Tab', 9);
      await sleep(220);
      const closed = await page.eval(`(() => {
        const trigger = document.querySelectorAll('.select-trigger')[3];
        const panel = document.getElementById(trigger.getAttribute('aria-controls'));
        const active = document.activeElement;
        return {
          hidden: panel.hidden,
          expanded: trigger.getAttribute('aria-expanded'),
          panelIsHiddenAttr: panel.hasAttribute('hidden'),
          triggerFocused: active === trigger,
          activeTag: active ? active.tagName : '',
          activeText: active ? (active.textContent || '').trim().slice(0, 12) : '',
          openPanels: document.querySelectorAll('.select-panel:not([hidden])').length,
        };
      })()`);
      if (!focusInfo.focused) throw new Error('触发器没有获得焦点，无法验证 Tab');
      if (focusInfo.focusables !== 0) throw new Error('面板内部有可聚焦元素，会形成焦点陷阱');
      if (opened.expanded !== 'true' || opened.hidden) throw new Error('方向键没有打开菜单');
      if (!closed.hidden) throw new Error('Tab 后菜单没有关闭');
      if (closed.expanded === 'true') throw new Error('aria-expanded 没有复位');
      if (closed.triggerFocused) throw new Error('Tab 后焦点仍停在触发器上');
      if (closed.openPanels !== 0) throw new Error('Tab 后仍有菜单打开');
      return { focusables: focusInfo.focusables, opened: opened.expanded, closed, movedTo: closed.activeTag };
    });

    await step('D3 同时只开一个菜单，点外部关闭', async () => {
      const detail = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const triggers = Array.from(document.querySelectorAll('.select-trigger'));
        triggers[0].click();
        await wait(120);
        triggers[3].click();
        await wait(160);
        const openCount = document.querySelectorAll('.select-panel:not([hidden])').length;
        const firstExpanded = triggers[0].getAttribute('aria-expanded');
        document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        await wait(150);
        return { openCount, firstExpanded, afterOutside: document.querySelectorAll('.select-panel:not([hidden])').length };
      })()`);
      if (detail.openCount !== 1) throw new Error(`同时打开了 ${detail.openCount} 个面板`);
      if (detail.firstExpanded === 'true') throw new Error('第一个面板没有关闭');
      if (detail.afterOutside !== 0) throw new Error('点击外部没有关闭面板');
      return detail;
    });

    await step('D2 五类筛选分别发出正确请求，分页归零且无重复请求', async () => {
      const detail = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const calls = [];
        const origin = window.fetch;
        window.fetch = (input, init) => { calls.push(String(input)); return origin(input, init); };
        const pick = async (index, value) => {
          const trigger = document.querySelectorAll('.select-trigger')[index];
          trigger.click();
          await wait(150);
          const panel = document.getElementById(trigger.getAttribute('aria-controls'));
          const row = Array.from(panel.querySelectorAll('.select-option')).find((item) => item.dataset.value === String(value));
          if (!row) return { ok: false, value, options: Array.from(panel.querySelectorAll('.select-option')).map((i) => i.dataset.value) };
          row.click();
          await wait(700);
          return { ok: true, value, label: trigger.querySelector('.select-trigger-label').textContent };
        };
        const out = {};
        out.category = await pick(2, 'productivity');
        out.type = await pick(1, 'software');
        out.status = await pick(0, 'published');
        out.icon = await pick(3, 'configured');
        out.pageSize = await pick(4, '10');
        window.fetch = origin;
        await wait(400);
        return { out, requests: calls.filter((url) => url.includes('/resources?')), rows: document.querySelectorAll('#resources-body tr').length };
      })()`);
      const req = detail.requests;
      if (req.length !== 5) throw new Error(`应发出 5 次筛选请求，实际 ${req.length}：${JSON.stringify(req)}`);
      const last = req[req.length - 1];
      for (const token of ['category=productivity', 'type=software', 'status=published', 'icon=configured', 'pageSize=10']) {
        if (!last.includes(token)) throw new Error(`最后一次请求缺少 ${token}：${last}`);
      }
      if (!last.includes('page=1')) throw new Error(`筛选后分页应回到第一页：${last}`);
      if (detail.rows > 10) throw new Error(`每页 10 条时列表行数 ${detail.rows} 超限`);
      return { requests: req, rows: detail.rows, labels: detail.out };
    });

    await step('D2 分类动态刷新与重置后标签/值仍一致（走后台真实刷新路径）', async () => {
      const created = await page.eval(`(async () => {
        await fetch('/api/admin/session', { credentials: 'include' });
        const cookie = document.cookie.split(';').map((item) => item.trim()).find((item) => item.startsWith('csrf='));
        const csrf = cookie ? decodeURIComponent(cookie.slice('csrf='.length)) : '';
        const slug = 'temp-refresh-' + Date.now().toString(36);
        const res = await fetch('/api/admin/categories', {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
          body: JSON.stringify({ name: '临时刷新校验分类', slug }),
        });
        let payload = null;
        try { payload = await res.clone().json(); } catch { payload = null; }
        const id = payload && (payload.id || (payload.item && payload.item.id) || (payload.category && payload.category.id));
        return { status: res.status, slug, id: id || null };
      })()`);
      if (created.status !== 200 && created.status !== 201) throw new Error(`新增分类失败 ${created.status}`);
      const detail = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const tabs = Array.from(document.querySelectorAll('.admin-tabs button'));
        const trigger = document.querySelectorAll('.select-trigger')[2];
        const select = document.getElementById('filter-category');
        const before = { value: select.value, label: trigger.querySelector('.select-trigger-label').textContent, options: select.options.length };
        // 真实路径：切到「分类」拉取分类，再切回「资源」由 admin.js 重建筛选选项
        tabs.find((tab) => tab.textContent.trim() === '分类').click();
        await wait(900);
        tabs.find((tab) => tab.textContent.trim() === '资源').click();
        await wait(1100);
        const afterRefresh = {
          value: select.value,
          label: trigger.querySelector('.select-trigger-label').textContent,
          options: select.options.length,
          hasNew: Array.from(select.options).some((option) => option.value === ${JSON.stringify(created.slug)}),
        };
        select.value = '';
        await wait(150);
        const afterReset = { value: select.value, label: trigger.querySelector('.select-trigger-label').textContent };
        return { before, afterRefresh, afterReset, maxWidth: Math.round(document.querySelector('.select-panel') ? 0 : 0) };
      })()`);
      if (detail.afterRefresh.value !== detail.before.value) throw new Error('分类刷新后值被清空');
      if (!detail.afterRefresh.hasNew) throw new Error('后台新增的分类没有出现在筛选下拉里');
      if (detail.afterRefresh.options <= detail.before.options) throw new Error('分类刷新后选项数量没有增加');
      if (detail.afterRefresh.label === '全部分类') throw new Error(`分类刷新后标签没有同步：${detail.afterRefresh.label}`);
      if (detail.afterReset.label !== '全部分类') throw new Error(`重置后标签没有同步：${detail.afterReset.label}`);
      // 收尾：删除本次新增的临时分类，夹具保持可重复运行
      await page.eval(`(async () => {
        await fetch('/api/admin/session', { credentials: 'include' });
        const cookie = document.cookie.split(';').map((item) => item.trim()).find((item) => item.startsWith('csrf='));
        const csrf = cookie ? decodeURIComponent(cookie.slice('csrf='.length)) : '';
        const list = await (await fetch('/api/admin/categories', { credentials: 'include' })).json();
        const target = (list.items || list || []).find((item) => item.slug === ${JSON.stringify(created.slug)});
        if (!target) return { removed: false };
        const res = await fetch('/api/admin/categories/' + target.id, { method: 'DELETE', credentials: 'include', headers: { 'x-csrf-token': csrf } });
        return { removed: res.ok, id: target.id };
      })()`);
      return { before: detail.before, afterRefresh: detail.afterRefresh, afterReset: detail.afterReset, slug: created.slug, id: created.id };
    });

    await step('D4 近视口底部时向上展开且不越界', async () => {
      await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 300, deviceScaleFactor: 1, mobile: false });
      await sleep(300);
      const detail = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const trigger = document.querySelectorAll('.select-trigger')[2];
        trigger.click();
        await wait(200);
        const panel = document.getElementById(trigger.getAttribute('aria-controls'));
        const rect = panel.getBoundingClientRect();
        const triggerRect = trigger.getBoundingClientRect();
        const out = {
          flipUp: rect.bottom <= triggerRect.top,
          gap: Math.round(triggerRect.top - rect.bottom),
          top: Math.round(rect.top),
          bottom: Math.round(rect.bottom),
          triggerTop: Math.round(triggerRect.top),
          inViewport: rect.top >= 0 && rect.bottom <= window.innerHeight,
          height: Math.round(rect.height),
        };
        return out;
      })()`);
      await page.shot('07-filter-flip-up-1440.png');
      await page.eval("document.querySelectorAll('.select-trigger')[2].click()");
      await page.send('Emulation.clearDeviceMetricsOverride');
      await sleep(250);
      if (!detail.flipUp) throw new Error(`空间不足时没有上翻：${JSON.stringify(detail)}`);
      if (detail.gap < 4 || detail.gap > 8) throw new Error(`上翻时间距异常 ${detail.gap}`);
      if (!detail.inViewport) throw new Error('上翻后仍超出视口');
      return detail;
    });

    await step('D4 页面滚动时面板跟随触发器或安全关闭', async () => {
      await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 520, deviceScaleFactor: 1, mobile: false });
      await sleep(300);
      const detail = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const before = window.scrollY;
        const trigger = document.querySelectorAll('.select-trigger')[0];
        trigger.scrollIntoView({ block: 'center' });
        await wait(200);
        trigger.click();
        await wait(150);
        const panel = document.getElementById(trigger.getAttribute('aria-controls'));
        const firstTop = Math.round(panel.getBoundingClientRect().top);
        const scrollBefore = window.scrollY;
        window.scrollBy(0, 60);
        await wait(200);
        const scrollAfter = window.scrollY;
        const afterTop = Math.round(panel.getBoundingClientRect().top);
        const triggerTop = Math.round(trigger.getBoundingClientRect().top);
        const stillOpen = !panel.hidden;
        const scrolled = scrollAfter - scrollBefore;
        const triggerDelta = triggerTop + 6 + (afterTop - firstTop) - triggerTop;
        window.scrollTo(0, before);
        return { firstTop, afterTop, triggerTop, stillOpen, scrolled, triggerDelta, delta: afterTop - firstTop };
      })()`);
      await page.send('Emulation.clearDeviceMetricsOverride');
      await sleep(200);
      if (!detail.scrolled) throw new Error('矮视口下页面仍不可滚动，无法验证跟随');
      if (detail.stillOpen && Math.abs(detail.delta + detail.scrolled) > 2) throw new Error(`滚动后面板没有跟随：${JSON.stringify(detail)}`);
      return detail;
    });

    for (const [width, height, shot, label] of [[768, 900, '08-filter-768.png', '平板 768'], [390, 844, '09-filter-390.png', '手机 390'], [320, 780, '10-filter-320.png', '窄屏 320']]) {
      await step(`D4 ${label} 宽：筛选行换行、无横向溢出、面板不越界`, async () => {
        await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width <= 420 });
        await page.send('Emulation.setTouchEmulationEnabled', { enabled: width <= 420, maxTouchPoints: 5 });
        await page.send('Page.navigate', { url: `${args.base}/admin` });
        await sleep(1200);
        await page.eval(openResourcesPanel);
        const detail = await page.eval(`(async () => {
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const trigger = document.querySelectorAll('.select-trigger')[2];
          trigger.scrollIntoView({ block: 'center' });
          await wait(300);
          // 等待宿主面板可见（窄屏下资源面板延迟加载时触发器尺寸为 0，打开会被忽略）
          for (let i = 0; i < 20 && (trigger.offsetWidth === 0 || trigger.disabled); i += 1) await wait(150);
          trigger.click();
          await wait(260);
          let panel = document.getElementById(trigger.getAttribute('aria-controls'));
          if (!panel || panel.hasAttribute('hidden')) {
            trigger.click();
            await wait(260);
            panel = document.getElementById(trigger.getAttribute('aria-controls'));
          }
          if (!panel) throw new Error('菜单没有打开');
          const rect = panel.getBoundingClientRect();
          return {
            vw: document.documentElement.clientWidth,
            docScrollWidth: document.documentElement.scrollWidth,
            bodyScrollWidth: document.body.scrollWidth,
            panelLeft: Math.round(rect.left),
            panelRight: Math.round(rect.right),
            panelInViewport: rect.left >= 0 && rect.right <= document.documentElement.clientWidth,
            panelWidth: Math.round(rect.width),
            rowWraps: document.querySelectorAll('.upload-row .select-trigger').length === 5,
            optionHeight: Math.round(panel.querySelector('.select-option').getBoundingClientRect().height),
          };
        })()`);
        await page.shot(shot);
        if (detail.docScrollWidth > detail.vw || detail.bodyScrollWidth > detail.vw) {
          throw new Error(`出现横向溢出：doc=${detail.docScrollWidth} body=${detail.bodyScrollWidth} vw=${detail.vw}`);
        }
        if (!detail.panelInViewport) throw new Error(`面板越界：left=${detail.panelLeft} right=${detail.panelRight} vw=${detail.vw}`);
        if (width <= 420) {
          const pickByTouch = async () => {
            const target = await page.eval(`(async () => {
              const wait = (ms) => new Promise((r) => setTimeout(r, ms));
              const trigger = document.querySelectorAll('.select-trigger')[2];
              let panel = document.getElementById(trigger.getAttribute('aria-controls'));
              if (!panel || panel.hasAttribute('hidden')) { trigger.click(); await wait(260); panel = document.getElementById(trigger.getAttribute('aria-controls')); }
              const row = Array.from(panel.querySelectorAll('.select-option')).find((item) => item.dataset.value === 'productivity');
              row.scrollIntoView({ block: 'nearest' });
              await wait(180);
              const rect = row.getBoundingClientRect();
              const vh = document.documentElement.clientHeight;
              return {
                x: Math.round(rect.left + rect.width / 2),
                y: Math.round(rect.top + rect.height / 2),
                height: Math.round(rect.height),
                inViewport: rect.top >= 0 && rect.bottom <= vh,
              };
            })()`);
            if (!target.inViewport) throw new Error(`${label} 触摸目标不在视口内：${JSON.stringify(target)}`);
            await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: target.x, y: target.y, radiusX: 8, radiusY: 8, force: 1 }] });
            await sleep(80);
            await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            await sleep(450);
            const picked = await page.eval(`(() => {
              const select = document.getElementById('filter-category');
              const trigger = document.querySelectorAll('.select-trigger')[2];
              return {
                value: select.value,
                label: trigger.textContent.trim(),
                panelOpen: document.querySelectorAll('.select-panel:not([hidden])').length,
              };
            })()`);
            return { picked, target };
          };
          let result = await pickByTouch();
          if (result.picked.value !== 'productivity') result = await pickByTouch();
          if (result.picked.value !== 'productivity') throw new Error(`${label} 触摸点选没有生效：${JSON.stringify(result)}`);
          if (result.picked.panelOpen !== 0) throw new Error(`${label} 选中后面板没有关闭：${result.picked.panelOpen}`);
          if (result.target.height < 44) throw new Error(`${label} 触屏选项行高 ${result.target.height}px < 44px`);
          detail.touchPick = { ...result.picked, optionHeight: result.target.height };
        }
        return detail;
      });
    }
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: false, maxTouchPoints: 1 });
    await page.send('Emulation.clearDeviceMetricsOverride');
    await sleep(200);

    await step('D1/D4 触屏设备上选项行高 ≥44px，鼠标设备为 40px', async () => {
      const measure = async () => page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const trigger = document.querySelectorAll('.select-trigger')[3];
        trigger.click();
        await wait(220);
        const panel = document.getElementById(trigger.getAttribute('aria-controls'));
        const height = panel.querySelector('.select-option').getBoundingClientRect().height;
        trigger.click();
        await wait(120);
        return { height: Math.round(height), coarse: window.matchMedia('(pointer: coarse)').matches };
      })()`);
      const reopen = async () => {
        await page.send('Page.navigate', { url: `${args.base}/admin` });
        await sleep(1200);
        await page.eval(openResourcesPanel);
      };
      await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await reopen();
      const coarse = await measure();
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: false, maxTouchPoints: 1 });
      await page.send('Emulation.clearDeviceMetricsOverride');
      await sleep(200);
      await reopen();
      const fine = await measure();
      if (!coarse.coarse) throw new Error('触屏模拟没有生效');
      if (coarse.height < 44) throw new Error(`触屏下选项行高 px < 44px`);
      if (fine.coarse) throw new Error('鼠标环境仍被认为是触屏');
      if (fine.height < 40) throw new Error(`鼠标环境选项行高 px < 40px`);
      return { coarse: coarse.height, fine: fine.height };
    });
    await step('D4 打开资源编辑窗时筛选菜单不再浮在上层', async () => {
      await page.send('Page.navigate', { url: `${args.base}/admin` });
      await sleep(1200);
      await page.eval(openResourcesPanel);
      const detail = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        document.querySelectorAll('.select-trigger')[0].click();
        await wait(150);
        const openBefore = document.querySelectorAll('.select-panel:not([hidden])').length;
        const edit = Array.from(document.querySelectorAll('#resources-body tr button')).find((btn) => /编辑/.test(btn.textContent || ''));
        if (!edit) return { ok: false, reason: '没有编辑按钮' };
        edit.click();
        await wait(500);
        const dialog = document.querySelector('#resource-modal');
        const modalSelects = Array.from(dialog.querySelectorAll('select'));
        return {
          ok: true,
          openBefore,
          openAfter: document.querySelectorAll('.select-panel:not([hidden])').length,
          dialogOpen: dialog ? dialog.open : false,
          modalSelects: modalSelects.length,
          modalSelectsEnhanced: modalSelects.filter((s) => s.dataset.filterEnhanced === '1').length,
        };
      })()`);
      if (!detail.ok) throw new Error(detail.reason);
      if (detail.openBefore !== 1) throw new Error('打开编辑窗前筛选菜单没有展开，无法证明遮挡关系');
      if (detail.openAfter !== 0) throw new Error('打开编辑窗后筛选面板仍然开着');
      if (detail.modalSelectsEnhanced !== 0) throw new Error('资源编辑窗里的原生 select 被误改造成自绘控件');
      await page.shot('11-filter-modal-open-1440.png');
      await page.eval("document.querySelector('#resource-modal .modal-foot [data-close]').click()");
      await sleep(300);
      return detail;
    });

    await step('D3 disabled 与空选项时降级不崩溃', async () => {
      const detail = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const trigger = document.querySelectorAll('.select-trigger')[4];
        const select = document.getElementById('filter-page-size');
        select.disabled = true;
        await wait(120);
        const disabledState = { triggerDisabled: trigger.disabled };
        trigger.click();
        await wait(150);
        const openedWhenDisabled = !document.getElementById(trigger.getAttribute('aria-controls')).hidden;
        select.disabled = false;
        await wait(120);
        const enabledState = { triggerDisabled: trigger.disabled };
        const snapshot = Array.from(select.options).map((o) => [o.value, o.text]);
        select.textContent = '';
        await wait(120);
        const emptyLabel = trigger.querySelector('.select-trigger-label').textContent;
        trigger.click();
        await wait(150);
        const emptyOptions = document.getElementById(trigger.getAttribute('aria-controls')).querySelectorAll('.select-option').length;
        const emptyNode = document.getElementById(trigger.getAttribute('aria-controls')).querySelector('.select-empty');
        const emptyText = emptyNode ? emptyNode.textContent.trim() : '';
        trigger.click();
        // 还原选项，避免影响后续
        for (const [value, text] of snapshot) select.appendChild(new Option(text, value));
        select.value = '20';
        await wait(120);
        return { disabledState, openedWhenDisabled, enabledState, emptyLabel, emptyOptions, emptyText, restored: trigger.querySelector('.select-trigger-label').textContent };
      })()`);
      if (!detail.disabledState.triggerDisabled) throw new Error('select 禁用后触发器没有同步禁用');
      if (detail.openedWhenDisabled) throw new Error('禁用状态下仍能打开面板');
      if (detail.emptyOptions !== 0) throw new Error(`空选项时面板仍渲染了 ${detail.emptyOptions} 行`);
      if (detail.emptyText !== '暂无选项') throw new Error(`空选项时没有显示空态文案：${JSON.stringify(detail.emptyText)}`);
      if (detail.restored !== '20 / 页') throw new Error(`选项还原后标签异常：${detail.restored}`);
      return detail;
    });

    await step('D3 加载中状态：aria-busy 时触发器显示加载中并禁用，恢复后可用', async () => {
      const detail = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const select = document.getElementById('filter-icon');
        const trigger = document.querySelectorAll('.select-trigger')[3];
        const normal = { label: trigger.querySelector('.select-trigger-label').textContent, disabled: trigger.disabled };
        select.setAttribute('aria-busy', 'true');
        await wait(200);
        const busy = {
          label: trigger.querySelector('.select-trigger-label').textContent,
          disabled: trigger.disabled,
          ariaBusy: trigger.getAttribute('aria-busy'),
          hasBusyClass: trigger.classList.contains('is-busy'),
        };
        trigger.click();
        await wait(200);
        const openedWhileBusy = document.querySelectorAll('.select-panel:not([hidden])').length;
        select.removeAttribute('aria-busy');
        await wait(220);
        const restored = { label: trigger.querySelector('.select-trigger-label').textContent, disabled: trigger.disabled, ariaBusy: trigger.getAttribute('aria-busy') };
        return { normal, busy, openedWhileBusy, restored };
      })()`);
      if (detail.busy.label !== '加载中…') throw new Error(`加载态标签不对：${detail.busy.label}`);
      if (!detail.busy.disabled) throw new Error('加载态触发器没有禁用');
      if (detail.busy.ariaBusy !== 'true' || !detail.busy.hasBusyClass) throw new Error('加载态 ARIA/类名没有同步');
      if (detail.openedWhileBusy !== 0) throw new Error('加载态下菜单仍然打开了');
      if (detail.restored.disabled || detail.restored.label !== detail.normal.label) throw new Error(`恢复后状态不对：${JSON.stringify(detail.restored)}`);
      return detail;
    });

    await step('D4 减少动效偏好下依然可用（无多余动画）', async () => {
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await page.send('Page.navigate', { url: `${args.base}/admin` });
      await sleep(1200);
      await page.eval(openResourcesPanel);
      const detail = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const trigger = document.querySelectorAll('.select-trigger')[1];
        trigger.click();
        await wait(200);
        const panel = document.getElementById(trigger.getAttribute('aria-controls'));
        const styles = getComputedStyle(trigger);
        const row = Array.from(panel.querySelectorAll('.select-option')).find((item) => item.dataset.value === 'website');
        const openedBeforeClick = !panel.hidden;
        row.click();
        await wait(500);
        const select = document.getElementById('filter-type');
        return {
          openedBeforeClick,
          openedAfterClick: !panel.hidden,
          triggerTransition: styles.transitionDuration,
          reduced: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
          value: select.value,
          label: trigger.querySelector('.select-trigger-label').textContent,
          options: Array.from(select.options).map((o) => o.value),
          rowValue: row ? row.dataset.value : null,
          panelHidden: panel.hidden,
        };
      })()`);
      await page.send('Emulation.setEmulatedMedia', { features: [] });
      if (!detail.reduced) throw new Error('浏览器没有进入减少动效模式');
      if (!detail.openedBeforeClick) throw new Error('减少动效下菜单没有打开');
      if (detail.openedAfterClick) throw new Error('减少动效下选择后面板没有关闭');
      // Chrome 会把 transition:none 归一化成 1e-06s 这类极小值，按数量级判断即可。
      const durations = String(detail.triggerTransition).split(',').map((item) => parseFloat(item) || 0);
      if (Math.max(...durations) > 0.001) throw new Error(`减少动效下仍有过渡 ${detail.triggerTransition}`);
      if (!detail.value) throw new Error(`减少动效下选择没有生效：${JSON.stringify(detail)}`);
      return detail;
    });

    result.ok = true;
    console.log(`\n== 结果：${result.steps.length}/${result.steps.length} 通过 ==`);
  } catch (error) {
    result.error = String((error && error.stack) || error);
    console.error(`FAIL ${result.error}`);
    process.exitCode = 1;
  } finally {
    try {
      if (browser) browser.ws.close();
    } catch {
      /* ignore */
    }
    try {
      chrome.kill();
    } catch {
      /* ignore */
    }
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'ui-regression.json'), `${JSON.stringify(result, null, 2)}\n`);
    await sleep(400);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      /* Chrome 有时还占着目录，忽略即可 */
    }
  }
}

main();