#!/usr/bin/env node
'use strict';

/**
 * P3 负例自检（只读/拒绝路径）：匿名管理 401、缺 CSRF 403、非法协议 400、
 * 旧下载/上传接口 410、后台 noindex、超大 JSON 413。
 * 使用隔离库；凭据从环境变量读取，不输出。
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const val = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const BASE = val('--base', 'http://127.0.0.1:4174').replace(/\/$/, '');
const USER = process.env.P2_ADMIN_USER || 'auditor';
const PASSWORD = process.env.P2_ADMIN_PASSWORD || '';
const OUT = path.resolve(val('--out', path.join(ROOT, 'evidence', 'p3-2026-11-30')));

function cookiesFrom(response) {
  const jar = {};
  for (const header of response.headers.getSetCookie ? response.headers.getSetCookie() : []) {
    const [pair] = header.split(';');
    const index = pair.indexOf('=');
    if (index > 0) jar[pair.slice(0, index).trim()] = pair.slice(index + 1).trim();
  }
  return jar;
}

function cookieHeader(jar) {
  return Object.entries(jar).map(([key, value]) => `${key}=${value}`).join('; ');
}

async function main() {
  if (!PASSWORD) throw new Error('P2_ADMIN_PASSWORD is required');
  await fs.promises.mkdir(OUT, { recursive: true });
  const checks = [];
  const check = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name} :: ${detail}`);
  };

  const session = await fetch(`${BASE}/api/admin/session`);
  let jar = cookiesFrom(session);
  const anonymous = await fetch(`${BASE}/api/admin/resources`, { headers: { Cookie: cookieHeader(jar) } });
  check('匿名管理请求 401', anonymous.status === 401, String(anonymous.status));

  const login = await fetch(`${BASE}/api/admin/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      Cookie: cookieHeader(jar),
      'x-csrf-token': jar.csrf || '',
      Origin: BASE,
    },
    body: JSON.stringify({ username: USER, password: PASSWORD }),
  });
  jar = { ...jar, ...cookiesFrom(login) };
  check('管理员登录成功', login.status === 200, String(login.status));

  const noCsrf = await fetch(`${BASE}/api/admin/resources`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Cookie: cookieHeader(jar), Origin: BASE },
    body: JSON.stringify({ type: 'website', name: 'csrf probe', summary: 'csrf probe', url: 'https://example.com/' }),
  });
  check('缺 CSRF 写请求 403', noCsrf.status === 403, String(noCsrf.status));

  const badUrl = await fetch(`${BASE}/api/admin/resources`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      Cookie: cookieHeader(jar),
      'x-csrf-token': jar.csrf || '',
      Origin: BASE,
    },
    body: JSON.stringify({ type: 'website', name: 'url probe', summary: 'url probe', url: 'javascript:alert(1)' }),
  });
  check('非法协议 URL 400', badUrl.status === 400, String(badUrl.status));

  const adminFiles = await fetch(`${BASE}/api/admin/files?name=x.exe`, {
    method: 'POST',
    headers: {
      'content-type': 'application/octet-stream',
      Cookie: cookieHeader(jar),
      'x-csrf-token': jar.csrf || '',
      Origin: BASE,
    },
    body: 'MZ',
  });
  check('旧上传端点 410', adminFiles.status === 410, String(adminFiles.status));

  const download = await fetch(`${BASE}/api/downloads/33`);
  check('旧下载端点 410', download.status === 410, String(download.status));

  const adminPage = await fetch(`${BASE}/admin`);
  check('后台 noindex', String(adminPage.headers.get('x-robots-tag') || '').includes('noindex'), String(adminPage.headers.get('x-robots-tag')));

  const submitConfig = await fetch(`${BASE}/api/submit/config`);
  const submitJar = cookiesFrom(submitConfig);
  const submitInfo = await submitConfig.json();
  const big = await fetch(`${BASE}/api/submissions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      Cookie: cookieHeader(submitJar),
      'x-submit-token': submitInfo.token || '',
      Origin: BASE,
    },
    body: JSON.stringify({
      token: submitInfo.token,
      name: 'big',
      summary: 'x'.repeat(300 * 1024),
    }),
  });
  check('超大 JSON 413', big.status === 413, String(big.status));

  await fetch(`${BASE}/api/admin/logout`, {
    method: 'POST',
    headers: { Cookie: cookieHeader(jar), 'x-csrf-token': jar.csrf || '', Origin: BASE },
  });

  const failures = checks.filter((item) => !item.ok);
  await fs.promises.writeFile(path.join(OUT, 'security-report.json'), `${JSON.stringify({ checks }, null, 2)}\n`);
  console.log(`== P3 负例：${checks.length - failures.length}/${checks.length} 通过 ==`);
  if (failures.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
