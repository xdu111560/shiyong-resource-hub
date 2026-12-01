/* 首页开场：Anime.js 时间线驱动描边/填充，粒子和光束为原生适配层。 */
(function () {
  'use strict';

  var KEY = 'sy-home-intro-v4';
  var root = document.getElementById('home-intro');
  if (!root) return;

  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var seen = false;
  try { seen = window.sessionStorage.getItem(KEY) === '1'; } catch (err) { seen = false; }
  var hash = window.location.hash;
  var scrolled = window.scrollY > 0;

  if (reduce || seen || (hash && hash !== '#') || scrolled) {
    root.parentNode && root.parentNode.removeChild(root);
    return;
  }

  try { window.sessionStorage.setItem(KEY, '1'); } catch (err) { /* 存储不可用时照常播放 */ }

  var stage = root.querySelector('.intro-stage');
  var wrap = root.querySelector('#introLogo');
  var outline = root.querySelector('#introOutline');
  var layers = [].slice.call(root.querySelectorAll('.logo-layer'));
  var beams = [].slice.call(root.querySelectorAll('.beam-line'));
  var glow = root.querySelector('.intro-glow');
  var skipBtn = root.querySelector('[data-intro-skip]');
  var canvas = root.querySelector('#introParticles');

  try { performance.mark('sy-intro-start'); } catch (err) { /* 旧浏览器忽略 */ }
  root.hidden = false;
  root.classList.add('is-run');

  var timers = [];
  var raf = 0;
  var stopped = false;
  var tl = null;
  var particles = null;

  function after(ms, fn) { var id = window.setTimeout(fn, ms); timers.push(id); return id; }

  function stopParticles() {
    if (raf) window.cancelAnimationFrame(raf);
    raf = 0;
    if (particles) particles.stop();
  }

  function cleanup() {
    stopped = true;
    if (tl) { try { tl.pause(); } catch (err) { /* 时间线已结束 */ } tl = null; }
    timers.forEach(function (id) { window.clearTimeout(id); });
    timers = [];
    stopParticles();
    window.removeEventListener('wheel', onWheel, { passive: true });
    window.removeEventListener('touchstart', onTouchStart, { passive: true });
    window.removeEventListener('touchmove', onTouchMove, { passive: true });
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onScroll, { passive: true });
    window.removeEventListener('pageshow', onPageShow);
    document.removeEventListener('visibilitychange', onVisibility);
    if (skipBtn) skipBtn.removeEventListener('click', onSkip);
    root.removeEventListener('click', onBackdrop);
  }

  function removeIntro() {
    try { performance.mark('sy-intro-end'); } catch (err) { /* 忽略 */ }
    cleanup();
    if (root.parentNode) root.parentNode.removeChild(root);
  }

  function skip() {
    if (stopped) return;
    removeIntro();
  }

  function beginExit() {
    if (stopped) return;
    root.classList.add('is-leaving');
    wrap.style.transformOrigin = 'top left';
    var brand = document.querySelector('.nav .brand img') || document.querySelector('.brand img');
    var from = wrap.getBoundingClientRect();
    var to = brand ? brand.getBoundingClientRect() : null;
    if (!to || !from.width) { removeIntro(); return; }
    var scale = to.width / from.width;
    var dx = to.left - from.left;
    var dy = to.top - from.top;
    var exit = window.anime.animate(wrap, {
      translateX: dx,
      translateY: dy,
      scale: scale,
      duration: 760,
      ease: 'inOut(2)',
      onComplete: function () {
        try {
          var end = wrap.getBoundingClientRect();
          var b = brand.getBoundingClientRect();
          window.__introLanding = {
            dx: Math.round((end.left - b.left) * 100) / 100,
            dy: Math.round((end.top - b.top) * 100) / 100,
            dw: Math.round((end.width - b.width) * 100) / 100
          };
        } catch (err) { /* 忽略测量失败 */ }
        after(120, removeIntro);
      }
    });
    exit.play();
  }

  function onWheel(e) { if (e.deltaY > 0) skip(); }
  var touchY = 0;
  function onTouchStart(e) { touchY = e.touches && e.touches[0] ? e.touches[0].clientY : 0; }
  function onTouchMove(e) {
    var y = e.touches && e.touches[0] ? e.touches[0].clientY : touchY;
    if (touchY - y > 18) skip();
  }
  function onKey(e) {
    var k = e.key;
    if (k === 'PageDown' || k === ' ' || k === 'Spacebar' || k === 'ArrowDown' || k === 'Escape') skip();
  }
  function onScroll() { if (window.scrollY > 0) skip(); }
  function onPageShow(e) { if (e.persisted) skip(); }
  function onSkip(e) { if (e) e.preventDefault(); skip(); }
  function onBackdrop(e) { if (e.target === root) skip(); }
  function onVisibility() { if (document.hidden) stopParticles(); }

  window.addEventListener('wheel', onWheel, { passive: true });
  window.addEventListener('touchstart', onTouchStart, { passive: true });
  window.addEventListener('touchmove', onTouchMove, { passive: true });
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('pageshow', onPageShow);
  document.addEventListener('visibilitychange', onVisibility);
  if (skipBtn) skipBtn.addEventListener('click', onSkip);
  root.addEventListener('click', onBackdrop);

  /* ---- Magic UI Particles 的原生 Canvas 适配（MIT，受限粒子数） ---- */
  function startParticles() {
    if (!canvas || !canvas.getContext) return;
    var ctx = canvas.getContext('2d');
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = 0, h = 0;
    var count = window.innerWidth <= 640 ? 26 : 60;
    var pts = [];

    function resize() {
      w = root.clientWidth;
      h = root.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function seed() {
      pts = [];
      for (var i = 0; i < count; i += 1) {
        pts.push({
          x: Math.random() * w,
          y: Math.random() * h,
          r: Math.random() * 1.6 + 0.5,
          vx: (Math.random() - 0.5) * 0.18,
          vy: (Math.random() - 0.5) * 0.18,
          a: Math.random() * 0.45 + 0.15
        });
      }
    }

    canvas.dataset.count = String(count);
    resize();
    seed();
    window.addEventListener('resize', function () { resize(); seed(); }, { passive: true });

    var t0 = performance.now();
    function frame(now) {
      if (stopped) return;
      var t = (now - t0) / 1000;
      var fadeIn = Math.min(t / 0.5, 1);
      var fadeOut = t > 3.2 ? Math.max(0, 1 - (t - 3.2) / 1.4) : 1;
      ctx.clearRect(0, 0, w, h);
      for (var i = 0; i < pts.length; i += 1) {
        var p = pts[i];
        var cx = w / 2, cy = h / 2;
        var d = Math.max(1, Math.hypot(p.x - cx, p.y - cy));
        var pull = Math.min(0.22, 46 / d) * 0.012;
        p.vx += (cx - p.x) / d * pull;
        p.vy += (cy - p.y) / d * pull;
        p.vx *= 0.985;
        p.vy *= 0.985;
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < -10) p.x = w + 10; else if (p.x > w + 10) p.x = -10;
        if (p.y < -10) p.y = h + 10; else if (p.y > h + 10) p.y = -10;
        var alpha = p.a * fadeIn * fadeOut;
        if (i % 5 === 0) {
          ctx.fillStyle = 'rgba(34,201,177,' + (alpha * 0.85).toFixed(3) + ')';
        } else {
          ctx.fillStyle = 'rgba(95,125,240,' + alpha.toFixed(3) + ')';
        }
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
      raf = window.requestAnimationFrame(frame);
    }
    raf = window.requestAnimationFrame(frame);
    particles = { stop: function () { if (raf) window.cancelAnimationFrame(raf); raf = 0; } };
  }

  /* ---- 时间线：光束汇聚 → 描边 → 分层填充 → 定格/扫光 → 收束 ---- */
  function playTimeline() {
    var A = window.anime;
    if (!A || !A.createTimeline) {
      layers.forEach(function (el) { el.style.opacity = '1'; });
      if (outline) outline.style.display = 'none';
      after(4600, beginExit);
      return;
    }

    beams.forEach(function (b) { b.style.opacity = '1'; });
    tl = A.createTimeline({ autoplay: false, defaults: { ease: 'out(3)' } });

    tl.add(beams, {
      strokeDashoffset: [1, 0],
      duration: 1000,
      delay: A.stagger(90),
      ease: 'inOut(2)'
    }, 0);

    tl.add(beams, { opacity: 0.22, duration: 260 }, 1080);
    tl.add(beams, { opacity: 0, duration: 400 }, 3600);
    tl.add('.intro-aura', { opacity: [0, 0.55], duration: 900 }, 1100);
    tl.add('.intro-aura', { opacity: 0, duration: 500 }, 3500);
    tl.add(glow, { opacity: [0, 1], scale: [0.86, 1], duration: 900 }, 120);
    tl.add('.logo-outline', { opacity: [0, 0.9], duration: 220 }, 1040);

    if (A.svg && A.svg.createDrawable && outline) {
      var drawable = A.svg.createDrawable(outline)[0];
      tl.add(drawable, { draw: ['0 0', '0 1'], duration: 960, ease: 'inOut(2)' }, 1180);
    } else {
      outline.style.opacity = '0.9';
    }

    tl.add(layers[0], { opacity: [0, 1], duration: 360 }, 1240);
    tl.add(layers[1], { opacity: [0, 1], duration: 380 }, 1480);
    tl.add(layers[2], { opacity: [0, 1], duration: 380 }, 1720);
    tl.add('.logo-outline', { opacity: 0, duration: 300 }, 1980);


    tl.add(glow, { opacity: [1, 0.82], scale: [1, 1.04], duration: 1400, ease: 'inOut(2)' }, 2300);
    tl.play();
  }

  startParticles();
  playTimeline();
  after(3900, beginExit);
})();
