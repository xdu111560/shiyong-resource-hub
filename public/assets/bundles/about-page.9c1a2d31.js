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
