(() => {
  const btn = document.querySelector('.orbit-pet');
  if (!btn) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const head = btn.querySelector('.tabby-head');
  const pupilsL = btn.querySelector('.tabby-pupils-l');
  const pupilsR = btn.querySelector('.tabby-pupils-r');
  const cat = btn.querySelector('.tabby');
  if (!head || !pupilsL || !pupilsR || !cat) return;

  let frame = 0, timer, last = 0, point = null, dirty = false;
  let x = 0, y = 0, tilt = 0, tx = 0, ty = 0, angle = 0;

  function animate(now) {
    frame = 0;
    if (dirty) {
      dirty = false;
      tx = ty = angle = 0;
      const matrix = cat.getScreenCTM();
      if (point && matrix && matrix.a) {
        const { x: px, y: py } = point.matrixTransform(matrix.inverse());
        const dx = px - 196;
        const dy = py - 124;
        const distance = Math.hypot(dx, dy);
        const scale = 1 / Math.hypot(distance, 120);
        tx = dx * scale * 3.4;
        ty = dy * scale * 1.9;
        angle = 3.6 * Math.tanh(dx / 95) * Math.exp(-distance / 360);
      }
    }
    const dt = last ? Math.min(50, now - last) : 16;
    last = now;
    const follow = 1 - Math.exp(-dt / 90);
    x += (tx - x) * follow;
    y += (ty - y) * follow;
    tilt += (angle - tilt) * (1 - Math.exp(-dt / 175));
    if (Math.max(Math.abs(tx - x), Math.abs(ty - y), Math.abs(angle - tilt)) > 0.015) {
      frame = requestAnimationFrame(animate);
    } else {
      x = tx; y = ty; tilt = angle; last = 0;
    }
    const t = 'translate(' + x.toFixed(2) + ' ' + y.toFixed(2) + ')';
    pupilsL.setAttribute('transform', t);
    pupilsR.setAttribute('transform', t);
    head.setAttribute('transform', 'rotate(' + tilt.toFixed(2) + ' 196 150)');
  }

  function reset() {
    cancelAnimationFrame(frame);
    frame = last = x = y = tilt = 0;
    point = null;
    pupilsL.removeAttribute('transform');
    pupilsR.removeAttribute('transform');
    head.removeAttribute('transform');
  }

  function look(e) {
    if (reduced.matches || e.pointerType === 'touch') return;
    point = e.type === 'pointerleave' ? null : new DOMPoint(e.clientX, e.clientY);
    dirty = true;
    if (!frame) frame = requestAnimationFrame(animate);
  }

  document.addEventListener('pointermove', look);
  const visible = new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) document.addEventListener('pointermove', look);
    else {
      document.removeEventListener('pointermove', look);
      reset();
    }
  });
  visible.observe(btn);
  document.documentElement.addEventListener('pointerleave', look);
  reduced.addEventListener('change', reset);

  function pet() {
    clearTimeout(timer);
    btn.classList.remove('petted');
    void btn.offsetWidth;
    btn.classList.add('petted');
    timer = setTimeout(() => btn.classList.remove('petted'), 1150);
  }
  btn.addEventListener('click', pet);
})();
