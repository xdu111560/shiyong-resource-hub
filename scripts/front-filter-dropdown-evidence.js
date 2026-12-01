'use strict';
/* 前台同类筛选下拉（filter-select.js）真实浏览器回归：/、/websites、/software、/submit。
 * 与后台脚本共用同一套 CDP 驱动（无额外依赖）；断言失败即以非 0 退出码结束。 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'evidence', 'admin-filter-dropdown');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const DEBUG_PORT = 9338;

function parseArgs(argv) {
  const args = { base: 'http://127.0.0.1:4173', out: OUT_DIR };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--base') args.base = argv[++i];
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
    this.listeners = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
        return;
      }
      if (msg.method && this.listeners.has(msg.method)) {
        for (const handler of this.listeners.get(msg.method)) handler(msg.params || {});
      }
    });
  }

  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(handler);
  }

  send(method, params, sessionId) {
    const id = (this.id += 1);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const message = { id, method, params: params || {} };
      if (sessionId) message.sessionId = sessionId;
      this.ws.send(JSON.stringify(message));
    });
  }
}

async function waitForDebugger() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
      if (res.ok) return (await res.json()).webSocketDebuggerUrl;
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
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'front-dd-chrome-'));
  const chrome = cp.spawn(
    CHROME,
    ['--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, '--window-size=1440,900', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', 'about:blank'],
    { stdio: 'ignore' }
  );

  const result = { base: args.base, startedAt: new Date().toISOString(), steps: [], screenshots: [], consoleErrors: [], ok: false };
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
    browser.on('Runtime.consoleAPICalled', (params) => {
      if (params.type !== 'error') return;
      const text = (params.args || []).map((a) => a.value || a.description || '').join(' ');
      result.consoleErrors.push(text);
    });
    await page.send('Page.enable');
    await page.send('Runtime.enable');

    const step = async (name, fn) => {
      const detail = await fn();
      result.steps.push({ step: name, ok: true, detail: detail === undefined ? null : detail });
      console.log(`PASS ${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
    };

    const goto = async (pathname) => {
      await page.send('Page.navigate', { url: `${args.base}${pathname}` });
      await sleep(900);
      for (let i = 0; i < 40; i += 1) {
        const ready = await page.eval("document.readyState === 'complete'");
        if (ready) break;
        await sleep(150);
      }
      await sleep(500);
    };
    // 先滚到中心，等滚动/入场动画停下来再量坐标，否则点到的可能是 hero 而不是触发器。
    const clickTrigger = async (id) => {
      let rect = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await page.eval(`(() => { const t = document.querySelector('select#${id} + .select-trigger'); if (t) t.scrollIntoView({ block: 'center' }); return true; })()`);
        await sleep(350);
        rect = await page.eval(`(() => {
          const t = document.querySelector('select#${id} + .select-trigger');
          if (!t) return null;
          const r = t.getBoundingClientRect();
          const x = Math.round(r.left + r.width / 2);
          const y = Math.round(r.top + r.height / 2);
          const hit = document.elementFromPoint(x, y);
          return { x, y, hit: hit ? hit.closest('.select-trigger') === t : false };
        })()`);
        if (!rect) throw new Error(`找不到触发器 #${id}`);
        if (rect.hit) break;
        await sleep(300);
      }
      if (!rect.hit) throw new Error(`触发器 #${id} 被其他元素遮挡，无法点击`);
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
      await sleep(320);
      const opened = await page.eval("document.querySelectorAll('.select-panel:not([hidden])').length");
      if (!opened) {
        const diag = await page.eval(`(() => {
          const t = document.querySelector('select#${id} + .select-trigger');
          const el = document.elementFromPoint(${rect.x}, ${rect.y});
          return {
            expanded: t ? t.getAttribute('aria-expanded') : null,
            atPoint: el ? el.tagName + '.' + (el.className || '') + '#' + (el.id || '') : 'none',
            scrollY: Math.round(window.scrollY),
            triggerTop: t ? Math.round(t.getBoundingClientRect().top) : null,
            viewport: window.innerHeight,
          };
        })()`);
        throw new Error(`点击 #${id} 触发器后没有打开面板：${JSON.stringify(diag)}`);
      }
      return rect;
    };
    const menuInfo = () =>
      page.eval(`(() => {
        const panel = document.querySelector('.select-panel:not([hidden])');
        if (!panel) return null;
        return {
          rows: Array.from(panel.querySelectorAll('.select-option')).map((r) => ({ text: r.textContent.trim(), value: r.dataset.value || '' })),
          rect: (() => { const r = panel.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width) }; })(),
          bg: getComputedStyle(panel).backgroundColor,
          radius: getComputedStyle(panel).borderRadius,
        };
      })()`);
    const pickRow = async (index) => {
      const rect = await page.eval(`(() => {
        const panel = document.querySelector('.select-panel:not([hidden])');
        if (!panel) return null;
        const rows = panel.querySelectorAll('.select-option');
        const row = rows[${index}];
        if (!row) return null;
        row.scrollIntoView({ block: 'nearest' });
        const r = row.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), text: row.textContent.trim(), value: row.dataset.value || '' };
      })()`);
      if (!rect) throw new Error('菜单里没有第 ' + index + ' 项');
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
      await sleep(700);
      return rect;
    };
    const viewport = async (width, height, mobile) => {
      // 触摸模拟要单独开，只改设备尺寸不会让 (pointer: coarse) 命中，行高会停在鼠标尺寸。
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: Boolean(mobile), maxTouchPoints: 5 });
      await page.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: Boolean(mobile),
      });
      await sleep(300);
    };

    // 1) /websites：两个 select 被增强，原控件视觉隐藏但仍可用
    await goto('/websites');
    await step('/websites 分类与排序已增强为站内下拉，原 select 视觉隐藏', async () => {
      const info = await page.eval(`(() => {
        const ids = ['category', 'sort'];
        const out = {};
        for (const id of ids) {
          const select = document.getElementById(id);
          const trigger = document.querySelector('select#' + id + ' + .select-trigger');
          out[id] = {
            nativeVisible: select ? Math.round(select.getBoundingClientRect().width) : -1,
            hasTrigger: Boolean(trigger),
            label: trigger ? trigger.querySelector('.select-trigger-label').textContent.trim() : '',
            ariaLabel: trigger ? trigger.getAttribute('aria-label') : '',
            role: trigger ? trigger.getAttribute('role') : '',
            expanded: trigger ? trigger.getAttribute('aria-expanded') : '',
            height: trigger ? Math.round(trigger.getBoundingClientRect().height) : 0,
          };
        }
        return out;
      })()`);
      if (!info.category.hasTrigger || !info.sort.hasTrigger) throw new Error('/websites 没有增强两个下拉');
      if (info.category.nativeVisible > 2) throw new Error(`原 select 仍占布局：${info.category.nativeVisible}px`);
      if (info.category.role !== 'combobox') throw new Error('触发器 role 不是 combobox');
      if (info.category.ariaLabel !== '分类') throw new Error(`aria-label 不是「分类」：${info.category.ariaLabel}`);
      if (info.category.height !== 50) throw new Error(`触发器高度应与原胶囊一致（50px），实际 ${info.category.height}`);
      return info;
    });

    await step('/websites 打开分类菜单：站内浮层、选项数与原生一致', async () => {
      await clickTrigger('category');
      const info = await menuInfo();
      if (!info) throw new Error('点击后没有打开面板');
      const nativeCount = await page.eval("document.getElementById('category').options.length");
      if (info.rows.length !== nativeCount) throw new Error(`选项数 ${info.rows.length} ≠ 原生 ${nativeCount}`);
      if (info.rows[0].text !== '全部分类') throw new Error(`首项不是「全部分类」而是「${info.rows[0].text}」`);
      if (info.bg !== 'rgb(255, 255, 255)') throw new Error(`面板底色不是白色：${info.bg}`);
      if (Number.parseFloat(info.radius) < 12) throw new Error(`面板圆角 ${info.radius} 小于 12px`);
      await page.shot('13-front-websites-category-1440.png');
      return { rows: info.rows.length, rect: info.rect, radius: info.radius };
    });

    await step('/websites 选择分类：写回 select、更新地址栏与筛选说明', async () => {
      const rows = (await menuInfo()).rows;
      const target = rows.find((row) => row.value);
      if (!target) throw new Error('分类菜单没有可选项');
      await pickRow(rows.indexOf(target));
      const state = await page.eval(`(() => ({
        value: document.getElementById('category').value,
        label: document.querySelector('select#category + .select-trigger .select-trigger-label').textContent.trim(),
        search: window.location.search,
        note: document.getElementById('filter-note').textContent.trim(),
        panelOpen: Boolean(document.querySelector('.select-panel:not([hidden])')),
      }))()`);
      if (state.value !== target.value) throw new Error(`select.value=${state.value}，期望 ${target.value}`);
      if (state.label !== target.text) throw new Error(`触发器标签「${state.label}」≠「${target.text}」`);
      if (!state.search.includes(`category=${target.value}`)) throw new Error(`地址栏没有分类参数：${state.search}`);
      if (!state.note.includes(target.text)) throw new Error(`筛选说明没有分类名：${state.note}`);
      if (state.panelOpen) throw new Error('选完后面板没有关闭');
      return { value: state.value, search: state.search };
    });

    await step('/websites 排序改变后地址栏参数随之更新', async () => {
      await clickTrigger('sort');
      const rows = (await menuInfo()).rows;
      const target = rows.find((row) => row.value === 'created');
      if (!target) throw new Error('排序菜单缺少「最近收录」');
      await pickRow(rows.indexOf(target));
      const state = await page.eval(`(() => ({
        value: document.getElementById('sort').value,
        search: window.location.search,
        label: document.querySelector('select#sort + .select-trigger .select-trigger-label').textContent.trim(),
      }))()`);
      if (state.value !== 'created') throw new Error('排序值没有写回');
      if (!state.search.includes('sort=created')) throw new Error(`地址栏没有 sort=created：${state.search}`);
      if (state.label !== '最近收录') throw new Error(`触发器标签「${state.label}」不对`);
      return state;
    });

    await step('/websites 带参数打开时按地址栏初始化，后退可恢复上一组筛选', async () => {
      const slug = await page.eval("document.getElementById('category').value");
      await goto(`/websites?category=${slug}&sort=name`);
      const first = await page.eval(`(() => ({
        category: document.getElementById('category').value,
        sort: document.getElementById('sort').value,
        categoryLabel: document.querySelector('select#category + .select-trigger .select-trigger-label').textContent.trim(),
        sortLabel: document.querySelector('select#sort + .select-trigger .select-trigger-label').textContent.trim(),
      }))()`);
      if (first.category !== slug) throw new Error('带参数打开时分类没有初始化');
      if (first.sort !== 'name' || first.sortLabel !== '按名称') throw new Error(`排序没有初始化：${JSON.stringify(first)}`);
      await page.eval('window.history.back()');
      await sleep(900);
      const back = await page.eval(`(() => ({
        search: window.location.search,
        sort: document.getElementById('sort').value,
        label: document.querySelector('select#sort + .select-trigger .select-trigger-label').textContent.trim(),
      }))()`);
      if (back.sort !== 'created') throw new Error(`后退后排序没有恢复：${JSON.stringify(back)}`);
      if (back.label !== '最近收录') throw new Error(`后退后触发器标签没有同步：${back.label}`);
      return { first, back };
    });

    // 2) /software：平台/分类/排序三个都增强
    await goto('/software');
    await step('/software 三个筛选器都已增强，平台选择改变地址栏', async () => {
      const before = await page.eval(`(() => ({
        triggers: Array.from(document.querySelectorAll('select[data-filter-select]')).map((s) => ({
          id: s.id,
          label: s.nextElementSibling && s.nextElementSibling.classList.contains('select-trigger')
            ? s.nextElementSibling.querySelector('.select-trigger-label').textContent.trim()
            : '',
          height: s.nextElementSibling ? Math.round(s.nextElementSibling.getBoundingClientRect().height) : 0,
        })),
      }))()`);
      if (before.triggers.length !== 3) throw new Error(`只增强了 ${before.triggers.length} 个下拉`);
      if (before.triggers.some((t) => !t.label)) throw new Error('有触发器没有标签');
      if (before.triggers.some((t) => t.height !== 50)) throw new Error(`触发器高度不一致：${JSON.stringify(before.triggers)}`);
      await clickTrigger('platform');
      const rows = (await menuInfo()).rows;
      const android = rows.find((row) => row.value === 'android');
      if (!android) throw new Error('平台菜单缺少 Android');
      await pickRow(rows.indexOf(android));
      const state = await page.eval(`(() => ({
        value: document.getElementById('platform').value,
        search: window.location.search,
        label: document.querySelector('select#platform + .select-trigger .select-trigger-label').textContent.trim(),
      }))()`);
      if (state.value !== 'android') throw new Error('平台值没有写回');
      if (!state.search.includes('platform=android')) throw new Error(`地址栏没有 platform=android：${state.search}`);
      if (state.label !== 'Android') throw new Error(`触发器标签「${state.label}」不对`);
      return { triggers: before.triggers, state };
    });

    // 3) 首页类型下拉
    await goto('/');
    await step('首页搜索类型下拉增强，选择后随表单提交带上 type', async () => {
      const info = await page.eval(`(() => {
        const select = document.getElementById('home-type');
        const trigger = select ? select.nextElementSibling : null;
        return {
          hasTrigger: Boolean(trigger && trigger.classList.contains('select-trigger')),
          label: trigger ? trigger.querySelector('.select-trigger-label').textContent.trim() : '',
          ariaLabel: trigger ? trigger.getAttribute('aria-label') : '',
          height: trigger ? Math.round(trigger.getBoundingClientRect().height) : 0,
          nativeWidth: select ? Math.round(select.getBoundingClientRect().width) : -1,
        };
      })()`);
      if (!info.hasTrigger) throw new Error('首页类型下拉没有增强');
      if (info.label !== '全部') throw new Error(`首页触发器标签「${info.label}」不对`);
      if (info.nativeWidth > 2) throw new Error(`原 select 仍占布局：${info.nativeWidth}px`);
      await clickTrigger('home-type');
      const rows = (await menuInfo()).rows;
      const software = rows.find((row) => row.value === 'software');
      if (!software) throw new Error('首页类型菜单缺少「软件」');
      await pickRow(rows.indexOf(software));
      const value = await page.eval("document.getElementById('home-type').value");
      if (value !== 'software') throw new Error('首页类型值没有写回');
      await page.eval("document.getElementById('home-q').value = 'Excalidraw'");
      await page.eval("document.getElementById('home-search').requestSubmit()");
      await sleep(1200);
      const url = await page.eval('window.location.href');
      if (!url.includes('type=software')) throw new Error(`提交后地址没有 type=software：${url}`);
      return { info, url };
    });

    // 4) 投稿表单：两个 block 下拉与校验
    await goto('/submit');
    await step('/submit 平台与建议分类为整宽下拉，分类选项动态同步', async () => {
      const info = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 40; i += 1) {
          if (document.getElementById('sub-category').options.length > 1) break;
          await wait(150);
        }
        const out = {};
        for (const id of ['sub-platform', 'sub-category']) {
          const select = document.getElementById(id);
          const trigger = select.nextElementSibling;
          const field = select.closest('.field');
          out[id] = {
            hasTrigger: Boolean(trigger && trigger.classList.contains('select-trigger')),
            label: trigger ? trigger.querySelector('.select-trigger-label').textContent.trim() : '',
            triggerWidth: trigger ? Math.round(trigger.getBoundingClientRect().width) : 0,
            fieldWidth: field ? Math.round(field.getBoundingClientRect().width) : 0,
            options: select.options.length,
            height: trigger ? Math.round(trigger.getBoundingClientRect().height) : 0,
          };
        }
        return out;
      })()`);
      if (!info['sub-platform'].hasTrigger || !info['sub-category'].hasTrigger) throw new Error('投稿表单下拉没有增强');
      // 平台字段只在「软件」类型下显示，宽度断言要切过去再量。
      await page.eval(`(() => {
        const radio = document.querySelector('input[name="type"][value="software"]');
        if (radio) { radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })); }
        return true;
      })()`);
      await sleep(300);
      const platformInfo = await page.eval(`(() => {
        const select = document.getElementById('sub-platform');
        const trigger = select.nextElementSibling;
        const field = select.closest('.field');
        return {
          visible: field ? !field.hidden : false,
          triggerWidth: trigger ? Math.round(trigger.getBoundingClientRect().width) : 0,
          fieldWidth: field ? Math.round(field.getBoundingClientRect().width) : 0,
          height: trigger ? Math.round(trigger.getBoundingClientRect().height) : 0,
        };
      })()`);
      if (!platformInfo.visible) throw new Error('切到「软件」后平台字段仍隐藏');
      if (Math.abs(platformInfo.triggerWidth - platformInfo.fieldWidth) > 2) {
        throw new Error(`sub-platform 触发器宽度 ${platformInfo.triggerWidth} 与字段 ${platformInfo.fieldWidth} 不一致`);
      }
      info['sub-platform'] = Object.assign(info['sub-platform'], platformInfo);
      for (const id of ['sub-platform', 'sub-category']) {
        const gap = Math.abs(info[id].triggerWidth - info[id].fieldWidth);
        if (gap > 2) throw new Error(`${id} 触发器宽度 ${info[id].triggerWidth} 与字段 ${info[id].fieldWidth} 不一致`);
      }
      if (info['sub-category'].options < 2) throw new Error('分类选项没有动态加载');
      await page.eval("(() => { const t = document.querySelector('select#sub-category + .select-trigger'); t.scrollIntoView({ block: 'center' }); t.focus(); return true; })()");
      await sleep(400);
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32, text: ' ' });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
      await sleep(400);
      const menu = await menuInfo();
      if (!menu) throw new Error('投稿分类菜单没有打开');
      if (menu.rows.length !== info['sub-category'].options) throw new Error(`菜单项 ${menu.rows.length} ≠ 原生 ${info['sub-category'].options}`);
      await page.shot('14-front-submit-category-1440.png');
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
      await sleep(200);
      return info;
    });

    await step('/submit 隐藏的必填 select 不会造成 “not focusable” 校验失败', async () => {
      const before = result.consoleErrors.length;
      const info = await page.eval(`(async () => {
        const host = document.createElement('div');
        const form = document.createElement('form');
        form.id = 'validity-probe';
        const select = document.createElement('select');
        select.id = 'probe-required';
        select.name = 'probe';
        select.required = true;
        select.setAttribute('data-filter-select', 'inherit');
        select.appendChild(new Option('请选择', ''));
        select.appendChild(new Option('选项 A', 'a'));
        form.appendChild(select);
        host.appendChild(form);
        document.body.appendChild(host);
        window.SY.filterSelect.enhanceAll(host);
        const trigger = select.nextElementSibling;
        const valid = form.checkValidity();
        form.reportValidity();
        select.focus();
        const out = {
          valid,
          hasTrigger: Boolean(trigger && trigger.classList.contains('select-trigger')),
          focusable: document.activeElement === select,
          rendered: Math.round(select.getBoundingClientRect().height) > 0,
          formValidAfterPick: (() => { select.value = 'a'; return form.checkValidity(); })(),
        };
        host.remove();
        return out;
      })()`);
      await sleep(300);
      const fresh = result.consoleErrors.slice(before).filter((line) => /not focusable/i.test(line));
      if (info.valid !== false) throw new Error('空必填 select 未被判定为无效');
      if (!info.hasTrigger) throw new Error('探针 select 没有被增强');
      if (!info.focusable) throw new Error('隐藏后的 select 无法聚焦（会出现 invalid form control is not focusable）');
      if (!info.rendered) throw new Error('隐藏后的 select 没有渲染盒，浏览器可能拒绝聚焦');
      if (info.formValidAfterPick !== true) throw new Error('选中后表单仍无效');
      if (fresh.length) throw new Error(`控制台出现 not focusable 报错：${fresh.join(' | ')}`);
      return info;
    });

    // 5) 键盘 / 外部点击 / 单开
    await goto('/websites');
    await step('/websites 键盘与外部点击：Escape 不改值、Tab 关闭、点外部关闭', async () => {
      const triggerRect = await clickTrigger('category');
      const openCount = await page.eval("document.querySelectorAll('.select-panel:not([hidden])').length");
      if (openCount !== 1) throw new Error(`同时打开了 ${openCount} 个面板`);
      const original = await page.eval("document.getElementById('category').value");
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 });
      await sleep(150);
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
      await sleep(200);
      const afterEsc = await page.eval(`(() => ({
        value: document.getElementById('category').value,
        open: document.querySelectorAll('.select-panel:not([hidden])').length,
        focused: document.activeElement && document.activeElement.classList.contains('select-trigger'),
      }))()`);
      if (afterEsc.value !== original) throw new Error('Escape 改变了筛选值');
      if (afterEsc.open !== 0) throw new Error('Escape 后面板没有关闭');
      if (!afterEsc.focused) throw new Error('Escape 后焦点没有回到触发器');
      await clickTrigger('sort');
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
      await sleep(220);
      const afterTab = await page.eval("document.querySelectorAll('.select-panel:not([hidden])').length");
      if (afterTab !== 0) throw new Error('Tab 后面板没有关闭');
      await clickTrigger('category');
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 8, y: Math.min(600, triggerRect.y + 260), button: 'left', clickCount: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 8, y: Math.min(600, triggerRect.y + 260), button: 'left', clickCount: 1 });
      await sleep(250);
      const afterOutside = await page.eval("document.querySelectorAll('.select-panel:not([hidden])').length");
      if (afterOutside !== 0) throw new Error('点击外部后面板没有关闭');
      return { afterEsc, afterTab, afterOutside };
    });

    // 6) 窄屏
    for (const width of [390, 320]) {
      await viewport(width, 844, true);
      await goto('/websites');
      await step(`/websites ${width} 宽：菜单在视口内、无横向溢出、可点选`, async () => {
        await clickTrigger('category');
        const info = await page.eval(`(() => {
          const panel = document.querySelector('.select-panel:not([hidden])');
          const rect = panel ? panel.getBoundingClientRect() : null;
          return {
            vw: window.innerWidth,
            docScroll: document.documentElement.scrollWidth,
            panel: rect ? { left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width), bottom: Math.round(rect.bottom) } : null,
            rowHeight: (() => { const row = panel && panel.querySelector('.select-option'); return row ? Math.round(row.getBoundingClientRect().height) : 0; })(),
          };
        })()`);
        if (!info.panel) throw new Error('窄屏没有打开面板');
        if (info.docScroll > info.vw) throw new Error(`页面出现横向溢出：${info.docScroll} > ${info.vw}`);
        if (info.panel.left < 0 || info.panel.right > info.vw) throw new Error(`面板越出视口：${JSON.stringify(info.panel)}`);
        if (info.rowHeight < 44) throw new Error(`触屏行高 ${info.rowHeight}px 小于 44px`);
        await page.shot(`15-front-websites-category-${width}.png`);
        const rows = (await menuInfo()).rows;
        const pick = rows.find((row) => row.value) || rows[0];
        await pickRow(rows.indexOf(pick));
        const value = await page.eval("document.getElementById('category').value");
        if (value !== pick.value) throw new Error(`窄屏点选没有写回：${value} ≠ ${pick.value}`);
        return info;
      });
    }
    await page.send('Emulation.clearDeviceMetricsOverride');

    // 7) 减少动效
    await step('/websites prefers-reduced-motion 下无多余动画', async () => {
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await page.send('Page.navigate', { url: `${args.base}/websites` });
      await sleep(1400);
      const info = await page.eval(`(() => {
        const trigger = document.querySelector('select#category + .select-trigger');
        return { matches: window.matchMedia('(prefers-reduced-motion: reduce)').matches, duration: getComputedStyle(trigger).transitionDuration };
      })()`);
      await page.send('Emulation.setEmulatedMedia', { features: [] });
      if (!info.matches) throw new Error('减少动效媒体查询没有生效');
      const seconds = info.duration.split(',').map((v) => Number.parseFloat(v)).filter((v) => Number.isFinite(v));
      if (seconds.some((v) => v > 0.001)) throw new Error(`减少动效下仍有过渡：${info.duration}`);
      return info;
    });

    const failed = result.steps.filter((s) => !s.ok);
    result.ok = failed.length === 0;
    fs.writeFileSync(path.join(outDir, 'front-ui-regression.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    console.log(`== 结果：${result.steps.length}/${result.steps.length} 通过 ==`);
  } catch (err) {
    result.ok = false;
    result.error = err && err.message ? err.message : String(err);
    fs.writeFileSync(path.join(outDir, 'front-ui-regression.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    console.log(`FAIL ${result.error}`);
    process.exitCode = 1;
  } finally {
    try {
      chrome.kill();
    } catch {
      /* 忽略 */
    }
    await sleep(400);
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      /* Windows 上偶发占用，忽略 */
    }
  }
}

main();