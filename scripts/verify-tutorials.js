#!/usr/bin/env node
'use strict';

/**
 * 复核映射里的 B 站教程是否仍然真实存在，并把点赞数与官方接口对齐。
 *
 *   node scripts/verify-tutorials.js            # 只核对，打印差异
 *   node scripts/verify-tutorials.js --apply    # 用接口返回值更新映射与数据库
 *
 * 点赞数会随时间变化，这里记录的是「核查时刻的快照」，差异超过 1 视为需要对齐。
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const MAPPING_FILE = path.join(ROOT, 'content', 'windows-apps.json');

const argv = process.argv.slice(2);
const APPLY = argv.includes('--apply');

function bvidOf(url) {
  const match = String(url || '').match(/BV[0-9A-Za-z]{8,12}/);
  return match ? match[0] : null;
}

async function fetchVideo(bvid) {
  const response = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`, {
    headers: {
      'user-agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      referer: 'https://www.bilibili.com/',
      accept: 'application/json, text/plain, */*',
    },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = await response.json();
  if (body.code !== 0) throw new Error(`code ${body.code} ${body.message || ''}`);
  const data = body.data || {};
  return {
    bvid,
    title: data.title || '',
    author: (data.owner && data.owner.name) || '',
    likes: data.stat ? data.stat.like : null,
    pubdate: data.pubdate || null,
  };
}

async function main() {
  const mapping = JSON.parse(fs.readFileSync(MAPPING_FILE, 'utf8'));
  const apps = mapping.apps || [];
  const rows = [];
  let differences = 0;

  for (const app of apps) {
    if (!app.tutorial) {
      rows.push({ slug: app.slug, status: 'no-tutorial' });
      continue;
    }
    const bvid = bvidOf(app.tutorial.url);
    try {
      const video = await fetchVideo(bvid);
      const sameTitle = video.title === app.tutorial.title;
      const sameAuthor = video.author === app.tutorial.author;
      // 点赞是核查时刻的快照：热门视频几分钟就会变动，容差取 1% 且不少于 20。
      const likeDrift = Math.abs(Number(video.likes) - Number(app.tutorial.likes));
      const likeTolerance = Math.max(20, Math.round(Number(app.tutorial.likes) * 0.01));
      const sameLikes = likeDrift <= likeTolerance;
      const ok = sameTitle && sameAuthor && sameLikes;
      if (!ok) differences += 1;
      rows.push({
        slug: app.slug,
        status: ok ? (likeDrift > 0 ? 'drift' : 'match') : 'diff',
        bvid,
        apiLikes: video.likes,
        mappingLikes: app.tutorial.likes,
        likeDrift,
        titleChanged: !sameTitle,
        authorChanged: !sameAuthor,
        apiTitle: video.title,
        apiAuthor: video.author,
      });
      if (APPLY && !ok) {
        app.tutorial.title = video.title;
        app.tutorial.author = video.author;
        app.tutorial.likes = video.likes;
        app.tutorial.checkedAt = new Date().toISOString().slice(0, 10);
      }
    } catch (error) {
      differences += 1;
      rows.push({ slug: app.slug, status: 'error', bvid, error: error.message });
    }
  }

  for (const row of rows) {
    if (row.status === 'match') console.log(`OK   ${row.slug.padEnd(20)} ${row.bvid} 赞 ${row.mappingLikes}`);
    else if (row.status === 'drift') {
      console.log(`OK   ${row.slug.padEnd(20)} ${row.bvid} 赞 ${row.mappingLikes}（实时 ${row.apiLikes}，差额 ${row.likeDrift} 属正常波动）`);
    } else if (row.status === 'no-tutorial') console.log(`--   ${row.slug.padEnd(20)} 无教程（缺项）`);
    else if (row.status === 'diff') {
      console.log(
        `DIFF ${row.slug.padEnd(20)} ${row.bvid} 映射 ${row.mappingLikes} → 接口 ${row.apiLikes}` +
          `${row.titleChanged ? '；标题已变' : ''}${row.authorChanged ? '；UP 已变' : ''}`
      );
    } else {
      console.log(`ERR  ${row.slug.padEnd(20)} ${row.bvid} ${row.error}`);
    }
  }

  if (APPLY && differences) {
    fs.writeFileSync(MAPPING_FILE, `${JSON.stringify(mapping, null, 2)}\n`, 'utf8');
    // 同时写回研究分片：否则下次 build-app-mapping 会拿旧点赞数覆盖回来。
    let touchedParts = 0;
    for (const partName of ['part-A.json', 'part-B.json', 'part-C.json']) {
      const partFile = path.join(ROOT, 'content', 'research', partName);
      if (!fs.existsSync(partFile)) continue;
      const part = JSON.parse(fs.readFileSync(partFile, 'utf8'));
      let touched = false;
      for (const app of part.apps || []) {
        const latest = apps.find((item) => item.slug === app.slug);
        if (!latest || !latest.tutorial || !app.tutorial) continue;
        for (const key of ['title', 'author', 'likes', 'checkedAt']) {
          if (latest.tutorial[key] !== app.tutorial[key]) {
            app.tutorial[key] = latest.tutorial[key];
            touched = true;
          }
        }
      }
      if (touched) {
        fs.writeFileSync(partFile, `${JSON.stringify(part, null, 2)}\n`, 'utf8');
        touchedParts += 1;
      }
    }
    if (touchedParts) console.log(`已同步 ${touchedParts} 份研究分片的教程数据`);
    const { initDb, handle, q, closeDb } = require('../server/db');
    initDb();
    handle().exec('BEGIN IMMEDIATE');
    let updated = 0;
    for (const app of apps) {
      if (!app.tutorial) continue;
      const changed = q.run(
        `UPDATE resources
            SET tutorial_title = ?, tutorial_author = ?, tutorial_likes = ?, tutorial_checked_at = ?, updated_at = ?
          WHERE type = 'software'
            AND tutorial_url = ?
            AND (tutorial_likes IS NOT ? OR tutorial_title IS NOT ? OR tutorial_author IS NOT ?)`,
        app.tutorial.title,
        app.tutorial.author,
        app.tutorial.likes,
        app.tutorial.checkedAt,
        new Date().toISOString(),
        app.tutorial.url,
        app.tutorial.likes,
        app.tutorial.title,
        app.tutorial.author
      );
      updated += changed.changes || 0;
    }
    handle().exec('COMMIT');
    closeDb();
    console.log(`已按接口结果更新映射与数据库（更新 ${updated} 行）`);
  }

  console.log(`== 共 ${apps.length} 条，差异 ${differences} 条 ==`);
  if (differences && !APPLY) process.exitCode = 2;
}

main().catch((error) => {
  console.error(`复核失败：${error.message}`);
  process.exitCode = 1;
});
