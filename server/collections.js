'use strict';

const crypto = require('node:crypto');
const { q, transaction } = require('./db');
const { getPublicResource } = require('./resources');
const { intId } = require('./validate');
const { httpError } = require('./errors');

const MAX_COLLECTIONS_PER_VISITOR = 20;
const MAX_ITEMS_PER_COLLECTION = 50;
const SLUG_RE = /^[a-f0-9]{16}$/;

function cleanText(raw, maxLen, fieldLabel, { required = false } = {}) {
  if (raw === undefined || raw === null) {
    if (required) throw httpError(400, 'INVALID_INPUT', `${fieldLabel}不能为空`);
    return '';
  }
  if (typeof raw !== 'string') throw httpError(400, 'INVALID_INPUT', `${fieldLabel}格式无效`);
  const val = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (required && !val) throw httpError(400, 'INVALID_INPUT', `${fieldLabel}不能为空`);
  if (val.length > maxLen) throw httpError(400, 'INVALID_INPUT', `${fieldLabel}不能超过 ${maxLen} 个字符`);
  return val;
}

function generateSlug() {
  for (let i = 0; i < 8; i += 1) {
    const slug = crypto.randomBytes(8).toString('hex');
    if (!q.get('SELECT 1 FROM visitor_collections WHERE slug = ?', slug)) return slug;
  }
  return crypto.randomBytes(8).toString('hex');
}

function requireOwnedCollection(visitorId, collectionId) {
  const id = intId(collectionId);
  const row = q.get('SELECT * FROM visitor_collections WHERE id = ?', id);
  if (!row || Number(row.visitor_id) !== Number(visitorId)) {
    throw httpError(404, 'COLLECTION_NOT_FOUND', '收藏夹不存在或无权操作');
  }
  return row;
}

function formatPublicOwner(visitorRow) {
  if (!visitorRow) return { nickname: '拾用用户', avatarKind: 'builtin', avatarKey: 'orbit', avatarUrl: null };
  const avatarKind = visitorRow.avatar_kind === 'upload' && visitorRow.avatar_file ? 'upload' : 'builtin';
  return {
    nickname: visitorRow.nickname || '拾用用户',
    avatarKind,
    avatarKey: visitorRow.avatar_key || 'orbit',
    avatarUrl: avatarKind === 'upload' ? `/media/visitors/${visitorRow.avatar_file}` : null,
  };
}

function loadCollectionItems(collectionId, { includeUnavailable = false } = {}) {
  const rows = q.all(
    `SELECT ci.resource_id, ci.position, ci.added_at, r.name AS raw_name, r.status, r.deleted_at
       FROM visitor_collection_items ci
       LEFT JOIN resources r ON r.id = ci.resource_id
      WHERE ci.collection_id = ?
      ORDER BY ci.position ASC, ci.added_at ASC, ci.resource_id ASC`,
    collectionId
  );
  const items = [];
  for (const row of rows) {
    const isPub = row.status === 'published' && !row.deleted_at;
    if (isPub) {
      try {
        const { description, ...pub } = getPublicResource(row.resource_id);
        items.push({ ...pub, available: true, position: row.position, addedAt: row.added_at });
        continue;
      } catch {
        /* fallback to unavailable */
      }
    }
    if (includeUnavailable) {
      items.push({
        id: Number(row.resource_id),
        name: row.raw_name || '已下架资源',
        available: false,
        position: row.position,
        addedAt: row.added_at,
      });
    }
  }
  return items;
}

function serializeOwnerCollection(row) {
  const items = loadCollectionItems(row.id, { includeUnavailable: true });
  const availableCount = items.filter((x) => x.available).length;
  return {
    id: Number(row.id),
    slug: row.slug,
    sharePath: `/c/${row.slug}`,
    title: row.title,
    description: row.description || '',
    privateNote: row.private_note || '',
    isPublic: Boolean(row.is_public),
    publishedAt: row.published_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    itemCount: items.length,
    availableCount,
    items,
  };
}

function serializePublicPayload(row, ownerRow) {
  const items = loadCollectionItems(row.id, { includeUnavailable: false });
  return {
    slug: row.slug,
    sharePath: `/c/${row.slug}`,
    title: row.title,
    description: row.description || '',
    publishedAt: row.published_at || null,
    updatedAt: row.updated_at,
    owner: formatPublicOwner(ownerRow),
    itemCount: items.length,
    items,
  };
}

function listMyCollections(visitor) {
  const rows = q.all(
    'SELECT * FROM visitor_collections WHERE visitor_id = ? ORDER BY updated_at DESC, id DESC',
    visitor.id
  );
  return {
    total: rows.length,
    limit: MAX_COLLECTIONS_PER_VISITOR,
    items: rows.map(serializeOwnerCollection),
  };
}

function createCollection(visitor, payload = {}) {
  const title = cleanText(payload.title, 40, '收藏夹名称', { required: true });
  const description = cleanText(payload.description, 200, '公开简介');
  const privateNote = cleanText(payload.privateNote, 200, '私密备注');

  return transaction(() => {
    const count = q.get('SELECT COUNT(*) AS c FROM visitor_collections WHERE visitor_id = ?', visitor.id).c;
    if (count >= MAX_COLLECTIONS_PER_VISITOR) {
      throw httpError(400, 'COLLECTION_LIMIT', `最多可创建 ${MAX_COLLECTIONS_PER_VISITOR} 个收藏夹`);
    }
    const slug = generateSlug();
    const now = new Date().toISOString();
    const info = q.run(
      `INSERT INTO visitor_collections (visitor_id, slug, title, description, private_note, is_public, published_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
      visitor.id,
      slug,
      title,
      description,
      privateNote,
      now,
      now
    );
    const created = q.get('SELECT * FROM visitor_collections WHERE id = ?', info.lastInsertRowid);
    return serializeOwnerCollection(created);
  });
}

function updateCollection(visitor, collectionId, payload = {}) {
  return transaction(() => {
    const existing = requireOwnedCollection(visitor.id, collectionId);
    const title = payload.title !== undefined
      ? cleanText(payload.title, 40, '收藏夹名称', { required: true })
      : existing.title;
    const description = payload.description !== undefined
      ? cleanText(payload.description, 200, '公开简介')
      : existing.description;
    const privateNote = payload.privateNote !== undefined
      ? cleanText(payload.privateNote, 200, '私密备注')
      : existing.private_note;
    const nextPublic = payload.isPublic !== undefined ? (payload.isPublic ? 1 : 0) : existing.is_public;
    const now = new Date().toISOString();
    let publishedAt = existing.published_at;
    if (nextPublic === 1 && existing.is_public === 0) publishedAt = now;
    if (nextPublic === 0) publishedAt = null;

    q.run(
      `UPDATE visitor_collections
          SET title = ?, description = ?, private_note = ?, is_public = ?, published_at = ?, updated_at = ?
        WHERE id = ? AND visitor_id = ?`,
      title,
      description,
      privateNote,
      nextPublic,
      publishedAt,
      now,
      existing.id,
      visitor.id
    );
    const updated = q.get('SELECT * FROM visitor_collections WHERE id = ?', existing.id);
    return serializeOwnerCollection(updated);
  });
}

function deleteCollection(visitor, collectionId) {
  return transaction(() => {
    const existing = requireOwnedCollection(visitor.id, collectionId);
    q.run('DELETE FROM visitor_collections WHERE id = ? AND visitor_id = ?', existing.id, visitor.id);
    return { deleted: true, id: Number(existing.id) };
  });
}

function addCollectionItem(visitor, collectionId, rawResourceId) {
  const resourceId = intId(rawResourceId);
  return transaction(() => {
    const existing = requireOwnedCollection(visitor.id, collectionId);
    getPublicResource(resourceId); // must be published & not deleted
    const already = q.get(
      'SELECT 1 FROM visitor_collection_items WHERE collection_id = ? AND resource_id = ?',
      existing.id,
      resourceId
    );
    if (!already) {
      const cnt = q.get('SELECT COUNT(*) AS c FROM visitor_collection_items WHERE collection_id = ?', existing.id).c;
      if (cnt >= MAX_ITEMS_PER_COLLECTION) {
        throw httpError(400, 'COLLECTION_ITEM_LIMIT', `单个收藏夹最多添加 ${MAX_ITEMS_PER_COLLECTION} 款工具`);
      }
      const maxPos = q.get('SELECT COALESCE(MAX(position), -1) AS m FROM visitor_collection_items WHERE collection_id = ?', existing.id).m;
      const now = new Date().toISOString();
      q.run(
        `INSERT INTO visitor_collection_items (collection_id, resource_id, position, added_at)
         VALUES (?, ?, ?, ?)`,
        existing.id,
        resourceId,
        Number(maxPos) + 1,
        now
      );
      q.run('UPDATE visitor_collections SET updated_at = ? WHERE id = ?', now, existing.id);
    }
    const updated = q.get('SELECT * FROM visitor_collections WHERE id = ?', existing.id);
    return serializeOwnerCollection(updated);
  });
}

function removeCollectionItem(visitor, collectionId, rawResourceId) {
  const resourceId = intId(rawResourceId);
  return transaction(() => {
    const existing = requireOwnedCollection(visitor.id, collectionId);
    q.run(
      'DELETE FROM visitor_collection_items WHERE collection_id = ? AND resource_id = ?',
      existing.id,
      resourceId
    );
    const remaining = q.all(
      'SELECT resource_id FROM visitor_collection_items WHERE collection_id = ? ORDER BY position ASC, added_at ASC',
      existing.id
    );
    remaining.forEach((row, idx) => {
      q.run(
        'UPDATE visitor_collection_items SET position = ? WHERE collection_id = ? AND resource_id = ?',
        idx,
        existing.id,
        row.resource_id
      );
    });
    const now = new Date().toISOString();
    q.run('UPDATE visitor_collections SET updated_at = ? WHERE id = ?', now, existing.id);
    const updated = q.get('SELECT * FROM visitor_collections WHERE id = ?', existing.id);
    return serializeOwnerCollection(updated);
  });
}

function reorderCollectionItems(visitor, collectionId, rawIds) {
  if (!Array.isArray(rawIds) || rawIds.length > MAX_ITEMS_PER_COLLECTION) {
    throw httpError(400, 'INVALID_ORDER', '排序列表格式无效');
  }
  const orderedIds = [...new Set(rawIds.map((x) => intId(x)))];
  return transaction(() => {
    const existing = requireOwnedCollection(visitor.id, collectionId);
    const currentRows = q.all(
      'SELECT resource_id FROM visitor_collection_items WHERE collection_id = ? ORDER BY position ASC, added_at ASC',
      existing.id
    );
    const currentSet = new Set(currentRows.map((r) => Number(r.resource_id)));
    const finalOrder = [];
    for (const rid of orderedIds) {
      if (currentSet.has(rid)) finalOrder.push(rid);
    }
    for (const row of currentRows) {
      const rid = Number(row.resource_id);
      if (!finalOrder.includes(rid)) finalOrder.push(rid);
    }
    finalOrder.forEach((rid, idx) => {
      q.run(
        'UPDATE visitor_collection_items SET position = ? WHERE collection_id = ? AND resource_id = ?',
        idx,
        existing.id,
        rid
      );
    });
    const now = new Date().toISOString();
    q.run('UPDATE visitor_collections SET updated_at = ? WHERE id = ?', now, existing.id);
    const updated = q.get('SELECT * FROM visitor_collections WHERE id = ?', existing.id);
    return serializeOwnerCollection(updated);
  });
}

function previewCollection(visitor, collectionId) {
  const existing = requireOwnedCollection(visitor.id, collectionId);
  const ownerRow = q.get(
    'SELECT nickname, avatar_kind, avatar_key, avatar_file FROM visitors WHERE id = ?',
    visitor.id
  );
  return {
    preview: true,
    isPublic: Boolean(existing.is_public),
    publicView: serializePublicPayload(existing, ownerRow),
  };
}

function getPublicCollection(rawSlug) {
  const slug = String(rawSlug || '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) {
    throw httpError(404, 'COLLECTION_NOT_FOUND', '该收藏夹不存在、未公开或已被作者撤回');
  }
  const row = q.get(
    `SELECT c.*, v.nickname, v.avatar_kind, v.avatar_key, v.avatar_file, v.status AS owner_status
       FROM visitor_collections c
       JOIN visitors v ON v.id = c.visitor_id
      WHERE c.slug = ? AND c.is_public = 1 AND v.status = 'active'`,
    slug
  );
  if (!row) {
    throw httpError(404, 'COLLECTION_NOT_FOUND', '该收藏夹不存在、未公开或已被作者撤回');
  }
  return serializePublicPayload(row, row);
}

module.exports = {
  MAX_COLLECTIONS_PER_VISITOR,
  MAX_ITEMS_PER_COLLECTION,
  listMyCollections,
  createCollection,
  updateCollection,
  deleteCollection,
  addCollectionItem,
  removeCollectionItem,
  reorderCollectionItems,
  previewCollection,
  getPublicCollection,
};
