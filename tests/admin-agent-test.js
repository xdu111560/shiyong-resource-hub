'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shiyong-admin-agent-'));
process.env.DATA_DIR = path.join(tmpDir, 'data');
process.env.UPLOADS_DIR = path.join(tmpDir, 'uploads');
process.env.HOST = '127.0.0.1';
process.env.PORT = '0';
process.env.SHIYONG_DEEPSEEK_KEY = 'sk-test-secret-never-leak-1234567890';

const { initDb, closeDb, q } = require('../server/db');
const { hashPassword } = require('../server/security');
const { createResource } = require('../server/resources');
const app = require('../server/app');
const adminAgent = require('../server/admin-agent');
const visitors = require('../server/visitors');

function parseSse(raw) {
  const events = [];
  let current = 'message';
  for (const line of String(raw || '').split(/\r?\n/)) {
    if (line.startsWith('event:')) current = line.slice(6).trim();
    else if (line.startsWith('data:')) {
      const txt = line.slice(5).trim();
      if (txt) {
        try { events.push({ event: current, data: JSON.parse(txt) }); } catch {}
      }
    }
  }
  return events;
}

async function main() {
  initDb();
  const now = new Date().toISOString();
  q.run(
    'INSERT INTO admins (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)',
    'opsadmin',
    hashPassword('AdminPass!2026'),
    now,
    now
  );

  // Seed 2 existing resources (1 missing icon + short summary, 1 verified)
  const devCat = q.get("SELECT id FROM categories WHERE slug = 'development'").id;
  const prodCat = q.get("SELECT id FROM categories WHERE slug = 'productivity'").id;
  const r1 = createResource({
    type: 'website',
    name: 'ExistingTool',
    summary: '太短了',
    url: 'https://existing.example.com',
    categoryId: devCat,
    tags: [],
    status: 'published',
    verificationState: 'pending',
  }, { actor: 'seed' });

  const r2 = createResource({
    type: 'website',
    name: 'CleanTool',
    summary: '一款非常完整的效率网页工具用于日常整理与协作。',
    url: 'https://clean.example.com',
    categoryId: prodCat,
    tags: ['效率'],
    status: 'published',
    verificationState: 'verified',
    verifiedAt: now.slice(0, 10),
    sources: [{ url: 'https://clean.example.com', label: '官网' }],
  }, { actor: 'seed' });

  // Seed 1 pending submission (with private email that must NOT leak to LLM)
  const subId = Number(q.run(
    `INSERT INTO submissions (public_code, type, name, summary, description, url, platform, category_slug, tags, contact_name, contact_email, consent, status, created_at, updated_at)
     VALUES ('SUBTEST01', 'website', 'NewAwesomeGame', '一款免费开源的网页益智小游戏，打开即玩。', '详细介绍', 'https://game.example.org', NULL, 'gaming', '["小游戏"]', '张三', 'private-secret@example.com', 1, 'pending', ?, ?)`,
    now,
    now
  ).lastInsertRowid);

  // Seed 1 visitor & 1 pending comment
  visitors.createVisitor({ nickname: '测试拾友' }, { ip: '127.0.0.1', headers: {} });
  const visitorId = q.get('SELECT id FROM visitors ORDER BY id DESC LIMIT 1').id;
  const commentId = Number(q.run(
    `INSERT INTO comments (resource_id, visitor_id, nickname, body, status, ip_tag, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'pending', 'tag1', ?, ?)`,
    r2.id,
    visitorId,
    '测试拾友',
    '很好用的工具，联系我 testuser@mail.com 讨论！',
    now,
    now
  ).lastInsertRowid);

  // Seed 1 AI turn containing an email to confirm PII scrubbing
  q.run(
    'INSERT INTO ai_turns (uid, thread, question, answer, ids, at) VALUES (?, ?, ?, ?, ?, ?)',
    visitorId,
    't1',
    '找免费画图工具 发我 admin@secret.com',
    '推荐 Excalidraw',
    '[]',
    Date.now()
  );

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Security Boundary: unauthenticated requests rejected with 401 & no-store
    const unauthStatus = await fetch(`${base}/api/admin/agent/status`);
    assert.equal(unauthStatus.status, 401, 'unauthenticated status must be 401');
    const unauthChat = await fetch(`${base}/api/admin/agent/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'hi' }),
    });
    assert.equal(unauthChat.status, 401, 'unauthenticated chat must be 401');

    // Obtain anonymous CSRF cookie first, then login as admin
    const preSession = await fetch(`${base}/api/admin/session`);
    const preCookie = preSession.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const preCsrf = /(?:^|;\s*)csrf=([^;]+)/.exec(preCookie)[1];

    const loginRes = await fetch(`${base}/api/admin/login`, {
      method: 'POST',
      headers: { cookie: preCookie, 'x-csrf-token': preCsrf, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'opsadmin', password: 'AdminPass!2026' }),
    });
    assert.equal(loginRes.status, 200);
    const setCookies = loginRes.headers.getSetCookie();
    const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');
    const csrfMatch = /(?:^|;\s*)csrf=([^;]+)/.exec(cookieHeader);
    assert.ok(csrfMatch, 'csrf cookie must exist');
    const csrf = csrfMatch[1];

    // 2. Status endpoint never exposes API key
    const statusRes = await fetch(`${base}/api/admin/agent/status`, { headers: { cookie: cookieHeader } });
    assert.equal(statusRes.status, 200);
    assert.match(statusRes.headers.get('cache-control') || '', /no-store/);
    const statusText = await statusRes.text();
    assert.ok(!statusText.includes('sk-test-secret'), 'status response must NEVER leak DeepSeek key');
    const statusJson = JSON.parse(statusText);
    assert.equal(statusJson.configured, true);
    assert.equal(statusJson.provider, 'DeepSeek');
    assert.equal(statusJson.boundaries.length, 4);

    // 3. Security Boundary: missing CSRF & cross-origin blocked with 403
    const noCsrf = await fetch(`${base}/api/admin/agent/chat`, {
      method: 'POST',
      headers: { cookie: cookieHeader, 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'test' }),
    });
    assert.equal(noCsrf.status, 403, 'missing CSRF must return 403');

    const crossOrigin = await fetch(`${base}/api/admin/agent/chat`, {
      method: 'POST',
      headers: {
        cookie: cookieHeader,
        'x-csrf-token': csrf,
        origin: 'https://evil.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ message: 'test' }),
    });
    assert.equal(crossOrigin.status, 403, 'cross-origin POST must return 403');

    // 4. Security Boundary: SSRF guard blocks private/loopback URLs directly in preview_url_import
    await assert.rejects(
      () => adminAgent.TOOL_HANDLERS.preview_url_import({ url: 'http://127.0.0.1:4189/api/health' }, { admin: { adminId: 1 } }),
      (err) => ['ICON_PRIVATE_ADDRESS', 'ICON_URL', 'ICON_ADDRESS'].includes(err.code),
      'SSRF loopback must be blocked'
    );
    await assert.rejects(
      () => adminAgent.TOOL_HANDLERS.preview_url_import({ url: 'http://169.254.169.254/latest/meta-data/' }, { admin: { adminId: 1 } }),
      (err) => ['ICON_PRIVATE_ADDRESS', 'ICON_URL', 'ICON_ADDRESS'].includes(err.code),
      'SSRF link-local metadata must be blocked'
    );

    // 5. Security Boundary: Privacy/PII scrubbing on insights, submissions, comments
    const insights = await adminAgent.TOOL_HANDLERS.get_site_insights();
    const insightsStr = JSON.stringify(insights);
    assert.ok(!insightsStr.includes('admin@secret.com'), 'insights must scrub email PII');
    assert.ok(!insightsStr.includes('sk-test-secret'), 'insights must never leak API key');
    assert.equal(insights.pendingSubmissions, 1);
    assert.equal(insights.pendingComments, 1);

    const subs = await adminAgent.TOOL_HANDLERS.list_pending_submissions({ limit: 5 }, { admin: { adminId: 1 } });
    assert.ok(!JSON.stringify(subs).includes('private-secret@example.com'), 'submission contact email must NOT be exposed to LLM');
    assert.equal(subs.items.length, 1);

    const comms = await adminAgent.TOOL_HANDLERS.list_pending_comments({ status: 'pending' });
    assert.ok(!JSON.stringify(comms).includes('testuser@mail.com'), 'comment email PII must be scrubbed');
    assert.equal(comms.items.length, 1);

    // 6. Full Tool-Calling Loop via mocked DeepSeek:
    //    - tests forbidden tool refusal (exec_shell)
    //    - tests Capability 1 (propose_create_resource), 2 (audit_catalog_health),
    //      3 (propose_review_submission + propose_review_comment), 5 (propose_batch_update_resources)
    let callNum = 0;
    let capturedToolOutputs = [];
    adminAgent.setTestHooks({
      linkReader: async (url) => {
        if (url.includes('existing.example.com')) {
          const e = new Error('HTTP 404');
          e.status = 404;
          e.code = 'HTTP_404';
          throw e;
        }
        return { url, body: Buffer.from('<html><title>OK</title></html>') };
      },
      llmCaller: async ({ messages }) => {
        callNum += 1;
        if (callNum === 1) {
          return {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                { id: 'c_bad', type: 'function', function: { name: 'exec_shell', arguments: '{"cmd":"rm -rf /"}' } },
                { id: 'c_health', type: 'function', function: { name: 'audit_catalog_health', arguments: '{"checkLinks":true}' } },
                {
                  id: 'c_create',
                  type: 'function',
                  function: {
                    name: 'propose_create_resource',
                    arguments: JSON.stringify({
                      name: 'DemoCanvasTool',
                      type: 'website',
                      url: 'https://democanvas.example.org',
                      categorySlug: 'design',
                      summary: '一款轻量化开源在线白板与架构图绘制工具。',
                      tags: ['白板', '开源'],
                      pricingType: 'free',
                      status: 'draft',
                    }),
                  },
                },
                {
                  id: 'c_batch',
                  type: 'function',
                  function: {
                    name: 'propose_batch_update_resources',
                    arguments: JSON.stringify({
                      reason: '补齐 ExistingTool 简介与标签',
                      items: [{ id: r1.id, patch: { summary: '补充后的清晰工具简介，说明主要用途。', tags: ['开发', '效率'], featured: true } }],
                    }),
                  },
                },
                {
                  id: 'c_sub',
                  type: 'function',
                  function: {
                    name: 'propose_review_submission',
                    arguments: JSON.stringify({
                      submissionId: subId,
                      decision: 'approve',
                      reviewNote: '链接安全无重复，建议通过收录',
                      riskNotes: '无破解盗版风险',
                    }),
                  },
                },
                {
                  id: 'c_com',
                  type: 'function',
                  function: {
                    name: 'propose_review_comment',
                    arguments: JSON.stringify({
                      commentId,
                      statusAction: 'approve',
                      reply: '感谢反馈，欢迎继续分享实用工具！',
                      riskNotes: '正常友好评价',
                    }),
                  },
                },
              ],
            },
            usage: { prompt_tokens: 120, completion_tokens: 80 },
          };
        }
        // Capture tool results sent back to DeepSeek
        capturedToolOutputs = messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));
        return {
          message: { role: 'assistant', content: '已完成全库巡检并生成 4 张待确认操作卡片，请核对后点击确认执行。' },
          usage: { prompt_tokens: 200, completion_tokens: 40 },
        };
      },
    });

    const beforeResourceCount = q.get('SELECT COUNT(*) AS n FROM resources WHERE deleted_at IS NULL').n;
    const chatRes = await fetch(`${base}/api/admin/agent/chat`, {
      method: 'POST',
      headers: { cookie: cookieHeader, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ message: '请做全站巡检并生成入库、修改、投稿和留言确认单' }),
    });
    assert.equal(chatRes.status, 200);
    const sseEvents = parseSse(await chatRes.text());

    // Forbidden tool must be rejected
    assert.ok(capturedToolOutputs.some((o) => o.error === 'FORBIDDEN_TOOL'), 'forbidden exec_shell tool must be rejected');
    // Health audit must detect missing icon & broken link on ExistingTool
    const healthOut = capturedToolOutputs.find((o) => o.summary && typeof o.summary.missingIconCount === 'number');
    assert.ok(healthOut && healthOut.summary.missingIconCount >= 1 && healthOut.summary.brokenLinksFound === 1);

    // Security Boundary #2: NO database writes before admin confirms!
    const afterPlanResourceCount = q.get('SELECT COUNT(*) AS n FROM resources WHERE deleted_at IS NULL').n;
    assert.equal(afterPlanResourceCount, beforeResourceCount, 'Plan phase must NEVER mutate resources table');

    const proposalEvents = sseEvents.filter((e) => e.event === 'proposal').map((e) => e.data.proposal);
    assert.equal(proposalEvents.length, 4, 'must emit 4 proposals');

    const createProp = proposalEvents.find((p) => p.kind === 'create_resource');
    const batchProp = proposalEvents.find((p) => p.kind === 'batch_update_resources');
    const subProp = proposalEvents.find((p) => p.kind === 'review_submission');
    const comProp = proposalEvents.find((p) => p.kind === 'review_comment');
    assert.ok(createProp && batchProp && subProp && comProp);

    // Confirm all 4 proposals with CSRF + admin session
    const c1 = await fetch(`${base}/api/admin/agent/proposals/${createProp.id}/confirm`, {
      method: 'POST',
      headers: { cookie: cookieHeader, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ edits: { status: 'published' } }),
    });
    assert.equal(c1.status, 200);
    const c1Json = await c1.json();
    assert.equal(c1Json.result.status, 'published');

    // Double confirm must fail with 409
    const c1Dup = await fetch(`${base}/api/admin/agent/proposals/${createProp.id}/confirm`, {
      method: 'POST',
      headers: { cookie: cookieHeader, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(c1Dup.status, 409, 're-confirming a proposal must return 409');

    const c2 = await fetch(`${base}/api/admin/agent/proposals/${batchProp.id}/confirm`, {
      method: 'POST',
      headers: { cookie: cookieHeader, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(c2.status, 200);
    const updatedR1 = q.get('SELECT summary, featured FROM resources WHERE id = ?', r1.id);
    assert.equal(updatedR1.featured, 1);

    const c3 = await fetch(`${base}/api/admin/agent/proposals/${subProp.id}/confirm`, {
      method: 'POST',
      headers: { cookie: cookieHeader, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(c3.status, 200);

    const c4 = await fetch(`${base}/api/admin/agent/proposals/${comProp.id}/confirm`, {
      method: 'POST',
      headers: { cookie: cookieHeader, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(c4.status, 200);
    const updatedComment = q.get('SELECT status, reply_body FROM comments WHERE id = ?', commentId);
    assert.equal(updatedComment.status, 'approved');
    assert.ok(updatedComment.reply_body.includes('感谢反馈'));

    // 7. Security Boundary #4: Full audit trail recorded under (agent) actor
    const auditRes = await fetch(`${base}/api/admin/audit?pageSize=30`, { headers: { cookie: cookieHeader } });
    assert.equal(auditRes.status, 200);
    const auditData = await auditRes.json();
    const agentActions = new Set(auditData.items.filter((a) => String(a.actor).includes('(agent)')).map((a) => a.action));
    assert.ok(agentActions.has('agent.create'), 'audit must record agent.create');
    assert.ok(agentActions.has('agent.batchUpdate'), 'audit must record agent.batchUpdate');
    assert.ok(agentActions.has('agent.reviewSubmission'), 'audit must record agent.reviewSubmission');
    assert.ok(agentActions.has('agent.reviewComment'), 'audit must record agent.reviewComment');

    console.log('PASS admin-agent: 5 capabilities, 4 security boundaries (auth/CSRF/origin/whitelist/SSRF/PII/Plan->Confirm/audit) all verified!');
  } finally {
    adminAgent.setTestHooks({});
    server.close();
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
