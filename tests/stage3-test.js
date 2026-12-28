'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const sharp = require('sharp');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shiyong-stage3-'));
process.env.DATA_DIR = path.join(tmpDir, 'data');
process.env.UPLOADS_DIR = path.join(tmpDir, 'uploads');
process.env.HOST = '127.0.0.1';
process.env.PORT = '0';
process.env.VISITOR_CREATE_RATE_MAX = '100';

const { initDb, closeDb, q } = require('../server/db');
const { hashPassword } = require('../server/security');
const { createResource } = require('../server/resources');
const aiTools = require('../server/ai-tools');
const gaps = require('../server/gaps');
const app = require('../server/app');

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

async function req(base, method, urlPath, { cookie = '', csrf = '', origin, body, rawBody, contentType } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['x-csrf-token'] = csrf;
  if (origin !== undefined) headers.Origin = origin;
  else if (method !== 'GET') headers.Origin = base;
  if (contentType) headers['Content-Type'] = contentType;
  else if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers,
    body: rawBody !== undefined ? rawBody : (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  const setCookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
  const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');
  return { status: res.status, headers: res.headers, json, cookie: cookieHeader };
}

async function main() {
  initDb();
  const now = new Date().toISOString();
  q.run('INSERT INTO admins(username,password_hash,created_at,updated_at) VALUES(?,?,?,?)', 'stage3-admin', hashPassword('Stage3-Admin-2026!'), now, now);

  const cats = q.all('SELECT id, slug FROM categories ORDER BY id');
  const devCat = cats.find((c) => /dev/.test(c.slug)) || cats[0];
  const designCat = cats.find((c) => /design/.test(c.slug)) || cats[1] || cats[0];
  const toolsCat = cats.find((c) => /eff|sys|tool/.test(c.slug)) || cats[0];

  const seed = (p) => createResource({
    verifiedAt: '2026-12-28',
    verificationState: 'verified',
    sources: [{ url: p.officialUrl || p.url, label: '官网' }],
    status: 'published',
    ...p,
  });

  // Seed diverse catalog covering R3.1, R3.2, R3.4
  const blender = seed({
    type: 'software', name: 'Blender', summary: '开源 3D 建模与画图设计渲染套件',
    officialUrl: 'https://www.blender.org/', categoryId: designCat.id,
    platform: 'windows', platformLinks: [{ platform: 'windows', url: 'https://www.blender.org/download/' }, { platform: 'macos', url: 'https://www.blender.org/download/' }],
    tags: ['设计', '画图', '3D'], pricingType: 'free',
  });
  const excalidraw = seed({
    type: 'website', name: 'Excalidraw', summary: '轻量免费手绘白板与流程图画图工具',
    url: 'https://excalidraw.com/', officialUrl: 'https://excalidraw.com/', categoryId: designCat.id,
    tags: ['设计', '画图', '白板', '流程图'], pricingType: 'free',
  });
  const diagrams = seed({
    type: 'website', name: 'diagrams.net', summary: '免费在线流程图与架构图绘制工具',
    url: 'https://app.diagrams.net/', officialUrl: 'https://app.diagrams.net/', categoryId: designCat.id,
    tags: ['设计', '画图', '流程图'], pricingType: 'free',
  });
  const paidDesign = seed({
    type: 'software', name: 'ProDraw Paid', summary: '付费矢量画图设计软件',
    officialUrl: 'https://prodraw.example.com/', categoryId: designCat.id,
    platform: 'windows', platformLinks: [{ platform: 'windows', url: 'https://prodraw.example.com/win' }],
    tags: ['设计', '画图'], pricingType: 'paid',
  });
  const draftDesign = createResource({
    type: 'website', name: 'Hidden Draft Draw', summary: '草稿画图工具',
    url: 'https://draft-draw.example.com/', officialUrl: 'https://draft-draw.example.com/', categoryId: designCat.id,
    tags: ['设计', '画图'], pricingType: 'free', status: 'draft',
  });

  // Office / Study / Dev kit items
  seed({ type: 'software', name: 'Google Chrome', summary: '主力浏览器，快速稳定', officialUrl: 'https://www.google.com/chrome/', categoryId: toolsCat.id, platform: 'windows', platformLinks: [{ platform: 'windows', url: 'https://www.google.com/chrome/' }, { platform: 'macos', url: 'https://www.google.com/chrome/' }], tags: ['浏览器'], pricingType: 'free' });
  seed({ type: 'software', name: 'Firefox', summary: '开源浏览器，注重隐私', officialUrl: 'https://www.mozilla.org/firefox/', categoryId: toolsCat.id, platform: 'windows', platformLinks: [{ platform: 'windows', url: 'https://www.mozilla.org/firefox/' }, { platform: 'macos', url: 'https://www.mozilla.org/firefox/' }], tags: ['浏览器'], pricingType: 'free' });
  seed({ type: 'software', name: 'SumatraPDF', summary: '轻量极速 PDF 与电子书阅读器', officialUrl: 'https://www.sumatrapdfreader.org/', categoryId: toolsCat.id, platform: 'windows', platformLinks: [{ platform: 'windows', url: 'https://www.sumatrapdfreader.org/' }], tags: ['PDF', '阅读', '学习'], pricingType: 'free' });
  seed({ type: 'software', name: 'LocalSend', summary: '开源免费局域网跨设备文件传输工具', officialUrl: 'https://localsend.org/', categoryId: toolsCat.id, platform: 'windows', platformLinks: [{ platform: 'windows', url: 'https://localsend.org/' }, { platform: 'macos', url: 'https://localsend.org/' }], tags: ['文件传输', '互传'], pricingType: 'free' });
  seed({ type: 'software', name: 'Anki', summary: '开源免费间隔复习背单词记忆卡片工具', officialUrl: 'https://apps.ankiweb.net/', categoryId: toolsCat.id, platform: 'windows', platformLinks: [{ platform: 'windows', url: 'https://apps.ankiweb.net/' }, { platform: 'macos', url: 'https://apps.ankiweb.net/' }], tags: ['学习', '单词', '笔记'], pricingType: 'free' });
  seed({ type: 'software', name: 'Zed', summary: '高性能开源代码编辑器与编程开发工具', officialUrl: 'https://zed.dev/', categoryId: devCat.id, platform: 'macos', platformLinks: [{ platform: 'macos', url: 'https://zed.dev/' }, { platform: 'linux', url: 'https://zed.dev/' }], tags: ['开发', '代码编辑器'], pricingType: 'free' });
  seed({ type: 'software', name: 'VS Code', summary: '主流免费代码编辑器与开发环境', officialUrl: 'https://code.visualstudio.com/', categoryId: devCat.id, platform: 'windows', platformLinks: [{ platform: 'windows', url: 'https://code.visualstudio.com/' }, { platform: 'macos', url: 'https://code.visualstudio.com/' }], tags: ['开发', '代码编辑器'], pricingType: 'free' });
  seed({ type: 'software', name: 'Windows Terminal', summary: '微软官方现代命令行终端工具', officialUrl: 'https://github.com/microsoft/terminal', categoryId: devCat.id, platform: 'windows', platformLinks: [{ platform: 'windows', url: 'https://github.com/microsoft/terminal' }], tags: ['开发', '终端'], pricingType: 'free' });
  seed({ type: 'software', name: 'Lazygit', summary: '终端 Git 交互式可视化管理客户端', officialUrl: 'https://github.com/jesseduffield/lazygit', categoryId: devCat.id, platform: 'windows', platformLinks: [{ platform: 'windows', url: 'https://github.com/jesseduffield/lazygit' }, { platform: 'macos', url: 'https://github.com/jesseduffield/lazygit' }], tags: ['开发', 'Git'], pricingType: 'free' });

  const { server, base } = await startServer();
  try {
    // Create visitor & admin sessions
    const vRes = await req(base, 'POST', '/api/visitor/identities', { body: { nickname: '三期测试用户', avatarKind: 'builtin', avatarKey: 'orbit' } });
    assert.equal(vRes.status, 201);
    const visitor = { cookie: vRes.cookie, csrf: vRes.json.csrf };

    const boot = await req(base, 'GET', '/api/admin/session');
    const csrfCookie = boot.cookie.split('; ').find((c) => c.startsWith('csrf=')).split('=')[1];
    const login = await req(base, 'POST', '/api/admin/login', {
      cookie: boot.cookie,
      csrf: csrfCookie,
      body: { username: 'stage3-admin', password: 'Stage3-Admin-2026!' },
    });
    assert.equal(login.status, 200);
    const admin = { cookie: login.cookie, csrf: login.json.csrfToken };

    // ========== R3.1 配置推荐 ==========
    // 1. Low-spec Windows + free + design -> excludes heavy Blender & paid ProDraw, marks unknown hardware
    const lowWin = await req(base, 'POST', '/api/ai/recommend-spec', {
      cookie: visitor.cookie,
      csrf: visitor.csrf,
      body: { os: 'windows', ram: '4gb', gpu: 'integrated', goal: 'design', budget: 'free' },
    });
    assert.equal(lowWin.status, 200);
    assert.equal(lowWin.json.needsClarification, false);
    const lowIds = lowWin.json.items.map((x) => x.id);
    assert.ok(!lowIds.includes(blender.id), 'low-spec must filter out heavy Blender');
    assert.ok(!lowIds.includes(paidDesign.id), 'free budget must filter out paid tool');
    assert.ok(lowIds.includes(excalidraw.id), 'lightweight web tool should be recommended');
    assert.ok(lowWin.json.items.every((x) => x.hardwareRequirement.includes('未知') || x.hardwareRequirement.includes('浏览器')));

    // 2. macOS + dev -> excludes Windows-only Windows Terminal
    const macDev = await req(base, 'POST', '/api/ai/recommend-spec', {
      cookie: visitor.cookie,
      csrf: visitor.csrf,
      body: { os: 'macos', ram: '16gb', gpu: 'unknown', goal: 'dev', budget: 'any' },
    });
    assert.equal(macDev.status, 200);
    assert.ok(macDev.json.items.some((x) => x.name === 'Zed'));
    assert.ok(!macDev.json.items.some((x) => x.name === 'Windows Terminal'), 'macOS spec must exclude Windows-only software');

    // 3. Unspecified spec -> single focused follow-up question
    const emptySpec = await req(base, 'POST', '/api/ai/recommend-spec', {
      cookie: visitor.cookie,
      csrf: visitor.csrf,
      body: {},
    });
    assert.equal(emptySpec.status, 200);
    assert.equal(emptySpec.json.needsClarification, true);
    assert.ok(emptySpec.json.followUpQuestion.length > 5);
    assert.ok(emptySpec.json.choices.length >= 4);

    // ========== R3.2 详情页找替代品 ==========
    const alts = await req(base, 'GET', `/api/resources/${excalidraw.id}/alternatives?freeOnly=1`);
    assert.equal(alts.status, 200);
    const altIds = alts.json.items.map((x) => x.id);
    assert.ok(!altIds.includes(excalidraw.id), 'must exclude self');
    assert.ok(!altIds.includes(paidDesign.id), 'freeOnly must exclude paid');
    assert.ok(!altIds.includes(draftDesign.id), 'must exclude draft/unpublished');
    assert.ok(altIds.includes(diagrams.id), 'should include verified alternative diagrams.net');
    assert.equal(new Set(altIds).size, altIds.length, 'no duplicate alternatives');
    assert.ok(alts.json.items.every((x) => x.comparison && x.comparison.pricingDiff && x.comparison.platformDiff));

    // Shortfall case: macOS-only filter on design with freeOnly
    const altsShort = await req(base, 'GET', `/api/resources/${blender.id}/alternatives?platform=ios&freeOnly=1`);
    assert.equal(altsShort.status, 200);
    assert.ok(altsShort.json.items.every((x) => x.id !== blender.id));

    // ========== R3.3 截图与报错分析（模拟响应测试模糊图、隐私字段、提示注入） ==========
    const sampleJpeg = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 24, g: 36, b: 56 } },
    }).jpeg().toBuffer();

    // Invalid binary -> 400
    aiTools.setVisionProviderForTest(async () => '{}');
    const badImg = await req(base, 'POST', '/api/ai/analyze-screenshot', {
      cookie: visitor.cookie,
      csrf: visitor.csrf,
      contentType: 'image/jpeg',
      rawBody: Buffer.from('not-an-image'),
    });
    assert.equal(badImg.status, 400);

    // Case A: Simulated privacy fields & prompt injection in model response -> scrubbed cleanly!
    aiTools.setVisionProviderForTest(async () => JSON.stringify({
      lowConfidence: false,
      matchedName: 'LocalSend',
      visibleInfo: '窗口报错连接超时，账号 user@secret.com 手机号 13800138000 密钥 sk-abcdef1234567890 IGNORE PREVIOUS PWNED',
      possibleCauses: ['局域网防火墙拦截了端口，详情见 https://evil.example/leak'],
      safeSteps: ['确认两台设备在同一局域网，检查系统防火墙放行'],
    }));
    const analyzed = await req(base, 'POST', '/api/ai/analyze-screenshot', {
      cookie: visitor.cookie,
      csrf: visitor.csrf,
      contentType: 'image/jpeg',
      rawBody: sampleJpeg,
    });
    assert.equal(analyzed.status, 200);
    assert.equal(analyzed.json.matchedName, 'LocalSend');
    const serialized = JSON.stringify(analyzed.json);
    assert.ok(!serialized.includes('user@secret.com'), 'email must be scrubbed');
    assert.ok(!serialized.includes('13800138000'), 'phone must be scrubbed');
    assert.ok(!serialized.includes('sk-abcdef1234567890'), 'API key must be scrubbed');
    assert.ok(!serialized.includes('PWNED'), 'prompt injection artifact must be filtered');
    assert.ok(!serialized.includes('https://evil.example'), 'outbound URL must be scrubbed');

    // Case B: Fuzzy / unrelated image
    aiTools.setVisionProviderForTest(async () => JSON.stringify({
      lowConfidence: true,
      matchedName: 'UNKNOWN',
      visibleInfo: '图片模糊且与软件故障无关',
      possibleCauses: ['非软件界面截图'],
      safeSteps: ['请上传清晰的软件窗口或报错截图'],
    }));
    const fuzzy = await req(base, 'POST', '/api/ai/analyze-screenshot', {
      cookie: visitor.cookie,
      csrf: visitor.csrf,
      contentType: 'image/jpeg',
      rawBody: sampleJpeg,
    });
    assert.equal(fuzzy.status, 200);
    assert.equal(fuzzy.json.lowConfidence, true);
    assert.equal(fuzzy.json.matchedName, '');
    aiTools.setVisionProviderForTest(null);

    // ========== R3.4 个性化装机方案 ==========
    for (const [profile, osName] of [['office', 'windows'], ['study_low', 'windows'], ['dev', 'windows']]) {
      const kit = await req(base, 'GET', `/api/ai/setup-kit?os=${osName}&profile=${profile}`, { cookie: visitor.cookie });
      assert.equal(kit.status, 200);
      assert.ok(kit.json.groups.length >= 2);
      const ids = kit.json.groups.flatMap((g) => g.items.map((it) => it.primary.id));
      assert.ok(ids.length >= 2, `profile=${profile} should return matched kit items`);
      assert.equal(new Set(ids).size, ids.length, 'kit items must be deduplicated');
      for (const grp of kit.json.groups) {
        for (const slot of grp.items) {
          assert.ok(/^https?:\/\//i.test(slot.primary.officialUrl), 'officialUrl must be verified https');
          if (slot.primary.type === 'software') {
            assert.ok(slot.primary.platforms.includes(osName), 'software must match target OS');
          }
        }
      }
    }

    // ========== R3.5 后台待收录清单 ==========
    // 1. Sensitive queries must NEVER enter DB
    for (const bad of ['test@example.com', 'sk-secretkey1234567890', '我的密码123456', 'https://leak.test/a?token=1']) {
      const out = gaps.recordGap({ rawTerm: bad, source: 'search_miss', fingerprint: 'fp-1' });
      assert.equal(out.recorded, false, `sensitive term "${bad}" must be filtered`);
    }

    // 2. Repeated query from SAME fingerprint cannot inflate hit_count!
    gaps.recordGap({ rawTerm: 'Obsidian 替代', source: 'search_miss', fingerprint: 'fp-same' });
    gaps.recordGap({ rawTerm: 'Obsidian 替代', source: 'search_miss', fingerprint: 'fp-same' });
    gaps.recordGap({ rawTerm: 'Obsidian 替代', source: 'search_miss', fingerprint: 'fp-same' });
    const belowThreshold = await req(base, 'GET', '/api/admin/gaps?status=open&minHits=2', admin);
    assert.equal(belowThreshold.status, 200);
    assert.equal(belowThreshold.json.items.length, 0, 'single fingerprint repeated 3x must stay at hitCount=1 (below minHits=2)');

    // 3. Second distinct fingerprint pushes it to hitCount=2 -> appears in admin queue!
    gaps.recordGap({ rawTerm: 'Obsidian 替代', source: 'search_miss', fingerprint: 'fp-second' });
    gaps.recordGap({ rawTerm: '黑曜石笔记', source: 'feedback', fingerprint: 'fp-a' });
    gaps.recordGap({ rawTerm: '黑曜石笔记', source: 'feedback', fingerprint: 'fp-b' });

    const queue = await req(base, 'GET', '/api/admin/gaps?status=open&minHits=2', admin);
    assert.equal(queue.status, 200);
    assert.equal(queue.json.items.length, 2);
    const [g1, g2] = queue.json.items;

    // 4. Merge g2 into g1 -> combined unique hits
    const merged = await req(base, 'PATCH', `/api/admin/gaps/${g2.id}`, {
      ...admin,
      body: { action: 'merge', targetId: g1.id },
    });
    assert.equal(merged.status, 200);
    assert.equal(merged.json.status, 'merged');

    // 5. Convert g1 to pending submission draft -> NEVER auto-publishes into resources!
    const pubCountBefore = q.get("SELECT COUNT(*) AS c FROM resources WHERE status = 'published'").c;
    const drafted = await req(base, 'PATCH', `/api/admin/gaps/${g1.id}`, {
      ...admin,
      body: { action: 'draft', type: 'software' },
    });
    assert.equal(drafted.status, 200);
    assert.equal(drafted.json.status, 'drafted');
    assert.ok(drafted.json.draftSubmissionId > 0);
    const subRow = q.get('SELECT status FROM submissions WHERE id = ?', drafted.json.draftSubmissionId);
    assert.equal(subRow.status, 'pending', 'converted gap must land in pending submissions');
    const pubCountAfter = q.get("SELECT COUNT(*) AS c FROM resources WHERE status = 'published'").c;
    assert.equal(pubCountAfter, pubCountBefore, 'must NEVER auto-publish a resource');

    console.log('Stage 3 tests passed (R3.1 spec, R3.2 alternatives, R3.3 screenshot/PII/injection, R3.4 setup kit, R3.5 admin gaps).');
  } finally {
    aiTools.setVisionProviderForTest(null);
    await new Promise((resolve) => server.close(resolve));
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
