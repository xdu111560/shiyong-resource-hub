'use strict';
/* 给所有公共页在 filter-select.js 之后插入 visitor.js（幂等）。 */
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'public');
const pages = fs
  .readdirSync(dir)
  .filter((name) => name.endsWith('.html') && name !== 'admin.html');

let changed = 0;
for (const name of pages) {
  const file = path.join(dir, name);
  let text = fs.readFileSync(file, 'utf8');
  if (text.includes('/assets/visitor.js')) continue;
  const anchor = '    <script src="/assets/filter-select.js" defer></script>\n';
  const tag = anchor + '    <script src="/assets/visitor.js" defer></script>\n';
  if (text.includes(anchor)) {
    text = text.replace(anchor, tag);
  } else {
    // 没有 filter-select 的页面（404）放在 site.js 后
    const fallback = '    <script src="/assets/site.js" defer></script>\n';
    if (!text.includes(fallback)) {
      console.log(`skip ${name}: no script anchor`);
      continue;
    }
    text = text.replace(fallback, fallback + '    <script src="/assets/visitor.js" defer></script>\n');
  }
  fs.writeFileSync(file, text, 'utf8');
  changed += 1;
  console.log(`patched ${name}`);
}
console.log(`pages changed: ${changed}`);