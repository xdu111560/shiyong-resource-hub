/* Card design: "odd-fly-66" by Pravins01 — Uiverse.io — https://uiverse.io/Pravins01/odd-fly-66 */
/* Reused under Uiverse's terms; layout adapted for the SHIYONG resource grid. */
/* From Uiverse.io by Pravins01 - https://uiverse.io/Pravins01/odd-fly-66
   MIT License, Copyright (c) gharsh11032000, gharsh11032000 (Harsh Gupta), Pravins01 */
(function () {
  'use strict';

  // Homepage only: every other page leaves this script side-effect free.
  const grid = document.getElementById('featured-grid');
  if (!grid) return;
  if (!window.SY) return;

  const SY = window.SY;
  const section = document.getElementById('featured');
  const note = document.getElementById('featured-note');
  const FEATURED_PATH = '/api/resources?featured=1&pageSize=6&sort=updated';
  const FALLBACK_PATH = '/api/resources?pageSize=6&sort=updated';
  const MAX_CARDS = 6;

  const PRICING = {
    free: '免费',
    freemium: '基础免费 · 含付费项',
    paid: '付费',
    unknown: '费用待核验',
  };
  const VERIFY = {
    verified: '已核验',
    partial: '部分核验',
    pending: '待核验',
  };

  function text(value, fallback) {
    return typeof value === 'string' && value.trim() ? value : fallback;
  }

  function card(item) {
    const id = String(item && item.id);
    const href = '/resources/' + encodeURIComponent(id);
    const name = text(item && (item.name || item.title), '未命名资源');
    const typeLabel = item && item.type === 'website' ? '网站' : '软件';
    const category = text(item && item.category && item.category.name, '未分类');
    const pricing = PRICING[(item && item.pricing && item.pricing.type) || 'unknown'] || PRICING.unknown;
    const verify = VERIFY[(item && item.verificationState) || 'pending'] || VERIFY.pending;
    const count = Number(item && item.commentCount) || 0;

    const main = SY.el('a', { class: 'sy-neon-card-main', href: href, draggable: 'false' }, [
      SY.el('span', { class: 'sy-neon-card-head' }, [
        SY.el('span', { class: 'sy-neon-card-icon' }, [SY.iconImage(item, 'sy-neon-card-icon-img', 40)]),
        SY.el('span', { class: 'sy-neon-card-tags' }, [
          SY.el('span', { class: 'sy-neon-card-badge', text: typeLabel }),
          SY.el('span', { class: 'sy-neon-card-cat', text: category }),
        ]),
      ]),
      SY.el('h3', { class: 'sy-neon-card-title', text: name }),
      SY.el('p', { class: 'sy-neon-card-summary', text: text(item && item.summary, '暂无简介') }),
      SY.el('span', { class: 'sy-neon-card-meta' }, [
        SY.el('span', { class: 'sy-neon-card-price', text: pricing }),
        SY.el('span', { class: 'sy-neon-card-verify', text: verify }),
      ]),
    ]);

    // The comments entry is a SIBLING of the main link — never a nested anchor.
    const comments = SY.el(
      'a',
      {
        class: 'sy-neon-card-comments',
        href: href + '#comments',
        'aria-label': '查看《' + name + '》的留言',
      },
      [
        SY.el('span', { 'aria-hidden': 'true', text: '💬' }),
        SY.el('span', { text: count > 0 ? '留言 · ' + count : '留言' }),
      ]
    );

    return SY.el('article', { class: 'sy-neon-card sy-neon-resource', dataset: { resId: id } }, [
      main,
      comments,
    ]);
  }

  function render(items, usedFallback) {
    grid.textContent = '';
    if (!items.length) {
      grid.setAttribute('aria-busy', 'false');
      if (section) section.hidden = true;
      return;
    }
    const fragment = document.createDocumentFragment();
    items.slice(0, MAX_CARDS).forEach(function (item) {
      fragment.appendChild(card(item));
    });
    grid.appendChild(fragment);
    grid.setAttribute('aria-busy', 'false');
    if (note) {
      note.textContent = usedFallback
        ? '精选暂未开放，先看最近更新'
        : '从资源库中挑选，点开看用途、费用与留言';
    }
    if (section) section.hidden = false;
  }

  function load() {
    SY.api(FEATURED_PATH)
      .then(function (data) {
        const featured = (data && Array.isArray(data.items) ? data.items : []).filter(Boolean);
        if (featured.length) return render(featured, false);
        return SY.api(FALLBACK_PATH).then(function (fallback) {
          const items = fallback && Array.isArray(fallback.items) ? fallback.items.filter(Boolean) : [];
          render(items, true);
        });
      })
      .catch(function () {
        // Keep the section out of the page and stop the busy state; no fake content.
        grid.setAttribute('aria-busy', 'false');
        if (section) section.hidden = true;
      });
  }

  load();
})();