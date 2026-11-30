'use strict';
/**
 * 从内容资料生成资源图标映射：name → 图标文件。
 * - 19 个 Windows 软件优先使用从本地安装器静态提取的真实产品图标（public/assets/icons/real/<slug>.png）
 * - 7 个网站条目继续使用站内原创 SVG
 * - Android 条目使用各项目/商店官方图标的本地副本
 * - 两边都缺文件时才回落 fallback
 * 用法：node scripts/build-icon-manifest.js
 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const apps = JSON.parse(fs.readFileSync(path.join(root, 'content', 'windows-apps.json'), 'utf8')).apps;
const sitesJson = JSON.parse(fs.readFileSync(path.join(root, 'content', 'websites-seven.json'), 'utf8'));
const sites = sitesJson.sites || sitesJson;
const androidApps = JSON.parse(fs.readFileSync(path.join(root, 'content', 'android-apps.json'), 'utf8')).apps;

const slugByName = new Map();
for (const app of apps) slugByName.set(app.name, app.slug);
for (const site of sites) slugByName.set(site.name, site.slug);
for (const app of androidApps) slugByName.set(app.name, app.slug);

/* 站点中文名与 slug 不同名的情况：网站条目落库后的显示名 */
const aliases = {
  '下载兔工具': 'xiazaitu',
  'MotionSites': 'motionsites',
  'React Bits': 'reactbits',
  'Uiverse': 'uiverse',
  'Pixabay 视频': 'pixabay',
  'SkillsMP Skill 社区': 'skillsmp',
  'wymp3.com': 'wymp3',
};

const iconDir = path.join(root, 'public', 'assets', 'icons');
const realDir = path.join(iconDir, 'real');
const androidDir = path.join(iconDir, 'android');
const svgFiles = new Set(fs.readdirSync(iconDir).filter((name) => name.endsWith('.svg')));
const realFiles = new Set(
  fs.existsSync(realDir) ? fs.readdirSync(realDir).filter((name) => name.endsWith('.png')) : []
);
const androidFiles = new Set(
  fs.existsSync(androidDir) ? fs.readdirSync(androidDir).filter((name) => name.endsWith('.png')) : []
);
const androidIconFiles = {
  'ente-auth': 'ente-auth.png',
  flclash: 'flclash.png',
  'localsend-android': 'localsend-android.png',
  'pydroid-3': 'pydroid-3.png',
  termux: 'termux.png',
};

const softwareSlugs = new Set(apps.map((app) => app.slug));
const androidSlugs = new Set(androidApps.map((app) => app.slug));

const map = {};
let realCount = 0;
for (const [name, slug] of slugByName) {
  if (androidSlugs.has(slug) && androidFiles.has(androidIconFiles[slug])) {
    map[name] = `/assets/icons/android/${androidIconFiles[slug]}`;
  } else if (softwareSlugs.has(slug) && realFiles.has(`${slug}.png`)) {
    map[name] = `/assets/icons/real/${slug}.png`;
    realCount += 1;
  } else if (svgFiles.has(`${slug}.svg`)) {
    map[name] = `/assets/icons/${slug}.svg`;
  }
}
/* 站点中文名与 slug 不同名时以别名为准（内容里的 slug 未必和图标文件名一致） */
for (const [name, slug] of Object.entries(aliases)) {
  if (svgFiles.has(`${slug}.svg`)) map[name] = `/assets/icons/${slug}.svg`;
}
/* 兜底：两边都没有对应文件时回落 fallback，避免前端出现 404 */
let fallbackCount = 0;
for (const [name, target] of Object.entries(map)) {
  const fileName = target.split('/').pop();
  const inReal = target.startsWith('/assets/icons/real/');
  const inAndroid = target.startsWith('/assets/icons/android/');
  if (inReal ? realFiles.has(fileName) : inAndroid ? androidFiles.has(fileName) : svgFiles.has(fileName)) continue;
  map[name] = '/assets/icons/fallback.svg';
  fallbackCount += 1;
}
if (fallbackCount) console.log(`有 ${fallbackCount} 条名称回落到 fallback 图标`);

if (!fs.existsSync(path.join(iconDir, 'fallback.svg'))) {
  throw new Error('图标尚未生成，请先运行 node scripts/build-icons.js');
}

fs.writeFileSync(
  path.join(iconDir, 'manifest.json'),
  `${JSON.stringify(
    {
    generatedFrom: ['content/windows-apps.json', 'content/android-apps.json', 'content/websites-seven.json', 'public/assets/icons/real', 'public/assets/icons/android'],
      realIcons: realCount,
      icons: map,
    },
    null,
    2
  )}\n`,
  'utf8'
);
console.log(`图标映射已生成：${Object.keys(map).length} 条（其中真实产品图标 ${realCount} 条）`);
