(function () {
  'use strict';

  const deck = document.getElementById('hero-spotlight');
  if (!deck || !window.SY) return;

  const SY = window.SY;
  const listEl = document.getElementById('spot-list');
  const countEl = document.getElementById('spot-count');
  const statsEl = document.getElementById('spot-stats');
  const moreEl = document.getElementById('spot-more');
  const shuffleBtn = document.getElementById('spot-shuffle');
  const cmdBtn = document.getElementById('spot-cmd');
  const tabs = Array.from(deck.querySelectorAll('.spot-tab'));

  const TABS = {
    featured: {
      url: '/api/resources?featured=1&pageSize=12&sort=updated',
      moreHref: '#featured',
      moreText: '全部精选 →',
    },
    ai: {
      url: '/api/resources?topic=ai&pageSize=12&sort=updated',
      moreHref: '/?topic=ai',
      moreText: 'AI 合集 →',
    },
    website: {
      url: '/api/resources?type=website&pageSize=12&sort=updated',
      moreHref: '/websites',
      moreText: '网站目录 →',
    },
    software: {
      url: '/api/resources?type=software&pageSize=12&sort=updated',
      moreHref: '/software',
      moreText: '软件目录 →',
    },
  };

  const PAGE_SIZE = 3;
  const cache = Object.create(null);
  const offsets = Object.create(null);
  let activeTab = 'featured';
  let seq = 0;

  function text(v, fb) {
    return typeof v === 'string' && v.trim() ? v.trim() : fb;
  }

  function badgeLabel(item) {
    if (!item) return { label: '', isWeb: false };
    if (item.type === 'website') {
      const cat = item.category && item.category.name;
      return { label: cat || '网站', isWeb: true };
    }
    const map = { windows: 'Win', macos: 'macOS', linux: 'Linux', android: 'Android', ios: 'iOS' };
    if (Array.isArray(item.platformLinks) && item.platformLinks.length > 1) {
      return { label: item.platformLinks.length + ' 平台', isWeb: false };
    }
    const p = item.platform && map[item.platform];
    return { label: p || '软件', isWeb: false };
  }

  function arrowSvg() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'spot-arrow');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M4.5 11.5L11.5 4.5M6 4.5H11.5V10');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.6');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    return svg;
  }

  function renderLoading() {
    if (!listEl) return;
    listEl.setAttribute('aria-busy', 'true');
    listEl.textContent = '';
    for (let i = 0; i < PAGE_SIZE; i += 1) {
      listEl.appendChild(SY.el('div', { class: 'spot-skel', 'aria-hidden': 'true' }));
    }
  }

  function renderItems(items, offset) {
    if (!listEl) return;
    listEl.setAttribute('aria-busy', 'false');
    listEl.textContent = '';
    if (!items || !items.length) {
      listEl.appendChild(SY.el('p', { class: 'spot-empty', text: '暂无可展示的工具' }));
      return;
    }
    const len = items.length;
    const start = ((offset || 0) % len + len) % len;
    const picked = [];
    for (let i = 0; i < Math.min(PAGE_SIZE, len); i += 1) {
      picked.push(items[(start + i) % len]);
    }
    const frag = document.createDocumentFragment();
    picked.forEach(function (item) {
      const id = String(item.id);
      const name = text(item.name || item.title, '未命名工具');
      const desc = text(item.summary, '点击查看用途介绍与官方入口');
      const badge = badgeLabel(item);
      const img = SY.iconImage(item, 'spot-icon-img', 28);
      const row = SY.el(
        'a',
        {
          class: 'spot-item',
          href: '/resources/' + encodeURIComponent(id),
          draggable: 'false',
        },
        [
          SY.el('span', { class: 'spot-icon' }, [img]),
          SY.el('span', { class: 'spot-copy' }, [
            SY.el('span', { class: 'spot-row-top' }, [
              SY.el('span', { class: 'spot-name', text: name }),
              badge.label
                ? SY.el('span', {
                    class: 'spot-tag' + (badge.isWeb ? ' is-web' : ''),
                    text: badge.label,
                  })
                : null,
            ].filter(Boolean)),
            SY.el('p', { class: 'spot-desc', text: desc }),
          ]),
          arrowSvg(),
        ]
      );
      frag.appendChild(row);
    });
    listEl.appendChild(frag);
  }

  function loadTab(key) {
    const spec = TABS[key];
    if (!spec) return;
    activeTab = key;
    tabs.forEach(function (btn) {
      const on = btn.dataset.spotTab === key;
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.setAttribute('tabindex', on ? '0' : '-1');
    });
    if (moreEl) {
      moreEl.href = spec.moreHref;
      moreEl.textContent = spec.moreText;
    }
    if (cache[key]) {
      renderItems(cache[key], offsets[key] || 0);
      return;
    }
    const reqId = ++seq;
    renderLoading();
    SY.api(spec.url)
      .then(function (data) {
        const items = (data && Array.isArray(data.items) ? data.items : []).filter(Boolean);
        cache[key] = items;
        if (offsets[key] == null) {
          offsets[key] = key === 'featured' && items.length >= PAGE_SIZE * 2 ? PAGE_SIZE : 0;
        }
        if (reqId === seq && activeTab === key) {
          renderItems(items, offsets[key]);
        }
      })
      .catch(function () {
        if (reqId === seq && activeTab === key && listEl) {
          listEl.setAttribute('aria-busy', 'false');
          listEl.textContent = '';
          listEl.appendChild(SY.el('p', { class: 'spot-empty', text: '读取稍慢，请直接搜索或切换分类' }));
        }
      });
  }

  function loadTotals() {
    Promise.all([
      SY.api('/api/resources?type=website&pageSize=1'),
      SY.api('/api/resources?type=software&pageSize=1'),
    ])
      .then(function (res) {
        const webTotal = Number(res[0] && res[0].total) || 0;
        const softTotal = Number(res[1] && res[1].total) || 0;
        const sum = webTotal + softTotal;
        if (countEl && sum > 0) {
          countEl.textContent = sum + ' 款已收录';
        }
        if (statsEl && sum > 0) {
          statsEl.textContent = '';
          statsEl.appendChild(SY.el('a', { href: '/websites', text: webTotal + ' 网站' }));
          statsEl.appendChild(SY.el('span', { class: 'spot-sep', 'aria-hidden': 'true', text: '·' }));
          statsEl.appendChild(SY.el('a', { href: '/software', text: softTotal + ' 软件' }));
        }
      })
      .catch(function () {});
  }

  tabs.forEach(function (btn, idx) {
    btn.addEventListener('click', function () {
      loadTab(btn.dataset.spotTab);
    });
    btn.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const next = tabs[(idx + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      next.focus();
      loadTab(next.dataset.spotTab);
    });
  });

  if (shuffleBtn) {
    shuffleBtn.addEventListener('click', function () {
      const items = cache[activeTab];
      shuffleBtn.classList.remove('is-spinning');
      void shuffleBtn.offsetWidth;
      shuffleBtn.classList.add('is-spinning');
      setTimeout(function () { shuffleBtn.classList.remove('is-spinning'); }, 340);
      if (items && items.length > PAGE_SIZE) {
        offsets[activeTab] = ((offsets[activeTab] || 0) + PAGE_SIZE) % items.length;
        renderItems(items, offsets[activeTab]);
      } else {
        loadTab(activeTab);
      }
    });
  }

  if (cmdBtn) {
    cmdBtn.addEventListener('click', function () {
      const navTrigger = document.querySelector('.nav-search-btn');
      if (navTrigger) {
        navTrigger.click();
      } else {
        const input = document.getElementById('home-q');
        if (input) input.focus();
      }
    });
  }

  // Subtle cursor-tracked glass rim highlight (desktop fine pointer only)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  if (matchMedia('(hover: hover) and (pointer: fine)').matches && !reduced.matches) {
    deck.addEventListener('pointermove', function (e) {
      const r = deck.getBoundingClientRect();
      deck.style.setProperty('--spot-x', (e.clientX - r.left).toFixed(1) + 'px');
      deck.style.setProperty('--spot-y', (e.clientY - r.top).toFixed(1) + 'px');
      deck.classList.add('is-hovered');
    });
    deck.addEventListener('pointerleave', function () {
      deck.classList.remove('is-hovered');
    });
  }

  // Only fetch when visible (skips wasted requests on mobile where the desktop widget is hidden)
  const desktopMq = matchMedia('(min-width: 1081px)');
  let started = false;
  function initIfDesktop() {
    if (started || !desktopMq.matches) return;
    started = true;
    loadTab('featured');
    loadTotals();
  }
  initIfDesktop();
  desktopMq.addEventListener('change', initIfDesktop);
})();
