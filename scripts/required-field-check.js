'use strict';

/*
 * F4：必填星号的真实浏览器验收。
 *
 * 用法：
 *   $env:REQ_FIELD_ADMIN_PASSWORD = '<隔离实例管理员口令>'
 *   node scripts/required-field-check.js http://127.0.0.1:4180
 *
 * 口令只从环境变量读取，不写进脚本或证据，避免把凭据留在仓库里。
 * 该脚本只驱动无头 Chrome，对指定实例（建议隔离 DATA_DIR）做前台/后台/身份矩阵巡检，
 * 并把截图与 report.json 写进 evidence/required-field-markers/。
 */

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');

const BASE = process.argv[2] || 'http://127.0.0.1:4180';
const ADMIN_USER = process.env.REQ_FIELD_ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.REQ_FIELD_ADMIN_PASSWORD || '';
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'evidence', 'required-field-markers');
const SHOTS = path.join(OUT, 'shots');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const checks = [];
const pending = new Map();
let browser;
let ws;
let id = 0;

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const key = ++id;
    const timer = setTimeout(() => {
      pending.delete(key);
      reject(new Error(`Timeout: ${method}`));
    }, 20000);
    pending.set(key, {
      resolve: (r) => {
        clearTimeout(timer);
        resolve(r);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    ws.send(JSON.stringify({ id: key, method, params }));
  });
}

async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'evaluate failed');
  return r.result.value;
}

async function waitFor(expression, label) {
  for (let n = 0; n < 120; n += 1) {
    if (await evaluate(expression)) return;
    await delay(100);
  }
  throw new Error(`等待超时：${label || expression}`);
}

async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(SHOTS, name), Buffer.from(r.data, 'base64'));
}

async function nav(url) {
  await send('Page.navigate', { url });
  await waitFor('document.readyState === "complete"', url);
  await delay(250);
}

async function setViewport(width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await delay(150);
}

async function click(selector) {
  const ok = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.scrollIntoView({ block: 'center', behavior: 'instant' }); el.click(); return true; })()`);
  assert.ok(ok, `找不到可点击元素：${selector}`);
  await delay(220);
}

async function fill(selector, value) {
  const out = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.focus();
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.blur();
    return el.value;
  })()`);
  assert.equal(out, value, `写入失败：${selector}`);
}

async function setSelect(selector, value) {
  const out = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value;
  })()`);
  assert.equal(out, value, `下拉写入失败：${selector}`);
  await delay(150);
}

const STAR = (fieldId) => evaluate(`window.__rf.star(${JSON.stringify(fieldId)})`);
const SID = (starId) => evaluate(`window.__rf.sid(${JSON.stringify(starId)})`);

async function check(name, fn) {
  try {
    await fn();
    checks.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (error) {
    checks.push({ name, ok: false, error: error.message });
    console.log(`FAIL  ${name} — ${error.message}`);
  }
}

async function main() {
  if (!ADMIN_PASSWORD) {
    console.error('缺少 REQ_FIELD_ADMIN_PASSWORD：请先把隔离实例的管理员口令放进环境变量再运行。');
    process.exit(2);
  }
  fs.mkdirSync(SHOTS, { recursive: true });
  const profile = fs.mkdtempSync('D:\\Temp\\sy-req-field-');
  browser = cp.spawn(CHROME, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=9361', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let tabs;
  for (let n = 0; n < 120; n += 1) {
    try {
      tabs = await (await fetch('http://127.0.0.1:9361/json/list')).json();
      if (tabs.some((t) => t.type === 'page')) break;
    } catch {}
    await delay(100);
  }
  const target = tabs && tabs.find((t) => t.type === 'page');
  assert.ok(target, '无法连接无头 Chrome');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  ws.addEventListener('message', (event) => {
    const r = JSON.parse(event.data);
    const p = pending.get(r.id);
    if (!p) return;
    pending.delete(r.id);
    if (r.error) p.reject(new Error(r.error.message));
    else p.resolve(r.result);
  });

  await send('Page.enable');
  await send('Network.enable');
  // 首页 React/Three 岛与本任务无关，屏蔽以稳定截图。
  await send('Network.setBlockedURLs', { urls: ['*/assets/effects/island.js'] });
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__rf = {
      star: (fid) => {
        const field = document.getElementById(fid);
        const label = (field && field.labels && field.labels[0]) || document.querySelector('label[for="' + fid + '"]') || (field && field.closest('label'));
        const s = label && (label.querySelector('.req-star') || (field && field.closest('.field') && field.closest('.field').querySelector('.req-star')));
        return !!(s && s.offsetParent !== null);
      },
      sid: (sid) => { const s = document.getElementById(sid); return !!(s && s.offsetParent !== null); },
      legend: () => [...document.querySelectorAll('.req-legend')].filter((p) => p.offsetParent !== null).length,
      overflow: () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    };`,
  });
  await setViewport(1440, 900);

  /* ---------------- 前台投稿 ---------------- */
  await nav(`${BASE}/submit`);
  await waitFor('Boolean(document.querySelector("#sub-name"))', '投稿表单');

  await check('F1 投稿页：必填字段有星号、选填字段无星号', async () => {
    for (const fid of ['sub-name', 'sub-summary', 'sub-url', 'sub-consent']) {
      assert.equal(await STAR(fid), true, `${fid} 缺少星号`);
    }
    for (const fid of ['sub-platform', 'sub-tags', 'sub-contact-name', 'sub-contact-email']) {
      assert.equal(await STAR(fid), false, `${fid} 不应有星号`);
    }
    assert.equal(await evaluate('window.__rf.legend() >= 1'), true, '缺少必填说明');
  });
  await check('F2 投稿页：星号 aria-hidden，必填字段带 required/aria-required', async () => {
    const hidden = await evaluate(`[...document.querySelectorAll('label .req-star')].every((s) => s.getAttribute('aria-hidden') === 'true')`);
    assert.equal(hidden, true, '星号必须 aria-hidden');
    const states = await evaluate(`['sub-name','sub-summary','sub-url','sub-consent'].map((id) => { const el = document.getElementById(id); return el.hasAttribute('required') || el.getAttribute('aria-required') === 'true'; })`);
    assert.ok(states.every(Boolean), `required 缺失：${states}`);
  });
  await shot('submit-1440.png');

  await check('F3 投稿页：切换软件类型后星号随之变化', async () => {
    await click('input[name="type"][value="software"]');
    await delay(250);
    assert.equal(await STAR('sub-version'), true, '软件版本号应有星号');
    assert.equal(await STAR('sub-url-software'), true, '软件地址应有星号');
    assert.equal(await evaluate('document.getElementById("sub-url").offsetParent === null'), true, '网站地址应隐藏');
    assert.equal(await STAR('sub-summary'), true, '简介星号不应丢失');
  });
  await shot('submit-software-1440.png');
  await click('input[name="type"][value="website"]');
  await delay(200);

  await check('F2 投稿页 390/320：星号可见且不产生横向溢出', async () => {
    for (const width of [390, 320]) {
      await setViewport(width, 780);
      await nav(`${BASE}/submit`);
      await waitFor('Boolean(document.querySelector("#sub-name"))', '投稿表单');
      assert.equal(await STAR('sub-name'), true, `${width} 下名称星号不可见`);
      assert.ok((await evaluate('window.__rf.overflow()')) <= 1, `${width} 下出现横向溢出`);
      await shot(`submit-${width}.png`);
    }
    await setViewport(1440, 900);
  });

  await check('F4 隔离实例：真实提交进入私有队列', async () => {
    const stamp = Date.now();
    await nav(`${BASE}/submit`);
    await waitFor('Boolean(document.querySelector("#sub-name"))', '投稿表单');
    await fill('#sub-name', `F4 星号验收 ${stamp}`);
    await fill('#sub-summary', '用于必填星号验收的临时投稿');
    await evaluate('document.querySelector(".more-fields").open=true');
    await fill('#sub-description', '这是隔离数据目录中的测试投稿，仅用于验证必填提示与审核流程。');
    await fill('#sub-url', 'https://example.com/req-field');
    await evaluate('(() => { const c = document.getElementById("sub-consent"); if (!c.checked) c.click(); return c.checked; })()');
    await click('#submit-button');
    await waitFor('document.querySelector("#submit-receipt") && !document.querySelector("#submit-receipt").hidden', '投稿回执');
  });

  await check('F4 投稿错误路径：缺网址时给出可聚焦的错误提示', async () => {
    await nav(`${BASE}/submit`);
    await waitFor('Boolean(document.querySelector("#sub-name"))', '投稿表单');
    await fill('#sub-name', '缺少网址的投稿');
    await fill('#sub-summary', '验证错误反馈');
    await evaluate('document.querySelector(".more-fields").open=true');
    await fill('#sub-description', '未填写网址时应停留在表单并显示错误。');
    await evaluate('(() => { const c = document.getElementById("sub-consent"); if (!c.checked) c.click(); return c.checked; })()');
    await click('#submit-button');
    await delay(500);
    const err = await evaluate('(() => { const e = document.getElementById("submit-error"); return e && !e.hidden ? e.textContent.trim() : ""; })()');
    assert.ok(err.length > 0, '未显示错误信息');
    assert.equal(await evaluate('document.querySelector("#submit-receipt").hidden'), true, '不应出现回执');
  });

  /* ---------------- 身份矩阵 ---------------- */
  await nav(`${BASE}/`);
  await check('F1 创建身份：昵称有星号、简介与头像不标', async () => {
    await waitFor('Boolean(document.querySelector(".identity-btn"))', '身份入口');
    await click('.identity-btn');
    await waitFor('Boolean(document.querySelector("#identity-pop"))', '身份菜单');
    await evaluate(`[...document.querySelectorAll('#identity-pop .identity-item')].find((n) => n.textContent.includes('创建我的身份')).click()`);
    await waitFor('Boolean(document.querySelector("#identity-nickname"))', '创建身份弹窗');
    assert.equal(await STAR('identity-nickname'), true, '昵称缺少星号');
    assert.equal(await STAR('identity-bio'), false, '简介不应有星号');
    const avatarStar = await evaluate(`!!document.querySelector('.field-label .req-star')`);
    assert.equal(avatarStar, false, '头像不应有星号');
    assert.equal(await evaluate('window.__rf.legend() >= 1'), true, '缺少必填说明');
  });
  await shot('home-identity-create-1440.png');

  await check('F1 恢复身份：恢复凭证有星号', async () => {
    await evaluate('document.querySelector(".identity-btn").click()');
    await waitFor('Boolean(document.querySelector("#identity-pop"))', '身份菜单');
    await evaluate(`[...document.querySelectorAll('#identity-pop .identity-item')].find((n) => n.textContent.includes('恢复身份')).click()`);
    await waitFor('Boolean(document.querySelector("#identity-recovery"))', '恢复身份弹窗');
    assert.equal(await STAR('identity-recovery'), true, '恢复凭证缺少星号');
    assert.equal(await evaluate('document.getElementById("identity-recovery").getAttribute("aria-required")'), 'true', '恢复凭证缺少 aria-required');
  });

  await check('F2 身份弹窗 390/320：星号可见、无横向溢出', async () => {
    for (const width of [390, 320]) {
      await setViewport(width, 780);
      await delay(300);
      const overflow = await evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');
      assert.ok(overflow <= 1, `${width}px 出现横向溢出 ${overflow}px`);
      assert.equal(await STAR('identity-recovery'), true, `${width}px 恢复凭证星号不可见`);
      await shot(`home-identity-restore-${width}.png`);
    }
    await setViewport(1440, 900);
    await delay(300);
  });
  await shot('home-identity-restore-1440.png');

  await check('F4 身份创建：真实创建成功后头像与昵称出现', async () => {
    const nickname = `星号验收${String(Date.now()).slice(-6)}`;
    await evaluate(`[...document.querySelectorAll('dialog.identity-modal [data-close], dialog.identity-modal .modal-close')].forEach((b) => b.click())`);
    await delay(200);
    await evaluate('document.querySelector(".identity-btn").click()');
    await waitFor('Boolean(document.querySelector("#identity-pop"))', '身份菜单');
    await evaluate(`[...document.querySelectorAll('#identity-pop .identity-item')].find((n) => n.textContent.includes('创建我的身份')).click()`);
    await waitFor('Boolean(document.querySelector("#identity-nickname"))', '创建身份弹窗');
    await fill('#identity-nickname', nickname);
    await evaluate(`[...document.querySelectorAll('dialog.identity-modal button')].find((b) => b.textContent.trim() === '创建身份').click()`);
    await waitFor(`(document.querySelector('.identity-btn .identity-name') || {}).textContent === ${JSON.stringify(nickname)}`, '身份创建完成');
    const text = await evaluate(`document.querySelector('.identity-btn .identity-name').textContent.trim()`);
    assert.equal(text, nickname, '昵称未更新');
  });

  /* ---------------- 后台 ---------------- */
  await nav(`${BASE}/admin`);
  await check('F1 登录表单：用户名与密码有星号', async () => {
    await waitFor('Boolean(document.querySelector("#login-username"))', '登录表单');
    assert.equal(await STAR('login-username'), true, '用户名缺少星号');
    assert.equal(await STAR('login-password'), true, '密码缺少星号');
  });
  await shot('admin-login-1440.png');

  await fill('#login-username', ADMIN_USER);
  await fill('#login-password', ADMIN_PASSWORD);
  await click('#login-submit');
  await waitFor('!document.querySelector("#login-form").offsetParent', '后台登录');

  await check('F1 资源弹窗：草稿+网站时网址同样是必填（与服务端一致）', async () => {
    await click('[data-tab="resources"]');
    await click('#btn-new-resource');
    await waitFor('Boolean(document.querySelector("#resource-modal[open]"))', '资源弹窗');
    assert.equal(await STAR('res-name'), true, '名称缺少星号');
    assert.equal(await STAR('res-summary'), true, '简介缺少星号');
    assert.equal(await SID('res-url-star'), true, '网站资源无论状态都应有网址星号（server/resources.js:300-303）');
    assert.equal(await evaluate('document.getElementById("res-url").getAttribute("aria-required")'), 'true', '网址缺少 aria-required');
    assert.equal(await SID('res-platform-star'), false, '网站类型不应显示平台星号');
    assert.equal(await SID('res-official-star'), false, '网站类型不应显示官方地址星号');
    assert.equal(await SID('res-verified-at-star'), false, '未核验不应显示核验日期星号');
    assert.equal(await SID('res-sources-star'), false, '未核验不应显示来源星号');
  });
  await shot('admin-resource-website-draft-1440.png');

  await check('F4 资源弹窗：草稿网站留空网址保存时报错且不落库', async () => {
    await fill('#res-name', '星号验收草稿占位');
    await fill('#res-summary', '仅用于验证网址必填的错误路径');
    await fill('#res-url', '');
    await click('#resource-submit');
    await delay(500);
    const error = await evaluate('(() => { const e = document.getElementById("resource-error"); return e && !e.hidden ? e.textContent.trim() : ""; })()');
    assert.ok(error.length > 0, '空网址保存应给出错误提示');
    assert.equal(await evaluate('Boolean(document.querySelector("#resource-modal[open]"))'), true, '校验失败应停留在弹窗');
    await evaluate('document.getElementById("resource-error").hidden = true');
    await fill('#res-name', '');
    await fill('#res-summary', '');
  });

  await check('F3 资源弹窗：切换软件后平台出现星号，官方地址随发布状态同步', async () => {
    await setSelect('#res-type', 'software');
    await delay(200);
    assert.equal(await SID('res-platform-star'), true, '软件应显示平台星号');
    assert.equal(await SID('res-official-star'), false, '草稿软件不应显示官方地址星号（server/resources.js:371-375 只在发布时必填）');
    assert.equal(await evaluate('document.getElementById("res-official").getAttribute("aria-required")'), null, '草稿软件不应标记 aria-required');
    await setSelect('#res-status', 'published');
    await delay(200);
    assert.equal(await SID('res-official-star'), true, '发布软件应显示官方地址星号');
    assert.equal(await evaluate('document.getElementById("res-official").getAttribute("aria-required")'), 'true', '发布软件缺少 aria-required');
    assert.equal(await SID('res-url-star'), false, '软件不应显示网站地址星号');
    await setSelect('#res-status', 'draft');
    await delay(200);
  });
  await shot('admin-resource-software-1440.png');

  await check('F3 资源弹窗：发布状态 + 已核验时同步网址/核验日期/来源星号', async () => {
    await setSelect('#res-type', 'website');
    await setSelect('#res-status', 'published');
    await delay(200);
    assert.equal(await SID('res-url-star'), true, '发布后应显示网址星号');
    await setSelect('#res-verification-state', 'verified');
    await delay(200);
    assert.equal(await SID('res-verified-at-star'), true, '已核验应显示核验日期星号');
    assert.equal(await SID('res-sources-star'), true, '已核验应显示来源星号');
    assert.equal(await SID('res-platform-star'), false, '网站类型不应显示平台星号');
  });
  await shot('admin-resource-published-verified-1440.png');

  await check('F3 资源弹窗：重复切换不累积星号', async () => {
    for (let i = 0; i < 3; i += 1) {
      await setSelect('#res-type', 'software');
      await setSelect('#res-type', 'website');
    }
    const count = await evaluate(`document.querySelectorAll('#res-platform-star').length`);
    assert.equal(count, 1, '平台星号节点重复');
    assert.equal(await SID('res-platform-star'), false, '切回网站后平台星号应隐藏');
  });

  await check('F4 资源保存：真实创建一条已发布资源', async () => {
    const name = `星号验收资源 ${Date.now()}`;
    // 已核验状态下创建需要核验日期与来源；这里改回未核验，保证只验证必填提示本身。
    await setSelect('#res-verification-state', 'pending');
    await fill('#res-name', name);
    await fill('#res-summary', '用于验证留言表单必填星号');
    await fill('#res-url', 'https://example.com/req-resource');
    await fill('#res-description', '隔离实例中的临时资源，仅用于必填星号验收。');
    await click('#resource-submit');
    await waitFor('!document.querySelector("#resource-modal[open]")', '资源保存完成');
  });

  /* ---------------- 详情页留言 ---------------- */
  await check('F1 留言表单：留言内容有星号且说明可见', async () => {
    const list = await evaluate(`fetch('/api/resources?pageSize=1&sort=updated').then((r) => r.json())`);
    const item = list.items && list.items[0];
    assert.ok(item, '未取到资源');
    await nav(`${BASE}/resources/${item.id}`);
    await waitFor('Boolean(document.querySelector("#comment-body"))', '留言表单');
    assert.equal(await STAR('comment-body'), true, '留言内容缺少星号');
    assert.equal(await evaluate('window.__rf.legend() >= 1'), true, '缺少必填说明');
    await shot('resource-comment-1440.png');
  });

  /* ---------------- 投稿审核 ---------------- */
  await nav(`${BASE}/admin`);
  await waitFor('Boolean(document.querySelector("#login-username"))', '登录表单');
  await fill('#login-username', ADMIN_USER);
  await fill('#login-password', ADMIN_PASSWORD);
  await click('#login-submit');
  await waitFor('!document.querySelector("#login-form").offsetParent', '后台登录');

  await check('F3 审核弹窗：网址有星号、平台与备注星号按条件隐藏', async () => {
    await click('[data-tab="submissions"]');
    await waitFor('Boolean(document.querySelector("#submissions-body tr button"))', '投稿列表');
    await click('#submissions-body tr button');
    await waitFor('Boolean(document.querySelector("#submission-modal[open]"))', '投稿弹窗');
    assert.equal(await STAR('sub-edit-name'), true, '名称缺少星号');
    assert.equal(await STAR('sub-edit-url'), true, '网址缺少星号');
    assert.equal(await STAR('sub-edit-note'), false, '备注星号在批准流程中应隐藏');
    assert.equal(await SID('sub-edit-platform-star'), false, '网站投稿不应显示平台星号');
    assert.equal(await SID('sub-edit-version-star'), false, '网站投稿不应显示版本星号');
  });
  await shot('admin-submission-approve-1440.png');

  await check('F3 审核弹窗：点击“拒绝”后备注转为必填并报错', async () => {
    assert.equal(await STAR('sub-edit-note'), false, '批准流程中备注星号应隐藏');
    assert.equal(await evaluate('document.getElementById("sub-edit-note").getAttribute("aria-required")'), null, '批准流程不应标记 aria-required');
    await evaluate('document.activeElement && document.activeElement.blur()');
    await evaluate('document.getElementById("sub-edit-note").value = ""');
    await click('#submission-reject');
    await delay(300);
    assert.equal(await STAR('sub-edit-note'), true, '点击拒绝后备注星号应可见');
    assert.equal(await evaluate('document.getElementById("sub-edit-note").getAttribute("aria-required")'), 'true', 'aria-required 未同步');
    const error = await evaluate('(() => { const e = document.getElementById("submission-error"); return e && !e.hidden ? e.textContent.trim() : ""; })()');
    assert.ok(error.length > 0, '缺少拒绝理由错误提示');
  });
  await evaluate('document.getElementById("submission-reject").focus()');
  await delay(150);
  await shot('admin-submission-reject-1440.png');
  await click('#submission-modal [data-close]');

  await check('F3 审核弹窗：软件投稿的平台/版本星号与 aria-required', async () => {
    const created = await evaluate(`(async () => {
      const cfg = await (await fetch('/api/submit/config', { credentials: 'same-origin' })).json();
      const token = (cfg && (cfg.token || (cfg.config && cfg.config.token))) || '';
      const res = await fetch('/api/submissions', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-submit-token': token },
        body: JSON.stringify({ type: 'software', name: 'F3 软件投稿星号', summary: '验证平台与版本必填星号', description: '隔离实例中的临时软件投稿，仅用于必填星号验收。', url: 'https://example.com/req-software', version: '1.0.0', consent: true })
      });
      return { ok: res.ok, status: res.status, body: res.ok ? '' : await res.text() };
    })()`);
    assert.equal(created.ok, true, `软件投稿创建失败 ${created.status} ${created.body}`);
    await nav(`${BASE}/admin`);
    await click('[data-tab="submissions"]');
    await waitFor('Boolean(document.querySelector("#submissions-body tr button"))', '投稿列表');
    await evaluate(`(() => {
      const row = [...document.querySelectorAll('#submissions-body tr')].find((tr) => tr.textContent.includes('F3 软件投稿星号'));
      if (row) row.querySelector('button').click();
    })()`);
    await waitFor('Boolean(document.querySelector("#submission-modal[open]"))', '软件投稿弹窗');
    assert.equal(await STAR('sub-edit-name'), true, '名称缺少星号');
    /* 软件投稿的官方链接沿用投稿里保存的 url，审核弹窗隐藏网址行，因此这里只核对平台与版本。 */
    assert.equal(await evaluate('document.getElementById("sub-edit-url-row").hidden'), true, '软件投稿应隐藏网址行');
    assert.equal(await STAR('sub-edit-platform'), true, '软件平台缺少星号');
    assert.equal(await STAR('sub-edit-version'), true, '软件版本缺少星号（server/submissions.js:168-170）');
    assert.equal(await evaluate('document.getElementById("sub-edit-platform").getAttribute("aria-required")'), 'true', '平台缺少 aria-required');
    assert.equal(await evaluate('document.getElementById("sub-edit-version").getAttribute("aria-required")'), 'true', '版本缺少 aria-required');
    assert.equal(await SID('sub-edit-note-star'), false, '批准流程中备注星号应隐藏');
    await shot('admin-submission-software-1440.png');
    await click('#submission-modal [data-close]');
  });

  await check('F1 站点设置/分类/改密/更正昵称：必填星号齐全', async () => {
    await click('[data-tab="settings"]');
    await waitFor('Boolean(document.querySelector("#set-siteName"))', '站点设置');
    assert.equal(await STAR('set-siteName'), true, '站名缺少星号');

    await click('#btn-password');
    await waitFor('Boolean(document.querySelector("#password-modal[open]"))', '改密弹窗');
    for (const fid of ['pw-current', 'pw-new', 'pw-confirm']) {
      assert.equal(await STAR(fid), true, `${fid} 缺少星号`);
    }
    await shot('admin-password-1440.png');
    await click('#password-modal [data-close]');

    await click('[data-tab="categories"]');
    await click('#btn-new-category');
    await waitFor('Boolean(document.querySelector("#category-modal[open]"))', '分类弹窗');
    assert.equal(await STAR('cat-name'), true, '分类名称缺少星号');
    await shot('admin-category-1440.png');
    await click('#category-modal [data-close]');

    await click('[data-tab="visitors"]');
    await waitFor('Boolean(document.querySelector("#visitors-body"))', '访客列表');
    const hasRenameButton = await evaluate('Boolean(document.querySelector("#visitors-body button"))');
    if (hasRenameButton) {
      await evaluate(`[...document.querySelectorAll('#visitors-body button')].find((b) => b.textContent.includes('昵称')).click()`);
      await waitFor('Boolean(document.querySelector("#visitor-rename-modal[open]"))', '更正昵称弹窗');
      assert.equal(await STAR('visitor-rename-input'), true, '更正昵称缺少星号');
    }
  });

  /* ---------------- 响应式后台 ---------------- */
  await check('F2 后台资源弹窗 390/320：星号可见且无横向溢出', async () => {
    for (const width of [390, 320]) {
      await setViewport(width, 800);
      await nav(`${BASE}/admin`);
      await waitFor('!document.querySelector("#login-form").offsetParent', '后台登录态');
      await click('[data-tab="resources"]');
      await click('#btn-new-resource');
      await waitFor('Boolean(document.querySelector("#resource-modal[open]"))', '资源弹窗');
      assert.equal(await STAR('res-name'), true, `${width} 下名称星号不可见`);
      assert.ok((await evaluate('window.__rf.overflow()')) <= 1, `${width} 下出现横向溢出`);
      await shot(`admin-resource-${width}.png`);
      await click('#resource-modal [data-close]');
    }
    await setViewport(1440, 900);
  });

  const failed = checks.filter((c) => !c.ok);
  const report = {
    base: BASE,
    generatedAt: new Date().toISOString(),
    total: checks.length,
    passed: checks.length - failed.length,
    failed: failed.length,
    checks,
  };
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`\n== 结果：${report.passed}/${report.total} 通过，${report.failed} 失败 ==`);
  if (failed.length) process.exitCode = 1;
}

main()
  .catch(async (error) => {
    console.error(error);
    process.exitCode = 1;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        await shot('failure.png');
      } catch {}
    }
  })
  .finally(async () => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        await send('Browser.close');
      } catch {}
      ws.close();
    }
    if (browser) browser.kill();
  });