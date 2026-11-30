#!/usr/bin/env node
'use strict';

/**
 * 把三份研究结果（content/research/part-A|B|C.json）与源清单
 * （content/source-manifest.json）合成导入映射 content/windows-apps.json。
 *
 * 版本与来源说明在这里统一收敛：
 * - content/version-info.json 是源安装包的只读 VersionInfo 扫描结果；
 * - content/metadata-fixes.json 是人工审查后的修正（版本、来源、补充说明、教程性质）；
 * 两者都会在每次构建时重新应用，所以重跑不会退回错误版本。
 *
 *   node scripts/build-app-mapping.js            # 只校验并写文件
 *   node scripts/build-app-mapping.js --check     # 只校验，不写文件
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CONTENT = path.join(ROOT, 'content');
const MANIFEST = path.join(CONTENT, 'source-manifest.json');
const VERSION_INFO = path.join(CONTENT, 'version-info.json');
const FIXES = path.join(CONTENT, 'metadata-fixes.json');
const PARTS = ['part-A.json', 'part-B.json', 'part-C.json'].map((name) => path.join(CONTENT, 'research', name));
const OUTPUT = path.join(CONTENT, 'windows-apps.json');

const CATEGORY_SLUGS = new Set(['productivity', 'learning', 'design', 'development', 'system', 'media']);
const TUTORIAL_KINDS = new Set(['tutorial', 'demo']);

/** 版本号只保留纯数字段，括号里的解释并回 notes，避免超过 40 字上限。 */
function cleanVersion(raw) {
  const text = String(raw || '').trim();
  const cut = text.search(/[（(]/);
  if (cut < 0) return text.slice(0, 40);
  return text.slice(0, cut).trim();
}

function versionNote(raw) {
  const text = String(raw || '').trim();
  const cut = text.search(/[（(]/);
  if (cut < 0) return '';
  return text.slice(cut).trim();
}

function readJson(file) {
  if (!fs.existsSync(file)) throw new Error(`缺少文件：${path.relative(ROOT, file)}`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const manifest = readJson(MANIFEST);
  const files = Array.isArray(manifest.files) ? manifest.files : [];
  if (!files.length) throw new Error('source-manifest.json 里没有 files');

  if (!fs.existsSync(VERSION_INFO)) {
    throw new Error('缺少 content/version-info.json，先运行 node scripts/scan-versioninfo.js');
  }
  const versionInfo = new Map(
    (readJson(VERSION_INFO).files || []).map((entry) => [entry.name, entry])
  );
  const fixes = fs.existsSync(FIXES) ? readJson(FIXES).apps || {} : {};

  const research = new Map();
  const problems = [];
  for (const part of PARTS) {
    if (!fs.existsSync(part)) {
      problems.push(`研究结果缺失：${path.relative(ROOT, part)}`);
      continue;
    }
    const payload = readJson(part);
    const apps = Array.isArray(payload.apps) ? payload.apps : [];
    for (const app of apps) {
      if (!app.fileName) {
        problems.push(`${path.basename(part)}：${app.slug || '?'} 缺 fileName`);
        continue;
      }
      if (research.has(app.fileName)) problems.push(`研究结果重复：${app.fileName}`);
      research.set(app.fileName, app);
    }
  }

  const apps = [];
  for (const entry of files) {
    const app = research.get(entry.name);
    if (!app) {
      problems.push(`源文件没有研究结果：${entry.name}`);
      continue;
    }
    if (!app.summary || app.summary.length < 40 || app.summary.length > 260) {
      problems.push(`${app.slug}：简介长度 ${String(app.summary || '').length}（期望 80–150 字附近）`);
    }
    if (!Array.isArray(app.steps) || app.steps.length < 3) {
      problems.push(`${app.slug}：使用步骤不足 3 条`);
    }
    if (!CATEGORY_SLUGS.has(app.categorySlug)) problems.push(`${app.slug}：分类 ${app.categorySlug} 不在允许集合`);
    if (!app.officialUrl) problems.push(`${app.slug}：缺官网地址`);
    if (app.tutorial) {
      if (!/^https:\/\/www\.bilibili\.com\/video\/BV[0-9A-Za-z]{8,12}$/.test(app.tutorial.url || '')) {
        problems.push(`${app.slug}：教程链接不是规范 B 站视频地址（${app.tutorial.url}）`);
      }
      if (typeof app.tutorial.likes !== 'number') problems.push(`${app.slug}：教程点赞数不是数字`);
    }

    const fix = fixes[app.slug] || {};
    const info = versionInfo.get(entry.name) || {};
    const staticVersion = info.productVersion || info.fileVersion || '';

    // 版本以研究结果 + 人工修正为准；静态 VersionInfo 只用来写「版本来源」，
    // 避免把构建号（如 v1.7.7-20261124）当成用户看到的版本号。
    let version = fix.version || cleanVersion(app.version);
    // 静态版本里带逗号（如 "2, 0, 0, 1141"）时改成点号，便于显示与比较。
    version = String(version).replace(/,\s*/g, '.').trim();
    if (!version) version = cleanVersion(staticVersion) || '未标注';

    let versionSource = fix.versionSource || '';
    if (!versionSource) {
      if (staticVersion) {
        versionSource = `源安装包 VersionInfo（${staticVersion}）`;
      } else if (String(entry.ext || '').toLowerCase() === '.msi') {
        versionSource = '文件名（MSI 无 VersionInfo）';
      } else {
        versionSource = '文件名';
      }
    }

    const tutorialKind = app.tutorial
      ? fix.tutorialKind || app.tutorialKind || 'tutorial'
      : null;
    if (app.tutorial && !TUTORIAL_KINDS.has(tutorialKind)) problems.push(`${app.slug}：教程性质 ${tutorialKind} 不合法`);

    const notes = [app.notes || '', versionNote(app.version), fix.notesAppend || '']
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (version.length > 40) problems.push(`${app.slug}：版本 ${version} 超过 40 字`);
    if (versionSource.length > 120) problems.push(`${app.slug}：版本来源超过 120 字`);

    apps.push({
      slug: app.slug,
      fileName: entry.name,
      name: app.name,
      identity: app.identity,
      officialUrl: app.officialUrl,
      officialSources: app.officialSources || [],
      summary: app.summary,
      steps: app.steps,
      version,
      versionSource,
      staticVersionInfo: {
        fileVersion: info.fileVersion || '',
        productVersion: info.productVersion || '',
      },
      categorySlug: app.categorySlug,
      tags: app.tags,
      featured: Boolean(app.featured),
      tutorial: app.tutorial ? { ...app.tutorial, kind: tutorialKind } : null,
      candidates: app.candidates || [],
      notes,
    });
  }

  const extra = [...research.keys()].filter((name) => !files.some((entry) => entry.name === name));
  for (const name of extra) problems.push(`研究结果里的文件名在源目录不存在：${name}`);

  const output = {
    generatedAt: new Date().toISOString(),
    sourceDir: manifest.sourceDir,
    totalBytes: manifest.totalBytes,
    count: apps.length,
    apps,
  };

  console.log(`源安装包 ${files.length} 个，研究条目 ${research.size} 个，映射 ${apps.length} 条`);
  for (const app of apps) {
    const tutorial = app.tutorial ? `${app.tutorial.bvid}（${app.tutorial.kind === 'demo' ? '演示/介绍' : '教程'}）` : '缺';
    console.log(`  ${app.slug.padEnd(20)} ${app.version.padEnd(16)} ${app.fileName.padEnd(42)} 教程：${tutorial}`);
  }
  if (problems.length) {
    console.log(`\n发现 ${problems.length} 个问题：`);
    for (const problem of problems) console.log(`  - ${problem}`);
  } else {
    console.log('\n校验通过：清单、研究、映射一一对应。');
  }

  if (!checkOnly) {
    fs.writeFileSync(OUTPUT, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
    console.log(`已写入 ${path.relative(ROOT, OUTPUT)}`);
  }
  if (problems.length) process.exitCode = 1;
}

main();
