/* From Uiverse.io by amir_6539 - https://uiverse.io/amir_6539/red-duck-82
MIT License, Copyright (c) amir_6539 (Amir_Code_09) */
/* SHIYONG adaptation: CSS-only star movement, event-driven pause control, no animation loop. */
(function () {
  'use strict';
  const field = document.getElementById('home-stars');
  if (!field || field.dataset.ready) return;
  field.dataset.ready = 'true';
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const preferenceKey = 'sy.homeStars.paused';
  let welcomeOpen = false;
  // Retire the manual-pause preference so old visits also animate normally.
  try { window.localStorage.removeItem(preferenceKey); } catch {}

  function sync() {
    const paused = reduced.matches || document.hidden || welcomeOpen;
    field.dataset.paused = String(paused);
  }
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pageshow', sync);
  reduced.addEventListener('change', sync);
  document.addEventListener('sy-welcome-toggle', function (event) {
    welcomeOpen = Boolean(event.detail && event.detail.open);
    sync();
  });
  sync();
})();
