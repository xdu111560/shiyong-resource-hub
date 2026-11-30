'use strict';

const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const config = require('./config');
const { errorBody } = require('./errors');
const { getPublicResource } = require('./resources');
const publicRoutes = require('./routes/public');
const { mountSubmitRoutes } = require('./routes/submit');
const { router: adminRoutes } = require('./routes/admin');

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

const PAGE_FILES = new Map([
  ['/', 'index.html'],
  ['/websites', 'websites.html'],
  ['/software', 'software.html'],
  ['/about', 'about.html'],
  ['/submit', 'submit.html'],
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

for (const [routePath, file] of PAGE_FILES) {
  app.get(routePath, (req, res) => sendPage(res, file));
}

app.get('/resources/:id', (req, res) => {
  let status = 200;
  try {
    getPublicResource(req.params.id);
  } catch {
    status = 404;
  }
  sendPage(res, 'resource.html', status);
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
