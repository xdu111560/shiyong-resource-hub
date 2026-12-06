'use strict';

/**
 * 回归：全局限流。
 *
 * 在隔离空库上启动真实 app（随机端口）验证：
 * 1. 达到阈值后返回 429，并带可解析的 Retry-After；
 * 2. 未开启 TRUST_PROXY 时伪造 X-Forwarded-For 不能换桶绕过；
 * 3. 静态资源（/assets、/media）不占配额，多图页面/图标批量加载不会被误伤；
 * 4. 默认阈值下常规页面与公开 API 正常 200。
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(__dirname, '.tmp-rate-limit');
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });

const children = [];

function startServer(extraEnv) {
  const dataDir = fs.mkdtempSync(path.join(TMP, 'data-'));
  const code = `
    const app = require('./server/app');
    const { initDb } = require('./server/db');
    initDb();
    const server = app.listen(0, '127.0.0.1', () => {
      process.stdout.write('PORT ' + server.address().port + '\\n');
    });
    process.on('SIGTERM', () => server.close(() => process.exit(0)));
  `;
  const child = spawn(process.execPath, ['-e', code], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DATA_DIR: dataDir,
      UPLOADS_DIR: path.join(dataDir, 'uploads'),
      PRIVATE_ICONS_DIR: path.join(dataDir, 'private-icons'),
      TRUST_PROXY: '',
      RATE_LIMIT_ENABLED: '1',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  return new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`server 启动超时：${err.slice(-400)}`));
    }, 15000);
    child.stdout.on('data', (chunk) => {
      out += chunk;
      const match = out.match(/PORT (\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve({ base: `http://127.0.0.1:${match[1]}` });
      }
    });
    child.stderr.on('data', (chunk) => {
      err += chunk;
    });
    child.once('exit', (code2) => {
      clearTimeout(timer);
      reject(new Error(`server 提前退出 code=${code2}：${err.slice(-400)}`));
    });
  });
}

function request(base, pathname, headers = {}) {
  return fetch(`${base}${pathname}`, { headers, redirect: 'manual' });
}

let checks = 0;
let failures = 0;
async function check(name, fn) {
  checks += 1;
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${name}\n      → ${error && error.message ? error.message : error}`);
  }
}

async function main() {
  const low = await startServer({ RATE_LIMIT_MAX: '3', RATE_LIMIT_WINDOW_MINUTES: '1' });

  await check('未达阈值时正常 200', async () => {
    for (let i = 0; i < 3; i += 1) {
      const res = await request(low.base, '/robots.txt', { 'X-Forwarded-For': `198.51.100.${i + 1}` });
      assert.strictEqual(res.status, 200, `第 ${i + 1} 次应为 200，实际 ${res.status}`);
    }
  });

  await check('超限返回 429、JSON 错误码与 Retry-After，伪造 X-Forwarded-For 不能绕过', async () => {
    const res = await request(low.base, '/robots.txt', { 'X-Forwarded-For': '203.0.113.77' });
    assert.strictEqual(res.status, 429, `应返回 429，实际 ${res.status}`);
    const retryAfter = res.headers.get('retry-after');
    assert.ok(retryAfter && Number(retryAfter) > 0, `Retry-After 应存在且为正数，实际 ${retryAfter}`);
    const body = await res.json();
    assert.strictEqual(body.error && body.error.code, 'RATE_LIMITED');
  });

  await check('静态资源不占配额（多图页面友好）', async () => {
    for (let i = 0; i < 12; i += 1) {
      const res = await request(low.base, '/assets/favicon.svg');
      assert.strictEqual(res.status, 200, `静态资源第 ${i + 1} 次应为 200，实际 ${res.status}`);
    }
  });

  const normal = await startServer({});
  await check('默认阈值下常规页面与公开 API 正常', async () => {
    const page = await request(normal.base, '/');
    assert.strictEqual(page.status, 200, `首页应 200，实际 ${page.status}`);
    for (const apiPath of ['/api/health', '/api/resources']) {
      const res = await request(normal.base, apiPath);
      assert.strictEqual(res.status, 200, `${apiPath} 应 200，实际 ${res.status}`);
    }
  });
}

function stopChildren() {
  return Promise.all(
    children.map(
      (child) =>
        new Promise((resolve) => {
          if (child.exitCode !== null) {
            resolve();
            return;
          }
          child.once('exit', resolve);
          child.kill();
          setTimeout(resolve, 3000);
        })
    )
  );
}

main()
  .catch((error) => {
    failures += 1;
    console.log(`FAIL 测试执行异常：${error && error.message ? error.message : error}`);
  })
  .then(async () => {
    await stopChildren();
    try {
      fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (error) {
      // Windows 上子进程句柄释放可能晚于 exit；残留目录在 .gitignore 内且下次运行会先清空。
      console.log(`WARN 临时目录清理失败（不影响断言）：${error && error.code}`);
    }
    console.log(`\n${checks} checks, ${failures} failure(s)`);
    process.exit(failures ? 1 : 0);
  });
