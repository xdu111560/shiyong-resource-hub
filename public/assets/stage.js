/* 页头工作台的指针光：只更新 CSS 变量，交给合成层处理，不产生布局抖动。
   触屏 / 低动效 / 无精细指针的环境不绑定监听，页面保持静态。 */
(function () {
  'use strict';

  var labs = Array.prototype.slice.call(document.querySelectorAll('[data-lab]'));
  if (!labs.length) return;

  var reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var fine = !!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches);
  if (reduced || !fine) return;

  labs.forEach(function (lab) {
    var frame = 0;
    var point = { x: 0, y: 0 };

    function paint() {
      frame = 0;
      var rect = lab.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      lab.style.setProperty('--lab-x', ((point.x - rect.left) / rect.width * 100).toFixed(2) + '%');
      lab.style.setProperty('--lab-y', ((point.y - rect.top) / rect.height * 100).toFixed(2) + '%');
    }

    lab.addEventListener('pointermove', function (event) {
      if (event.pointerType === 'touch') return;
      point.x = event.clientX;
      point.y = event.clientY;
      lab.classList.add('is-lit');
      if (!frame) frame = window.requestAnimationFrame(paint);
    });

    lab.addEventListener('pointerleave', function () {
      lab.classList.remove('is-lit');
    });

    lab.addEventListener('blur', function () {
      lab.classList.remove('is-lit');
    }, true);
  });

  window.addEventListener('pagehide', function () {
    labs.forEach(function (lab) {
      lab.classList.remove('is-lit');
    });
  });
})();
