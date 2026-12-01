#!/usr/bin/env node
'use strict';

/**
 * 本地安装包导入（受控、幂等）。
 *
 *   node scripts/import-local-installers.js --dry-run
 *   node scripts/import-local-installers.js --apply
 *
 * 行为：
 *   - 只读取源目录里的安装包，复制进 uploads，登记 files 与 resources；
 *   - 每个应用单独事务，失败回滚并删除已复制的文件，不留半成品；
 *   - 按 SHA-256 幂等：同一文件重复导入不会产生第二条资源；
 *   - 导入前备份数据库与 uploads 清单到 backups/<时间戳>/；
 *   - 不执行安装器、不移动/删除源文件、不修改管理员与投稿。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const CONTENT_DIR = path.join(ROOT, 'content');
const MAPPING_FILE = path.join(CONTENT_DIR, 'windows-apps.json');
const MANIFEST_FILE = path.join(CONTENT_DIR, 'source-manifest.json');
const REPORT_FILE = path.join(CONTENT_DIR, 'import-report.json');
const BACKUP_DIR = path.join(ROOT, 'backups');

const CATEGORY_SLUGS = new Set(['productivity', 'learning', 'design', 'development', 'system', 'media']);

function parseArgs(argv) {
  const options = { apply: false, dryRun: true, sourceDir: null, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--apply') {
      options.apply = true;
      options.dryRun = false;
    } else if (arg === '--dry-run') {
      options.apply = false;
      options.dryRun = true;
    } else if (arg === '--source') {
      options.sourceDir = argv[index + 1];
      index += 1;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log('用法：node scripts/import-local-installers.js --dry-run | --apply [--source <目录>] [--json]');
      process.exit(0);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

function loadJson(file, label) {
  if (!fs.existsSync(file)) throw new Error(`${label} 不存在：${file}`);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${label} 不是合法 JSON：${error.message}`);
  }
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function copyWithHash(source, destTemp) {
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  await fsp.mkdir(path.dirname(destTemp), { recursive: true });
  await new Promise((resolve, reject) => {
    const input = fs.createReadStream(source);
    const output = fs.createWriteStream(destTemp, { flags: 'wx', mode: 0o600 });
    input.on('data', (chunk) => {
      hash.update(chunk);
      bytes += chunk.length;
      if (!output.write(chunk)) {
        input.pause();
        output.once('drain', () => input.resume());
      }
    });
    input.on('error', reject);
    output.on('error', reject);
    input.on('end', () => output.end(() => resolve()));
  });
  return { bytes, sha256: hash.digest('hex') };
}

function buildDescription(app) {
  // 简介已经在详情页单独展示，这里只放使用步骤，避免重复。
  const steps = (app.steps || []).map((step, index) => `${index + 1}. ${step}`).join('\n');
  return steps ? `基本使用步骤：\n${steps}` : '';
}

/** 一条映射希望正式库长成的样子；已导入的条目按这些字段比对后同步。 */
function desiredFields(app, categoryIds) {
  return {
    name: app.name,
    summary: app.summary,
    description: buildDescription(app),
    version: app.version || '',
    versionSource: app.versionSource || '',
    categoryId: categoryIds.get(app.categorySlug) || null,
    tags: app.tags || [],
    officialUrl: app.officialUrl || '',
    tutorialUrl: app.tutorial ? app.tutorial.url || '' : '',
    tutorialTitle: app.tutorial ? app.tutorial.title || '' : '',
    tutorialAuthor: app.tutorial ? app.tutorial.author || '' : '',
    tutorialLikes: app.tutorial ? app.tutorial.likes ?? null : null,
    tutorialCheckedAt: app.tutorial ? app.tutorial.checkedAt || '' : '',
    tutorialKind: app.tutorial ? app.tutorial.kind || 'tutorial' : '',
  };
}

function sameValue(key, current, next) {
  if (key === 'tags') return JSON.stringify(current || []) === JSON.stringify(next || []);
  if (key === 'tutorialLikes') {
    const a = current === undefined || current === null ? null : Number(current);
    const b = next === undefined || next === null ? null : Number(next);
    return a === b;
  }
  // 数据库会把换行存成 \r\n、日期可能带时间，比较前统一一下，避免每次重跑都“有差异”。
  if (key === 'description') {
    const norm = (value) => String(value === undefined || value === null ? '' : value).replace(/\r\n/g, '\n').trim();
    return norm(current) === norm(next);
  }
  if (key === 'tutorialCheckedAt') {
    const norm = (value) => String(value === undefined || value === null ? '' : value).slice(0, 10);
    return norm(current) === norm(next);
  }
  // 服务端会把 URL 规范化（例如补上结尾斜杠），比较时同样按 URL 规则归一。
  if (key === 'officialUrl' || key === 'tutorialUrl') {
    const norm = (value) => {
      const text = String(value === undefined || value === null ? '' : value).trim();
      if (!text) return '';
      try {
        return new URL(text).href;
      } catch {
        return text;
      }
    };
    return norm(current) === norm(next);
  }
  const a = current === undefined || current === null ? '' : String(current);
  const b = next === undefined || next === null ? '' : String(next);
  return a === b;
}

/** 返回「当前正式库」与「映射想要」之间的差异字段。 */
function diffFields(app, categoryIds, current) {
  const next = desiredFields(app, categoryIds);
  const changed = {};
  for (const [key, value] of Object.entries(next)) {
    if (!sameValue(key, current ? current[key] : undefined, value)) changed[key] = value;
  }
  return changed;
}

/** 复制之前先按服务端规则把每条都验一遍，避免复制到一半才失败。 */
function preflight(app) {
  const issues = [];
  const text = (value) => String(value === undefined || value === null ? '' : value).trim();
  const name = text(app.name);
  const summary = text(app.summary);
  const version = text(app.version);
  const description = buildDescription(app);

  if (!name) issues.push('缺名称');
  if (name.length > 80) issues.push(`名称超过 80 字（${name.length}）`);
  if (!summary) issues.push('缺简介');
  if (summary.length > 200) issues.push(`简介超过 200 字（${summary.length}）`);
  if (description.length > 20000) issues.push('详细介绍超过 20000 字');
  if (version.length > 40) issues.push(`版本号超过 40 字（${version.length}）`);
  if (!CATEGORY_SLUGS.has(app.categorySlug)) issues.push(`分类 ${app.categorySlug} 不在允许集合`);
  if (!Array.isArray(app.tags) || app.tags.length > 10) issues.push('标签数量不合法');
  if (app.officialUrl) {
    try {
      const parsed = new URL(app.officialUrl);
      if (!['http:', 'https:'].includes(parsed.protocol)) issues.push('官网不是 http/https');
    } catch {
      issues.push('官网地址格式无效');
    }
  }
  if (app.tutorial) {
    if (!/^https:\/\/www\.bilibili\.com\/video\/BV[0-9A-Za-z]{8,12}$/.test(app.tutorial.url || '')) {
      issues.push('教程链接不规范');
    }
    if (app.tutorial.likes !== null && app.tutorial.likes !== undefined && !(typeof app.tutorial.likes === 'number' && app.tutorial.likes >= 0)) {
      issues.push('教程点赞数不合法');
    }
  }
  return issues;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.apply) {
    console.error('REFUSED：本站已停止安装包导入，历史安装包导入脚本不再允许 --apply；仅保留只读 dry-run / 审计用途。');
    process.exitCode = 3;
    return;
  }
  const mapping = loadJson(MAPPING_FILE, '导入映射 content/windows-apps.json');
  const manifest = loadJson(MANIFEST_FILE, '源文件清单 content/source-manifest.json');
  const sourceDir = options.sourceDir || mapping.sourceDir;
  if (!sourceDir) throw new Error('映射里缺 sourceDir，且没有传 --source');
  const apps = Array.isArray(mapping.apps) ? mapping.apps : [];
  if (!apps.length) throw new Error('映射里没有 apps');

  const manifestByName = new Map(
    (Array.isArray(manifest.files) ? manifest.files : []).map((entry) => [entry.name, entry])
  );

  const config = require('../server/config');
  const { initDb, q, closeDb } = require('../server/db');
  const { createResource, getResourceRow, mapResource, updateResource } = require('../server/resources');
  const { verifyMagic } = require('../server/files');

  // 主检查先跑一遍：字段、文件是否存在、大小/哈希是否与清单一致、文件头是否匹配。
  const preflightProblems = [];
  for (const app of apps) {
    for (const issue of preflight(app)) preflightProblems.push(`${app.slug || app.fileName}：${issue}`);
  }
  if (preflightProblems.length) {
    for (const problem of preflightProblems) console.error(`前置校验未通过：${problem}`);
    throw new Error(`前置校验有 ${preflightProblems.length} 个问题，未开始复制`);
  }

  initDb();
  const counters = {
    resourcesBefore: q.get('SELECT COUNT(*) AS n FROM resources').n,
    adminsBefore: q.get('SELECT COUNT(*) AS n FROM admins').n,
    submissionsBefore: q.get('SELECT COUNT(*) AS n FROM submissions').n,
  };

  const categoryIds = new Map(q.all('SELECT id, slug FROM categories').map((row) => [row.slug, row.id]));
  const plan = [];
  const problems = [];

  for (const app of apps) {
    const fileName = app.fileName;
    const sourcePath = path.join(sourceDir, fileName);
    const sourceEntry = manifestByName.get(fileName) || null;
    const row = { slug: app.slug, fileName, status: 'pending', notes: [] };

    if (!fs.existsSync(sourcePath)) {
      row.status = 'missing';
      problems.push(`${fileName}：源文件不存在`);
      plan.push(row);
      continue;
    }
    const stat = fs.statSync(sourcePath);
    row.bytes = stat.size;
    if (sourceEntry && typeof sourceEntry.bytes === 'number' && sourceEntry.bytes !== stat.size) {
      row.status = 'size-mismatch';
      problems.push(`${fileName}：大小与清单不一致（${stat.size} vs ${sourceEntry.bytes}）`);
      plan.push(row);
      continue;
    }
    try {
      await verifyMagic(sourcePath, path.extname(fileName).toLowerCase());
    } catch (error) {
      row.status = 'bad-signature';
      problems.push(`${fileName}：文件头校验失败（${error.message}）`);
      plan.push(row);
      continue;
    }
    const sha = await sha256File(sourcePath);
    row.sha256 = sha;
    if (sourceEntry && sourceEntry.sha256 && sourceEntry.sha256 !== sha) {
      row.status = 'hash-mismatch';
      problems.push(`${fileName}：SHA-256 与清单不一致`);
      plan.push(row);
      continue;
    }

    const existingFile = q.get('SELECT id FROM files WHERE sha256 = ?', sha);
    const existingResource = existingFile
      ? q.get(
          "SELECT id, status FROM resources WHERE file_id = ? AND type = 'software' ORDER BY id ASC LIMIT 1",
          existingFile.id
        )
      : null;

    row.fileId = existingFile ? existingFile.id : null;
    if (existingResource && existingResource.status === 'published') {
      row.status = 'already-imported';
      row.resourceId = existingResource.id;
    } else if (existingFile) {
      row.status = 'needs-resource';
    } else {
      row.status = 'needs-copy';
    }
    if (!categoryIds.has(app.categorySlug)) problems.push(`${app.slug}：分类 slug 不存在（${app.categorySlug}）`);
    plan.push(row);
  }

  // 已导入的条目只比对元数据：版本、来源、简介、官网、教程等变化时更新，不重新复制安装包。
  const metadataPlan = [];
  for (const row of plan) {
    if (row.status !== 'already-imported') continue;
    const app = apps.find((item) => item.slug === row.slug);
    if (!app) continue;
    const existing = getResourceRow(row.resourceId);
    if (!existing) continue;
    const current = mapResource(existing, { admin: true, detail: true });
    const changed = diffFields(app, categoryIds, current);
    if (Object.keys(changed).length) metadataPlan.push({ row, app, changed });
  }

  const pending = plan.filter((row) => ['needs-copy', 'needs-resource'].includes(row.status));
  if (problems.length && options.apply) {
    // 有任何计划层面的问题就整体不落盘，避免留下半成品。
    await writeReport({ options, sourceDir, counters, plan, problems, imported: 0, backup: null });
    throw new Error(`计划检查发现 ${problems.length} 个问题，已中止（未复制任何文件）`);
  }

  const backup = options.apply && (pending.length || metadataPlan.length) ? await backupBeforeApply(config) : null;
  let imported = 0;
  let metadataUpdated = 0;
  const created = [];
  const updated = [];

  if (options.apply) {
    for (const item of metadataPlan) {
      try {
        q.exec('BEGIN IMMEDIATE');
        updateResource(item.row.resourceId, item.changed);
        q.exec('COMMIT');
        metadataUpdated += 1;
        const fields = Object.keys(item.changed).join(', ');
        item.row.notes.push(`元数据已同步：${fields}`);
        updated.push({ slug: item.app.slug, resourceId: item.row.resourceId, fields: Object.keys(item.changed) });
      } catch (error) {
        try {
          q.exec('ROLLBACK');
        } catch {
          /* 事务可能已结束 */
        }
        item.row.status = 'failed';
        item.row.notes.push(`元数据同步失败：${error.message}`);
        problems.push(`${item.app.slug}：元数据同步失败（${error.message}）`);
      }
    }

    for (const row of plan) {
      if (!['needs-copy', 'needs-resource'].includes(row.status)) continue;
      const app = apps.find((item) => item.slug === row.slug);
      const sourcePath = path.join(sourceDir, app.fileName);
      const ext = path.extname(app.fileName).toLowerCase();
      let copiedPath = null;
      try {
        q.exec('BEGIN IMMEDIATE');
        let fileId = row.fileId;
        if (!fileId) {
          fileId = crypto.randomBytes(16).toString('hex');
          const destName = `${fileId}${ext}`;
          const destPath = path.join(config.uploadsDir, destName);
          const tempPath = path.join(config.uploadsDir, `.import-${fileId}.part`);
          const copied = await copyWithHash(sourcePath, tempPath);
          copiedPath = tempPath;
          if (copied.sha256 !== row.sha256) throw new Error('复制后哈希与源文件不一致');
          await fsp.rename(tempPath, destPath);
          copiedPath = destPath;
          q.run(
            'INSERT INTO files (id, original_name, size, sha256, ext, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            fileId,
            app.fileName,
            copied.bytes,
            copied.sha256,
            ext,
            new Date().toISOString()
          );
          row.notes.push(`文件已入库 uploads/${destName}`);
        }
        const resource = createResource({
          type: 'software',
          name: app.name,
          summary: app.summary,
          description: buildDescription(app),
          platform: 'windows',
          version: app.version || '',
          categoryId: categoryIds.get(app.categorySlug) || null,
          tags: app.tags || [],
          featured: Boolean(app.featured),
          status: 'published',
          fileId,
          officialUrl: app.officialUrl || '',
          tutorialUrl: app.tutorial ? app.tutorial.url : '',
          tutorialTitle: app.tutorial ? app.tutorial.title : '',
          tutorialAuthor: app.tutorial ? app.tutorial.author : '',
          tutorialLikes: app.tutorial ? app.tutorial.likes : null,
          tutorialCheckedAt: app.tutorial ? app.tutorial.checkedAt : '',
          versionSource: app.versionSource || '',
          tutorialKind: app.tutorial ? app.tutorial.kind || 'tutorial' : '',
        });
        q.exec('COMMIT');
        copiedPath = null;
        row.status = 'imported';
        row.resourceId = resource.id;
        row.fileId = fileId;
        row.notes.push(`已发布资源 #${resource.id}`);
        created.push({ slug: app.slug, name: app.name, resourceId: resource.id, fileId });
        imported += 1;
      } catch (error) {
        try {
          q.exec('ROLLBACK');
        } catch {
          /* 事务可能已结束 */
        }
        if (copiedPath) await fsp.rm(copiedPath, { force: true });
        row.status = 'failed';
        row.notes.push(error.message);
        problems.push(`${app.fileName}：${error.message}`);
      }
    }
  }

  const report = await writeReport({ options, sourceDir, counters, plan, problems, imported, metadataUpdated, updated, backup });
  if (options.json) {
    console.log(JSON.stringify(report.summary));
  } else {
    const counts = (status) => plan.filter((row) => row.status === status).length;
    console.log(`模式：${report.mode}（源目录 ${sourceDir}）`);
    console.log(
      `计划 ${plan.length} 条：待复制 ${counts('needs-copy')}，待建资源 ${counts('already-imported') === 0 ? counts('needs-resource') : counts('needs-resource')}，` +
        `已导入 ${counts('already-imported')}，本次导入 ${imported}，问题 ${problems.length}`
    );
    if (options.apply) {
      console.log(`备份：${backup || '（无需备份）'}`);
      console.log(`资源总数：${report.totals.resourcesAfter}，文件总数：${report.totals.filesAfter}`);
      console.log(`元数据已同步：${metadataUpdated} 条`);
    }
    if (metadataPlan.length) {
      console.log(`元数据${options.apply ? '待' : '可'}同步 ${metadataPlan.length} 条：`);
      for (const item of metadataPlan) {
        console.log(`  ${item.app.slug}：${Object.keys(item.changed).join(', ')}`);
      }
    }
    for (const problem of problems) console.log(`  问题：${problem}`);
    console.log(`报告：${path.relative(ROOT, REPORT_FILE)}`);
  }

  async function writeReport(context) {
    const payload = {
      generatedAt: new Date().toISOString(),
      mode: context.options.apply ? 'apply' : 'dry-run',
      sourceDir: context.sourceDir,
      backup: context.backup,
      summary: {
        total: context.plan.length,
        imported: context.imported,
        alreadyImported: context.plan.filter((row) => row.status === 'already-imported').length,
    metadataUpdated: context.metadataUpdated || 0,
        failed: context.plan.filter((row) => row.status === 'failed').length,
        problems: context.problems.length,
      },
      totals: {
        resourcesBefore: context.counters.resourcesBefore,
        resourcesAfter: q.get('SELECT COUNT(*) AS n FROM resources').n,
        adminsBefore: context.counters.adminsBefore,
        adminsAfter: q.get('SELECT COUNT(*) AS n FROM admins').n,
        submissionsBefore: context.counters.submissionsBefore,
        submissionsAfter: q.get('SELECT COUNT(*) AS n FROM submissions').n,
        filesAfter: q.get('SELECT COUNT(*) AS n FROM files').n,
        bytesAfter: q.get('SELECT COALESCE(SUM(size), 0) AS n FROM files').n,
      },
      apps: context.plan,
      problems: context.problems,
      created,
    updated: context.updated || [],
    };
    await fsp.writeFile(REPORT_FILE, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    return payload;
  }

  closeDb();
  if (problems.length && options.apply) process.exitCode = 1;
}

async function backupBeforeApply(config) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(BACKUP_DIR, stamp);
  await fsp.mkdir(dir, { recursive: true });
  if (fs.existsSync(config.dbPath)) {
    await fsp.copyFile(config.dbPath, path.join(dir, 'shiyong.db'));
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(`${config.dbPath}${suffix}`)) {
        await fsp.copyFile(`${config.dbPath}${suffix}`, path.join(dir, `shiyong.db${suffix}`));
      }
    }
  }
  const entries = fs.existsSync(config.uploadsDir)
    ? await fsp.readdir(config.uploadsDir, { withFileTypes: true })
    : [];
  const listing = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const stat = await fsp.stat(path.join(config.uploadsDir, entry.name));
    listing.push({ name: entry.name, bytes: stat.size, mtime: stat.mtime.toISOString() });
  }
  await fsp.writeFile(
    path.join(dir, 'uploads-manifest.json'),
    `${JSON.stringify({ dir: config.uploadsDir, files: listing }, null, 2)}\n`
  );
  await fsp.writeFile(
    path.join(dir, 'README.txt'),
    `导入前备份\n时间：${new Date().toISOString()}\n数据库：${config.dbPath}\n上传目录：${config.uploadsDir}\n恢复：停服务后把 shiyong.db* 拷回数据目录即可；uploads 清单可用于核对文件。\n`
  );
  return path.relative(ROOT, dir);
}

main().catch((error) => {
  console.error(`导入失败：${error.message}`);
  process.exitCode = 1;
});
