/* 首页片头：原 Logo 下落弹跳一次（2 秒）。
   复用 /assets/logo.svg 原资产，不做任何绘制、滤镜或透视。 */
(function () {
  'use strict';

  var KEY = 'sy-home-intro-v5';
  var root = document.getElementById('home-intro');
  if (!root) return;

  function seen() {
    try { return sessionStorage.getItem(KEY) === '1'; } catch (err) { return false; }
  }
  function remember() {
    try { sessionStorage.setItem(KEY, '1'); } catch (err) { /* 存储不可用时仍允许退出 */ }
  }
  function reduced() {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (err) { return false; }
  }

  var timers = [];
  var skipped = false;

  function removeIntro() {
    if (root.parentNode) root.parentNode.removeChild(root);
    window.removeEventListener('wheel', onWheel, { passive: true });
    window.removeEventListener('touchstart', onTouchStart, { passive: true });
    window.removeEventListener('touchmove', onTouchMove, { passive: true });
    window.removeEventListener('keydown', onKey, false);
    window.removeEventListener('scroll', onScroll, { passive: true });
    timers.forEach(function (t) { clearTimeout(t); });
    timers = [];
  }

  function skip() {
    if (skipped) return;
    skipped = true;
    remember();
    root.classList.add('is-skip');
    setTimeout(removeIntro, 130);
  }

  function onWheel(e) { if (e.deltaY > 0) skip(); }
  var touchY = 0;
  function onTouchStart(e) { if (e.touches && e.touches[0]) touchY = e.touches[0].clientY; }
  function onTouchMove(e) {
    if (!e.touches || !e.touches[0]) return;
    if (touchY - e.touches[0].clientY > 18) skip();
  }
  function onKey(e) {
    if (e.key === 'PageDown' || e.key === ' ' || e.key === 'Spacebar' ||
        e.key === 'ArrowDown' || e.key === 'Escape' || e.key === 'Esc') skip();
  }
  function onScroll() { if (window.scrollY > 0) skip(); }

  // 免播：reduced motion、已看过、带锚点、已有滚动位置。
  if (reduced() || seen() || window.scrollY > 0 || (location.hash && location.hash !== '#')) {
    root.parentNode.removeChild(root);
    return;
  }

  root.hidden = false;
  try { performance.mark('sy-drop-start'); } catch (err) { /* 忽略 */ }

  var logo = document.getElementById('dropLogo');
  if (logo) {
    logo.addEventListener('animationstart', function () {
      try { performance.mark('sy-drop-anim-start'); window.__dropStart = performance.now(); } catch (err) { /* 忽略 */ }
    }, { once: true });
    logo.addEventListener('animationend', function () {
      if (skipped) return;
      remember();
      try { performance.mark('sy-drop-end'); window.__dropEnd = performance.now(); window.__dropInfo = { duration: Math.round(window.__dropEnd - (window.__dropStart || window.__dropEnd)) }; } catch (err) { /* 忽略 */ }
      timers.push(setTimeout(removeIntro, 60));
    }, { once: true });
  }

  // 同步触发布局后立即启动，避免后台标签页 rAF 被节流。
  void root.offsetWidth;
  root.classList.add('is-run');

  var btn = root.querySelector('[data-intro-skip]');
  if (btn) btn.addEventListener('click', skip);

  window.addEventListener('wheel', onWheel, { passive: true });
  window.addEventListener('touchstart', onTouchStart, { passive: true });
  window.addEventListener('touchmove', onTouchMove, { passive: true });
  window.addEventListener('keydown', onKey, false);
  window.addEventListener('scroll', onScroll, { passive: true });

  // 兜底：动画事件缺失（标签页切回/极端慢机）时也保证退出。
  timers.push(setTimeout(function () {
    if (!skipped) { remember(); removeIntro(); }
  }, 2400));
})();
