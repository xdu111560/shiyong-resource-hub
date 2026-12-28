#!/usr/bin/env node
'use strict';

/**
 * 合并静态 CSS/JS 资源包并输出带内容哈希的不可变缓存文件名（public/assets/bundles/）。
 * 保留全部原始源文件以便维护与单文件测试，仅将公开 HTML 页切换为合并包引用。
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const ASSETS_DIR = path.join(PUBLIC_DIR, 'assets');
const BUNDLES_DIR = path.join(ASSETS_DIR, 'bundles');

function stripCssCommentsAndBlankLines(css) {
  // 去掉注释并压缩每行前后空白，不碰 calc()/var() 内部空格，零语法风险
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return noComments
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

function readAsset(relPath) {
  const full = path.join(ASSETS_DIR, relPath);
  return fs.readFileSync(full, 'utf8');
}

function hash8(content) {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 8);
}

const CSS_BUNDLES = {
  home: [
    'app.css',
    'effects/island.css',
    'sy-neon.css',
    'sy-share.css',
    'home-stars.css',
    'sy-search-input.css',
    'sy-search-submit.css',
    'sy-editorial-cards.css',
    'logo-interaction.css',
    'directory.css',
    'hero-spotlight.css',
  ],
  list: ['app.css', 'stage.css', 'home-stars.css', 'logo-interaction.css', 'directory.css'],
  resource: ['app.css', 'sy-share.css', 'home-stars.css', 'resource-experience.css', 'logo-interaction.css', 'directory.css'],
  editorial: ['app.css', 'home-stars.css', 'sy-editorial-cards.css', 'logo-interaction.css', 'directory.css'],
  friends: ['app.css', 'home-stars.css', 'friends.css', 'logo-interaction.css', 'directory.css'],
  saved: ['app.css', 'home-stars.css', 'friends.css', 'resource-experience.css', 'logo-interaction.css', 'directory.css'],
  ai: ['app.css', 'home-stars.css', 'friends.css', 'resource-experience.css', 'logo-interaction.css', 'directory.css', 'ai.css'],
  notfound: ['app.css', 'home-stars.css', 'logo-interaction.css', 'directory.css'],
};

const JS_BUNDLES = {
  core: ['traffic.js', 'home-stars.js', 'site.js', 'recovery-file.js', 'visitor.js', 'effects.js', 'logo-interaction.js'],
  'home-page': ['filter-select.js', 'resource-experience.js', 'home.js', 'neon-featured.js', 'share-ui.js', 'sy-editorial-cards.js', 'hero-spotlight.js'],
  'list-page': ['filter-select.js', 'resource-experience.js', 'stage.js', 'list.js'],
  'resource-page': ['resource-experience.js', 'detail.js', 'comments.js', 'share-ui.js'],
  'submit-page': ['filter-select.js', 'sy-editorial-cards.js', 'submit.js'],
  'about-page': ['sy-editorial-cards.js', 'about-stats.js'],
  'friends-page': ['friends.js'],
  'saved-page': ['resource-experience.js', 'saved.js'],
  'collection-page': ['resource-experience.js', 'collection.js'],
  'ai-page': ['resource-experience.js', 'ai.js', 'ai-tools.js'],
  'notfound-page': ['detail.js'],
};

const PAGE_MAP = {
  'index.html': { css: 'home', js: ['core', 'home-page'], module: '/assets/effects-loader.js' },
  'websites.html': { css: 'list', js: ['core', 'list-page'] },
  'software.html': { css: 'list', js: ['core', 'list-page'] },
  'resource.html': { css: 'resource', js: ['core', 'resource-page'] },
  'submit.html': { css: 'editorial', js: ['core', 'submit-page'] },
  'about.html': { css: 'editorial', js: ['core', 'about-page'] },
  'friends.html': { css: 'friends', js: ['core', 'friends-page'] },
  'saved.html': { css: 'saved', js: ['core', 'saved-page'] },
  'collection.html': { css: 'saved', js: ['core', 'collection-page'] },
  'ai.html': { css: 'ai', js: ['core', 'ai-page'] },
  '404.html': { css: 'notfound', js: ['core', 'notfound-page'] },
};

// Clean & rebuild bundles directory
fs.rmSync(BUNDLES_DIR, { recursive: true, force: true });
fs.mkdirSync(BUNDLES_DIR, { recursive: true });

const emitted = { css: {}, js: {} };
let rawCssTotal = 0;
let outCssTotal = 0;

for (const [name, files] of Object.entries(CSS_BUNDLES)) {
  const raw = files.map((f) => readAsset(f)).join('\n');
  rawCssTotal += Buffer.byteLength(raw, 'utf8');
  const out = files.map((f) => stripCssCommentsAndBlankLines(readAsset(f))).join('\n');
  outCssTotal += Buffer.byteLength(out, 'utf8');
  const file = `${name}.${hash8(out)}.css`;
  fs.writeFileSync(path.join(BUNDLES_DIR, file), out, 'utf8');
  emitted.css[name] = `/assets/bundles/${file}`;
}

for (const [name, files] of Object.entries(JS_BUNDLES)) {
  const out = files
    .map((f) => `/* ${f} */\n${readAsset(f).trim()}`)
    .join('\n;\n') + '\n';
  const file = `${name}.${hash8(out)}.js`;
  fs.writeFileSync(path.join(BUNDLES_DIR, file), out, 'utf8');
  emitted.js[name] = `/assets/bundles/${file}`;
}

// Rewrite head asset blocks in each public HTML file
const ASSET_LINE_RE = /^[ \t]*(?:<!--[^\n]*-->[ \t]*\r?\n)?[ \t]*(?:<link\s+rel="stylesheet"\s+href="\/assets\/[^"]+"\s*\/>|<script\b[^>]*src="\/assets\/[^"]+"[^>]*><\/script>)+[ \t]*\r?\n?/gm;
const MARKER_RE = /[ \t]*<!-- bundles:start -->[\s\S]*?<!-- bundles:end -->\r?\n?/;

for (const [htmlFile, spec] of Object.entries(PAGE_MAP)) {
  const filePath = path.join(PUBLIC_DIR, htmlFile);
  const src = fs.readFileSync(filePath, 'utf8');
  const eol = src.includes('\r\n') ? '\r\n' : '\n';

  const tags = [
    `    <!-- bundles:start -->`,
    `    <link rel="stylesheet" href="${emitted.css[spec.css]}" />`,
    ...spec.js.map((k) => `    <script src="${emitted.js[k]}" defer></script>`),
    ...(spec.module ? [`    <script type="module" src="${spec.module}"></script>`] : []),
    `    <!-- bundles:end -->`,
  ].join(eol) + eol;

  let next;
  if (MARKER_RE.test(src)) {
    next = src.replace(MARKER_RE, tags);
  } else {
    const headEnd = src.indexOf('</head>');
    if (headEnd < 0) throw new Error(`Missing </head> in ${htmlFile}`);
    const head = src.slice(0, headEnd);
    const tail = src.slice(headEnd);
    // Remove individual stylesheet & script tags under /assets/ inside <head>, preserve icon & meta & seo comments
    const cleanedHead = head
      .replace(/[ \t]*<!-- 首页 React\/Three 组件岛[\s\S]*?-->\r?\n?/g, '')
      .replace(/[ \t]*(?:<link\s+rel="stylesheet"\s+href="\/assets\/[^"]+"\s*\/>|<script\b[^>]*src="\/assets\/[^"]+"[^>]*><\/script>)+[ \t]*\r?\n?/g, '');
    next = cleanedHead + tags + tail;
  }

  fs.writeFileSync(filePath, next, 'utf8');
}

console.log(`Built ${Object.keys(emitted.css).length} CSS bundles (${(outCssTotal / 1024).toFixed(1)} KB vs ${(rawCssTotal / 1024).toFixed(1)} KB raw) and ${Object.keys(emitted.js).length} JS bundles.`);
console.log('Emitted:', JSON.stringify(emitted, null, 2));
