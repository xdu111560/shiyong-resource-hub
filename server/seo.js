'use strict';

const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const { q } = require('./db');
const { getSettings } = require('./db');

const TEMPLATE_CACHE = new Map();

function cacheTemplate(file) {
  if (TEMPLATE_CACHE.has(file)) return TEMPLATE_CACHE.get(file);
  const text = fs.readFileSync(path.join(config.publicDir, file), 'utf8');
  TEMPLATE_CACHE.set(file, text);
  return text;
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXml(value) {
  return escapeHtml(value);
}

function publicOrigin() {
  const raw = String(config.publicOrigin || '').trim().replace(/\/+$/, '');
  if (!raw) return `http://127.0.0.1:${config.port}`;
  return raw;
}

function absolute(pathname) {
  return `${publicOrigin()}${pathname.startsWith('/') ? '' : '/'}${pathname}`;
}

function metaBlock({ title, description, canonical, image, noindex = false }) {
  const lines = [
    `<title>${escapeHtml(title)}</title>`,
    `<meta name="description" content="${escapeHtml(description)}" />`,
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${escapeHtml(title)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    `<meta property="og:url" content="${escapeHtml(canonical)}" />`,
    `<meta property="og:image" content="${escapeHtml(image)}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(image)}" />`,
  ];
  if (noindex) lines.push('<meta name="robots" content="noindex, follow" />');
  return lines.join('\n    ');
}

const SHARE_IMAGE = '/assets/share-1200x630.png';

function renderResourceHtml(resource) {
  const template = cacheTemplate('resource.html');
  const siteName = getSettings().siteName || '拾用';
  const title = `${resource.name} · ${siteName}`;
  const description = resource.summary || `${resource.name} 的用途、平台与官方入口`;
  const canonical = absolute(`/resources/${resource.id}`);
  const head = metaBlock({ title, description, canonical, image: absolute(SHARE_IMAGE) });

  const facts = [];
  if (resource.audience && resource.audience.length) {
    facts.push(`<p class="fact-line"><strong>适合谁：</strong>${resource.audience.map((x) => escapeHtml(x)).join('、')}</p>`);
  }
  if (resource.recommendation) {
    facts.push(`<p class="fact-line"><strong>推荐理由：</strong>${escapeHtml(resource.recommendation)} <span class="muted">（本站编辑判断）</span></p>`);
  }
  const pricing = resource.pricing || {};
  if (pricing.type) {
    const label = { free: '免费', freemium: '基础免费 · 含付费项', paid: '付费', unknown: '费用待核验' }[pricing.type] || '费用待核验';
    facts.push(`<p class="fact-line"><strong>费用：</strong>${escapeHtml(label)}${pricing.note ? ` · ${escapeHtml(pricing.note)}` : ''}</p>`);
  }
  if (resource.limitations) facts.push(`<p class="fact-line"><strong>主要限制：</strong>${escapeHtml(resource.limitations)}</p>`);
  if (resource.verifiedAt) facts.push(`<p class="fact-line"><strong>核验：</strong>${escapeHtml(resource.verificationState || 'pending')} · ${escapeHtml(resource.verifiedAt)}</p>`);
  if (resource.sources && resource.sources.length) {
    facts.push(
      `<p class="fact-line"><strong>来源：</strong>${resource.sources
        .map((s) => `<a href="${escapeHtml(s.url)}" rel="noopener nofollow">${escapeHtml(s.label || s.url)}</a>`)
        .join(' ')}</p>`
    );
  }
  const body = `
          <article class="detail-static">
            <p class="eyebrow">${resource.type === 'website' ? '网站' : '软件'} · ${escapeHtml(resource.category?.name || '未分类')}</p>
            <h1>${resource.iconUrl ? `<img class="detail-icon-img" src="${escapeHtml(resource.iconUrl)}" alt="" width="48" height="48" /> ` : ''}${escapeHtml(resource.name)}</h1>
            <p class="lede">${escapeHtml(resource.summary || '')}</p>
            <p><a class="btn-solid" href="${escapeHtml(resource.platformLinks?.[0]?.url || resource.officialUrl || resource.url || '#')}" target="_blank" rel="noopener noreferrer">访问官网</a></p>
            <div class="prose">${escapeHtml(resource.description || '').replace(/\n/g, '<br />')}</div>
            <div class="detail-facts">${facts.join('')}</div>
            <p><a class="btn sm" href="${escapeHtml(resource.officialUrl || resource.url || '#')}" rel="noopener nofollow">访问官网</a></p>
          </article>`;
  return template
    .replace('<!--seo-head-->', head)
    .replace(/<div id="detail-root">[\s\S]*?<!--detail-body-->/, `<div id="detail-root">${body}`);
}

function injectNoindex(html) {
  return html.replace('</head>', '  <meta name="robots" content="noindex, follow" />\n  </head>');
}

/** 公共静态页/查询页的 canonical、分享卡片与 noindex。 */
function injectPageMeta(html, { pathname, title, description, noindex = false }) {
  const canonical = absolute(pathname);
  const image = absolute(SHARE_IMAGE);
  const lines = [
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    '<meta property="og:type" content="website" />',
    `<meta property="og:title" content="${escapeHtml(title)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    `<meta property="og:url" content="${escapeHtml(canonical)}" />`,
    `<meta property="og:image" content="${escapeHtml(image)}" />`,
    '<meta property="og:image:width" content="1200" />',
    '<meta property="og:image:height" content="630" />',
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:title" content="${escapeHtml(title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(image)}" />`,
  ];
  if (noindex) lines.push('<meta name="robots" content="noindex, follow" />');
  const cleaned = html.replace(/\s*<link rel="canonical"[^>]*>/g, '');
  return cleaned.replace('</head>', `  ${lines.join('\n  ')}\n  </head>`);
}

function robotsTxt() {
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /admin',
    'Disallow: /api/',
    '',
    `Sitemap: ${absolute('/sitemap.xml')}`,
    '',
  ].join('\n');
}

function sitemapXml() {
  const staticPaths = ['/', '/websites', '/software', '/about'];
  const rows = q.all(
    "SELECT id, updated_at FROM resources WHERE status = 'published' AND deleted_at IS NULL ORDER BY id ASC"
  );
  const urls = [];
  for (const p of staticPaths) {
    urls.push(`  <url><loc>${escapeXml(absolute(p))}</loc></url>`);
  }
  for (const row of rows) {
    const lastmod = String(row.updated_at || '').slice(0, 10);
    urls.push(
      `  <url><loc>${escapeXml(absolute(`/resources/${row.id}`))}</loc>${lastmod ? `<lastmod>${escapeXml(lastmod)}</lastmod>` : ''}</url>`
    );
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

module.exports = {
  escapeHtml,
  escapeXml,
  publicOrigin,
  absolute,
  metaBlock,
  renderResourceHtml,
  injectNoindex,
  injectPageMeta,
  robotsTxt,
  sitemapXml,
  SHARE_IMAGE,
};
