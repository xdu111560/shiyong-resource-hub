'use strict';

const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const config = require('./config');
const { errorBody } = require('./errors');
const { getPublicResource } = require('./resources');
const { q } = require('./db');
const seo = require('./seo');
const publicRoutes = require('./routes/public');
const { mountSubmitRoutes } = require('./routes/submit');
const { router: adminRoutes } = require('./routes/admin');
const { createPrivateIconsCache } = require('./private-icons');
const { safeFileName, iconPath, publicLegacyFiles } = require('./icons');

const app = express();
app.disable('x-powered-by');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'",
};

app.use((req, res, next) => {
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(key, value);
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  if (req.secure || forwardedProto === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if (req.path.startsWith('/admin')) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  next();
});

app.use('/api/admin', adminRoutes);

const submitRouter = express.Router();
mountSubmitRoutes(submitRouter);
app.use('/api', submitRouter);

app.use('/api', publicRoutes);
app.use('/api', require('./routes/engagement').publicRouter);


// 资源图标：仅当绑定资源公开可读时提供文件；文件名不可猜且带长期缓存。
app.get('/media/icons/:file', (req, res) => {
  const file = String(req.params.file || '');
  if (!safeFileName(file)) {
    res.status(404).type('text/plain; charset=utf-8').send('Not Found');
    return;
  }
  const hit = q.get(
    `SELECT i.mime AS mime FROM resource_icons i JOIN resources r ON r.id = i.resource_id
      WHERE i.file_name = ? AND r.status = 'published' AND r.deleted_at IS NULL`,
    file
  );
  if (!hit) {
    res.status(404).type('text/plain; charset=utf-8').send('Not Found');
    return;
  }
  const filePath = iconPath(file);
  if (!fs.existsSync(filePath)) {
    res.status(404).type('text/plain; charset=utf-8').send('Not Found');
    return;
  }
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.type(hit.mime || 'image/webp');
  res.sendFile(filePath);
});

// 访客头像：只暴露已保存到正式目录的图片，文件名随机且不可枚举。
app.get('/media/visitors/:file', (req, res) => {
  const file = String(req.params.file || '');
  if (!/^[0-9a-f]{32}\.(webp|png|jpe?g)$/.test(file)) {
    res.status(404).type('text/plain; charset=utf-8').send('Not Found');
    return;
  }
  const hit = q.get(
    'SELECT avatar_mime AS mime FROM visitors WHERE avatar_kind = ? AND avatar_file = ?',
    'upload',
    file
  );
  if (!hit) {
    res.status(404).type('text/plain; charset=utf-8').send('Not Found');
    return;
  }
  const filePath = path.join(config.visitorAvatarDir, file);
  if (!fs.existsSync(filePath)) {
    res.status(404).type('text/plain; charset=utf-8').send('Not Found');
    return;
  }
  // 头像可随时替换，因此用短缓存 + 强校验，避免换图后长期显示旧图。
  res.setHeader('Cache-Control', 'public, max-age=300, must-revalidate');
  res.setHeader('ETag', `"${file}"`);
  res.type(hit.mime || 'image/webp');
  res.sendFile(filePath);
});

const PAGE_FILES = new Map([
  ['/', 'index.html'],
  ['/websites', 'websites.html'],
  ['/software', 'software.html'],
  ['/about', 'about.html'],
  ['/submit', 'submit.html'],
  ['/friends', 'friends.html'],
  ['/saved', 'saved.html'],
  ['/admin', 'admin.html'],
]);

function sendPage(res, file, status = 200) {
  res.status(status);
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(config.publicDir, file));
}

app.get('/favicon.ico', (req, res) => {
  res.status(302);
  res.setHeader('Location', '/assets/favicon.svg');
  res.end();
});

const PAGE_META = {
  '/': {
    title: '拾用 · 网站与软件目录',
    description: '查找网站与 Android、Windows 软件，了解用途，再前往官网',
  },
  '/websites': {
    title: '网站导航 · 拾用',
    description: '按用途浏览网站，查看介绍和官方链接',
  },
  '/software': {
    title: '软件目录 · 拾用',
    description: '查找 Android 与 Windows 软件，了解用途、版本和官方入口',
  },
  '/about': {
    title: '关于拾用',
    description: '了解拾用的网站与软件目录、收录标准和联系方式',
  },
};

function listPageCounts() {
  const one = (sql) => q.get(sql).n;
  return {
    site: one("SELECT COUNT(*) AS n FROM resources WHERE type = 'website' AND status = 'published' AND deleted_at IS NULL"),
    android: one("SELECT COUNT(*) AS n FROM resources WHERE type = 'software' AND platform = 'android' AND status = 'published' AND deleted_at IS NULL"),
    windows: one("SELECT COUNT(*) AS n FROM resources WHERE type = 'software' AND platform = 'windows' AND status = 'published' AND deleted_at IS NULL"),
  };
}

function sendListPage(res, file, tokens, meta) {
  let html = fs.readFileSync(path.join(config.publicDir, file), 'utf8');
  for (const [key, value] of Object.entries(tokens)) html = html.split(`{{${key}}}`).join(String(value));
  if (meta) html = seo.injectPageMeta(html, meta);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.send(html);
}

for (const [routePath, file] of PAGE_FILES) {
  if (routePath === '/websites') {
    app.get(routePath, (req, res) => {
      const counts = listPageCounts();
      const noindex = Object.keys(req.query || {}).length > 0;
      sendListPage(res, file, { SITE_COUNT: counts.site }, { ...PAGE_META[routePath], pathname: '/websites', noindex });
    });
    continue;
  }
  if (routePath === '/software') {
    app.get(routePath, (req, res) => {
      const counts = listPageCounts();
      const noindex = Object.keys(req.query || {}).length > 0;
      sendListPage(
        res,
        file,
        { ANDROID_COUNT: counts.android, WINDOWS_COUNT: counts.windows },
        { ...PAGE_META[routePath], pathname: '/software', noindex }
      );
    });
    continue;
  }
  if (routePath === '/') {
    app.get(routePath, (req, res) => {
      const hasQuery = Object.keys(req.query || {}).length > 0;
      sendListPage(res, file, {}, { ...PAGE_META['/'], pathname: '/', noindex: hasQuery });
    });
    continue;
  }
  app.get(routePath, (req, res) => {
    const meta = PAGE_META[routePath];
    if (!meta) {
      sendPage(res, file);
      return;
    }
    const noindex = Object.keys(req.query || {}).length > 0;
    sendListPage(res, file, {}, { ...meta, pathname: routePath, noindex });
  });
}

app.get('/robots.txt', (req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.send(seo.robotsTxt());
});

app.get('/sitemap.xml', (req, res) => {
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.send(seo.sitemapXml());
});

app.get('/resources/:id', (req, res) => {
  let resource = null;
  try {
    resource = getPublicResource(req.params.id);
  } catch {
    resource = null;
  }
  if (!resource) {
    const html = seo.injectNoindex(fs.readFileSync(path.join(config.publicDir, '404.html'), 'utf8'));
    res.status(404).setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(html);
    return;
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.send(seo.renderResourceHtml(resource));
});

const PUBLIC_ICON_MANIFEST = path.join(config.publicDir, 'assets', 'icons', 'manifest.json');
const getPrivateIcons = createPrivateIconsCache(config.privateIconsDir);

/**
 * 图标清单：仓库内 SVG 打底，私有真实图标只覆盖“当前仍公开”的条目。
 * 只有绑定在已发布且未删除资源上的旧图标才出现在清单里，
 * 草稿/回收站/已移除的旧图不会经由清单或 /real/ 路径泄露。
 */
app.get('/assets/icons/manifest.json', (req, res) => {
  let base = {};
  try {
    base = JSON.parse(fs.readFileSync(PUBLIC_ICON_MANIFEST, 'utf8'));
  } catch {
    base = {};
  }
  const privateIcons = getPrivateIcons();
  const allowedFiles = publicLegacyFiles();
  const allowedNames = new Set(
    privateIcons.present.filter((item) => allowedFiles.has(item.file)).map((item) => item.name)
  );
  const publicIcons = {};
  for (const [name, url] of Object.entries(privateIcons.icons)) {
    if (allowedNames.has(name)) publicIcons[name] = url;
  }
  const icons = Object.assign({}, base.icons, publicIcons);
  const body = Object.assign({}, base, {
    icons,
    privateIcons: allowedNames.size,
    privateIconsConfigured: Boolean(privateIcons.manifestFound),
  });
  if (!privateIcons.error && Object.keys(publicIcons).length) {
    body.note = `${base.note || ''} 其中 ${allowedNames.size} 项由服务器本地私有图标覆盖。`.trim();
  }
  res.setHeader('Cache-Control', 'no-cache');
  res.json(body);
});

/** 只暴露“当前仍绑定在已发布资源上”的私有图标文件；其他路径继续走 404。 */
app.get('/assets/icons/real/:file', (req, res, next) => {
  const privateIcons = getPrivateIcons();
  const file = req.params.file;
  const hit = privateIcons.present.find((item) => item.file === file);
  if (!hit || !publicLegacyFiles().has(file)) {
    next();
    return;
  }
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(path.join(privateIcons.dir, hit.file));
});

app.use(
  express.static(config.publicDir, {
    index: false,
    dotfiles: 'ignore',
    etag: true,
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  })
);
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: '接口不存在' } });
    return;
  }
  res.status(404);
  const notFoundPage = path.join(config.publicDir, '404.html');
  if (fs.existsSync(notFoundPage)) res.sendFile(notFoundPage);
  else res.type('text/plain; charset=utf-8').send('404 Not Found');
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const { status, body } = errorBody(err);
  if (status >= 500) {
    if (config.production) {
      console.error('[shiyong] request failed', req.method, req.path, {
        name: err && err.name,
        code: err && err.code,
        status,
      });
    } else {
      console.error('[shiyong] request failed', req.method, req.originalUrl, err);
    }
  }
  if (res.headersSent) {
    res.end();
    return;
  }
  res.status(status).json(body);
});

module.exports = app;
