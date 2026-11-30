'use strict';
/**
 * 补齐 Android 条目的原创抽象图标（public/assets/icons/<slug>.svg）。
 *
 * 仓库早期曾直接使用第三方产品标志 PNG，这些图片的再分发授权不明确，
 * 因此 Android 条目改用与其它条目一致的自制几何图标：96×96、圆角渐变底、
 * 纯几何线条，不包含任何厂商商标。图形由名称哈希决定，重复运行结果稳定。
 *
 * 用法：node scripts/build-app-icons.js（已存在的同名文件会被覆盖，Windows 条目不在本脚本内）
 */
const fs = require('node:fs');
const path = require('node:path');

const OUT = path.join(__dirname, '..', 'public', 'assets', 'icons');
fs.mkdirSync(OUT, { recursive: true });

const items = [
  ['ente-auth', 'Ente Auth'],
  ['flclash', 'FlClash'],
  ['localsend-android', 'LocalSend'],
  ['pydroid-3', 'Pydroid 3'],
  ['termux', 'Termux'],
];

const palettes = [
  ['#6ea8ff', '#2f6fd0'], ['#5fd3c4', '#1f8f83'], ['#a78bfa', '#6d4bc4'],
  ['#f7a072', '#c2571f'], ['#69d18a', '#237a41'], ['#f27ba6', '#a82155'],
];

function hash(s) {
  let h = 2166136261;
  for (const ch of s) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function motif(kind) {
  switch (kind % 4) {
    case 0:
      return '<circle cx="48" cy="48" r="20" fill="none" stroke="#fff" stroke-opacity=".9" stroke-width="3.4"/>' +
        '<circle cx="48" cy="48" r="7" fill="#fff" fill-opacity=".85"/>';
    case 1:
      return '<rect x="24" y="24" width="48" height="48" rx="12" fill="none" stroke="#fff" stroke-opacity=".9" stroke-width="3.4"/>' +
        '<path d="M36 62 L48 34 L60 62 Z" fill="#fff" fill-opacity=".8"/>';
    case 2:
      return '<path d="M48 22 L72 36 V64 L48 78 L24 64 V36 Z" fill="none" stroke="#fff" stroke-opacity=".9" stroke-width="3.4"/>' +
        '<path d="M48 40 L60 47 V61 L48 68 L36 61 V47 Z" fill="#fff" fill-opacity=".75"/>';
    default:
      return '<path d="M26 48 Q48 22 70 48 Q48 74 26 48 Z" fill="none" stroke="#fff" stroke-opacity=".9" stroke-width="3.4"/>' +
        '<circle cx="48" cy="48" r="6" fill="#fff" fill-opacity=".85"/>';
  }
}

for (const [slug, label] of items) {
  const h = hash(slug);
  const [c1, c2] = palettes[h % palettes.length];
  const rot = (h >> 3) % 60;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96" role="img" aria-label="${label}">\n` +
    `  <defs>\n    <linearGradient id="bg-${slug}" x1="0" y1="0" x2="1" y2="1">\n` +
    `      <stop offset="0" stop-color="${c1}" />\n      <stop offset="1" stop-color="${c2}" />\n    </linearGradient>\n  </defs>\n` +
    `  <rect x="0" y="0" width="96" height="96" rx="26" fill="url(#bg-${slug})" />\n` +
    `  <rect x="1" y="1" width="94" height="94" rx="25.5" fill="none" stroke="#fff" stroke-opacity=".28" />\n` +
    `  <g transform="rotate(${rot} 48 48)" opacity=".18" fill="#fff">\n` +
    `    <circle cx="26" cy="26" r="18" />\n    <rect x="56" y="54" width="26" height="26" rx="6" />\n  </g>\n` +
    `  <g stroke-linecap="round" stroke-linejoin="round">${motif(h)}</g>\n` +
    `  <circle cx="78" cy="20" r="5" fill="#fff" fill-opacity=".55" />\n</svg>\n`;
  fs.writeFileSync(path.join(OUT, `${slug}.svg`), svg);
}

console.log(`已生成 ${items.length} 个原创图标 -> ${OUT}`);
