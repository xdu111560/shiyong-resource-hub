'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shiyong-stage2a-'));
process.env.DATA_DIR = path.join(tmpDir, 'data');
process.env.UPLOADS_DIR = path.join(tmpDir, 'uploads');
process.env.HOST = '127.0.0.1';
process.env.PORT = '0';

const { initDb, closeDb, q } = require('../server/db');
const { createResource, getPublicResource } = require('../server/resources');
const discovery = require('../server/discovery');
const app = require('../server/app');

function seedVisitor(name, status = 'active') {
  const now = new Date().toISOString();
  const key = name.toLowerCase();
  const info = q.run(
    `INSERT INTO visitors (public_id, nickname, nickname_key, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    `pub-${key}-${Math.random().toString(16).slice(2, 8)}`,
    name,
    key,
    status,
    now,
    now
  );
  return Number(info.lastInsertRowid);
}

function addFavorite(visitorId, resourceId, savedName, createdAtIso) {
  q.run(
    `INSERT OR IGNORE INTO visitor_favorites (visitor_id, resource_id, saved_name, created_at)
     VALUES (?, ?, ?, ?)`,
    visitorId,
    resourceId,
    savedName,
    createdAtIso
  );
}

async function main() {
  initDb();
  const cats = q.all('SELECT id, slug FROM categories ORDER BY id');
  assert.ok(cats.length >= 6, 'default categories should exist');

  // Seed 24 published resources across 6 categories (4 per category)
  const created = [];
  for (let i = 0; i < 24; i += 1) {
    const cat = cats[i % cats.length];
    const isWeb = i % 2 === 0;
    const payload = {
      type: isWeb ? 'website' : 'software',
      name: `Tool-${String(i + 1).padStart(2, '0')}`,
      summary: `用于完成第 ${i + 1} 项效率任务的实用工具。附带更多细节说明。`,
      description: `第 ${i + 1} 项测试工具的详细介绍。`,
      url: isWeb ? `https://tool-${i + 1}.example.com/` : '',
      officialUrl: `https://tool-${i + 1}.example.com/`,
      categoryId: cat.id,
      tags: ['测试工具', cat.slug],
      pricingType: 'free',
      pricingNote: '完全免费',
      verifiedAt: '2026-12-27',
      verificationState: 'verified',
      sources: [{ url: `https://tool-${i + 1}.example.com/`, label: '官网' }],
      status: 'published',
      featured: i < 4,
    };
    if (!isWeb) {
      payload.platform = 'windows';
      payload.platformLinks = [{ platform: 'windows', url: `https://tool-${i + 1}.example.com/win` }];
    }
    const item = createResource(payload);
    created.push(item);
  }

  // ---------- R2.1 Tests: Daily Discovery ----------
  // 1. Beijing timezone boundary & same-day stability
  assert.equal(discovery.beijingDateStr(Date.parse('2026-12-28T15:59:59Z')), '2026-12-28');
  assert.equal(discovery.beijingDateStr(Date.parse('2026-12-28T16:00:00Z')), '2026-12-29');

  const morning = discovery.getDailyDiscovery(q, getPublicResource, { nowMs: Date.parse('2026-12-28T01:10:00Z') }); // 09:10 +08
  const night = discovery.getDailyDiscovery(q, getPublicResource, { nowMs: Date.parse('2026-12-28T15:50:00Z') });   // 23:50 +08
  assert.equal(morning.date, '2026-12-28');
  assert.equal(morning.items.length, 3);
  assert.deepEqual(
    morning.items.map((x) => x.id),
    night.items.map((x) => x.id),
    'same Beijing date must return identical ordered 3 items'
  );
  // Cross-category diversity: all 3 picks from 3 distinct categories
  const morningCats = new Set(morning.items.map((x) => x.category.id));
  assert.equal(morningCats.size, 3, 'daily picks must span 3 distinct categories when available');
  assert.ok(morning.items.every((x) => x.blurb && !x.blurb.includes('附带更多细节')), 'blurb should be a crisp 1-sentence purpose');

  // 2. Cross-day rotation & avoiding recent repeats across 4 consecutive days
  const seenKeys = new Set(morning.items.map((x) => x.stableKey));
  for (let d = 1; d <= 3; d += 1) {
    const nextDay = discovery.getDailyDiscovery(q, getPublicResource, {
      nowMs: Date.parse('2026-12-28T04:00:00Z') + d * 86400 * 1000,
    });
    assert.equal(nextDay.items.length, 3);
    for (const item of nextDay.items) {
      assert.ok(!seenKeys.has(item.stableKey), `day +${d} should avoid repeating recent picks`);
      seenKeys.add(item.stableKey);
    }
  }

  // 3. Unpublish immediately removes from daily picks
  const firstPickId = morning.items[0].id;
  q.run("UPDATE resources SET status = 'draft' WHERE id = ?", firstPickId);
  const afterDraft = discovery.getDailyDiscovery(q, getPublicResource, { nowMs: Date.parse('2026-12-28T01:10:00Z') });
  assert.ok(!afterDraft.items.some((x) => x.id === firstPickId), 'unpublished resource must disappear immediately');
  q.run("UPDATE resources SET status = 'published' WHERE id = ?", firstPickId);

  // 4. Fewer than 3 candidates degrades gracefully without error or duplicates
  const small2 = discovery.selectDailyPicks(
    [
      { id: 1, type: 'website', name: 'A', summary: '用途 A', url: 'https://a.test', category_id: 1 },
      { id: 2, type: 'website', name: 'B', summary: '用途 B', url: 'https://b.test', category_id: 1 },
    ],
    { date: '2026-12-28' }
  );
  assert.equal(small2.items.length, 2);
  const small0 = discovery.selectDailyPicks([], { date: '2026-12-28' });
  assert.equal(small0.items.length, 0);

  // ---------- R2.2 Tests: 7d / 30d / All-Time Rankings ----------
  const nowMs = Date.parse('2026-12-28T06:00:00Z');
  const isoDaysAgo = (days, extraSec = 0) => new Date(nowMs - days * 86400 * 1000 + extraSec * 1000).toISOString();

  // Empty state first: no favorites yet -> empty organic lists, real editorPicks separate
  const emptyRank = discovery.getFavoriteRankings(q, getPublicResource, { nowMs });
  assert.equal(emptyRank.windows.week.items.length, 0);
  assert.equal(emptyRank.windows.month.items.length, 0);
  assert.equal(emptyRank.windows.all.items.length, 0);
  assert.equal(emptyRank.editorPicks.length, 4, 'editorPicks should reflect real featured items');

  // Create 5 active visitors + 1 banned visitor
  const v1 = seedVisitor('Alice');
  const v2 = seedVisitor('Bob');
  const v3 = seedVisitor('Carol');
  const v4 = seedVisitor('Dave');
  const v5 = seedVisitor('Eve');
  const vBanned = seedVisitor('BannedUser', 'banned');

  const rWeekTop = created[0];   // 4 active favorites in last 2 days
  const rTieNew = created[1];    // 3 active favorites in last 2 days (newer latest_favorited_at)
  const rTieOld = created[2];    // 3 active favorites in last 4 days (older latest_favorited_at)
  const rMonthOnly = created[3]; // 3 active favorites 15 days ago
  const rAllOnly = created[4];   // 3 active favorites 45 days ago
  const rBannedDrop = created[5];// 2 active + 1 banned -> must NOT qualify!

  // Duplicate favorite by v1 on rWeekTop must not inflate count
  addFavorite(v1, rWeekTop.id, rWeekTop.name, isoDaysAgo(2));
  addFavorite(v1, rWeekTop.id, rWeekTop.name, isoDaysAgo(1));
  addFavorite(v2, rWeekTop.id, rWeekTop.name, isoDaysAgo(2));
  addFavorite(v3, rWeekTop.id, rWeekTop.name, isoDaysAgo(1));
  addFavorite(v4, rWeekTop.id, rWeekTop.name, isoDaysAgo(1, 60));

  // Tie-break pair: both have 3 active favorites in week; rTieNew has later latest_favorited_at
  for (const vid of [v1, v2, v3]) addFavorite(vid, rTieOld.id, rTieOld.name, isoDaysAgo(4));
  for (const vid of [v1, v2, v3]) addFavorite(vid, rTieNew.id, rTieNew.name, isoDaysAgo(2));

  // Month-only (15 days ago)
  for (const vid of [v1, v2, v3]) addFavorite(vid, rMonthOnly.id, rMonthOnly.name, isoDaysAgo(15));

  // All-time-only (45 days ago)
  for (const vid of [v1, v2, v3]) addFavorite(vid, rAllOnly.id, rAllOnly.name, isoDaysAgo(45));

  // 2 active + 1 banned = only 2 active -> below threshold 3
  addFavorite(v1, rBannedDrop.id, rBannedDrop.name, isoDaysAgo(1));
  addFavorite(v2, rBannedDrop.id, rBannedDrop.name, isoDaysAgo(1));
  addFavorite(vBanned, rBannedDrop.id, rBannedDrop.name, isoDaysAgo(1));

  const rank1 = discovery.getFavoriteRankings(q, getPublicResource, { nowMs });
  assert.deepEqual(
    rank1.windows.week.items.map((x) => [x.id, x.favoriteCount]),
    [
      [rWeekTop.id, 4],
      [rTieNew.id, 3],
      [rTieOld.id, 3],
    ],
    'week ranking must sort by count DESC then latest_favorited_at DESC and exclude banned/old'
  );
  assert.deepEqual(
    rank1.windows.month.items.map((x) => x.id),
    [rWeekTop.id, rTieNew.id, rTieOld.id, rMonthOnly.id],
    'month ranking includes 15d items and excludes 45d items'
  );
  assert.deepEqual(
    rank1.windows.all.items.map((x) => x.id),
    [rWeekTop.id, rTieNew.id, rTieOld.id, rMonthOnly.id, rAllOnly.id],
    'all ranking includes 45d items and excludes banned-below-threshold item'
  );

  // Unfavorite drops rTieOld from 3 -> 2 => immediately exits rankings
  q.run('DELETE FROM visitor_favorites WHERE visitor_id = ? AND resource_id = ?', v3, rTieOld.id);
  const rankAfterUnfav = discovery.getFavoriteRankings(q, getPublicResource, { nowMs });
  assert.ok(!rankAfterUnfav.windows.week.items.some((x) => x.id === rTieOld.id), 'unfavorite below threshold removes item');

  // Banning v2 drops rTieNew from 3 active -> 2 active => immediately exits rankings
  q.run("UPDATE visitors SET status = 'banned' WHERE id = ?", v2);
  const rankAfterBan = discovery.getFavoriteRankings(q, getPublicResource, { nowMs });
  assert.ok(!rankAfterBan.windows.week.items.some((x) => x.id === rTieNew.id), 'banning visitor drops count below threshold');
  q.run("UPDATE visitors SET status = 'active' WHERE id = ?", v2);

  // Unpublishing rWeekTop removes it from all windows immediately
  q.run("UPDATE resources SET status = 'draft' WHERE id = ?", rWeekTop.id);
  const rankAfterDraft = discovery.getFavoriteRankings(q, getPublicResource, { nowMs });
  assert.ok(!rankAfterDraft.windows.week.items.some((x) => x.id === rWeekTop.id));
  assert.ok(!rankAfterDraft.windows.all.items.some((x) => x.id === rWeekTop.id));
  q.run("UPDATE resources SET status = 'published' WHERE id = ?", rWeekTop.id);

  // HTTP /api/discovery integration check (backward compatible + new daily & rankings fields + no-store)
  // Re-add v5 favorite so current wall-clock also sees rWeekTop if needed
  addFavorite(v5, rWeekTop.id, rWeekTop.name, new Date().toISOString());
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(`${base}/api/discovery`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') || '', /no-store/i);
    const body = await res.json();
    assert.ok(Array.isArray(body.topics), 'legacy topics field preserved');
    assert.ok(Array.isArray(body.popular), 'legacy popular field preserved');
    assert.equal(body.daily.timezone, 'Asia/Shanghai');
    assert.equal(body.daily.items.length, 3);
    assert.equal(body.rankings.minUsers, 3);
    assert.ok(body.rankings.windows.week && body.rankings.windows.month && body.rankings.windows.all);
    assert.ok(body.popular.some((p) => p.id === rWeekTop.id), 'popular preserves >=3 active favorites');
  } finally {
    server.close();
  }

  console.log('PASS discovery-stage2a: R2.1 daily discovery (Beijing clock/cross-category/no-repeat/unpublish/<3) & R2.2 7d/30d/all rankings (dedup/unfav/ban/tie-break/empty/compat) verified!');
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
