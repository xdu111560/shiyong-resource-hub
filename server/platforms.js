'use strict';
const { q } = require('./db');
const { fail, normalizeOfficialUrl } = require('./validate');
const LABELS = { windows: 'Windows', android: 'Android', macos: 'macOS', linux: 'Linux', ios: 'iOS' };
function normalizeLinks(value) {
  if (!Array.isArray(value) || value.length > 5) throw fail('平台入口必须是最多5项的列表', 'platformLinks');
  const seen = new Set();
  return value.map(item => {
    if (!item || typeof item.platform !== 'string' || !Object.hasOwn(LABELS, item.platform) || seen.has(item.platform)) throw fail('平台无效或重复', 'platformLinks');
    seen.add(item.platform);
    const url = normalizeOfficialUrl(item.url);
    if (!url) throw fail('请填写每个平台的官方入口', 'platformLinks');
    return { platform: item.platform, url };
  });
}
function linksFor(row) {
  if (row.type !== 'software') return [];
  const links = q.all('SELECT platform,url FROM resource_platforms WHERE resource_id=? ORDER BY position', row.id);
  return links.length ? links : row.platform && row.official_url ? [{ platform: row.platform, url: row.official_url }] : [];
}
function syncLinks(id, links) {
  q.run('DELETE FROM resource_platforms WHERE resource_id=?', id);
  links.forEach((link, i) => q.run('INSERT INTO resource_platforms(resource_id,platform,url,position) VALUES(?,?,?,?)', id, link.platform, link.url, i));
}
module.exports = { LABELS, normalizeLinks, linksFor, syncLinks };
