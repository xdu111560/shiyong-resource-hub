'use strict';

/**
 * R5/R1 前端行为测试（真实浏览器 + 真实请求）：管理员补发恢复凭证。
 *
 * 不用正则模拟：启动隔离 Express + 隔离库，用系统 Chrome（CDP）真实登录后台、
 * 打开访客管理、提交补发；通过 CDP Fetch 在「服务器已处理、响应尚未交付」处暂停，
 * 再关闭弹窗/退出登录/切换目标，验证迟到的响应不会复活凭证或串到别的目标。
 *
 * 凭证只比较长度/格式，绝不打印明文。
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(__dirname, '.tmp-reissue-ui');
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.DATA_DIR = TMP;
process.env.UPLOADS_DIR = path.join(TMP, 'uploads');
process.env.PRIVATE_ICONS_DIR = path.join(TMP, 'private-icons');
process.env.VISITOR_AVATAR_DIR = path.join(TMP, 'visitor-avatars');
process.env.VISITOR_CREATE_RATE_MAX = '500';
process.env.ADMIN_REISSUE_RATE_MAX = '50';
process.env.ADMIN_REISSUE_RATE_WINDOW_MINUTES = '60';
process.env.LOGIN_MAX_FAILURES = '100';

const { initDb, q, closeDb } = require('../server/db');
const { hashPassword } = require('../server/security');
const app = require('../server/app');

const ADMIN_USER = 'ui-admin';
const ADMIN_PASSWORD_UI = 'Ui-Admin-Pass-2026';
const EVIDENCE_DIR = process.env.REISSUE_EVIDENCE_DIR || '';
const FORMATTED_UI = /^([A-Z0-9]{8}-){7}[A-Z0-9]{8}$/;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Chrome 关闭后可能仍短暂持有 profile 锁；清理要等进程退出并重试，且失败必须可见。
function waitExit(child, timeoutMs = 4000) {
  if (!child || child.exitCode !== null || child.signalCode) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}
async function removeDirWithRetry(dir) {
  for (let i = 0; i < 10; i += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 下一轮重试 */
    }
    if (!fs.existsSync(dir)) return true;
    await sleep(300);
  }
  console.log(`WARN  临时目录未能完全清理：${dir}`);
  return false;
}

let checks = 0;
let failures = 0;
async function check(name, fn) {
  checks += 1;
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL  ${name}\n      → ${error && error.message ? error.message : error}`);
    try {
      const snapshot = await state();
      console.log(`      页面状态：${JSON.stringify(snapshot)}`);
    } catch {
      /* 页面已关闭时忽略 */
    }
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message || '断言失败');
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean);
  return candidates.find((item) => fs.existsSync(item)) || '';
}

// ---------- 最小 CDP 客户端（Node 24 自带 WebSocket） ----------
function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    const buffers = new Map();
    const waiters = new Map();
    const handlers = new Map();

    function key(method, sessionId) {
      return `${method}|${sessionId || ''}`;
    }
    function deliver(event) {
      const k = key(event.method, event.sessionId);
      const callbacks = handlers.get(event.method);
      if (callbacks) for (const callback of callbacks) callback(event.params, event.sessionId);
      const list = waiters.get(k);
      if (list && list.length) {
        list.shift()(event.params);
        if (!list.length) waiters.delete(k);
      } else {
        if (!buffers.has(k)) buffers.set(k, []);
        buffers.get(k).push(event.params);
      }
    }

    ws.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.id) {
        const item = pending.get(message.id);
        if (!item) return;
        pending.delete(message.id);
        if (message.error) item.reject(new Error(`${message.error.message}（${message.error.code}）`));
        else item.resolve(message.result);
      } else if (message.method) {
        deliver(message);
      }
    });
    ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')));
    ws.addEventListener('open', () => {
      resolve({
        connected: true,
        send(method, params = {}, sessionId) {
          seq += 1;
          const id = seq;
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              pending.delete(id);
              rej(new Error(`CDP 超时：${method}`));
            }, 20000);
            pending.set(id, {
              resolve: (value) => {
                clearTimeout(timer);
                res(value);
              },
              reject: (error) => {
                clearTimeout(timer);
                rej(error);
              },
            });
            ws.send(JSON.stringify({ id, method, params, sessionId }));
          });
        },
        waitEvent(method, sessionId, timeoutMs = 10000) {
          const k = key(method, sessionId);
          const buffered = buffers.get(k);
          if (buffered && buffered.length) return Promise.resolve(buffered.shift());
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error(`等待 CDP 事件超时：${method}`)), timeoutMs);
            if (!waiters.has(k)) waiters.set(k, []);
            waiters.get(k).push((params) => {
              clearTimeout(timer);
              res(params);
            });
          });
        },
        on(method, callback) {
          if (!handlers.has(method)) handlers.set(method, []);
          handlers.get(method).push(callback);
        },
        close() {
          try {
            ws.close();
          } catch {
            /* 忽略 */
          }
        },
      });
    });
  });
}

// ---------- 测试主体 ----------
(async () => {
  initDb();
  const now = new Date().toISOString();
  q.run(
    'INSERT INTO admins (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)',
    ADMIN_USER,
    hashPassword(ADMIN_PASSWORD_UI),
    now,
    now
  );

  const server = app.listen(0, '127.0.0.1');
  const port = await new Promise((resolve) => {
    if (server.listening) resolve(server.address().port);
    else server.once('listening', () => resolve(server.address().port));
  });
  const base = `http://127.0.0.1:${port}`;

  // 通过真实访客接口创建两个身份，供弹窗目标使用。
  async function createIdentity(nickname) {
    const res = await fetch(`${base}/api/visitor/identities`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nickname, bio: '仅用于前端行为测试' }),
    });
    const body = await res.json();
    assert(res.status === 201, `创建身份失败 ${res.status}`);
    return body.visitor;
  }
  const visitorA = await createIdentity('行为测试甲');
  const visitorB = await createIdentity('行为测试乙');
  const visitorC = await createIdentity('行为测试丙');

  const chromePath = findChrome();
  if (!chromePath) {
    const allowSkip = process.env.REISSUE_ALLOW_NO_BROWSER === '1';
    console.log(
      allowSkip
        ? 'SKIP  未找到 Chrome/Edge，按 REISSUE_ALLOW_NO_BROWSER=1 跳过真实浏览器行为测试'
        : 'FAIL  未找到 Chrome/Edge；行为测试不能静默跳过（设置 CHROME_PATH，或确需无浏览器环境时设 REISSUE_ALLOW_NO_BROWSER=1）'
    );
    server.close();
    closeDb();
    await removeDirWithRetry(TMP);
    if (!allowSkip) process.exitCode = 1;
    return;
  }

  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${path.join(TMP, 'chrome-profile')}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-gpu',
      '--disable-background-networking',
      '--window-size=1280,940',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  // 兜底：启动阶段（CDP 连接、target 创建）若抛错而未进入主 try/finally，
  // 退出时也要尽力删掉隔离目录，避免测试管理员密码/页面数据留在磁盘。
  process.on('exit', () => {
    try {
      fs.rmSync(TMP, { recursive: true, force: true });
    } catch {
      /* Chrome 可能仍持有锁，忽略 */
    }
  });
  let stderr = '';
  const wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Chrome 未就绪：${stderr.slice(-400)}`)), 20000);
    chrome.stderr.on('data', (chunk) => {
      stderr += String(chunk);
      const match = stderr.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    chrome.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome 提前退出（${code}）：${stderr.slice(-400)}`));
    });
  });

  const browser = await connectCdp(wsUrl);
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => browser.send(method, params, sessionId);
  await send('Page.enable');
  await send('Runtime.enable');
  const pageErrors = [];
  browser.on('Runtime.exceptionThrown', (params) => {
    const details = params.exceptionDetails || {};
    pageErrors.push(`异常：${details.text || ''} ${(details.exception && details.exception.description) || ''}`.trim());
  });
  browser.on('Runtime.consoleAPICalled', (params) => {
    if (params.type !== 'error') return;
    const text = (params.args || []).map((arg) => arg.value || arg.description || '').join(' ');
    pageErrors.push(`console.error：${text}`);
  });

  async function evalJs(expression) {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      const text = result.exceptionDetails.exception && result.exceptionDetails.exception.description;
      throw new Error(`页面脚本异常：${text || result.exceptionDetails.text}`);
    }
    return result.result.value;
  }
  async function waitUntil(expression, label, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await evalJs(expression)) return;
      await sleep(100);
    }
    throw new Error(`等待超时：${label}`);
  }
  async function state() {
    return evalJs(`(() => {
      const q = (sel) => document.querySelector(sel);
      const confirmBox = q('#visitor-reissue-modal');
      const resultBox = q('#visitor-reissue-result-modal');
      const error = q('#visitor-reissue-error');
      return {
        loginVisible: !q('#login-view').hidden,
        confirmOpen: Boolean(confirmBox && confirmBox.open),
        resultOpen: Boolean(resultBox && resultBox.open),
        password: q('#visitor-reissue-password').value,
        note: q('#visitor-reissue-note').value,
        target: q('#visitor-reissue-target').textContent,
        resultTarget: q('#visitor-reissue-result-target').textContent,
        error: error.textContent,
        errorHidden: error.hidden,
        hintHidden: q('#visitor-reissue-hint').hidden,
        submitDisabled: q('#visitor-reissue-submit').disabled,
        submitText: q('#visitor-reissue-submit').textContent,
        credentialLen: q('#visitor-reissue-credential').value.length,
        credentialFormat: /^([A-Z0-9]{8}-){7}[A-Z0-9]{8}$/.test(q('#visitor-reissue-credential').value),
      };
    })()`);
  }
  async function login() {
    await evalJs(`(() => {
      document.querySelector('#login-username').value = ${JSON.stringify(ADMIN_USER)};
      document.querySelector('#login-password').value = ${JSON.stringify(ADMIN_PASSWORD_UI)};
      document.querySelector('#login-submit').click();
      return true;
    })()`);
    await waitUntil("!document.querySelector('#admin-view').hidden", '登录完成');
  }
  async function openVisitorsTab() {
    await evalJs("document.querySelector('[data-tab=\"visitors\"]').click()");
    await waitUntil("document.querySelectorAll('#visitors-body tr').length >= 2", '访客列表加载');
  }
  async function openReissue(nickname) {
    const opened = await evalJs(`(() => {
      const rows = [...document.querySelectorAll('#visitors-body tr')];
      const row = rows.find((item) => item.textContent.includes(${JSON.stringify(nickname)}));
      if (!row) return false;
      const button = [...row.querySelectorAll('button')].find((item) => item.textContent.trim() === '补发凭证');
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`);
    assert(opened, `应能打开 ${nickname} 的补发弹窗`);
    await waitUntil("document.querySelector('#visitor-reissue-modal').open", '确认弹窗打开');
  }
  async function fillAndSubmit(note, password) {
    await evalJs(`(() => {
      document.querySelector('#visitor-reissue-note').value = ${JSON.stringify(note)};
      document.querySelector('#visitor-reissue-password').value = ${JSON.stringify(password)};
      document.querySelector('#visitor-reissue-submit').click();
      return true;
    })()`);
  }
  async function interceptResponses(enable) {
    if (enable) {
      await send('Fetch.enable', {
        patterns: [{ urlPattern: '*/api/admin/visitors/*/recovery', requestStage: 'Response' }],
      });
    } else {
      await send('Fetch.disable');
    }
  }
  async function releasePaused(paused) {
    const body = await send('Fetch.getResponseBody', { requestId: paused.requestId });
    const headers = (paused.responseHeaders || [])
      .filter((header) => /^(content-type|cache-control|pragma)$/i.test(header.name))
      .map((header) => ({ name: header.name, value: header.value }));
    await send('Fetch.fulfillRequest', {
      requestId: paused.requestId,
      responseCode: paused.responseStatusCode || 200,
      responseHeaders: headers,
      body: body.body,
      base64Encoded: Boolean(body.base64Encoded),
    });
    await sleep(250);
  }

  try {
    await send('Page.navigate', { url: `${base}/admin.html` });
    await waitUntil("document.querySelector('#login-submit') && document.readyState === 'complete'", '后台页面加载');
    await login();
    await openVisitorsTab();

    await check('R5 成功接力：关闭确认框后结果弹窗显示凭证，密码/原因已清空，关闭结果框后凭证清空', async () => {
      await openReissue(visitorA.nickname);
      await fillAndSubmit('行为测试：成功接力', ADMIN_PASSWORD_UI);
      await waitUntil(
        "document.querySelector('#visitor-reissue-result-modal').open && document.querySelector('#visitor-reissue-credential').value.length > 0",
        '结果弹窗出现凭证'
      );
      const shown = await state();
      assert(!shown.confirmOpen, '确认框应已关闭');
      assert(shown.credentialFormat, '结果应为格式化凭证');
      assert(shown.password === '' && shown.note === '', '密码与原因应已清空');
      assert(shown.resultTarget.includes(visitorA.nickname), '结果目标应是甲');
      await evalJs("document.querySelector('#visitor-reissue-result-modal').close()");
      await waitUntil(
        "!document.querySelector('#visitor-reissue-result-modal').open && document.querySelector('#visitor-reissue-credential').value.length === 0 && document.querySelector('#visitor-reissue-result-target').textContent === ''",
        '结果框关闭且凭证/目标清空'
      );
      const closed = await state();
      assert(closed.credentialLen === 0, '关闭后凭证必须清空');
      assert(closed.resultTarget === '', '关闭后目标信息必须清空');
    });

    await check('R5 请求中关闭确认框：迟到成功不打开结果、不回填凭证/目标', async () => {
      await interceptResponses(true);
      await openReissue(visitorA.nickname);
      await fillAndSubmit('行为测试：请求中关闭', ADMIN_PASSWORD_UI);
      const paused = await browser.waitEvent('Fetch.requestPaused', sessionId, 15000).catch(async () => {
        // 若事件早于等待到达（缓冲区按 method 全局），重试一次读取
        return browser.waitEvent('Fetch.requestPaused', sessionId, 15000);
      });
      await evalJs("document.querySelector('#visitor-reissue-modal').close()");
      await releasePaused(paused);
      await sleep(400);
      const after = await state();
      assert(!after.resultOpen, '迟到响应不得打开结果框');
      assert(after.credentialLen === 0, '迟到响应不得回填凭证');
      assert(after.target === '', '关闭后目标信息应清空');
      assert(after.errorHidden, '关闭后不得显示错误');
      assert(!after.confirmOpen, '确认框应保持关闭');
      await interceptResponses(false);
    });

    await check('R5 退出登录后迟到响应不复活凭证；登录界面保持', async () => {
      await interceptResponses(true);
      await openReissue(visitorA.nickname);
      await fillAndSubmit('行为测试：请求中退出', ADMIN_PASSWORD_UI);
      const paused = await browser.waitEvent('Fetch.requestPaused', sessionId, 15000);
      await evalJs("document.querySelector('#btn-logout').click()");
      await waitUntil("!document.querySelector('#login-view').hidden", '退出到登录界面');
      await releasePaused(paused);
      await sleep(400);
      const after = await state();
      assert(!after.resultOpen, '退出后迟到响应不得打开结果框');
      assert(after.credentialLen === 0, '退出后不得回填凭证');
      assert(after.loginVisible, '应停留在登录界面');
      await interceptResponses(false);
      await login();
      await openVisitorsTab();
    });

    await check('R5 请求中切换目标：迟到响应不串号，新目标弹窗保持自身信息', async () => {
      await interceptResponses(true);
      await openReissue(visitorA.nickname);
      await fillAndSubmit('行为测试：切换目标', ADMIN_PASSWORD_UI);
      const paused = await browser.waitEvent('Fetch.requestPaused', sessionId, 15000);
      await evalJs("document.querySelector('#visitor-reissue-modal').close()");
      await openReissue(visitorB.nickname);
      await releasePaused(paused);
      await sleep(400);
      const after = await state();
      assert(!after.resultOpen, '甲的迟到响应不得打开结果框');
      assert(after.credentialLen === 0, '不得把甲的凭证填到乙');
      assert(after.confirmOpen, '乙的确认框应仍在');
      assert(after.target.includes(visitorB.nickname) && !after.target.includes(visitorA.nickname), '目标信息应仍是乙');
      assert(after.password === '' && after.note === '', '乙的输入应未被甲的响应污染');
      await interceptResponses(false);
      // 乙正常补发一次，确认迟到响应没有破坏后续流程，且结果属于乙。
      await fillAndSubmit('行为测试：乙正常补发', ADMIN_PASSWORD_UI);
      await waitUntil("document.querySelector('#visitor-reissue-result-modal').open", '乙的结果弹窗');
      const done = await state();
      assert(done.resultTarget.includes(visitorB.nickname), '结果应属于乙');
      await evalJs("document.querySelector('#visitor-reissue-result-modal').close()");
    });

    await check('R5 请求中关闭后迟到失败：不显示错误、不污染下一次打开', async () => {
      await interceptResponses(true);
      await openReissue(visitorA.nickname);
      await fillAndSubmit('行为测试：错误口令', 'Definitely-Wrong-Pass-2026');
      const paused = await browser.waitEvent('Fetch.requestPaused', sessionId, 15000);
      if (paused.responseStatusCode !== 403) {
        console.log(`      拦截到 ${paused.responseStatusCode}：${paused.request && paused.request.url}`);
      }
      assert(paused.responseStatusCode === 403, `应为 403，实际 ${paused.responseStatusCode}`);
      await evalJs("document.querySelector('#visitor-reissue-modal').close()");
      await releasePaused(paused);
      await sleep(400);
      const after = await state();
      assert(!after.resultOpen, '错误响应不得打开结果框');
      assert(after.errorHidden && after.error === '', '关闭后不得显示迟到的错误');
      assert(after.confirmOpen === false, '确认框应保持关闭');
      await interceptResponses(false);
      await openReissue(visitorB.nickname);
      const next = await state();
      assert(next.errorHidden && next.error === '', '下一次打开不得带旧错误');
      assert(next.target.includes(visitorB.nickname), '下一次打开应是乙');
      await evalJs("document.querySelector('#visitor-reissue-modal').close()");
    });

    if (EVIDENCE_DIR) {
      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
      const shot = async (name) => {
        const { data } = await send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(EVIDENCE_DIR, name), Buffer.from(data, 'base64'));
      };
      const mobileOn = async () => {
        await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await sleep(300);
      };
      const mobileOff = async () => {
        await send('Emulation.clearDeviceMetricsOverride');
        await sleep(200);
      };

      // 1. 访客列表（桌面 + 手机列表 + 手机操作列）
      await evalJs("document.querySelector('#visitors-body').closest('.table-wrap').scrollLeft = 0");
      await shot('reissue-desktop-1-visitors.png');
      await mobileOn();
      await shot('mobile-1-visitors.png');
      await evalJs("document.querySelector('#visitors-body').closest('.table-wrap').scrollLeft = 99999");
      await sleep(250);
      await shot('mobile-2-visitors-actions.png');
      await mobileOff();

      // 2. 确认弹窗（桌面 + 手机）
      await openReissue(visitorA.nickname);
      await shot('reissue-desktop-2-confirm.png');
      await mobileOn();
      await shot('mobile-3-confirm.png');
      const metrics = await evalJs(`(() => {
        const dialog = document.querySelector('#visitor-reissue-modal');
        const body = dialog.querySelector('.modal-body');
        const foot = dialog.querySelector('.modal-foot');
        const rect = dialog.getBoundingClientRect();
        return { innerHeight: innerHeight, top: rect.top, bottom: rect.bottom, height: rect.height, scrollHeight: dialog.scrollHeight, bodyClient: body.clientHeight, bodyScroll: body.scrollHeight, footBottom: foot.getBoundingClientRect().bottom, overflow: getComputedStyle(dialog).overflow };
      })()`);
      console.log(`INFO  手机弹窗尺寸：${JSON.stringify(metrics)}`);
      await mobileOff();

      // 3. 填写原因与管理员密码（密码为掩码）
      await evalJs(`(() => {
        document.querySelector('#visitor-reissue-note').value = '客服已电话核实身份，按流程补发（截图用）';
        document.querySelector('#visitor-reissue-password').value = ${JSON.stringify(ADMIN_PASSWORD_UI)};
        return true;
      })()`);
      await shot('reissue-desktop-3-filled.png');

      // 4. 成功结果：截图前把凭证明文替换为同长度圆点（textarea 不支持 type=password），
      //    不读取、不打印明文；只用于视觉证据。
      await evalJs("document.querySelector('#visitor-reissue-submit').click()");
      await waitUntil(
        "document.querySelector('#visitor-reissue-result-modal').open && document.querySelector('#visitor-reissue-credential').value.length > 0",
        '结果弹窗出现凭证'
      );
      await evalJs(`(() => {
        const field = document.querySelector('#visitor-reissue-credential');
        field.value = '••••••••-••••••••-••••••••-••••••••-••••••••-••••••••-••••••••-••••••••';
        field.style.letterSpacing = '1.5px';
        return true;
      })()`);
      await shot('reissue-desktop-4-result-masked.png');
      await mobileOn();
      await shot('mobile-4-result-masked.png');
      await mobileOff();
      await evalJs("document.querySelector('#visitor-reissue-result-modal').close()");
      await waitUntil("!document.querySelector('#visitor-reissue-result-modal').open", '关闭结果弹窗');

      // 5. 口令错误：弹窗保持打开并给出错误
      await openReissue(visitorA.nickname);
      await fillAndSubmit('行为测试：口令错误（截图）', 'Definitely-Wrong-Pass-2026');
      await waitUntil("!document.querySelector('#visitor-reissue-error').hidden", '显示口令错误');
      await shot('reissue-desktop-5-error.png');
      await evalJs("document.querySelector('#visitor-reissue-modal').close()");

      // 6. 封禁身份：按钮禁用且视觉可辨
      q.run("UPDATE visitors SET status = 'banned' WHERE public_id = ?", visitorC.publicId);
      await openVisitorsTab();
      await waitUntil(
        "[...document.querySelectorAll('#visitors-body tr')].some((row) => row.textContent.includes('行为测试丙') && [...row.querySelectorAll('button')].some((button) => button.disabled))",
        '封禁身份的补发按钮已禁用'
      );
      await shot('reissue-desktop-6-banned-disabled.png');
      console.log('INFO  已更新 10 张截图（桌面 6 张 + 390px 手机 4 张，均为隔离库测试身份）');
    }
  } finally {
    try {
      await browser.send('Browser.close');
    } catch {
      /* 忽略 */
    }
    browser.close();
    try {
      chrome.kill();
    } catch {
      /* 忽略 */
    }
    await waitExit(chrome);
    server.close();
    closeDb();
    await removeDirWithRetry(TMP);
  }

  console.log(`\n${checks - failures}/${checks} 项通过`);
  if (pageErrors.length) console.log(`页面错误 ${pageErrors.length} 条：\n${pageErrors.slice(0, 5).join('\n')}`);
  if (failures > 0) process.exitCode = 1;
})().catch((error) => {
  console.error('测试运行失败', error);
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {
    /* 尽力清理；失败已在 process exit 钩子里再试一次 */
  }
  process.exit(1);
});