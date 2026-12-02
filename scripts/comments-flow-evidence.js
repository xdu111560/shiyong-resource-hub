'use strict';
/* 资源留言（C1/C2/C3/C4）真实浏览器端到端回归。
 * 用系统 Chrome 的 CDP 驱动，无需额外依赖；断言失败即以非 0 退出码结束。
 * 覆盖：卡片入口 → 详情空态 → 校验 → 提交待审 → 后台审核 → 公开可见 → 管理员回复
 *       → XSS 文本化 → 隐藏 → 恢复待审 → 回收 → 窄屏无溢出。 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'evidence', 'resource-comments');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const DEBUG_PORT = 9340;

function parseArgs(argv) {
  const args = { base: 'http://127.0.0.1:4201', admin: 'admin', password: '' };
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
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'comments-chrome-'));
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
    };
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('DOM.enable');

    const step = async (name, fn) => {
      const detail = await fn();
      result.steps.push({ step: name, ok: true, detail });
      console.log(`PASS ${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
    };

    // 取一条已发布软件资源
    const target = await (async () => {
      const res = await fetch(`${args.base}/api/resources?type=software&pageSize=5`);
      const body = await res.json();
      if (!body.items || !body.items.length) throw new Error('夹具里没有已发布软件资源');
      return { id: body.items[0].id, name: body.items[0].name };
    })();
    const detailUrl = `${args.base}/resources/${target.id}`;
    const listUrl = `${args.base}/software`;

    const adminLogin = `(async () => {
      await fetch('/api/admin/session', { credentials: 'include' });
      const cookie = document.cookie.split(';').map((item) => item.trim()).find((item) => item.startsWith('csrf='));
      const csrf = cookie ? decodeURIComponent(cookie.slice('csrf='.length)) : '';
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({ username: ${JSON.stringify(args.admin)}, password: ${JSON.stringify(args.password)}, csrfToken: null }),
      });
      return { status: res.status };
    })()`;

    const openCommentsTab = (filter) => `(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      for (let i = 0; i < 60; i += 1) {
        const tab = Array.from(document.querySelectorAll('#admin-tabs [data-tab]')).find((el) => el.dataset.tab === 'comments');
        if (tab) { tab.click(); break; }
        await wait(200);
      }
      const wanted = ${JSON.stringify(filter || '')};
      for (let i = 0; i < 40; i += 1) {
        if (document.getElementById('comment-status')) break;
        await wait(150);
      }
      await wait(600);
      if (wanted) {
        const select = document.getElementById('comment-status');
        if (select) {
          select.value = wanted;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
        // 初始加载可能晚于我们的切换回来，把「空结果」当作需要重试的信号。
        for (let i = 0; i < 20; i += 1) {
          await wait(300);
          if (document.querySelectorAll('#comments-body .badge-status').length) break;
          if (select) select.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
      for (let i = 0; i < 60; i += 1) {
        if (document.querySelectorAll('#comments-body .badge-status').length) break;
        await wait(200);
      }
      return {
        filter: document.getElementById('comment-status') ? document.getElementById('comment-status').value : '',
        rows: document.querySelectorAll('#comments-body tr').length,
        badge: (document.getElementById('comment-count') || {}).textContent || '',
        statuses: Array.from(document.querySelectorAll('#comments-body .badge-status')).map((el) => el.textContent.trim()),
        actions: Array.from(document.querySelectorAll('#comments-body button[data-action]')).map((el) => el.dataset.action),
      };
    })()`;

    const clickAction = (action, matchText) => `(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const findButton = () => {
        const rows = Array.from(document.querySelectorAll('#comments-body tr'));
        const match = ${JSON.stringify(matchText || '')};
        const row = match ? rows.find((tr) => (tr.textContent || '').includes(match)) : rows[0];
        return row ? row.querySelector('button[data-action="${action}"]') : null;
      };
      let button = findButton();
      for (let i = 0; i < 30 && !button; i += 1) {
        await wait(200);
        button = findButton();
      }
      if (!button) return { clicked: false, available: Array.from(document.querySelectorAll('#comments-body button[data-action]')).map((el) => el.dataset.action) };
      button.click();
      await wait(700);
      for (let i = 0; i < 30; i += 1) {
        if (!document.querySelector('#comment-reply-modal[open], #comment-reject-modal[open]')) break;
        await wait(200);
      }
      await wait(500);
      return {
        clicked: true,
        rows: document.querySelectorAll('#comments-body tr').length,
        statuses: Array.from(document.querySelectorAll('#comments-body .badge-status')).map((el) => el.textContent.trim()),
        actions: Array.from(document.querySelectorAll('#comments-body button[data-action]')).map((el) => el.dataset.action),
      };
    })()`;

    const shotComments = async (name) => {
      await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const section = document.getElementById('comments');
        if (section) section.scrollIntoView({ block: 'start' });
        await wait(350);
        return true;
      })()`);
      return page.shot(name);
    };

    await step('C1 卡片底部有独立留言入口，且不是整卡链接的子节点', async () => {
      await page.goto(listUrl);
      const info = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 50; i += 1) {
          if (document.querySelector('.res-card, .res')) break;
          await wait(150);
        }
        const card = document.querySelector('.res-card, .res');
        if (!card) return { cards: 0 };
        const foot = card.querySelector('.res-comments');
        return {
          cards: document.querySelectorAll('.res-card, .res').length,
          hasFoot: !!foot,
          nestedInsideLink: !!card.querySelector('.res-link .res-comments'),
          text: foot ? foot.textContent.trim() : '',
          href: foot ? foot.getAttribute('href') : '',
        };
      })()`);
      if (!info.hasFoot) throw new Error('卡片底部没有留言入口');
      if (!/留言 · \d+$/.test(info.text)) throw new Error(`卡片入口文案应始终带计数：${info.text}`);
      if (info.nestedInsideLink) throw new Error('留言入口被嵌套在整卡链接里');
      await page.shot('01-cards-comment-entry-1440.png');
      return info;
    });

    await step('C1 详情页留言区展示空态与提交表单', async () => {
      await page.goto(detailUrl);
      const info = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 60; i += 1) {
          const section = document.getElementById('comments');
          if (section && !section.hidden) break;
          await wait(150);
        }
        const section = document.getElementById('comments');
        return {
          visible: !!(section && !section.hidden),
          title: (document.getElementById('comments-title') || {}).textContent || '',
          empty: (document.getElementById('comments-empty') || {}).textContent || '',
          emptyVisible: !(document.getElementById('comments-empty') || {}).hidden,
          items: document.querySelectorAll('#comment-list li').length,
          nicknameMaxAttr: (document.getElementById('comment-nickname') || {}).hasAttribute('maxlength'),
          bodyMaxAttr: (document.getElementById('comment-body') || {}).hasAttribute('maxlength'),
          nicknameCount: (document.getElementById('comment-nickname-count') || {}).textContent || '',
          bodyCount: (document.getElementById('comment-body-count') || {}).textContent || '',
          hint: (document.querySelector('.comment-form .hint') || {}).textContent || '',
        };
      })()`);
      if (!info.visible) throw new Error('留言区没有显示');
      if (!info.emptyVisible) throw new Error('空态文案没有显示');
      if (!/还没有留言/.test(info.empty)) throw new Error(`空态文案不对：${info.empty}`);
      if (info.nicknameMaxAttr || info.bodyMaxAttr) throw new Error('不应再用 UTF-16 的 maxlength 限制长度');
      if (!/0 \/ 20 字/.test(info.nicknameCount)) throw new Error(`昵称计数提示不对：${info.nicknameCount}`);
      if (!/0 \/ 500 字/.test(info.bodyCount)) throw new Error(`正文计数提示不对：${info.bodyCount}`);
      if (!/使用体验/.test(info.hint) || !/问题反馈/.test(info.hint) || !/替代推荐/.test(info.hint)) {
        throw new Error(`引导文案缺少使用体验/问题反馈/替代推荐：${info.hint}`);
      }
      const emoji = await page.eval(`(async () => {
        const input = document.getElementById('comment-nickname');
        input.value = '🙂'.repeat(20);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 120));
        return {
          count: (document.getElementById('comment-nickname-count') || {}).textContent || '',
          length: input.value.length,
        };
      })()`);
      if (!/20 \/ 20 字/.test(emoji.count)) throw new Error(`20 个 emoji 应显示 20/20，实际：${emoji.count}`);
      if (emoji.length !== 40) throw new Error('测试前提有误：20 个 emoji 的 UTF-16 长度应为 40');
      await page.eval(`(() => { const i = document.getElementById('comment-nickname'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await shotComments('02-detail-comment-empty-1440.png');
      return info;
    });

    await step('C2 空提交被前端拦截并给出提示', async () => {
      const info = await page.eval(`(async () => {
        document.getElementById('comment-submit').click();
        await new Promise((r) => setTimeout(r, 300));
        const err = document.getElementById('comment-error');
        return { shown: !err.hidden, text: err.textContent.trim(), receipt: !document.getElementById('comment-receipt').hidden };
      })()`);
      if (!info.shown || !info.text) throw new Error('空提交没有提示');
      if (info.receipt) throw new Error('空提交不应出现成功回执');
      return info;
    });

    await step('C2 提交留言后进入待审并给出私有回执', async () => {
      const info = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const nick = document.getElementById('comment-nickname');
        const body = document.getElementById('comment-body');
        nick.value = '演示访客';
        nick.dispatchEvent(new Event('input', { bubbles: true }));
        body.value = '这个工具在安卓上跑脚本很稳，推荐给同事。' + Date.now();
        body.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('comment-submit').click();
        for (let i = 0; i < 60; i += 1) {
          if (!document.getElementById('comment-receipt').hidden) break;
          await wait(200);
        }
        return {
          receipt: document.getElementById('comment-receipt').textContent.trim(),
          receiptShown: !document.getElementById('comment-receipt').hidden,
          bodyCleared: body.value === '',
          visibleItems: document.querySelectorAll('#comment-list li').length,
        };
      })()`);
      if (!info.receiptShown) throw new Error('没有显示提交回执');
      if (!/审核/.test(info.receipt)) throw new Error(`回执文案不对：${info.receipt}`);
      if (!info.bodyCleared) throw new Error('提交成功后正文没有清空');
      if (info.visibleItems !== 0) throw new Error('待审留言不应公开可见');
      await shotComments('03-detail-comment-receipt-1440.png');
      return info;
    });

    await step('C1 待审留言不出现在公开接口与列表', async () => {
      const res = await fetch(`${args.base}/api/resources/${target.id}/comments`);
      const body = await res.json();
      const list = await (await fetch(`${args.base}/api/resources?type=software&pageSize=5`)).json();
      const card = list.items.find((item) => item.id === target.id);
      if (body.items.length !== 0) throw new Error('公开接口泄漏了待审留言');
      return { publicItems: body.items.length, total: body.total, commentCount: card ? card.commentCount : null, keys: Object.keys(body.items[0] || {}) };
    });

    await step('C4 后台留言管理能看到待审并可通过', async () => {
      await page.goto(`${args.base}/admin`);
      const login = await page.eval(adminLogin);
      if (login.status !== 200) throw new Error(`后台登录失败 ${login.status}`);
      await page.goto(`${args.base}/admin`);
      const tab = await page.eval(openCommentsTab('pending'));
      if (!tab.rows) throw new Error('后台留言表没有行');
      if (!tab.statuses.some((text) => /待审/.test(text))) throw new Error(`没有待审行：${JSON.stringify(tab.statuses)}`);
      const approved = await page.eval(clickAction('approved'));
      if (!approved.clicked) throw new Error(`找不到通过按钮：${JSON.stringify(approved)}`);
      if (approved.statuses.length) throw new Error(`通过后待审列表应立即清空，实际还有 ${JSON.stringify(approved.statuses)}`);
      await page.shot('04-admin-comments-pending-1440.png');
      return { ...tab, afterApprove: approved.statuses };
    });

    await step('C1 审核通过后公开可见，卡片计数为 1', async () => {
      await page.goto(detailUrl);
      const info = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 60; i += 1) {
          if (document.querySelectorAll('#comment-list li').length) break;
          await wait(200);
        }
        const item = document.querySelector('#comment-list li');
        return {
          items: document.querySelectorAll('#comment-list li').length,
          nick: item ? (item.querySelector('.comment-nick') || {}).textContent : '',
          body: item ? (item.querySelector('.comment-body') || {}).textContent : '',
          count: (document.getElementById('comments-count') || {}).textContent || '',
        };
      })()`);
      if (!info.items) throw new Error('审核通过后公开页仍无留言');
      if (!/这个工具在安卓上跑脚本很稳/.test(info.body)) throw new Error('留言正文不一致');
      const list = await (await fetch(`${args.base}/api/resources?type=software&pageSize=5`)).json();
      const card = list.items.find((row) => row.id === target.id);
      if (!card || card.commentCount !== 1) throw new Error(`卡片留言数不对：${card && card.commentCount}`);
      await shotComments('05-detail-comment-approved-1440.png');
      return { ...info, commentCount: card.commentCount };
    });

    await step('C2 正文里的 HTML 被当成纯文本渲染（无 XSS）', async () => {
      const info = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        window.__commentXss = 0;
        const nick = document.getElementById('comment-nickname');
        const body = document.getElementById('comment-body');
        nick.value = '安全测试';
        nick.dispatchEvent(new Event('input', { bubbles: true }));
        body.value = '<img src=x onerror="window.__commentXss=1">纯文本检查' + Date.now();
        body.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('comment-submit').click();
        for (let i = 0; i < 60; i += 1) {
          if (!document.getElementById('comment-receipt').hidden) break;
          await wait(200);
        }
        return { submitted: !document.getElementById('comment-receipt').hidden };
      })()`);
      if (!info.submitted) throw new Error('HTML 留言提交失败');
      // 后台通过这条待审留言
      await page.goto(`${args.base}/admin`);
      await page.eval(adminLogin);
      await page.goto(`${args.base}/admin`);
      await page.eval(openCommentsTab('pending'));
      const approved = await page.eval(clickAction('approved'));
      if (!approved.clicked) throw new Error('无法审核 HTML 留言');
      await page.goto(detailUrl);
      const check = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 60; i += 1) {
          if (document.querySelectorAll('#comment-list li').length >= 2) break;
          await wait(200);
        }
        const items = Array.from(document.querySelectorAll('#comment-list li'));
        const target = items.find((li) => /纯文本检查/.test((li.querySelector('.comment-body') || {}).textContent || ''));
        return {
          items: items.length,
          text: target ? target.querySelector('.comment-body').textContent : '',
          imgInside: target ? target.querySelectorAll('img').length : -1,
          fired: window.__commentXss || 0,
        };
      })()`);
      if (!check.text.includes('<img src=x')) throw new Error(`尖括号文本没有原样显示：${check.text}`);
      if (check.imgInside !== 0) throw new Error('留言正文里的标签被解析成元素');
      if (check.fired) throw new Error('onerror 被执行了');
      await shotComments('06-detail-comment-plaintext-1440.png');
      return check;
    });

    await step('C4 管理员回复在公开页展示', async () => {
      await page.goto(`${args.base}/admin`);
      await page.eval(adminLogin);
      await page.goto(`${args.base}/admin`);
      await page.eval(openCommentsTab('all'));
      const opened = await page.eval(clickAction('reply'));
      if (!opened.clicked) {
        const diag = await page.eval(`(async () => ({
          filter: document.getElementById('comment-status').value,
          bodyHtml: document.getElementById('comments-body').textContent.trim().slice(0, 200),
          rows: document.querySelectorAll('#comments-body tr').length,
          actions: Array.from(document.querySelectorAll('#comments-body button[data-action]')).map((el) => el.dataset.action),
        }))()`);
        throw new Error(`找不到回复按钮 ${JSON.stringify(diag)}`);
      }
      const saved = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const text = document.getElementById('comment-reply-text');
        text.value = '感谢反馈，已转给维护同学。';
        text.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('comment-reply-submit').click();
        for (let i = 0; i < 60; i += 1) {
          if (!document.getElementById('comment-reply-modal').open) break;
          await wait(200);
        }
        return { closed: !document.getElementById('comment-reply-modal').open, rows: document.querySelectorAll('#comments-body tr').length };
      })()`);
      if (!saved.closed) throw new Error('回复弹窗没有关闭');
      await page.goto(detailUrl);
      const check = await page.eval(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 60; i += 1) {
          if (document.querySelector('.comment-reply')) break;
          await wait(200);
        }
        const reply = document.querySelector('.comment-reply');
        return { reply: reply ? reply.textContent.trim() : '', hasTag: !!document.querySelector('.comment-reply-tag') };
      })()`);
      if (!/感谢反馈/.test(check.reply)) throw new Error(`公开页没有显示管理员回复：${check.reply}`);
      if (!/拾用回复/.test(check.reply)) throw new Error(`回复标签应为「拾用回复」：${check.reply}`);
      await shotComments('07-detail-comment-reply-1440.png');
      return check;
    });

    await step('C3/C4 隐藏后公开页不再显示，回收后可恢复待审', async () => {
      await page.goto(`${args.base}/admin`);
      await page.eval(adminLogin);
      await page.goto(`${args.base}/admin`);
      await page.eval(openCommentsTab('all'));
      const hidden = await page.eval(clickAction('hidden', '这个工具在安卓上跑脚本很稳'));
      if (!hidden.clicked) throw new Error('找不到隐藏按钮');
      const publicAfterHide = await (await fetch(`${args.base}/api/resources/${target.id}/comments`)).json();
      const hiddenBody = publicAfterHide.items.some((item) => /这个工具在安卓上跑脚本很稳/.test(item.body));
      if (hiddenBody) throw new Error('隐藏的留言仍出现在公开接口里');
      if (!publicAfterHide.items.length) throw new Error('隐藏一条后其余已通过留言不应消失');
      await page.eval(openCommentsTab('all'));
      const trashed = await page.eval(clickAction('trashed'));
      if (!trashed.clicked) throw new Error('找不到回收按钮');
      await page.eval(openCommentsTab('all'));
      const pending = await page.eval(clickAction('pending'));
      if (!pending.clicked) throw new Error('找不到恢复待审按钮');
      return { afterHide: publicAfterHide.items.length, statusesAfterTrash: trashed.statuses, statusesAfterRestore: pending.statuses };
    });

    await step('C1 390/320 宽下留言区与表单不溢出、可点选', async () => {
      await page.goto(detailUrl);
      const sizes = [];
      for (const width of [390, 320]) {
        await page.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true });
        await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        await sleep(400);
        const info = await page.eval(`(async () => {
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const section = document.getElementById('comments');
          section.scrollIntoView({ block: 'start' });
          await wait(300);
          const submit = document.getElementById('comment-submit');
          const rect = submit.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return {
            innerWidth: window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            bodyScroll: document.body.scrollWidth,
            submitHeight: Math.round(rect.height),
            submitClickable: !!(hit && hit.closest('#comments')),
            inputs: ['comment-nickname', 'comment-body'].map((id) => Math.round(document.getElementById(id).getBoundingClientRect().width)),
          };
        })()`);
        if (info.scrollWidth > info.innerWidth || info.bodyScroll > info.innerWidth) {
          throw new Error(`${width}px 出现横向溢出：${JSON.stringify(info)}`);
        }
        if (!info.submitClickable) throw new Error(`${width}px 下提交按钮点不到`);
        sizes.push({ width, ...info });
        await page.shot(`0${width === 390 ? 8 : 9}-detail-comment-${width}.png`);
      }
      await page.send('Emulation.clearDeviceMetricsOverride');
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: false });
      return sizes;
    });

    result.ok = true;
    fs.writeFileSync(path.join(outDir, 'comments-flow.json'), `${JSON.stringify(result, null, 2)}\n`);
    console.log(`== 结果：${result.steps.length}/${result.steps.length} 通过 ==`);
  } finally {
    try {
      if (browser) await browser.send('Browser.close');
    } catch {
      /* 忽略关闭异常 */
    }
    try {
      chrome.kill();
    } catch {
      /* 忽略 */
    }
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      /* 浏览器可能仍占着目录 */
    }
  }
}

main().catch((error) => {
  console.error(`FAIL ${error.message}`);
  process.exitCode = 1;
});