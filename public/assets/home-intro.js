/* 首页 Logo 开场（仅首页、每个标签页会话一次）。
   时间线：0–1.2s 光场汇聚 → 1.0–2.4s 折页成形 → 2.4–3.8s 立体悬浮/扫光
   → 3.8–5.0s 缩入导航 Logo 并让出首页。任意阶段可跳过；跳过不改变滚动位置，
   结束后清理全部监听器与定时器。 */
(function () {
  'use strict';

  var KEY = 'sy-home-intro-v3';
  var intro = document.getElementById('home-intro');
  if (!intro) return;

  var reduce = false;
  try {
    reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (err) {
    reduce = false;
  }

  function seen() {
    try {
      return window.sessionStorage.getItem(KEY) === '1';
    } catch (err) {
      return false;
    }
  }

  function markSeen() {
    try {
      window.sessionStorage.setItem(KEY, '1');
    } catch (err) {
      /* 存储被禁用：仍然播放，但每次进入都按首次处理。 */
    }
  }

  function removeIntro() {
    if (intro.parentNode) intro.parentNode.removeChild(intro);
  }

  // 不该播放：减弱动效、已播过、带锚点、已滚动（恢复位置）。
  if (reduce || seen() || (window.location.hash && window.location.hash.length > 1) || window.scrollY > 0) {
    removeIntro();
    return;
  }

  var move = intro.querySelector('[data-intro-move]');
  var brandImg = document.querySelector('.nav .brand img');
  var timers = [];
  var listeners = [];
  var active = true;

  function after(ms, fn) {
    timers.push(window.setTimeout(fn, ms));
  }

  function clearTimers() {
    for (var i = 0; i < timers.length; i += 1) window.clearTimeout(timers[i]);
    timers.length = 0;
  }

  function off() {
    for (var i = 0; i < listeners.length; i += 1) {
      var item = listeners[i];
      item[0].removeEventListener(item[1], item[2], item[3]);
    }
    listeners.length = 0;
  }

  function on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    listeners.push([target, type, fn, opts]);
  }

  function finish(delay) {
    if (!active) return;
    active = false;
    clearTimers();
    off();
    intro.classList.add('is-skip');
    if (delay > 0) after(delay, removeIntro);
    else removeIntro();
  }

  function skip() {
    finish(0);
  }

  function beginExit() {
    intro.classList.add('is-exit');
    if (move && brandImg) {
      var from = move.getBoundingClientRect();
      var to = brandImg.getBoundingClientRect();
      if (from.width > 0 && to.width > 0) {
        var scale = Math.min(1, Math.max(0.05, to.width / from.width));
        var dx = to.left + to.width / 2 - (from.left + from.width / 2);
        var dy = to.top + to.height / 2 - (from.top + from.height / 2);
        move.style.setProperty('--dx', dx.toFixed(1) + 'px');
        move.style.setProperty('--dy', dy.toFixed(1) + 'px');
        move.style.setProperty('--s', scale.toFixed(4));
      }
    }
  }

  intro.hidden = false;
  markSeen();
  intro.classList.add('is-run');
  try { performance.mark('sy-intro-start'); } catch (error) { /* 忽略 */ }

  after(1700, function () {
    intro.classList.add('is-float');
  });
  after(2400, function () {
    intro.classList.add('is-sweep');
  });
  after(3900, beginExit);
  after(4720, function () {
    intro.classList.add('is-skip');
  });
  after(5000, function () {
    if (!active) return;
    active = false;
    clearTimers();
    off();
    removeIntro();
  });

  // 跳过入口：滚轮向下、上滑、键盘、点击。全部 passive，不拦截页面滚动。
  on(window, 'wheel', function (event) {
    if (event.deltaY > 0) skip();
  }, { passive: true });

  var touchY = 0;
  on(window, 'touchstart', function (event) {
    if (event.touches && event.touches.length) touchY = event.touches[0].clientY;
  }, { passive: true });
  on(window, 'touchmove', function (event) {
    if (event.touches && event.touches.length && touchY - event.touches[0].clientY > 22) skip();
  }, { passive: true });

  on(window, 'keydown', function (event) {
    var key = event.key;
    if (key === 'PageDown' || key === ' ' || key === 'Spacebar' || key === 'ArrowDown' || key === 'Escape') skip();
  });

  // 浏览器恢复滚动位置时也会触发 scroll：不把页面拉回顶端，直接结束。
  on(window, 'scroll', function () {
    if (window.scrollY > 0) skip();
  }, { passive: true });

  on(intro, 'click', function () {
    skip();
  });

  on(window, 'pageshow', function (event) {
    if (event.persisted) skip();
  });
}());
