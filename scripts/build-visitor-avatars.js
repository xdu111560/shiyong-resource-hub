'use strict';
/* 生成 8 个站内原创的稳定几何头像（SVG，无外部字体/图片，可离线）。 */
const fs = require('node:fs');
const path = require('node:path');

const outDir = path.join(__dirname, '..', 'public', 'assets', 'visitor-avatars');
fs.mkdirSync(outDir, { recursive: true });

const defs = [
  { key: 'orbit', bg: ['#e8efff', '#c9d8ff'], ink: '#2f4f9e', shape: '<circle cx="32" cy="32" r="9"/><ellipse cx="32" cy="32" rx="19" ry="7.5" fill="none" stroke="currentColor" stroke-width="3" transform="rotate(-24 32 32)"/>' },
  { key: 'grid', bg: ['#e6f6f1', '#c3e9dc'], ink: '#1f6b56', shape: '<rect x="15" y="15" width="12" height="12" rx="3"/><rect x="37" y="15" width="12" height="12" rx="3" opacity=".45"/><rect x="15" y="37" width="12" height="12" rx="3" opacity=".45"/><rect x="37" y="37" width="12" height="12" rx="3"/>' },
  { key: 'wave', bg: ['#eef0ff', '#d4d6ff'], ink: '#4548a8', shape: '<path d="M12 38c6-12 12-12 20 0s14 12 20 0" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round"/><path d="M12 26c6-12 12-12 20 0s14 12 20 0" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" opacity=".4"/>' },
  { key: 'prism', bg: ['#fff0e6', '#ffd9c2'], ink: '#a3522a', shape: '<path d="M32 13 50 45H14Z" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linejoin="round"/><path d="M32 26 41 45H23Z" opacity=".55"/>' },
  { key: 'leaf', bg: ['#eaf6e4', '#cfebc3'], ink: '#3d7a33', shape: '<path d="M18 44c0-15 11-26 28-28-2 17-13 28-28 28Z" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linejoin="round"/><path d="M22 40c6-8 12-13 20-17" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" opacity=".55"/>' },
  { key: 'spark', bg: ['#fdeaf3', '#f8cadf'], ink: '#a83369', shape: '<path d="M32 12v14M32 38v14M12 32h14M38 32h14" stroke="currentColor" stroke-width="3.6" stroke-linecap="round"/><circle cx="32" cy="32" r="5"/>' },
  { key: 'ring', bg: ['#e7f1fb', '#c6ddf5'], ink: '#1d5b96', shape: '<circle cx="32" cy="32" r="17" fill="none" stroke="currentColor" stroke-width="3.2"/><circle cx="32" cy="32" r="6.5"/>' },
  { key: 'stack', bg: ['#f2eefb', '#ddd2f6'], ink: '#5a3d9e', shape: '<rect x="14" y="18" width="36" height="9" rx="4.5"/><rect x="14" y="30" width="36" height="9" rx="4.5" opacity=".6"/><rect x="14" y="42" width="36" height="9" rx="4.5" opacity=".32"/>' },
];

for (const item of defs) {
  const id = `av-${item.key}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" role="img" aria-label="头像">
  <defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${item.bg[0]}"/><stop offset="1" stop-color="${item.bg[1]}"/></linearGradient></defs>
  <rect width="64" height="64" rx="18" fill="url(#${id})"/>
  <g fill="${item.ink}" stroke="none">${item.shape}</g>
</svg>
`;
  fs.writeFileSync(path.join(outDir, `${item.key}.svg`), svg, 'utf8');
}
console.log(`avatars: ${defs.length}`);