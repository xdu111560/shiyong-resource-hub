'use strict';

/**
 * 回归：图标/头像路径不可穿越（对应 CodeQL js/path-injection 告警的负向验证）。
 *
 * 两层证据：
 * 1. 单元级：safeFileName / iconPath / readStaged 只接受 32 位 hex + 固定扩展名或纯 token；
 * 2. HTTP 级：真实 app（隔离空库）对 ../、%2e%2e、绝对路径、反斜杠、空字节等请求
 *    一律 404，绝不返回仓库内文件内容。
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(__dirname, '.tmp-icon-path-guard');
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.DATA_DIR = TMP;
process.env.UPLOADS_DIR = path.join(TMP, 'uploads');
process.env.PRIVATE_ICONS_DIR = path.join(TMP, 'private-icons');
process.env.TRUST_PROXY = '';

const { initDb } = require('../server/db');
const icons = require('../server/icons');
const app = require('../server/app');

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

const SIXTEEN = 'a'.repeat(32);
const TRAVERSALS = [
  `..%2f..%2fpackage.json`,
  `..%2f..%2fserver%2fapp.js`,
  `%2e%2e%2f%2e%2e%2fpackage.json`,
  `${SIXTEEN}.webp%2f..%2f..%2fpackage.json`,
  `${SIXTEEN}.webp/../../package.json`,
  `..%5c..%5cpackage.json`,
  `C:%5cWindows%5cwin.ini`,
  `${SIXTEEN}.txt`,
];

function assertInvalidFile(actual, label) {
  assert.strictEqual(actual, false, `${label} 不应被 safeFileName 接受`);
}

async function main() {
  initDb();

  await check('safeFileName 只接受 32 位 hex + 图片扩展名', () => {
    assert.strictEqual(icons.safeFileName(`${SIXTEEN}.webp`), true);
    assert.strictEqual(icons.safeFileName(`${SIXTEEN}.PNG`), true);
    assertInvalidFile(icons.safeFileName('../package.json'), '相对路径');
    assertInvalidFile(icons.safeFileName(`${SIXTEEN}.webp/../../package.json`), '带合法前缀的穿越');
    assertInvalidFile(icons.safeFileName('C:\\Windows\\win.ini'), 'Windows 绝对路径');
    assertInvalidFile(icons.safeFileName(`${SIXTEEN}.webp\0.png`), '空字节');
    assertInvalidFile(icons.safeFileName(null), '非字符串');
  });

  await check('iconPath / readStaged 对非法文件名与 token 抛 400', () => {
    for (const bad of ['../package.json', `${SIXTEEN}.webp/../../x`, '/etc/passwd']) {
      assert.throws(
        () => icons.iconPath(bad),
        (error) => error.status === 400 && error.code === 'INVALID_ICON_FILE',
        `iconPath(${bad}) 应 400`
      );
    }
    for (const bad of ['../package.json', `${SIXTEEN}/../x`, `${SIXTEEN}abc`]) {
      assert.throws(
        () => icons.readStaged(bad),
        (error) => error.status === 400 && error.code === 'INVALID_ICON_TOKEN',
        `readStaged(${bad}) 应 400`
      );
    }
  });

  await check('图标/头像校验拒绝非 Buffer 输入（类型混淆防护）', async () => {
    for (const bad of ['../package.json', ['not', 'a', 'buffer'], { length: 10 }, null]) {
      await assert.rejects(
        icons.validateAndEncode(bad),
        (error) => error.status === 400 && error.code === 'EMPTY_ICON',
        `validateAndEncode(${JSON.stringify(bad)}) 应 400`
      );
    }
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  await check('HTTP 路径穿越请求一律 404 且不泄露文件内容', async () => {
    const routes = ['/media/icons/', '/assets/icons/real/'];
    for (const route of routes) {
      for (const bad of TRAVERSALS) {
        const res = await fetch(`${base}${route}${bad}`, { redirect: 'manual' });
        const body = await res.text();
        assert.strictEqual(res.status, 404, `${route}${bad} 应 404，实际 ${res.status}`);
        assert.ok(!/express|"name":\s*"shiyong"|root:x:|\[extensions\]/i.test(body), `${route}${bad} 泄露了文件内容`);
      }
    }
  });

  await check('合法但不存在的随机文件名 404（不暴露目录内容）', async () => {
    for (const route of ['/media/icons/', '/assets/icons/real/', '/media/visitors/']) {
      const res = await fetch(`${base}${route}${SIXTEEN}.webp`);
      assert.strictEqual(res.status, 404, `${route} 应 404，实际 ${res.status}`);
    }
  });

  await new Promise((resolve) => server.close(resolve));
}

main()
  .catch((error) => {
    failures += 1;
    console.log(`FAIL 测试执行异常：${error && error.message ? error.message : error}`);
  })
  .then(() => {
    console.log(`\n${checks} checks, ${failures} failure(s)`);
    process.exit(failures ? 1 : 0);
  });
