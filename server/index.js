'use strict';

const config = require('./config');
const { initDb, closeDb } = require('./db');
const { removeStaleUploads } = require('./files');
const { purgeExpiredSessions } = require('./security');
const { migrateLegacyIcons } = require('./icons');
const app = require('./app');

initDb();
const cleanupAI = require('./ai').cleanup;
const cleanupAuthCodes = require('./visitor-auth').cleanupExpiredEmailCodes;
const cleanupAdminChat = require('./admin-team').purgeExpiredChatMessages;
require('./traffic').purge();
setInterval(() => require('./traffic').purge(), 3600000).unref();
cleanupAI();
cleanupAuthCodes();
cleanupAdminChat();
setInterval(() => {
  cleanupAI();
  cleanupAuthCodes();
  cleanupAdminChat();
}, 3600000).unref();
purgeExpiredSessions();

migrateLegacyIcons()
  .then((summary) => {
    if (summary && (summary.migrated || summary.skipped.length)) {
      console.log(`[shiyong] legacy icons: migrated=${summary.migrated || 0}, skipped=${summary.skipped.length}`);
    }
  })
  .catch((err) => console.error('[shiyong] legacy icon migration failed:', err.message));

removeStaleUploads()
  .then((removed) => {
    if (removed > 0) console.log(`[shiyong] cleaned ${removed} stale upload fragment(s)`);
  })
  .catch(() => {});

if (config.logRequests) {
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      console.log(`[shiyong] ${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - start}ms`);
    });
    next();
  });
}

const server = app.listen(config.port, config.host, () => {
  console.log(`[shiyong] listening on http://${config.host}:${config.port}`);
  console.log(`[shiyong] data dir: ${config.dataDir}`);
  console.log(`[shiyong] uploads dir: ${config.uploadsDir}`);
});

let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`[shiyong] ${signal} received, shutting down`);
  server.close(() => {
    try {
      closeDb();
    } catch {
      /* ignore */
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 4000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
