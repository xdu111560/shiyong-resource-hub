'use strict';
/* 访客身份（V1–V8）真实浏览器端到端回归。
 * 用系统 Chrome 的 CDP 驱动，无额外依赖；任一断言失败即以非 0 退出码结束。
 * 覆盖：导航入口 → 菜单 → 游客进入（只读）→ 创建身份（唯一昵称/头像/简介）→
 *       一次性恢复凭证 → 留言 → 后台审核 → 前台展示头像与简介 → 后台封禁 → 恢复/切换游客 →
 *       1440/390/320 无横向溢出。
 * 恢复凭证只在创建对话框里出现一次，脚本读取它的值用于恢复测试，但从不写入截图、日志或证据文件。 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'evidence', 'visitor-identities');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const DEBUG_PORT = 9346;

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
  const args = { base: 'http://127.0.0.1:4210', admin: 'visitor-e2e', password: 'E2e-Visitor-2026!' };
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
      if (sessionId) message.sessionId = sessionId;
      this.ws.send(JSON.stringify(message));
    });
  }
}

async function waitForDebugger() {
  for (let i = 0; i < 80; i += 1) {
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
  const outDir = args.out || OUT_DIR;
  fs.mkdirSync(outDir, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'visitor-chrome-'));
  const chrome = cp.spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${profile}`,
      '--window-size=1440,900',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ],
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
        const res = await browser.send(
          'Runtime.evaluate',
          { expression, awaitPromise: true, returnByValue: true, userGesture: true },
          sessionId
        );
        if (res.exceptionDetails) throw new Error(`页面脚本异常：${res.exceptionDetails.text}`);
        return res.result.value;
      },
      async goto(url) {
        await page.send('Page.navigate', { url });
        await sleep(900);
      },
      async shot(name) {
        const res = await browser.send('Page.captureScreenshot', { format: 'png' }, sessionId);
        fs.writeFileSync(path.join(outDir, name), Buffer.from(res.data, 'base64'));
        result.screenshots.push(name);
        return name;
      },
      async viewport(width, height) {
        await page.send('Emulation.setDeviceMetricsOverride', {
          width,
          height,
          deviceScaleFactor: 1,
          mobile: width < 600,
        });
        await sleep(350);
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
    const must = (cond, message) => {
      if (!cond) throw new Error(message);
    };

    // 夹具：取一条已发布资源作为详情页
    const target = await (async () => {
      const res = await fetch(`${args.base}/api/resources?type=software&pageSize=5`);
      const body = await res.json();
      if (!body.items || !body.items.length) throw new Error('夹具里没有已发布软件资源');
      return { id: body.items[0].id, name: body.items[0].name };
    })();
    const detailUrl = `${args.base}/resources/${target.id}`;
    const homeUrl = `${args.base}/`;
    const nickname = `访客阿岸${Date.now().toString().slice(-4)}`;

    await step('导航右上角出现「进入」入口，且保留原导航链接', async () => {
      await page.goto(homeUrl);
      const info = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const nav = document.querySelector('.nav-side');
        const links = Array.from(document.querySelectorAll('.nav-links a')).map((a) => a.textContent.trim());
        for (let i = 0; i < 80; i += 1) {
          if (document.querySelector('#identity-btn')) break;
          await wait(100);
        }
        const btn = document.querySelector('#identity-btn');
        return {
          hasBtn: Boolean(btn),
          label: btn ? btn.textContent.trim() : '',
          aria: btn ? btn.getAttribute('aria-haspopup') : '',
          inNav: Boolean(nav && nav.contains(btn)),
          links,
        };
      })()`);
      must(info.hasBtn, '没有身份入口');
      must(info.label === '进入', `未进入时文案应为「进入」，实际 ${info.label}`);
      must(info.aria === 'menu', '入口缺少 aria-haspopup=menu');
      must(info.inNav, '入口不在导航区');
      must(info.links.length >= 5, `原导航链接似乎丢失：${JSON.stringify(info.links)}`);
      await page.shot('01-nav-entry-1440.png');
      return info;
    });

    await step('菜单提供游客进入 / 创建我的身份 / 恢复身份', async () => {
      const items = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        document.querySelector('#identity-btn').click();
        await wait(200);
        const pop = document.querySelector('#identity-pop');
        return {
          hidden: pop.hidden,
          items: Array.from(pop.querySelectorAll('.identity-item')).map((b) => b.querySelector('.identity-item-label').textContent),
          expanded: document.querySelector('#identity-btn').getAttribute('aria-expanded'),
        };
      })()`);
      must(items.items.length === 3, `菜单项数量不对：${JSON.stringify(items.items)}`);
      must(items.items[0] === '游客进入' && items.items[1] === '创建我的身份' && items.items[2] === '恢复身份', '菜单项文案不对');
      must(items.expanded === 'true', '展开后 aria-expanded 未更新');
      await page.shot('02-identity-menu-1440.png');
      return items.items;
    });

    await step('游客进入：可浏览，留言区提示需创建身份', async () => {
      await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const item = Array.from(document.querySelectorAll('#identity-pop .identity-item')).find(
          (b) => b.textContent.includes('游客进入')
        );
        item.click();
        await wait(300);
      })()`);
      await page.goto(detailUrl);
      const guest = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 40 && !document.querySelector('#comment-identity-text'); i += 1) await wait(100);
        const identity = document.querySelector('#comment-identity-text');
        const body = document.querySelector('#comment-body');
        const submit = document.querySelector('#comment-submit');
        const res = await fetch('/api/resources/${target.id}/comments', {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ body: '游客直接提交应该被拒绝' }),
        });
        const payload = await res.json().catch(() => ({}));
        return {
          text: identity ? identity.textContent.trim() : '',
          bodyDisabled: body ? body.disabled : null,
          submitDisabled: submit ? submit.disabled : null,
          postStatus: res.status,
          code: payload && payload.error ? payload.error.code : '',
        };
      })()`);
      must(guest.postStatus === 401, `游客留言应 401，实际 ${guest.postStatus}`);
      must(guest.code === 'AUTH_REQUIRED', `错误码应为 AUTH_REQUIRED，实际 ${guest.code}`);
      must(guest.bodyDisabled === true, '游客状态下留言框未禁用');
      must(/游客/.test(guest.text), `身份提示不对：${guest.text}`);
      await page.shot('03-guest-comments-locked-1440.png');
      return guest;
    });

    let credential = '';
    await step('创建身份：昵称唯一、头像与简介生效，恢复凭证只显示一次', async () => {
      await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        document.querySelector('#identity-btn').click();
        await wait(150);
        const items = Array.from(document.querySelectorAll('#identity-pop .identity-item'));
        const createBtn = items.find((b) => b.textContent.includes('创建我的身份'));
        if (!createBtn) {
          return { error: 'no-create-item', items: items.map((b) => b.textContent.trim()), pop: Boolean(document.querySelector('#identity-pop')) };
        }
        createBtn.click();
        await wait(250);
        const nick = document.querySelector('#identity-nickname');
        nick.value = ${JSON.stringify(nickname)};
        nick.dispatchEvent(new Event('input', { bubbles: true }));
        const bio = document.querySelector('#identity-bio');
        bio.value = '喜欢折腾效率工具，长期潜水。';
        bio.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelectorAll('.avatar-choice')[3].click();
        await wait(100);
        const createSubmit = Array.from(document.querySelectorAll('.identity-modal .modal-foot button'))
          .find((b) => b.textContent.trim() === '创建身份');
        if (!createSubmit) return { error: 'no-create-submit' };
        createSubmit.click();
        await wait(900);
      })()`);
      const created = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 40 && !document.querySelector('.recovery-input'); i += 1) await wait(100);
        const box = document.querySelector('.recovery-input');
        const title = document.querySelector('.identity-modal .modal-head h2');
        const header = document.querySelector('#identity-btn');
        return {
          title: title ? title.textContent.trim() : '',
          headerText: (() => { const n = header && header.querySelector('.identity-name'); return n ? n.textContent.trim() : (header ? header.textContent.trim() : ''); })(),
          hasAvatar: Boolean(header && header.querySelector('.v-avatar')),
          recoveryShown: Boolean(box && box.value),
          recoveryFormat: box ? /^([A-Z0-9]{8}-){7}[A-Z0-9]{8}$/.test(box.value) : false,
          value: box ? box.value : '',
        };
      })()`);
      must(created.recoveryShown, '创建后没有显示恢复凭证');
      must(created.recoveryFormat, '恢复凭证格式不对');
      must(created.hasAvatar && created.headerText.includes(nickname), '导航未显示头像与昵称');
      credential = created.value;
      // 关闭凭证对话框：凭证本身不进入任何截图或日志
      await page.eval(`(() => { const dlg = document.querySelector('.identity-modal'); if (dlg) dlg.close(); })()`);
      await sleep(200);
      await page.shot('04-created-header-1440.png');
      return { title: created.title, recoveryFormat: created.recoveryFormat, uniqueNickname: nickname };
    });

    await step('重复昵称被服务端拒绝（唯一约束）', async () => {
      const dup = await page.eval(`(async () => {
        const res = await fetch('/api/visitor/identities', {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ nickname: ${JSON.stringify(nickname)}, bio: '冒名', avatarKind: 'builtin', avatarKey: 'orbit' }),
        });
        const payload = await res.json().catch(() => ({}));
        return { status: res.status, code: payload && payload.error ? payload.error.code : '' };
      })()`);
      must(dup.status === 409 || dup.status === 400, `重复昵称应被拒绝，实际 ${dup.status}`);
      return dup;
    });

    let commentText = '';
    await step('以身份提交留言：回执私有，正文清空', async () => {
      await page.goto(detailUrl);
      commentText = `端到端留言 ${Date.now().toString().slice(-5)}`;
      const submitted = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 40 && !document.querySelector('#comment-body'); i += 1) await wait(100);
        const body = document.querySelector('#comment-body');
        body.value = ${JSON.stringify(commentText)};
        body.dispatchEvent(new Event('input', { bubbles: true }));
        const identity = document.querySelector('#comment-identity-text');
        document.querySelector('#comment-submit').click();
        for (let i = 0; i < 60; i += 1) {
          const receipt = document.querySelector('#comment-receipt');
          if (receipt && !receipt.hidden) break;
          await wait(100);
        }
        const receipt = document.querySelector('#comment-receipt');
        return {
          identityText: identity ? identity.textContent.trim() : '',
          receipt: receipt ? receipt.textContent.trim() : '',
          bodyValue: body.value,
          listCount: document.querySelectorAll('#comment-list .comment-item').length,
        };
      })()`);
      must(/审核/.test(submitted.receipt), `回执文案不对：${submitted.receipt}`);
      must(submitted.bodyValue === '', '提交成功后正文未清空');
      must(submitted.listCount === 0, '待审留言不应出现在公开列表');
      must(submitted.identityText.includes(nickname), '未显示「以某某的身份留言」');
      await page.shot('05-comment-receipt-1440.png');
      return submitted;
    });

    await step('后台留言管理审核通过', async () => {
      await page.goto(`${args.base}/admin`);
      const approved = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        await fetch('/api/admin/session', { credentials: 'include' });
        const csrfCookie = document.cookie.split(';').map((s) => s.trim()).find((s) => s.startsWith('csrf='));
        const csrf = csrfCookie ? decodeURIComponent(csrfCookie.slice(5)) : '';
        const login = await fetch('/api/admin/login', {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
          body: JSON.stringify({ username: ${JSON.stringify(args.admin)}, password: ${JSON.stringify(args.password)}, csrfToken: null }),
        });
        document.cookie.split(';').forEach((c) => {});
        for (let i = 0; i < 60; i += 1) {
          const tab = document.querySelector('#admin-tabs [data-tab="comments"]');
          if (tab) { tab.click(); break; }
          await wait(100);
        }
        await wait(700);
        const rows = Array.from(document.querySelectorAll('#comments-body tr'));
        const row = rows.find((tr) => tr.textContent.includes(${JSON.stringify(commentText)}));
        if (!row) return { login: login.status, approved: false, rows: rows.length };
        const btn = Array.from(row.querySelectorAll('button')).find((b) => b.textContent.includes('通过'));
        btn.click();
        for (let i = 0; i < 40; i += 1) {
          await wait(150);
          if (!Array.from(document.querySelectorAll('#comments-body tr')).some((tr) => tr.textContent.includes(${JSON.stringify(commentText)}))) break;
        }
        return { login: login.status, approved: true };
      })()`);
      must(approved.login === 200, `管理员登录失败 ${approved.login}`);
      must(approved.approved, '没在待审列表找到这条留言并点通过');
      return approved;
    });

    await step('公开详情展示头像、昵称与简介，且计数为 1', async () => {
      await page.goto(detailUrl);
      const shown = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 60; i += 1) {
          const items = document.querySelectorAll('#comment-list .comment-item');
          if (items.length) break;
          await wait(100);
        }
        const item = document.querySelector('#comment-list .comment-item');
        const api = await (await fetch('/api/resources/${target.id}/comments')).json();
        return {
          nickname: item ? ((item.querySelector('.comment-nick') || {}).textContent || '') : '',
          hasAvatar: Boolean(item && item.querySelector('.comment-avatar, .v-avatar')),
          bio: item ? ((item.querySelector('.comment-bio') || {}).textContent || '') : '',
          apiTotal: api.total,
          historical: api.items[0] ? api.items[0].historical : null,
          hasVisitor: api.items[0] ? Boolean(api.items[0].visitor) : false,
        };
      })()`);
      must(shown.nickname.trim() === nickname, `昵称不符：${shown.nickname}`);
      must(shown.hasAvatar, '留言未展示头像');
      must(shown.bio.includes('效率工具'), '留言未展示简介');
      must(shown.apiTotal === 1, `公开计数应为 1，实际 ${shown.apiTotal}`);
      must(shown.historical === false && shown.hasVisitor, '新留言不应标记为历史访客');
      await page.shot('06-public-comment-1440.png');
      return shown;
    });

    await step('点击留言头像打开小资料卡，Escape 关闭并回到原按钮', async () => {
      await page.goto(detailUrl);
      const card = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 60; i += 1) {
          if (document.querySelector('.comment-avatar-btn')) break;
          await wait(100);
        }
        const btn = document.querySelector('.comment-avatar-btn');
        if (!btn) return { error: 'no-avatar-btn' };
        btn.click();
        for (let i = 0; i < 60; i += 1) {
          if (document.querySelector('.profile-card')) break;
          await wait(100);
        }
        const card = document.querySelector('.profile-card');
        const open = Boolean(card);
        const nick = card ? ((card.querySelector('.profile-nick') || {}).textContent || '') : '';
        const bio = card ? ((card.querySelector('.profile-bio') || {}).textContent || '') : '';
        const focused = card ? document.activeElement === card : false;
        if (card) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await wait(120);
        return {
          open,
          nick,
          bio,
          focused,
          closed: !document.querySelector('.profile-card'),
          refocused: document.activeElement === btn,
        };
      })()`);
      must(!card.error, '找不到可点的留言头像');
      must(card.open, '点开头像后没有出现资料卡');
      must(card.nick.trim() === nickname, `资料卡昵称不符：${card.nick}`);
      must(card.bio.includes('效率工具'), '资料卡未展示简介');
      must(card.focused, '资料卡应获得焦点');
      must(card.closed, 'Escape 后资料卡应关闭');
      must(card.refocused, '关闭后焦点应回到头像按钮');
      await page.goto(detailUrl);
      const reopened = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 60; i += 1) {
          if (document.querySelector('.comment-avatar-btn')) break;
          await wait(100);
        }
        const btn = document.querySelector('.comment-avatar-btn');
        if (btn) btn.click();
        for (let i = 0; i < 60; i += 1) {
          if (document.querySelector('.profile-card')) break;
          await wait(100);
        }
        return { open: Boolean(document.querySelector('.profile-card')) };
      })()`);
      must(reopened.open, '重新打开资料卡失败（截图用）');
      await page.shot('12-profile-card-1440.png');
      return card;
    });

    await step('后台访客管理：可见昵称/简介/留言数，封禁后留言被拒', async () => {
      await page.goto(`${args.base}/admin`);
      const banned = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 60; i += 1) {
          const tab = document.querySelector('#admin-tabs [data-tab="visitors"]');
          if (tab) { tab.click(); break; }
          await wait(120);
        }
        for (let i = 0; i < 60; i += 1) {
          if (document.querySelector('#visitors-body tr')) break;
          await wait(120);
        }
        const rows = Array.from(document.querySelectorAll('#visitors-body tr')).map((tr) => tr.textContent);
        const target = Array.from(document.querySelectorAll('#visitors-body tr')).find((tr) => tr.textContent.includes(${JSON.stringify(nickname)}));
        return { rowCount: rows.length, found: Boolean(target), text: target ? target.textContent.replace(/\\s+/g, ' ').trim() : '' };
      })()`);
      must(banned.found, '后台访客管理里没有这个访客');
      must(/1/.test(banned.text), '访客行未显示留言数');
      await page.shot('07-admin-visitors-1440.png');

      // 封禁：走接口，确认留言被拒
      const blocked = await page.eval(`(async () => {
        const csrfCookie = document.cookie.split(';').map((s) => s.trim()).find((s) => s.startsWith('csrf='));
        const csrf = csrfCookie ? decodeURIComponent(csrfCookie.slice(5)) : '';
        const list = await (await fetch('/api/admin/visitors?q=' + encodeURIComponent(${JSON.stringify(nickname)}), { headers: { 'x-csrf-token': csrf } })).json();
        const visitor = list.items[0];
        const ban = await fetch('/api/admin/visitors/' + visitor.id + '/status', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
          body: JSON.stringify({ action: 'ban', reason: '端到端验证' }),
        });
        const token = await (await fetch('/api/resources/${target.id}/comments/token', { credentials: 'include' })).json();
        const post = await fetch('/api/resources/${target.id}/comments', {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json', 'x-comment-token': token.token },
          body: JSON.stringify({ body: '封禁后仍能留言吗' }),
        });
        const payload = await post.json().catch(() => ({}));
        const unban = await fetch('/api/admin/visitors/' + visitor.id + '/status', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
          body: JSON.stringify({ action: 'unban' }),
        });
        return {
          banStatus: ban.status,
          postStatus: post.status,
          code: payload && payload.error ? payload.error.code : '',
          unbanStatus: unban.status,
        };
      })()`);
      must(blocked.banStatus === 200, `封禁失败 ${blocked.banStatus}`);
      must(blocked.postStatus === 403 && blocked.code === 'VISITOR_BANNED', `封禁后留言应 403 VISITOR_BANNED，实际 ${blocked.postStatus} ${blocked.code}`);
      must(blocked.unbanStatus === 200, '解封失败');
      return blocked;
    });

    await step('切换为游客后入口回到「进入」，用恢复凭证可找回同一身份', async () => {
      await page.goto(homeUrl);
      const afterSwitch = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        document.querySelector('#identity-btn').click();
        await wait(200);
        Array.from(document.querySelectorAll('#identity-pop .identity-item'))
          .find((b) => b.textContent.includes('切换为游客'))
          .click();
        await wait(250);
        const confirm = Array.from(document.querySelectorAll('.identity-modal .modal-foot button'))
          .find((b) => b.textContent.includes('切换为游客'));
        if (confirm) confirm.click();
        for (let i = 0; i < 40; i += 1) {
          await wait(150);
          const label = document.querySelector('#identity-btn .identity-name');
          if (label && label.textContent.trim() === '游客') break;
        }
        return {
          header: (() => { const n = document.querySelector('#identity-btn .identity-name'); return n ? n.textContent.trim() : ''; })(),
          session: await (await fetch('/api/visitor/session', { credentials: 'include' })).json(),
        };
      })()`);
      must(afterSwitch.header === '游客', `切换为游客后入口应显示「游客」，实际 ${afterSwitch.header}`);
      must(afterSwitch.session.visitor === null, '切换为游客后服务端会话应已失效');

      // 用恢复凭证重新进入：凭证通过 CDP 输入，不写入脚本、日志或截图
      await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        document.querySelector('#identity-btn').click();
        await wait(200);
        Array.from(document.querySelectorAll('#identity-pop .identity-item'))
          .find((b) => b.textContent.includes('恢复身份'))
          .click();
        await wait(300);
        document.querySelector('#identity-recovery').focus();
      })()`);
      await page.send('Input.insertText', { text: credential });
      await sleep(150);
      const afterRestore = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        Array.from(document.querySelectorAll('.identity-modal .modal-foot button'))
          .find((b) => b.textContent.includes('恢复身份'))
          .click();
        for (let i = 0; i < 50; i += 1) {
          await wait(150);
          if (document.querySelector('#identity-btn').textContent.includes(${JSON.stringify(nickname)})) break;
        }
        const session = await (await fetch('/api/visitor/session', { credentials: 'include' })).json();
        return {
          header: document.querySelector('#identity-btn').textContent.trim(),
          recoveryHint: (document.querySelector('.identity-modal .form-error') || {}).textContent || '',
          sessionNickname: session.visitor ? session.visitor.nickname : null,
          hasAvatar: Boolean(document.querySelector('#identity-btn .v-avatar')),
        };
      })()`);
      must(afterRestore.sessionNickname === nickname, `恢复后身份不符：${afterRestore.sessionNickname}`);
      must(afterRestore.header.includes(nickname), '恢复后导航未显示昵称');
      await page.shot('11-restored-header-1440.png');
      return { headerAfterSwitch: afterSwitch.header, headerAfterRestore: afterRestore.header };
    });

    await page.viewport(390, 844);
    await step('390 宽度：导航与身份入口无横向溢出', async () => {
      await page.goto(homeUrl);
      const m = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        await wait(400);
        return {
          width: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          bodyScroll: document.body.scrollWidth,
          btn: Boolean(document.querySelector('#identity-btn')),
          btnWidth: (document.querySelector('#identity-btn') || { getBoundingClientRect: () => ({ width: 0 }) }).getBoundingClientRect().width,
          btnText: ((document.querySelector('#identity-btn') || {}).textContent || '').trim(),
      nameHidden: (() => {
        const n = document.querySelector('#identity-btn .identity-name');
        return n ? n.getBoundingClientRect().width <= 1 : true;
      })(),
      hasAvatar: Boolean(document.querySelector('#identity-btn .v-avatar')),
      nameHidden: (() => {
        const n = document.querySelector('#identity-btn .identity-name');
        return n ? n.getBoundingClientRect().width <= 1 : true;
      })(),
      hasAvatar: Boolean(document.querySelector('#identity-btn .v-avatar')),
          opened: (() => { const el = document.querySelector('#identity-btn'); if (!el) return false; el.click(); return Boolean(document.querySelector('.identity-pop')); })(),
        };
      })()`);
      must(m.btn, '窄屏下身份入口消失');
      must(m.btnWidth > 0, `390 身份入口尺寸为 0：${JSON.stringify(m)}`);
      must(m.btnText.length > 0, '390 身份入口没有可读文案');
    must(m.hasAvatar && m.nameHidden, '390 身份入口应只显示头像（昵称仅作为可访问名称）');
      must(m.opened, '390 点击身份入口没有打开菜单');
      must(m.scrollWidth <= m.width && m.bodyScroll <= m.width, `390 溢出：${JSON.stringify(m)}`);
      await page.shot('08-nav-390.png');
      return m;
    });

    await page.viewport(768, 1024);
    await step('768 宽度：导航、身份入口与详情页无横向溢出', async () => {
      await page.goto(homeUrl);
      const home = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        await wait(400);
        return {
          width: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          bodyScroll: document.body.scrollWidth,
          btn: Boolean(document.querySelector("#identity-btn")),
        };
      })()`);
      must(home.btn, '768 下身份入口消失');
      must(home.scrollWidth <= home.width && home.bodyScroll <= home.width, `768 首页溢出：${JSON.stringify(home)}`);
      await page.goto(detailUrl);
      const detail = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        await wait(400);
        return {
          width: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          bodyScroll: document.body.scrollWidth,
          form: Boolean(document.querySelector("#comment-form")),
        };
      })()`);
      must(detail.form, '768 详情页缺少留言表单');
      must(detail.scrollWidth <= detail.width && detail.bodyScroll <= detail.width, `768 详情页溢出：${JSON.stringify(detail)}`);
      await page.shot('13-nav-768.png');
      return { home, detail };
    });

    await page.viewport(320, 720);
    await step('320 宽度：导航与身份入口无横向溢出', async () => {
      const m = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        await wait(400);
        return {
          width: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          bodyScroll: document.body.scrollWidth,
          btnWidth: (document.querySelector('#identity-btn') || { getBoundingClientRect: () => ({ width: 0 }) }).getBoundingClientRect().width,
          btnText: ((document.querySelector('#identity-btn') || {}).textContent || '').trim(),
          nameHidden: (() => {
            const n = document.querySelector('#identity-btn .identity-name');
            return n ? n.getBoundingClientRect().width <= 1 : true;
          })(),
          hasAvatar: Boolean(document.querySelector('#identity-btn .v-avatar')),
          opened: (() => { const el = document.querySelector('#identity-btn'); if (!el) return false; el.click(); return Boolean(document.querySelector('.identity-pop')); })(),
        };
      })()`);
      must(m.scrollWidth <= m.width && m.bodyScroll <= m.width, `320 溢出：${JSON.stringify(m)}`);
      must(m.btnWidth > 0, `320 身份入口尺寸为 0：${JSON.stringify(m)}`);
      must(m.btnText.length > 0, '320 身份入口没有可读文案');
    must(m.hasAvatar && m.nameHidden, '320 身份入口应只显示头像（昵称仅作为可访问名称）');
      must(m.opened, '320 点击身份入口没有打开菜单');
      await page.shot('14-identity-menu-320.png');
      await page.shot('09-nav-320.png');
      return m;
    });

    await page.viewport(390, 844);
    await step('390 宽度：留言区与身份提示无溢出', async () => {
      await page.goto(detailUrl);
      const m = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 50 && !document.querySelector('#comment-body'); i += 1) await wait(100);
        const form = document.querySelector('.comment-form');
        const rect = form ? form.getBoundingClientRect() : null;
        return {
          width: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          formWidth: rect ? Math.round(rect.width) : 0,
        };
      })()`);
      must(m.scrollWidth <= m.width, `390 详情页溢出：${JSON.stringify(m)}`);
      must(m.formWidth > 200 && m.formWidth < 390, `留言表单宽度异常：${m.formWidth}`);
      await page.shot('10-comments-390.png');
      return m;
    });

    result.ok = true;
  } finally {
    try {
      if (browser) await browser.send('Browser.close');
    } catch {
      /* 忽略 */
    }
    chrome.kill();
    for (let i = 0; i < 20; i += 1) {
      try {
        fs.rmSync(profile, { recursive: true, force: true });
        break;
      } catch {
        await sleep(250);
      }
    }
  }

  fs.writeFileSync(path.join(outDir, 'visitor-flow.json'), JSON.stringify(result, null, 2));
  console.log(`\n== ${result.steps.length} 步全部通过 ==`);
}

main().catch((err) => {
  console.error(`FAIL ${err.stack || err.message}`);
  process.exit(1);
});