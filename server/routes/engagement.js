'use strict';
const express = require('express');
const { q } = require('../db');
const visitors = require('../visitors');
const actions = require('../engagement');
const collections = require('../collections');
const { intId } = require('../validate');
const { getPublicResource } = require('../resources');
const { httpError } = require('../errors');
const publicRouter = express.Router();
publicRouter.use(express.json({ limit: '8kb' }));
publicRouter.use((req,res,next) => {
  res.set('Cache-Control','no-store');res.vary('Cookie');next();
});
function identity(req) {
  const current = visitors.getVisitorSession(req);
  if (!current) throw httpError(401,'AUTH_REQUIRED','请先创建或恢复身份');
  if (current.visitor.status !== 'active') throw httpError(403,'VISITOR_BLOCKED','当前身份暂时无法操作');
  if (!['GET','HEAD'].includes(req.method)) { visitors.requireSameOrigin(req);visitors.requireVisitorCsrf(req,current.session); }
  return current.visitor;
}
publicRouter.get('/resources/:id/personal', (req,res) => {
  const visitor = identity(req);const resource = getPublicResource(req.params.id);
  res.json({
    favorite: Boolean(q.get('SELECT 1 FROM visitor_favorites WHERE visitor_id=? AND resource_id=?', visitor.id,resource.id)),
    rating: actions.getRatingSummary(resource.id, visitor.id),
  });
});
publicRouter.get('/resources/:id/rating', (req, res) => {
  const current = visitors.getVisitorSession(req);
  const viewerId = current && current.visitor.status === 'active' ? current.visitor.id : null;
  res.json(actions.getRatingSummary(req.params.id, viewerId));
});
publicRouter.put('/resources/:id/rating', (req, res) => {
  res.json(actions.rateResource(identity(req), req.params.id, req.body && req.body.score));
});
publicRouter.delete('/resources/:id/rating', (req, res) => {
  res.json(actions.unrateResource(identity(req), req.params.id));
});
publicRouter.post('/resources/:id/favorite', (req,res) => res.json(actions.favorite(identity(req),req.params.id,true)));
publicRouter.delete('/resources/:id/favorite', (req,res) => res.json(actions.favorite(identity(req),req.params.id,false)));
publicRouter.post('/resources/:id/reports', (req,res) => res.status(201).json(actions.createReport(identity(req),intId(req.params.id),req.body || {})));
publicRouter.get('/visitor/favorite-ids', (req,res) => res.json(actions.listFavoriteIds(identity(req).id)));
publicRouter.get('/visitor/favorites', (req,res) => res.json(actions.listFavorites(identity(req).id,req.query)));
publicRouter.get('/visitor/reports', (req,res) => res.json(actions.listReports(req.query,identity(req).id)));
publicRouter.get('/visitor/preferences', (req,res) => res.json({ preferences: actions.getPreferences(identity(req).id) }));
publicRouter.put('/visitor/preferences', (req,res) => res.json({ preferences: actions.savePreferences(identity(req), req.body || {}) }));
publicRouter.delete('/visitor/preferences', (req,res) => res.json({ preferences: actions.resetPreferences(identity(req)) }));
publicRouter.get('/visitor/recommendations', (req,res) => res.json(actions.getPersonalRecommendations(identity(req), req.query)));

// R2.5 & R2.6: Named collections (owner-only CRUD + preview) & public read-only share
publicRouter.get('/visitor/collections', (req, res) => res.json(collections.listMyCollections(identity(req))));
publicRouter.post('/visitor/collections', (req, res) => res.status(201).json(collections.createCollection(identity(req), req.body || {})));
publicRouter.patch('/visitor/collections/:id', (req, res) => res.json(collections.updateCollection(identity(req), req.params.id, req.body || {})));
publicRouter.delete('/visitor/collections/:id', (req, res) => res.json(collections.deleteCollection(identity(req), req.params.id)));
publicRouter.post('/visitor/collections/:id/items', (req, res) => res.status(201).json(collections.addCollectionItem(identity(req), req.params.id, req.body && req.body.resourceId)));
publicRouter.delete('/visitor/collections/:id/items/:resourceId', (req, res) => res.json(collections.removeCollectionItem(identity(req), req.params.id, req.params.resourceId)));
publicRouter.put('/visitor/collections/:id/order', (req, res) => res.json(collections.reorderCollectionItems(identity(req), req.params.id, req.body && req.body.resourceIds)));
publicRouter.get('/visitor/collections/:id/preview', (req, res) => res.json(collections.previewCollection(identity(req), req.params.id)));
publicRouter.get('/collections/:slug', (req, res) => res.json(collections.getPublicCollection(req.params.slug)));

const adminRouter = express.Router();
adminRouter.get('/', (req,res) => res.json(actions.listReports(req.query)));
adminRouter.patch('/:id', (req,res) => res.json(actions.reviewReport(req.params.id,req.body || {},req.admin.username)));
module.exports = { publicRouter, adminRouter };
