'use strict';
/**
 * 从内容资料生成资源图标映射：name → 图标文件。
 * 所有条目统一使用站内原创 SVG（public/assets/icons/<slug>.svg），
 * 仓库不包含第三方产品标志图片；缺失时回落 fallback.svg。
 * 用法：node scripts/build-icons.js && node scripts/build-app-icons.js && node scripts/build-icon-manifest.js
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
const svgFiles = new Set(fs.readdirSync(iconDir).filter((name) => name.endsWith('.svg')));

const map = {};
for (const [name, slug] of slugByName) {
  if (svgFiles.has(`${slug}.svg`)) map[name] = `/assets/icons/${slug}.svg`;
}
/* 站点中文名与 slug 不同名时以别名为准（内容里的 slug 未必和图标文件名一致） */
for (const [name, slug] of Object.entries(aliases)) {
  if (svgFiles.has(`${slug}.svg`)) map[name] = `/assets/icons/${slug}.svg`;
}

/* 兜底：找不到对应文件时回落 fallback，避免前端出现 404 */
let fallbackCount = 0;
for (const [name] of Object.entries(map)) {
  if (!svgFiles.has(map[name].split('/').pop())) {
    map[name] = '/assets/icons/fallback.svg';
    fallbackCount += 1;
  }
}
if (fallbackCount) console.log(`有 ${fallbackCount} 条名称回落到 fallback 图标`);

if (!fs.existsSync(path.join(iconDir, 'fallback.svg'))) {
  throw new Error('图标尚未生成，请先运行 node scripts/build-icons.js 与 node scripts/build-app-icons.js');
}

fs.writeFileSync(
  path.join(iconDir, 'manifest.json'),
  `${JSON.stringify(
    {
      generatedFrom: ['content/windows-apps.json', 'content/android-apps.json', 'content/websites-seven.json', 'public/assets/icons'],
      note: '全部为站内自制 SVG，不含第三方产品标志；名称仅用于条目索引。',
      icons: map,
    },
    null,
    2
  )}\n`,
  'utf8'
);
console.log(`图标映射已生成：${Object.keys(map).length} 条`);
