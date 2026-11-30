'use strict';
/**
 * 生成 26 个本地资源图标（7 网站 + 19 软件）。
 * 每个图标 = 品牌色渐变底舱 + 语义化几何字形 + 顶部微高光 + 底部反光，
 * 不使用任何官方商标；全部为本项目原创几何图形。
 * 用法：node scripts/build-icons.js  → public/assets/icons/<slug>.svg
 */
const fs = require('node:fs');
const path = require('node:path');

const outDir = path.join(__dirname, '..', 'public', 'assets', 'icons');
fs.mkdirSync(outDir, { recursive: true });

/* 字形统一画在 0..64 坐标系里，线条宽 3.4，圆头圆角。 */
const glyphs = {
  music: `
    <path d="M24 40V20l18-4v18" />
    <circle cx="20" cy="42" r="5.2" />
    <circle cx="38" cy="38" r="5.2" />
    <path d="M24 26l14-3" opacity=".55" />`,
  shield: `
    <path d="M32 14l14 5v12c0 9-6 14.5-14 18-8-3.5-14-9-14-18V19z" />
    <path d="M25 31l5 5 10-10" />`,
  chat: `
    <path d="M16 22h26a6 6 0 016 6v10a6 6 0 01-6 6H30l-9 7v-7h-5a6 6 0 01-6-6V28a6 6 0 016-6z" />
    <path d="M25 33h12M25 39h8" opacity=".6" />`,
  orbit: `
    <circle cx="32" cy="32" r="8" />
    <path d="M14 32a18 7 0 0136 0" opacity=".8" />
    <path d="M50 32a18 7 0 01-36 0" opacity=".45" />
    <circle cx="48" cy="28" r="3" fill="currentColor" stroke="none" />`,
  terminal: `
    <rect x="14" y="16" width="36" height="32" rx="7" />
    <path d="M22 27l6 5-6 5M33 37h9" />`,
  cloud: `
    <path d="M22 40h20a9 9 0 000-18 13 13 0 00-24 4 8 8 0 004 14z" />
    <path d="M32 32v12M26.5 39l5.5 5.5L37.5 39" />`,
  toggle: `
    <rect x="12" y="23" width="40" height="18" rx="9" />
    <circle cx="41" cy="32" r="6.4" fill="currentColor" stroke="none" />`,
  brackets: `
    <path d="M24 18l-9 14 9 14M40 18l9 14-9 14" />
    <path d="M35 24l-6 16" />`,
  window: `
    <rect x="14" y="16" width="36" height="32" rx="6" />
    <path d="M14 26h36" />
    <path d="M23 34l4 4-4 4M31 42h8" />`,
  robot: `
    <rect x="17" y="22" width="30" height="24" rx="8" />
    <circle cx="26" cy="33" r="3" fill="currentColor" stroke="none" />
    <circle cx="38" cy="33" r="3" fill="currentColor" stroke="none" />
    <path d="M32 14v8M26 42h12" />`,
  toolbox: `
    <rect x="14" y="26" width="36" height="22" rx="5" />
    <path d="M26 26v-5a4 4 0 014-4h4a4 4 0 014 4v5" />
    <path d="M14 36h36" opacity=".45" />`,
  chip: `
    <rect x="22" y="22" width="20" height="20" rx="5" />
    <path d="M28 14v8M36 14v8M28 42v8M36 42v8M14 28h8M14 36h8M42 28h8M42 36h8" />`,
  trash: `
    <path d="M20 24h24l-2.5 24a5 5 0 01-5 4.6H27.5a5 5 0 01-5-4.6z" />
    <path d="M17 24h30M27 18h10" />
    <path d="M42 16l3 3M45 19l-3 3" opacity=".7" />`,
  bolt: `
    <path d="M35 12L20 36h11l-3 16 16-25H33z" />`,
  camera: `
    <rect x="14" y="22" width="36" height="24" rx="7" />
    <circle cx="32" cy="34" r="7" />
    <path d="M24 22l3-5h10l3 5" />`,
  cube: `
    <path d="M32 14l16 9v18l-16 9-16-9V23z" />
    <path d="M16 23l16 9 16-9M32 32v18" opacity=".55" />`,
  book: `
    <path d="M17 20a4 4 0 014-4h13a4 4 0 014 4v29H21a4 4 0 01-4-4z" />
    <path d="M38 16h7a2 2 0 012 2v29l-4.5-4-4.5 4V16z" opacity=".55" />
    <path d="M23 26h9M23 33h7" opacity=".6" />`,
  screens: `
    <rect x="12" y="18" width="24" height="17" rx="4" />
    <rect x="30" y="30" width="22" height="16" rx="4" />
    <path d="M20 44h8M43 24h4" opacity=".55" />`,
  dock: `
    <rect x="12" y="30" width="40" height="14" rx="7" />
    <circle cx="21" cy="37" r="3.4" fill="currentColor" stroke="none" />
    <circle cx="32" cy="37" r="3.4" fill="currentColor" stroke="none" />
    <circle cx="43" cy="37" r="3.4" fill="currentColor" stroke="none" />
    <path d="M22 24h20" opacity=".5" />`,
  globe: `
    <circle cx="32" cy="32" r="16" stroke-dasharray="3.5 4.5" />
    <path d="M32 45v-9" opacity=".7" />
    <circle cx="32" cy="33" r="3.4" fill="currentColor" stroke="none" />`,
  download: `
    <path d="M32 14v22M23 29l9 9 9-9" />
    <path d="M17 44h30" />
    <rect x="15" y="42" width="34" height="8" rx="4" opacity=".35" />`,
  prompt: `
    <rect x="13" y="19" width="38" height="22" rx="6" />
    <path d="M22 46l6-5" />
    <path d="M33 12l2.4 5.6L41 20l-5.6 2.4L33 28l-2.4-5.6L25 20l5.6-2.4z" opacity=".85" />`,
  blocks: `
    <rect x="14" y="15" width="16" height="16" rx="4" />
    <rect x="35" y="15" width="15" height="15" rx="7.5" opacity=".7" />
    <rect x="14" y="36" width="15" height="15" rx="4" opacity=".55" />
    <rect x="34" y="35" width="16" height="16" rx="5" opacity=".85" />`,
  swatch: `
    <circle cx="27" cy="30" r="11" />
    <rect x="38" y="30" width="13" height="13" rx="4" opacity=".75" />
    <path d="M17 46h30" opacity=".4" />
    <path d="M42 15l7 7-7 3z" fill="currentColor" stroke="none" opacity=".85" />`,
  film: `
    <rect x="13" y="19" width="38" height="26" rx="5" />
    <path d="M29 27l9 5-9 5z" />
    <path d="M13 25h38M13 39h38" opacity=".3" />`,
  share: `
    <circle cx="20" cy="38" r="6.5" />
    <circle cx="44" cy="20" r="6.5" opacity=".8" />
    <circle cx="44" cy="44" r="6.5" opacity=".6" />
    <path d="M26 35l12-11M26 41l12 3" opacity=".7" />`,
};

/* 每个资源一套配色（同色系内区分，避免 26 个都一样）。 */
const items = [
  ['folia', 'music', '#6d5bd0', '#9d8cff'],
  ['clash-verge', 'shield', '#2f8fd0', '#7fd3ff'],
  ['chatgpt', 'chat', '#12897f', '#5fe0cd'],
  ['claude', 'orbit', '#b3683f', '#ffb98a'],
  ['deepseek-harness', 'terminal', '#3b5bdb', '#8fa8ff'],
  ['yunx', 'cloud', '#2f7fd0', '#8fd5f1'],
  ['cc-switch', 'toggle', '#5c6f8c', '#a9bad6'],
  ['pycharm', 'brackets', '#3f8f5f', '#8fe0a8'],
  ['vscode', 'window', '#2f6fb8', '#7fb8ff'],
  ['workbuddy', 'robot', '#1f7fb8', '#6fd0ff'],
  ['tbtool', 'toolbox', '#c07828', '#ffc87a'],
  ['drivergenius', 'chip', '#2f8f7f', '#84e6cf'],
  ['hibit-uninstaller', 'trash', '#9b4d6e', '#ffa8c6'],
  ['watt-toolkit', 'bolt', '#8a5bd0', '#c9a8ff'],
  ['obs-studio', 'camera', '#2b3446', '#9fb4d6'],
  ['blender', 'cube', '#c9702e', '#ffb277'],
  ['zotero', 'book', '#a03c3c', '#ff9c9c'],
  ['crossdesk', 'screens', '#2f7f8f', '#84d8e6'],
  ['winstep-nexus', 'dock', '#2f4f8f', '#8fb0ff'],
  ['wymp3', 'globe', '#6b7280', '#a9b4c6'],
  ['xiazaitu', 'download', '#1f7fb8', '#6fd0ff'],
  ['motionsites', 'prompt', '#c0567f', '#ffb0c8'],
  ['reactbits', 'blocks', '#2f7fd0', '#8fd5f1'],
  ['uiverse', 'swatch', '#5b7cf0', '#a8b8ff'],
  ['pixabay', 'film', '#12897f', '#5fe0cd'],
  ['skillsmp', 'share', '#3b5bdb', '#8fa8ff'],
];

function svg(slug, glyph, from, to) {
  const id = slug.replace(/[^a-z0-9]/g, '');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96" role="img" aria-label="${slug}">
  <defs>
    <linearGradient id="bg-${id}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${to}" />
      <stop offset="1" stop-color="${from}" />
    </linearGradient>
    <linearGradient id="gl-${id}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity=".92" />
      <stop offset="1" stop-color="#fff" stop-opacity=".62" />
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="96" height="96" rx="26" fill="url(#bg-${id})" />
  <rect x="1" y="1" width="94" height="94" rx="25.5" fill="none" stroke="#fff" stroke-opacity=".28" />
  <path d="M0 26c14 10 30 15 48 15s34-5 48-15V26a26 26 0 00-26-26H26A26 26 0 000 26z" fill="#fff" fill-opacity=".16" />
  <g transform="translate(16 18) scale(1)" stroke="url(#gl-${id})" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" fill="none" color="#fff">
    ${glyph.trim()}
  </g>
  <rect x="14" y="80" width="68" height="1.6" rx=".8" fill="#fff" fill-opacity=".18" />
</svg>
`;
}

let written = 0;
for (const [slug, glyphKey, from, to] of items) {
  const glyph = glyphs[glyphKey];
  if (!glyph) throw new Error(`缺少字形：${glyphKey}`);
  fs.writeFileSync(path.join(outDir, `${slug}.svg`), svg(slug, glyph, from, to));
  written += 1;
}

/* 分类兜底图标：前端按关键词命中时使用，颜色统一走品牌青蓝系。 */
const CATEGORY_ICONS = [
  ['globe', 'globe', '#3f7fb8', '#9fd6f5'],
  ['film', 'film', '#2f6f8f', '#8fd5f1'],
  ['music', 'music', '#4f5bd0', '#9d9cff'],
  ['download', 'download', '#1f7fb8', '#6fd0ff'],
  ['terminal', 'terminal', '#3b5bdb', '#8fa8ff'],
  ['brackets', 'brackets', '#2f8f7f', '#84e6cf'],
  ['trash', 'trash', '#9b4d6e', '#ffa8c6'],
  ['chip', 'chip', '#2f8f7f', '#84e6cf'],
  ['cube', 'cube', '#c9702e', '#ffb277'],
  ['book', 'book', '#a03c3c', '#ff9c9c'],
  ['screens', 'screens', '#2f7f8f', '#84d8e6'],
  ['swatch', 'swatch', '#5b7cf0', '#a8b8ff'],
  ['share', 'share', '#3b5bdb', '#8fa8ff'],
];
for (const [slug, glyphKey, from, to] of CATEGORY_ICONS) {
  fs.writeFileSync(
    path.join(outDir, `cat-${slug}.svg`),
    svg(`cat-${slug}`, glyphs[glyphKey], from, to)
  );
}

/* 兜底图标：未登记的资源用它，避免出现坏图。 */
fs.writeFileSync(
  path.join(outDir, 'fallback.svg'),
  svg('fallback', glyphs.blocks, '#5c6f8c', '#b7c4d8')
);

const total = fs
  .readdirSync(outDir)
  .filter((name) => name.endsWith('.svg'))
  .reduce((sum, name) => sum + fs.statSync(path.join(outDir, name)).size, 0);
console.log(`已生成 ${written} 个资源图标 + fallback，共 ${(total / 1024).toFixed(1)} KB`);

