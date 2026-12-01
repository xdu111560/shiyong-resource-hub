#!/usr/bin/env node
'use strict';

/**
 * R1 回归：正式收录源里不再有 wymp3.com，导入脚本能从隔离数据库里精确清掉旧记录，
 * 且不会动其他网站、软件、管理员与投稿。
 *
 *   node tests/website-source-test.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const SITE = 'https://www.wymp3.com/';
let passed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}\n      ${error.message}`);
    process.exitCode = 1;
  }
}

function importEnv(dataDir) {
  return Object.assign({}, process.env, {
    DATA_DIR: dataDir,
    UPLOADS_DIR: path.join(dataDir, 'uploads'),
    WEBSITE_IMPORT_PLAN: path.join(dataDir, 'website-import-plan.json'),
    WEBSITE_IMPORT_REPORT: path.join(dataDir, 'website-import-report.json')
  });
}

function dryRun(dataDir) {
  const result = spawnSync(process.execPath, ['scripts/import-websites.js', '--dry-run'], {
    cwd: ROOT, encoding: 'utf8', env: importEnv(dataDir)
  });
  if (result.status !== 0) throw new Error(`dry-run 退出码 ${result.status}\n${result.stdout}\n${result.stderr}`);
  return result;
}

function runImport(dataDir) {
  dryRun(dataDir);
  const result = spawnSync(process.execPath, ['scripts/import-websites.js', '--apply'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: importEnv(dataDir)
  });
  if (result.status !== 0) {
    throw new Error(`导入脚本退出码 ${result.status}\n${result.stdout}\n${result.stderr}`);
  }
  return result;
}

function openDb(dataDir) {
  return new DatabaseSync(path.join(dataDir, 'shiyong.db'));
}

async function main() {
  const source = JSON.parse(fs.readFileSync(path.join(ROOT, 'content', 'websites.json'), 'utf8'));
  const expected = ['下载兔工具', 'MotionSites', 'React Bits', 'Uiverse', 'Pixabay 视频', 'SkillsMP Skill 社区', 'Excalidraw', 'diagrams.net（draw.io）'];

  await check('R1 收录源只有 8 条在册站点且不含 wymp3 域名', () => {
    assert.equal(source.sites.length, 8);
    for (const site of source.sites) assert.ok(!/wymp3/i.test(site.url), site.url);
    assert.equal(source.sites.filter((site) => site.status === 'published').length, 8);
  });

  await check('R1 Excalidraw 与 diagrams.net 均为 published 且 URL 准确', () => {
    const bySlug = new Map(source.sites.map((site) => [site.slug, site]));
    const excalidraw = bySlug.get('excalidraw');
    const diagramsnet = bySlug.get('diagramsnet');
    assert.ok(excalidraw, '缺少 excalidraw');
    assert.ok(diagramsnet, '缺少 diagramsnet');
    assert.equal(excalidraw.url, 'https://excalidraw.com/');
    assert.equal(diagramsnet.url, 'https://app.diagrams.net/');
    for (const site of [excalidraw, diagramsnet]) {
      assert.equal(site.status, 'published', site.slug);
      assert.ok(site.summary.length >= 40 && site.summary.length <= 90, `${site.slug} 简介长度 ${site.summary.length}`);
      assert.ok(site.steps.length >= 2 && site.steps.length <= 3, `${site.slug} 步骤数 ${site.steps.length}`);
      assert.ok(Array.isArray(site.tags) && site.tags.length > 0, `${site.slug} 缺少标签`);
    }
  });

  await check('R1 removed[] 精确记录已下线的 https://www.wymp3.com/', () => {
    assert.ok(Array.isArray(source.removed) && source.removed.length === 1);
    assert.equal(source.removed[0].url, SITE);
  });

  await check('R1 图标清单不含 wymp3，静态文件也已删除', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/assets/icons/manifest.json'), 'utf8'));
    assert.ok(!Object.keys(manifest.icons).some((key) => /wymp3/i.test(key)));
    assert.equal(fs.existsSync(path.join(ROOT, 'public/assets/icons/wymp3.svg')), false);
  });

  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'shiyong-site-'));
  try {
    await check('R1 空库首次导入：创建 8 条网站，退出码 0', () => {
      const result = runImport(dataDir);
      assert.match(result.stdout, /新增 8/);
      const db = openDb(dataDir);
      const rows = db.prepare("SELECT name, url FROM resources WHERE type = 'website' ORDER BY name").all();
      db.close();
      assert.equal(rows.length, 8);
      assert.deepEqual(rows.map((row) => row.name).sort(), expected.slice().sort());
      const urls = rows.map((row) => row.url).sort();
      assert.ok(urls.includes('https://excalidraw.com/'), '缺少 excalidraw');
      assert.ok(urls.includes('https://app.diagrams.net/'), '缺少 diagrams.net');
    });

    await check('R1 旧库里存在 wymp3 时：只删这一条，其余 8 条仍在', () => {
      const db = openDb(dataDir);
      db.prepare(
        "INSERT INTO resources (type, name, summary, description, url, status, created_at, updated_at) VALUES ('website', 'wymp3.com', '旧记录', '旧记录', ?, 'published', datetime('now'), datetime('now'))"
      ).run(SITE);
      const inserted = db.prepare('SELECT id FROM resources WHERE url = ?').get(SITE);
      const software = db.prepare('SELECT COUNT(*) n FROM resources WHERE type = ?').get('software').n;
      const admins = db.prepare('SELECT COUNT(*) n FROM admins').get().n;
      db.close();

      const result = runImport(dataDir);
      assert.match(result.stdout, /删除 1/);
      assert.match(result.stdout, /网站 9 → 8/);
      const after = openDb(dataDir);
      const left = after.prepare("SELECT name FROM resources WHERE type = 'website' AND deleted_at IS NULL ORDER BY name").all().map((row) => row.name);
      const trashed = after.prepare('SELECT deleted_at FROM resources WHERE id = ?').get(inserted.id);
      assert.ok(trashed && trashed.deleted_at, 'wymp3 应被软删除');
      assert.equal(after.prepare('SELECT COUNT(*) n FROM resources WHERE deleted_at IS NULL').get().n, 8 + software + admins);
      assert.deepEqual(left.sort(), expected.slice().sort());
      assert.equal(after.prepare('SELECT COUNT(*) n FROM admins').get().n, admins);
      after.close();
    });

    await check('R1 再次导入保持幂等：不再新增或删除', () => {
      const result = runImport(dataDir);
      assert.match(result.stdout, /新增 0/);
      assert.match(result.stdout, /删除 0/);
      const db = openDb(dataDir);
      assert.equal(db.prepare("SELECT COUNT(*) n FROM resources WHERE type = 'website' AND deleted_at IS NULL").get().n, 8);
      db.close();
    });
  } finally {
    await fsp.rm(dataDir, { recursive: true, force: true });
  }

  console.log(`\n== 结果：${passed} 条通过 ==`);
  if (process.exitCode) console.log('存在失败用例');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
