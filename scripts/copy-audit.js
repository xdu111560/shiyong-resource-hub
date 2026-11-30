'use strict';

/**
 * 公开文案与页面设置审计（无新依赖）。
 *
 * 用法：node scripts/copy-audit.js [--base http://127.0.0.1:4173]
 * 产出：evidence/copy-2026-11-29/（文案报告、设置快照、桌面/手机截图）
 * 判定：逐页断言定稿文字、旧文案清零、页脚邮箱、五档页面不横向溢出。
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'evidence', 'copy-2026-11-29');
const BROWSERS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

const args = process.argv.slice(2);
const BASE = args.includes('--base') && args[args.indexOf('--base') + 1]
  ? args[args.indexOf('--base') + 1]
  : 'http://127.0.0.1:4173';
const WIDTHS = [
  { width: 1440, height: 1000, suffix: 'desktop' },
  { width: 390, height: 844, suffix: 'mobile' },
];

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: Boolean(ok), detail: detail || '' });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      → ${detail}`}`);
}

async function text(url) {
  const response = await fetch(`${BASE}${url}`);
  return { status: response.status, body: await response.text() };
}

async function findBrowser() {
  for (const candidate of BROWSERS) {
    try {
      await fsp.access(candidate);
      return candidate;
    } catch {
      /* 继续找下一个 */
    }
  }
  return '';
}

const PAGES = [
  { name: 'home', path: '/', title: '拾用 · 好用的资源，清楚地呈现' },
  {
    name: 'websites',
    path: '/websites',
    title: '找网站 · 拾用',
    required: [
      '按用途，找到合适的网站',
      '效率、学习、设计与开发资源按用途整理｜搜索名称或选择分类，直达介绍与原站',
      '筛选网站',
      '搜索、分类与排序可组合使用，筛选条件会保留在链接中',
    ],
  },
  {
    name: 'software',
    path: '/software',
    title: '找软件 · 拾用',
    required: [
      '软件信息清晰，下载回到官方',
      '按 Android 或 Windows 查找软件｜先看用途、平台与版本，再前往官网获取',
      '筛选软件',
    ],
  },
  {
    name: 'about',
    path: '/about',
    title: '关于拾用 · 收录标准与站点说明',
    required: [
      '把好用的资源，整理得更明白',
      '拾用收录网站与软件的介绍和官方入口｜按用途、平台与来源整理，帮助你更快判断是否适用',
      '如何获取软件',
      '站内字体在本地提供，不向第三方字体服务请求资源',
      '下载前确认地址与发布者，按官方说明核对文件',
      'mailto:mse320769@gmail.com',
    ],
    forbidden: ['certutil', 'Get-FileHash', '网站不加载字体', '维护者提供的联系方式'],
  },
  {
    name: 'submit',
    path: '/submit',
    title: '推荐资源 · 拾用',
    required: [
      '把值得一用的资源，推荐给更多人',
      '推荐网站或软件的官方页面，无需注册｜提交后由维护者核对，通过后才会公开',
      '请填公开网页或官方仓库地址；软件只接收官方链接，不接收安装包',
      '昵称与邮箱仅用于审核联系，不会公开',
      '提交资源',
    ],
  },
  {
    name: '404',
    path: '/definitely-not-a-real-page-copy-audit',
    title: '页面不存在 · 拾用',
    status: 404,
    required: [
      '这里没有找到页面',
      '地址可能有误，或内容已更新｜从首页重新浏览',
      '返回首页',
      '浏览网站',
    ],
  },
  {
    name: 'resource',
    path: '/resources/33',
    title: '资源详情 · 拾用',
    dynamicAssets: ['/assets/detail.js'],
    required: [
      '安装与更新请通过软件官网或官方仓库完成｜本站只提供介绍和跳转入口',
      '即将前往第三方网站，请留意其内容与隐私说明',
    ],
  },
];

const GLOBAL_REQUIRED = [
  '找网站',
  '找软件',
  '关于拾用',
  '推荐资源',
  '好用的资源，清楚地呈现',
  '资源仅供个人学习与交流',
  '未经授权请勿用于商业用途',
  '本站提供介绍与官方链接',
  '不托管安装包',
  '后果由使用者自行承担',
  '本站不承担相关责任',
  '合作与交流',
  'mailto:mse320769@gmail.com',
  '>mse320769@gmail.com</a>',
];

const GLOBAL_FORBIDDEN = [
  '实用网站与软件，集中找到',
  '按用途寻找网站，按平台选择软件',
  '禁止未经授权商业使用',
  '不托管第三方安装包',
  '商业合作 / 学习交流',
  '网站不加载字体',
  '本站收录 APK',
  '本站收录 EXE',
  '先读介绍，再决定访问或下载',
];

(async () => {
  await fsp.mkdir(OUT, { recursive: true });

  const index = await text('/');
  check('T1 首页返回 200 且中文句号清零', index.status === 200 && !index.body.includes('。'), `status=${index.status}`);
  check(
    'T1 首页 hero/两幕/收录文案为定稿',
    [
      '网站与软件，收在一处',
      '值得用的资源',
      '一眼看清',
      '少一点寻找',
      '多一点使用',
      '网站与软件',
      '各有路径',
      '最近收录',
      '查看网站目录',
    ].every((item) => index.body.includes(item))
  );
  const homeJs = await text('/assets/home.js');
  check(
    'T1 首页空态/错误态文案为新稿',
    ['还没有公开资源', '新条目经核对后会出现在这里', '资源暂时未能载入', '稍后再试'].every((item) => homeJs.body.includes(item))
  );

  let allPagesOk = true;
  const seoIssues = [];
  const titles = new Set();
  const pageDescriptions = {};
  for (const page of PAGES) {
    const response = await text(page.path);
    const title = (response.body.match(/<title[^>]*>([\s\S]*?)<\/title>/) || [])[1]?.trim() || '';
    const description = (response.body.match(/<meta\s+name="description"\s+content="([^"]*)"/) || [])[1]?.trim() || '';
    pageDescriptions[page.name] = description;
    if (title !== page.title) seoIssues.push(`${page.name} title=${title || '(空)'}`);
    if (!description) seoIssues.push(`${page.name} description 为空`);
    if (titles.has(title)) seoIssues.push(`${page.name} title 重复`);
    titles.add(title);
    if (page.name === 'home' && description !== '按用途找网站，按平台找软件｜先了解，再前往官方页面') {
      seoIssues.push(`home description=${description}`);
    }
    const dynamic = page.dynamicAssets
      ? (await Promise.all(page.dynamicAssets.map((asset) => text(asset)))).map((item) => item.body).join('\n')
      : '';
    const searchable = (response.body + '\n' + dynamic).replace(/<br class="br-mobile"\s*\/?>/g, '');
    const expectedStatus = page.status || 200;
    if (response.status !== expectedStatus) allPagesOk = false;
    const required = [...GLOBAL_REQUIRED, ...(page.required || [])];
    const missing = required.filter((item) => !searchable.includes(item));
    const forbidden = [...GLOBAL_FORBIDDEN, ...(page.forbidden || [])].filter((item) => searchable.includes(item));
    const ok = response.status === expectedStatus && !missing.length && !forbidden.length;
    if (!ok) allPagesOk = false;
    check(
      `T2/T3 ${page.name} 状态、定稿文案、页脚与旧文案清零`,
      ok,
      JSON.stringify({ status: response.status, missing, forbidden })
    );
  }
  check('T2 七类公开页整体文案审计', allPagesOk);
  check('T3 七页 SEO 标题与 description 均为定稿且不重复', !seoIssues.length, JSON.stringify(seoIssues));

  const mobileMenu = (index.body.match(/<div class="mobile-menu"[^>]*>([\s\S]*?)<\/div>/) || [])[1] || '';
  check(
    'T3 移动菜单与桌面导航使用同一组称呼',
    ['首页', '找网站', '找软件', '关于拾用', '推荐资源'].every((item) => mobileMenu.includes(`>${item}</a>`)) &&
      (mobileMenu.match(/<a\b/g) || []).length === 5,
    mobileMenu.replace(/\s+/g, ' ').trim()
  );

  const settings = await (await fetch(`${BASE}/api/settings`)).json();
  check(
    'T3 正式库站点设置与定稿一致',
    settings.settings && settings.settings.siteName === '拾用' &&
      settings.settings.tagline === '好用的资源，清楚地呈现' &&
      settings.settings.description === '按用途找网站，按平台找软件｜先了解，再前往官方页面',
    JSON.stringify(settings.settings)
  );

  const resources = await (await fetch(`${BASE}/api/resources?pageSize=1`)).json();
  check('T4 资源总数保持 31 且公开接口无本机文件字段', resources.total === 31 && !JSON.stringify(resources.items).includes('filePath'), `total=${resources.total}`);

  const submit = await text('/submit');
  const formFields = ['name="type"', 'name="name"', 'name="summary"', 'name="description"', 'name="url"', 'name="platform"', 'name="version"', 'name="categorySlug"', 'name="tags"', 'name="contactName"', 'name="contactEmail"', 'name="consent"'];
  check('T4 投稿表单字段未改动', formFields.every((field) => submit.body.includes(field)));

  const browser = await findBrowser();
  const browserLabel = browser ? path.basename(browser) : '未找到 Chrome/Edge';
  const shots = [];
  let shotsOk = false;
  if (browser) {
    const capture = spawnSync(process.execPath, [path.join(__dirname, 'copy-shots.js'), '--base', BASE], {
      encoding: 'utf8',
      timeout: 180000,
    });
    shotsOk = capture.status === 0;
    const renderedMeta = {};
    for (const line of capture.stdout.split('\n')) {
      const match = line.match(/^PAGE_META (\S+) (.+)$/);
      if (!match) continue;
      try {
        renderedMeta[match[1]] = JSON.parse(match[2]);
      } catch {
        /* 忽略无法解析的记录 */
      }
    }
    const metaIssues = PAGES.filter((page) => page.name !== 'resource').filter((page) => {
      const got = renderedMeta[page.name];
      return !got || got.title !== page.title || got.meta !== pageDescriptions[page.name];
    }).map((page) => ({
      page: page.name,
      expectedTitle: page.title,
      actualTitle: renderedMeta[page.name]?.title,
      expectedMeta: pageDescriptions[page.name],
      actualMeta: renderedMeta[page.name]?.meta,
    }));
    check('T3 运行时各页 SEO 标题/描述未被站点设置覆盖', shotsOk && !metaIssues.length, JSON.stringify(metaIssues));
    const detailLine = (capture.stdout.match(/^DETAIL_STATE (.+)$/m) || [])[1] || '';
    let detailState = null;
    try {
      detailState = detailLine ? JSON.parse(detailLine) : null;
    } catch {
      detailState = null;
    }
    check(
      'T2 软件详情只有一个“访问官网”CTA，并显示外站提醒',
      Boolean(detailState) &&
        detailState.cta.length === 1 &&
        detailState.cta[0] === '访问官网' &&
        detailState.notice === true,
      JSON.stringify(detailState)
    );
    const renderedLine = (capture.stdout.match(/^HOME_RENDERED (.+)$/m) || [])[1] || '';
    let homeRendered = null;
    try {
      homeRendered = renderedLine ? JSON.parse(renderedLine) : null;
    } catch {
      homeRendered = null;
    }
    check(
      'T1 首页实际渲染的站点设置与定稿一致（未被旧 DB 覆盖）',
      Boolean(homeRendered) &&
        homeRendered.title === '拾用 · 好用的资源，清楚地呈现' &&
        homeRendered.tagline === '好用的资源，清楚地呈现' &&
        homeRendered.description === '按用途找网站，按平台找软件｜先了解，再前往官方页面' &&
        homeRendered.h1 === '值得用的资源\n一眼看清' &&
        ['找网站', '找软件', '关于拾用', '推荐资源'].every((item) => homeRendered.nav.includes(item)),
      JSON.stringify(homeRendered)
    );
    for (const viewport of WIDTHS) {
      for (const page of PAGES) {
        const file = path.join(OUT, `${page.name}-${viewport.suffix}.png`);
        try {
          const stat = await fsp.stat(file);
          shots.push({ page: page.name, viewport: viewport.suffix, file: path.relative(ROOT, file), bytes: stat.size });
        } catch (error) {
          shots.push({ page: page.name, viewport: viewport.suffix, error: error.message });
        }
      }
    }
  }
  check(
    'T5 桌面/手机截图全部生成',
    shotsOk && shots.length === PAGES.length * WIDTHS.length && shots.every((shot) => shot.bytes > 1000),
    JSON.stringify({ captureFailed: !shotsOk, bad: shots.filter((shot) => !shot.bytes || shot.bytes <= 1000) })
  );

  const failed = results.filter((item) => !item.ok);
  const report = {
    base: BASE,
    browser: browserLabel,
    generatedAt: new Date().toISOString(),
    passed: results.length - failed.length,
    failed: failed.length,
    checks: results,
    screenshots: shots,
  };
  await fsp.writeFile(path.join(OUT, 'audit-report.json'), `${JSON.stringify(report, null, 2)}\n`);
  await fsp.writeFile(path.join(OUT, 'audit-output.txt'), `${results.map((item) => `${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.detail ? `\n      → ${item.detail}` : ''}`).join('\n')}\n\n== 结果：${report.passed}/${results.length} 通过，${report.failed} 失败 ==\n`);
  console.log(`\n== 结果：${report.passed}/${results.length} 通过，${report.failed} 失败 ==`);
  console.log(`截图：${shots.filter((shot) => shot.bytes).length}/${PAGES.length * WIDTHS.length}，浏览器：${browserLabel}`);
  process.exitCode = failed.length ? 1 : 0;
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
