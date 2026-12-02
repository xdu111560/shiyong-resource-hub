/* From Uiverse.io by amir_6539 - https://uiverse.io/amir_6539/red-duck-82
MIT License, Copyright (c) amir_6539 (Amir_Code_09) */
/* SHIYONG adaptation: CSS-only star movement, event-driven pause control, no animation loop. */
(function () {
  'use strict';
  const field = document.getElementById('home-stars');
  const button = document.getElementById('home-stars-motion');
  if (!field || !button || field.dataset.ready) return;
  field.dataset.ready = 'true';
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const preferenceKey = 'sy.homeStars.paused';
  let manuallyPaused = false;
  let welcomeOpen = false;
  try { manuallyPaused = window.localStorage.getItem(preferenceKey) === '1'; } catch {}

  function sync() {
    const paused = manuallyPaused || reduced.matches || document.hidden || welcomeOpen;
    field.dataset.paused = String(paused);
    button.disabled = reduced.matches;
    button.setAttribute('aria-pressed', String(manuallyPaused || reduced.matches));
    button.textContent = reduced.matches ? '静态星空' : manuallyPaused ? '播放星空' : '暂停星空';
    button.title = reduced.matches ? '已遵循系统的减少动态效果设置' : '仅控制星空，原有方块互动保持不变';
  }
  button.hidden = false;
  button.addEventListener('click', function () {
    manuallyPaused = !manuallyPaused;
    try { window.localStorage.setItem(preferenceKey, manuallyPaused ? '1' : '0'); } catch {}
    sync();
  });
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pageshow', sync);
  window.addEventListener('storage', function (event) {
    if (event.key === preferenceKey) { manuallyPaused = event.newValue === '1'; sync(); }
  });
  reduced.addEventListener('change', sync);
  document.addEventListener('sy-welcome-toggle', function (event) {
    welcomeOpen = Boolean(event.detail && event.detail.open);
    sync();
  });
  sync();
})();
