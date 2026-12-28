'use strict';

const express = require('express');
const visitors = require('../visitors');
const commercial = require('../commercial');
const { httpError } = require('../errors');

const publicRouter = express.Router();
publicRouter.use(express.json({ limit: '16kb' }));
publicRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.vary('Cookie');
  next();
});

function requireVisitor(req) {
  const current = visitors.getVisitorSession(req);
  if (!current) throw httpError(401, 'AUTH_REQUIRED', '请先登录拾用身份');
  if (current.visitor.status !== 'active') throw httpError(403, 'VISITOR_BLOCKED', '当前身份暂不可用');
  if (!['GET', 'HEAD'].includes(req.method)) {
    visitors.requireSameOrigin(req);
    visitors.requireVisitorCsrf(req, current.session);
  }
  return current.visitor;
}

publicRouter.get('/status', (_req, res) => {
  res.json({
    flags: commercial.getFlags(),
    businessContact: commercial.BUSINESS_CONTACT_EMAIL,
  });
});

publicRouter.get('/sponsors', (_req, res) => {
  res.json(commercial.listActiveSponsors());
});

publicRouter.get('/dev-promos', (_req, res) => {
  res.json(commercial.listPublicDevPromos());
});

publicRouter.get('/my-dev-promos', (req, res) => {
  res.json(commercial.listMyDevPromos(requireVisitor(req)));
});

publicRouter.post('/dev-promos', (req, res) => {
  res.status(201).json(commercial.submitDevPromo(requireVisitor(req), req.body || {}));
});

publicRouter.patch('/dev-promos/:id', (req, res) => {
  res.json(commercial.resubmitDevPromo(requireVisitor(req), req.params.id, req.body || {}));
});

publicRouter.post('/vendor-inquiries', (req, res) => {
  visitors.requireSameOrigin(req);
  res.status(201).json(commercial.submitVendorInquiry(req.body || {}));
});

publicRouter.post('/pro-ai/demo', (req, res) => {
  res.json(commercial.runProAiDemo(requireVisitor(req), req.body || {}));
});

publicRouter.post('/enterprise/report', (req, res) => {
  visitors.requireSameOrigin(req);
  res.json(commercial.generateEnterpriseReport(req.body || {}));
});

// Admin router (mounted behind requireAdmin + requireSameOrigin + requireCsrf)
const adminRouter = express.Router();
adminRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

adminRouter.get('/', (_req, res) => {
  res.json({
    flags: commercial.getFlags(),
    businessContact: commercial.BUSINESS_CONTACT_EMAIL,
    devPromos: commercial.listAdminDevPromos(),
    sponsors: commercial.listAdminSponsors(),
    vendorInquiries: commercial.listAdminVendorInquiries(),
  });
});

adminRouter.put('/flags', (req, res) => {
  res.json({ flags: commercial.setFlags(req.body || {}) });
});

adminRouter.patch('/dev-promos/:id', (req, res) => {
  res.json(commercial.reviewDevPromo(req.params.id, req.body || {}, req.admin ? req.admin.username : 'admin'));
});

adminRouter.post('/sponsors', (req, res) => {
  res.status(201).json(commercial.createSponsor(req.body || {}, req.admin ? req.admin.username : 'admin'));
});

adminRouter.patch('/sponsors/:id', (req, res) => {
  res.json(commercial.updateSponsor(req.params.id, req.body || {}));
});

adminRouter.patch('/vendor-inquiries/:id', (req, res) => {
  res.json(commercial.updateVendorInquiry(req.params.id, req.body || {}, req.admin ? req.admin.username : 'admin'));
});

module.exports = { publicRouter, adminRouter };
