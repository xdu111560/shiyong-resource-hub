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

  function platformLabelFor(item) {
    if (!item || !item.platform) return '';
    const map = { android: 'Android', windows: 'Windows', macos: 'macOS', linux: 'Linux', ios: 'iOS' };
    if (Array.isArray(item.platformLinks) && item.platformLinks.length) {
      return item.platformLinks.map(function (x) { return map[x.platform] || x.platform; }).join(' / ');
    }
    return map[item.platform] || item.platform;
  }

  function card(item) {
    const id = String(item && item.id);
    const href = '/resources/' + encodeURIComponent(id);
    const name = text(item && (item.name || item.title), '未命名资源');
    const typeLabel = item && item.type === 'website' ? '网站' : '软件';
    const platformLabel = platformLabelFor(item);
    const category = text(item && item.category && item.category.name, '未分类');
    const pricing = PRICING[(item && item.pricing && item.pricing.type) || 'unknown'] || PRICING.unknown;
    const state = (item && item.verificationState) || 'pending';
    const verify = VERIFY[state] || VERIFY.pending;
    const count = Number(item && item.commentCount) || 0;
    const img = SY.iconImage(item, 'sy-neon-card-icon-img', 44);

    // Unified R7 info hierarchy: icon + title + 2-line purpose first; platform, fee, category, verify second.
    const main = SY.el('a', { class: 'sy-neon-card-main res-link', href: href, draggable: 'false' }, [
      SY.el('span', { class: 'sy-neon-card-head' }, [
        SY.el('span', { class: 'sy-neon-card-icon res-icon' }, [img]),
        SY.el('span', { class: 'sy-neon-card-title-wrap' }, [
          SY.el('h3', { class: 'sy-neon-card-title', text: name }),
          SY.el('span', { class: 'sy-neon-card-badge', text: typeLabel }),
        ]),
      ]),
      SY.el('p', { class: 'sy-neon-card-summary', text: text(item && item.summary, '暂无简介') }),
      SY.el('span', { class: 'sy-neon-card-meta' }, [
        platformLabel ? SY.el('span', { class: 'badge platform', text: platformLabel, title: platformLabel }) : null,
        SY.el('span', { class: 'sy-neon-card-price', text: pricing }),
        SY.el('span', { class: 'sy-neon-card-cat', text: category }),
        SY.el('span', { class: 'sy-neon-card-verify res-verify is-' + state, text: verify }),
      ]),
    ]);

    // Sibling comment link (when present) and sibling top-right favorite button.
    const comments = count > 0
      ? SY.el(
          'a',
          {
            class: 'sy-neon-card-comments',
            href: href + '#comments',
            'aria-label': '查看《' + name + '》的留言',
          },
          [
            SY.svgIcon ? SY.svgIcon('message', 13, 'res-comments-svg') : SY.el('span', { 'aria-hidden': 'true', text: '💬' }),
            SY.el('span', { text: '留言 · ' + count }),
          ]
        )
      : null;

    const article = SY.el('article', { class: 'sy-neon-card sy-neon-resource', dataset: { resId: id } }, [
      main,
      comments,
    ].filter(Boolean));
    if (SY.applyBrandTint) SY.applyBrandTint(article, img);
    if (SY.library && typeof SY.library.bindFavoriteButton === 'function') {
      const save = SY.el('button', {
        class: 'quick-save',
        type: 'button',
        'aria-pressed': 'false',
        'aria-label': '收藏 ' + name,
      });
      SY.library.bindFavoriteButton(save, item.id, name);
      article.append(save);
    }
    return article;
  }

  function render(items) {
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
    if (window.SYEffect) window.SYEffect.refresh(grid);
    if (note) {
      note.textContent = '编辑推荐';
    }
    if (section) section.hidden = false;
  }

  function load() {
    SY.api(FEATURED_PATH)
      .then(function (data) {
        const featured = (data && Array.isArray(data.items) ? data.items : []).filter(Boolean);
        render(featured);
      })
      .catch(function () {
        // Keep the section out of the page and stop the busy state; no fake content.
        grid.setAttribute('aria-busy', 'false');
        if (section) section.hidden = true;
      });
  }

  load();
})();