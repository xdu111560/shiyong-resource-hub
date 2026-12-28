/* R2.6 公开工具合集只读页面：仅渲染服务端白名单公开字段，零 innerHTML。 */
(function () {
  'use strict';
  const SY = window.SY;
  const { el, resourceCard, formatDate, toast } = SY;
  const root = document.getElementById('collection-root');
  if (!root) return;

  function currentSlug() {
    const parts = window.location.pathname.split('/').filter(Boolean);
    return parts[parts.length - 1] || '';
  }

  function renderUnavailable(message) {
    root.removeAttribute('aria-busy');
    root.textContent = '';
    document.title = '合集不可用 · 拾用';
    root.append(
      el('section', { class: 'empty col-empty-page' }, [
        el('span', { class: 'eyebrow', text: '公开合集' }),
        el('h1', { class: 'big', text: '该收藏夹暂不可用' }),
        el('p', { text: message || '该收藏夹不存在、未公开或已被作者撤回。' }),
        el('div', { class: 'cta-row' }, [
          el('a', { class: 'btn-solid sm', href: '/', text: '返回首页' }),
          el('a', { class: 'btn-line sm', href: '/websites', text: '浏览网站' }),
          el('a', { class: 'btn-line sm', href: '/software', text: '浏览软件' }),
        ]),
      ])
    );
  }

  async function copyShareUrl(url, statusEl) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        const ta = el('textarea', { value: url });
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.append(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      if (statusEl) statusEl.textContent = '合集链接已复制';
      if (toast) toast('合集链接已复制');
    } catch {
      if (statusEl) statusEl.textContent = '复制失败，请手动复制地址栏链接';
    }
  }

  async function shareCollection(col, url, statusEl) {
    if (navigator.share) {
      try {
        await navigator.share({
          title: `${col.title} · 拾用工具合集`,
          text: col.description || `${col.owner.nickname} 分享的 ${col.itemCount} 款实用工具`,
          url,
        });
        if (statusEl) statusEl.textContent = '已调起系统分享';
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    await copyShareUrl(url, statusEl);
  }

  function renderCollection(col) {
    root.removeAttribute('aria-busy');
    root.textContent = '';
    document.title = `${col.title} · 拾用工具合集`;

    const shareUrl = `${window.location.origin}/c/${col.slug}`;
    const shareStatus = el('p', { class: 'col-share-status', role: 'status', 'aria-live': 'polite' });

    const ownerAvatar = SY.visitor && typeof SY.visitor.avatarNode === 'function'
      ? SY.visitor.avatarNode(col.owner, 'sm')
      : null;

    const copyBtn = el('button', { type: 'button', class: 'btn-solid sm', text: '复制链接' });
    copyBtn.addEventListener('click', () => copyShareUrl(shareUrl, shareStatus));

    const sysShareBtn = el('button', { type: 'button', class: 'btn-line sm', text: '系统分享' });
    sysShareBtn.addEventListener('click', () => shareCollection(col, shareUrl, shareStatus));

    const hero = el('section', { class: 'col-public-hero', 'aria-label': '合集信息' }, [
      el('div', { class: 'col-public-meta' }, [
        el('span', { class: 'eyebrow', text: '公开只读合集' }),
        el('span', { class: 'col-count-pill', text: `共 ${col.itemCount} 款有效工具` }),
      ]),
      el('h1', { class: 'col-public-title', text: col.title }),
      col.description ? el('p', { class: 'col-public-desc', text: col.description }) : null,
      el('div', { class: 'col-public-foot' }, [
        el('div', { class: 'col-public-owner' }, [
          ownerAvatar,
          el('span', { text: `整理者：${col.owner.nickname}` }),
          col.updatedAt ? el('span', { class: 'col-updated', text: `更新于 ${formatDate(col.updatedAt)}` }) : null,
        ]),
        el('div', { class: 'col-public-actions' }, [copyBtn, sysShareBtn]),
      ]),
      shareStatus,
    ]);

    root.append(hero);

    if (!col.items || !col.items.length) {
      root.append(
        el('div', { class: 'rankings-empty col-empty-items' }, [
          el('p', { class: 'rankings-empty-title', text: '这个合集里暂时没有可公开展示的工具' }),
          el('p', { class: 'rankings-empty-sub', text: '可能尚未添加工具，或原条目已被下架。' }),
        ])
      );
      return;
    }

    const grid = el('section', { class: 'grid-res col-public-grid', 'aria-label': '合集内工具列表' });
    for (const item of col.items) {
      grid.append(resourceCard(item));
    }
    root.append(grid);
    if (window.SYEffect && typeof window.SYEffect.refresh === 'function') {
      window.SYEffect.refresh(grid);
    }
  }

  async function init() {
    const slug = currentSlug();
    if (!slug) {
      renderUnavailable('缺少合集标识');
      return;
    }
    try {
      const res = await fetch('/api/collections/' + encodeURIComponent(slug), {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const data = await res.json();
      if (!res.ok) {
        renderUnavailable(data.error && data.error.message);
        return;
      }
      renderCollection(data);
    } catch {
      renderUnavailable('暂时无法读取合集内容，请稍后刷新重试。');
    }
  }

  init();
})();
