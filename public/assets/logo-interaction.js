/* SHIYONG logo: bounded, event-driven pointer response; no idle animation loop. */
(function () {
  'use strict';
  window.__SY_LOGO_BUNDLED__ = true;

  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const clamp = (value) => Math.max(-1, Math.min(1, value));

  function init() {
    document.querySelectorAll('header[data-nav] .brand, header.nav .brand').forEach((link) => {
      const image = link.querySelector(':scope > img');
      if (!image || link.dataset.logoReady) return;
      link.dataset.logoReady = 'true';
      link.classList.add('sy-logo-link');

      const visual = document.createElement('span');
      visual.className = 'sy-logo-visual';
      image.before(visual);
      visual.append(image);

      let frame = 0;
      let point = null;
      const enabled = () => finePointer.matches && !reducedMotion.matches;

      function reset() {
        if (frame) window.cancelAnimationFrame(frame);
        frame = 0;
        point = null;
        link.removeAttribute('data-logo-active');
        visual.removeAttribute('style');
      }

      function paint() {
        frame = 0;
        if (!point || !enabled() || document.hidden) return reset();
        // The link itself never transforms, so the hit area and measured geometry stay stable.
        const rect = link.getBoundingClientRect();
        if (!rect.width || !rect.height) return reset();
        const x = clamp((point.x - rect.left) / rect.width * 2 - 1);
        const y = clamp((point.y - rect.top) / rect.height * 2 - 1);
        visual.style.setProperty('--sy-logo-x', `${(x * 1.5).toFixed(2)}px`);
        visual.style.setProperty('--sy-logo-y', `${(y * 1.25 - .75).toFixed(2)}px`);
        visual.style.setProperty('--sy-logo-rx', `${(-y * 6).toFixed(2)}deg`);
        visual.style.setProperty('--sy-logo-ry', `${(x * 7).toFixed(2)}deg`);
        visual.style.setProperty('--sy-logo-light-x', `${((x + 1) * 50).toFixed(1)}%`);
        visual.style.setProperty('--sy-logo-light-y', `${((y + 1) * 50).toFixed(1)}%`);
        link.setAttribute('data-logo-active', '');
      }

      function move(event) {
        if (!enabled() || event.pointerType === 'touch') return;
        point = { x: event.clientX, y: event.clientY };
        if (!frame) frame = window.requestAnimationFrame(paint);
      }

      link.addEventListener('pointerenter', move, { passive: true });
      link.addEventListener('pointermove', move, { passive: true });
      link.addEventListener('pointerleave', reset, { passive: true });
      link.addEventListener('pointercancel', reset, { passive: true });
      window.addEventListener('blur', reset);
      window.addEventListener('pagehide', reset);
      window.addEventListener('resize', reset, { passive: true });
      window.addEventListener('scroll', reset, { passive: true });
      document.addEventListener('visibilitychange', reset);
      finePointer.addEventListener('change', reset);
      reducedMotion.addEventListener('change', reset);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
