'use strict';

/**
 * 把历史资源描述里由本站生成的“核对记录 / APK 静态核对”段落迁回维护侧数据。
 *
 * 用法：
 *   node scripts/clean-description-notes.js --dry-run
 *   node scripts/clean-description-notes.js --apply
 *
 * 只处理 resources.description，保留用户正文与使用步骤；抽取内容写入
 * content/research-notes.json（维护侧），公开 API 不再返回这些内部记录。
 */

const fs = require('node:fs');
const path = require('node:path');
const { initDb, q, closeDb } = require('../server/db');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'content', 'research-notes.json');
const MARKER = /(?:^|\n)(核对记录（已核实）：|APK 静态核对：)/;
const apply = process.argv.includes('--apply');
const dryRun = process.argv.includes('--dry-run') || !apply;

function splitDescription(text) {
  const source = String(text || '');
  const match = MARKER.exec(source);
  if (!match) return null;
  const cut = match.index + (match[0].startsWith('\n') ? 1 : 0);
  const body = source.slice(0, cut).replace(/\s+$/, '');
  const note = source.slice(cut).trim();
  return { body, note };
}

initDb();
const rows = q.all("SELECT id, name, url, official_url, description, updated_at FROM resources WHERE description LIKE '%核对记录（已核实）%' OR description LIKE '%APK 静态核对：%'");
const notes = [];
const planned = [];

for (const row of rows) {
  const split = splitDescription(row.description);
  if (!split) continue;
  notes.push({
    resourceId: row.id,
    name: row.name,
    url: row.official_url || row.url,
    note: split.note,
    migratedAt: new Date().toISOString(),
  });
  planned.push({ id: row.id, name: row.name, before: row.description.length, after: split.body.length });
}

console.log(`${dryRun ? 'dry-run' : 'apply'}：命中 ${rows.length} 条，可迁移 ${planned.length} 条`);
for (const item of planned) console.log(`  #${item.id} ${item.name}：${item.before} → ${item.after} 字`);

if (!dryRun) {
  for (const row of rows) {
    const split = splitDescription(row.description);
    if (!split) continue;
    q.run('UPDATE resources SET description = ?, updated_at = ? WHERE id = ?', split.body, new Date().toISOString(), row.id);
  }
  let existing = [];
  try {
    existing = JSON.parse(fs.readFileSync(OUT, 'utf8'));
    if (!Array.isArray(existing)) existing = [];
  } catch {
    existing = [];
  }
  const seen = new Set(existing.map((item) => `${item.resourceId}|${item.note}`));
  for (const item of notes) {
    const key = `${item.resourceId}|${item.note}`;
    if (!seen.has(key)) {
      existing.push(item);
      seen.add(key);
    }
  }
  fs.writeFileSync(OUT, JSON.stringify(existing, null, 2) + '\n');
  console.log(`已写入 ${path.relative(ROOT, OUT)}（共 ${existing.length} 条维护记录）`);
}

closeDb();
