'use strict';

const fs = require('node:fs');
const express = require('express');
const config = require('../config');
const { getSettings, q } = require('../db');
const { listResources, getPublicResource, listCategories } = require('../resources');
const { diskPathFor, fileExists } = require('../files');
const { intId } = require('../validate');
const { notFound, httpError } = require('../errors');

const router = express.Router();

router.get('/health', (req, res) => {
  res.json({ ok: true, site: getSettings().siteName });
});

router.get('/settings', (req, res) => {
  res.json({ settings: getSettings() });
});

router.get('/categories', (req, res) => {
  res.json({ items: listCategories({ withCounts: true }) });
});

router.get('/resources', (req, res) => {
  const result = listResources(req.query, { admin: false });
  res.json(result);
});

router.get('/resources/:id', (req, res) => {
  res.json({ resource: getPublicResource(req.params.id) });
});

/**
 * Download an installer. The id is always a resource id; a bare file id can
 * never be used here, and unpublished resources can never yield a file.
 */
router.get('/downloads/:id', (req, res) => {
  /* O4：历史下载地址不再返回任何二进制，只给出明确说明。 */
  res.status(410).json({
    error: {
      code: 'DOWNLOAD_RETIRED',
      message: '本站已不再托管安装包，请到条目的「访问官网」获取官方下载。',
    },
  });
});

module.exports = router;
