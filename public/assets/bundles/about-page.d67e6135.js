/* sy-editorial-cards.js */
/* SHIYONG editorial cards: visibility-aware CSS motion and an accessible form anchor. */
(function () {
  'use strict';
  function visibility() { document.documentElement.toggleAttribute('data-sy-cards-hidden', document.hidden); }
  document.addEventListener('visibilitychange', visibility);
  visibility();
  const card = document.querySelector('.sy-cyber-container');
  if (card) card.addEventListener('click', function (event) {
    const field = document.getElementById('sub-name');
    if (!field) return;
    event.preventDefault();
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  });
})();
;
/* about-stats.js */
/* 关于页：读取真实公开计数填充站点概览卡（不写死数字）。 */
(function () {
  'use strict';
  const totalEl = document.getElementById('about-stat-total');
  const webEl = document.getElementById('about-stat-web');
  const swEl = document.getElementById('about-stat-sw');
  if (!totalEl && !webEl && !swEl) return;
  const { api } = window.SY || {};
  if (typeof api !== 'function') return;

  Promise.all([
    api('/api/resources?type=website&pageSize=1'),
    api('/api/resources?type=software&pageSize=1'),
  ])
    .then(([web, sw]) => {
      const w = Number(web && web.total) || 0;
      const s = Number(sw && sw.total) || 0;
      if (totalEl) totalEl.textContent = String(w + s);
      if (webEl) webEl.textContent = String(w);
      if (swEl) swEl.textContent = String(s);
    })
    .catch(() => {
      /* 保持初始短横线 */
    });
})();
