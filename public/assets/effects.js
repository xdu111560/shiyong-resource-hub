/**
 * 拾用 · 交互层（原生 JS，本地自托管）
 *
 * 三个改编自开源组件的效果：
 *   1. 资源卡光标跟随光照（改编自 React Bits SpotlightCard，MIT + Commons Clause）
 *      https://reactbits.dev/components/spotlight-card
 *   2. 首页分类入口 3° 倾斜（改编自 React Bits TiltedCard，同上）
 *      https://reactbits.dev/components/tilted-card
 *   3. 立方加载器（改编自 Uiverse alexruix/white-cat-50，MIT）
 *
 * 共同约束：
 *   - 只在 hover: hover + pointer: fine 且未开启「减少动效」时启用指针动效；
 *   - 全局监听器只绑定一次；重复 refresh（筛选、分页）只更新卡片集合，并淘汰已移除的节点；
 *   - 每帧循环都由事件唤醒，位置与透明度同时收敛后立即停 rAF；页面隐藏时停；
 *   - 媒体查询变化就地开关效果，不刷新页面（投稿表单里的输入不会被丢弃）；
 *   - 不改光标、不遮挡文字、不接管点击。
 *
 * 调试接口：window.SYEffect.stats() 返回帧数、活动节点数与监听器数量，供浏览器验收断言使用。
 */
(function () {
  'use strict';

  const motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const fineQuery = window.matchMedia ? window.matchMedia('(hover: hover) and (pointer: fine)') : null;
  const coarseQuery = window.matchMedia ? window.matchMedia('(pointer: coarse)') : null;
  const noHoverQuery = window.matchMedia ? window.matchMedia('(hover: none)') : null;

  const reduced = () => Boolean(motionQuery && motionQuery.matches);

  // 触屏与无悬停设备直接降级：不绑倾斜、不绑光照，避免「先点才亮」的怪异反馈。
  const finePointer = () => {
    if (coarseQuery && coarseQuery.matches) return false;
    if (noHoverQuery && noHoverQuery.matches) return false;
    return !fineQuery || fineQuery.matches;
  };

  const enabled = () => !reduced() && finePointer();

  const stats = {
    listeners: 0,
    frames: 0,
    tiltFrames: 0,
    mode: enabled() ? 'on' : 'off',
  };

  /* ---------- 1. 资源卡光照 ---------- */

  const spotCards = new Set();
  let spotRaf = 0;
  let spotLast = 0;
  const pointer = { x: 0, y: 0, active: false };
  let listenersBound = false;

  function paintSpot(card) {
    const state = card.__spot;
    if (!state || !state.light) return;
    const size = 168;
    state.light.style.background =
      `radial-gradient(circle ${size}px at ${state.x.toFixed(1)}px ${state.y.toFixed(1)}px, rgba(91, 124, 240, 0.07) 0%, rgba(143, 213, 241, 0.05) 38%, rgba(47, 224, 208, 0) 68%)`;
    state.edge.style.background =
      `radial-gradient(circle ${(size * 0.72).toFixed(1)}px at ${state.x.toFixed(1)}px ${state.y.toFixed(1)}px, rgba(47, 224, 208, 0.55) 0%, rgba(47, 224, 208, 0) 68%)`;
    state.light.style.opacity = String(Math.min(1, state.presence));
    state.edge.style.opacity = String(Math.min(1, state.presence * 0.9));
  }

  function pruneSpots() {
    for (const card of Array.from(spotCards)) {
      if (!card.isConnected) {
        spotCards.delete(card);
        card.__spot = null;
      }
    }
  }

  /**
   * 收敛判定：只有「透明度还在变化」或「光点位置还在追指针」时才继续排帧。
   * 指针停在卡片上不动 → 位置与透明度都收敛 → busy=false → 停 rAF（V7 的关键修复点）。
   */
  function spotTick(now) {
    spotRaf = 0;
    if (document.hidden) {
      spotLast = 0;
      return;
    }
    stats.frames += 1;
    const dt = Math.min(0.05, Math.max(0.001, (now - (spotLast || now)) / 1000));
    spotLast = now;
    let busy = false;

    for (const card of spotCards) {
      if (!card.isConnected) continue;
      const state = card.__spot;
      if (!state) continue;
      let target = 0;
      let dx = 0;
      let dy = 0;
      if (pointer.active) {
        const rect = card.getBoundingClientRect();
        dx = pointer.x - rect.left;
        dy = pointer.y - rect.top;
        const gap = Math.hypot(Math.max(0, -dx, dx - rect.width), Math.max(0, -dy, dy - rect.height));
        if (gap === 0) target = 1;
        else if (gap < 90) target = Math.pow(1 - gap / 90, 2);
      }

      if (target > 0) {
        state.x += (dx - state.x) * (1 - Math.exp(-dt / 0.09));
        state.y += (dy - state.y) * (1 - Math.exp(-dt / 0.09));
      }
      state.presence += (target - state.presence) * (1 - Math.exp(-dt / (target > state.presence ? 0.12 : 0.34)));
      if (Math.abs(target - state.presence) < 0.004) state.presence = target;
      if (target > 0 && Math.abs(dx - state.x) < 0.4 && Math.abs(dy - state.y) < 0.4) {
        state.x = dx;
        state.y = dy;
      }
      paintSpot(card);

      const presenceMoving = Math.abs(target - state.presence) > 0.003;
      const positionMoving = target > 0 && (Math.abs(dx - state.x) > 0.4 || Math.abs(dy - state.y) > 0.4);
      if (presenceMoving || positionMoving) busy = true;
    }

    if (busy) {
      spotRaf = requestAnimationFrame(spotTick);
    } else {
      spotLast = 0;
    }
  }

  function wakeSpot() {
    if (!enabled() || document.hidden || spotRaf) return;
    spotLast = performance.now();
    spotRaf = requestAnimationFrame(spotTick);
  }

  function bindSpotlight(card) {
    if (!card || card.__spot) return;
    const light = document.createElement('span');
    light.className = 'spot-light';
    light.setAttribute('aria-hidden', 'true');
    const edge = document.createElement('span');
    edge.className = 'spot-edge';
    edge.setAttribute('aria-hidden', 'true');
    card.prepend(light);
    card.appendChild(edge);
    card.__spot = { light, edge, x: 0, y: 0, presence: 0 };
    spotCards.add(card);
    if (stats.mode === 'on') card.classList.add('has-spot');
  }

  function bindGlobalPointer() {
    if (listenersBound) return;
    listenersBound = true;

    window.addEventListener(
      'pointermove',
      (event) => {
        pointer.x = event.clientX;
        pointer.y = event.clientY;
        pointer.active = true;
        wakeSpot();
      },
      { passive: true }
    );
    window.addEventListener(
      'pointerdown',
      (event) => {
        pointer.x = event.clientX;
        pointer.y = event.clientY;
        pointer.active = true;
        wakeSpot();
      },
      { passive: true }
    );
    document.addEventListener('pointerout', (event) => {
      if (event.relatedTarget) return;
      pointer.active = false;
      wakeSpot();
    });
    window.addEventListener(
      'scroll',
      () => {
        if (pointer.active) wakeSpot();
      },
      { passive: true }
    );
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) return;
      cancelAnimationFrame(spotRaf);
      spotRaf = 0;
      spotLast = 0;
      cancelAnimationFrame(tiltRaf);
      tiltRaf = 0;
      tiltLast = 0;
    });
    stats.listeners = 5;
  }

  function initSpotlight(root) {
    const scope = root || document;
    scope.querySelectorAll('.grid-res .res').forEach(bindSpotlight);
    pruneSpots();
    if (!spotCards.size) return;
    bindGlobalPointer();
  }

  /* ---------- 2. 首页分类入口倾斜 ---------- */

  const tilts = new Set();
  let tiltRaf = 0;
  let tiltLast = 0;

  function tiltTick(now) {
    tiltRaf = 0;
    if (document.hidden) {
      tiltLast = 0;
      return;
    }
    stats.tiltFrames += 1;
    const dt = Math.min(0.05, Math.max(0.001, (now - (tiltLast || now)) / 1000));
    tiltLast = now;
    let busy = false;
    for (const item of tilts) {
      if (!item.el.isConnected) continue;
      const state = item.state;
      const ease = 1 - Math.exp(-dt / 0.12);
      state.rx += (state.tx - state.rx) * ease;
      state.ry += (state.ty - state.ry) * ease;
      state.lift += (state.tl - state.lift) * ease;
      const moving =
        Math.abs(state.tx - state.rx) > 0.01 ||
        Math.abs(state.ty - state.ry) > 0.01 ||
        Math.abs(state.tl - state.lift) > 0.05;
      if (moving) {
        item.el.style.transform = `perspective(900px) rotateX(${state.rx.toFixed(2)}deg) rotateY(${state.ry.toFixed(2)}deg) translate3d(0, ${(-state.lift).toFixed(2)}px, 0)`;
        busy = true;
      } else {
        state.rx = state.tx;
        state.ry = state.ty;
        state.lift = state.tl;
        item.el.style.boxShadow =
          state.lift > 0.4 ? '0 18px 38px -26px rgba(11, 29, 58, 0.45)' : '';
        if (state.lift === 0) item.el.style.transform = '';
      }
    }
    if (busy) tiltRaf = requestAnimationFrame(tiltTick);
    else tiltLast = 0;
  }

  function wakeTilt() {
    if (!enabled() || document.hidden || tiltRaf) return;
    tiltLast = performance.now();
    tiltRaf = requestAnimationFrame(tiltTick);
  }

  function resetTilt(item) {
    item.state.rx = 0;
    item.state.ry = 0;
    item.state.lift = 0;
    item.state.tx = 0;
    item.state.ty = 0;
    item.state.tl = 0;
    item.el.style.transform = '';
    item.el.style.boxShadow = '';
  }

  function bindTilt(cat) {
    if (cat.__tilt) return;
    const state = { rx: 0, ry: 0, lift: 0, tx: 0, ty: 0, tl: 0 };
    const item = { el: cat, state };
    cat.__tilt = item;
    tilts.add(item);
    if (stats.mode === 'on') cat.classList.add('has-tilt');

    cat.addEventListener(
      'pointermove',
      (event) => {
        if (!enabled() || event.pointerType !== 'mouse') return;
        const rect = cat.getBoundingClientRect();
        const px = (event.clientX - rect.left) / rect.width;
        const py = (event.clientY - rect.top) / rect.height;
        state.ty = Math.max(-3, Math.min(3, (px - 0.5) * 6));
        state.tx = Math.max(-3, Math.min(3, (0.5 - py) * 6));
        state.tl = 4;
        wakeTilt();
      },
      { passive: true }
    );
    cat.addEventListener('pointerleave', () => {
      state.tx = 0;
      state.ty = 0;
      state.tl = 0;
      wakeTilt();
    });
    cat.addEventListener('focus', () => {
      state.tx = 0;
      state.ty = 0;
      state.tl = 0;
      wakeTilt();
    });
  }

  function initTilt() {
    document.querySelectorAll('.hero-cats .cat').forEach(bindTilt);
    for (const item of Array.from(tilts)) {
      if (!item.el.isConnected) tilts.delete(item);
    }
  }

  /* ---------- 3. 立方加载器 ---------- */

  function cubeNode() {
    const cube = document.createElement('span');
    cube.className = 'loader-cube';
    cube.setAttribute('aria-hidden', 'true');
    return cube;
  }

  function showLoading(container, label, options) {
    if (!container) return () => {};
    const opts = options || {};
    const delay = Number.isFinite(opts.delay) ? opts.delay : 260;
    let timer = null;
    let done = false;
    const start = () => {
      if (done) return;
      container.classList.add('is-loading');
      while (container.firstChild) container.removeChild(container.firstChild);
      const text = document.createElement('span');
      text.className = 'loader-label';
      text.textContent = label || '加载中';
      container.appendChild(cubeNode());
      container.appendChild(text);
    };
    timer = window.setTimeout(start, delay);
    return function stop() {
      done = true;
      if (timer) window.clearTimeout(timer);
      container.classList.remove('is-loading');
    };
  }

  /* ---------- 4. 开关与媒体查询就地切换 ---------- */

  function disableEffects() {
    cancelAnimationFrame(spotRaf);
    spotRaf = 0;
    spotLast = 0;
    cancelAnimationFrame(tiltRaf);
    tiltRaf = 0;
    tiltLast = 0;
    pointer.active = false;
    for (const card of spotCards) {
      if (!card.isConnected) continue;
      card.classList.remove('has-spot');
      if (card.__spot) {
        card.__spot.presence = 0;
        paintSpot(card);
      }
    }
    for (const item of tilts) {
      item.el.classList.remove('has-tilt');
      resetTilt(item);
    }
    document.documentElement.classList.add('pointer-fx-off');
  }

  function enableEffects() {
    document.documentElement.classList.remove('pointer-fx-off');
    for (const card of spotCards) {
      if (card.isConnected) card.classList.add('has-spot');
    }
    for (const item of tilts) {
      if (item.el.isConnected) item.el.classList.add('has-tilt');
    }
  }

  function applyMode() {
    const next = enabled() ? 'on' : 'off';
    if (next === stats.mode) return;
    stats.mode = next;
    if (next === 'on') enableEffects();
    else disableEffects();
  }

  function watchMedia() {
    const queries = [motionQuery, fineQuery, coarseQuery, noHoverQuery].filter(Boolean);
    queries.forEach((query) => {
      if (query.addEventListener) query.addEventListener('change', applyMode);
      else if (query.addListener) query.addListener(applyMode);
    });
    stats.listeners += queries.length;
  }

  /* ---------- 启动 ---------- */

  function refresh(root) {
    initSpotlight(root);
    initTilt();
  }

  function boot() {
    initTilt();
    refresh(document);
    if (stats.mode === 'off') disableEffects();
    watchMedia();
  }

  window.SYEffect = {
    refresh,
    showLoading,
    reduced,
    finePointer,
    cubeNode,
    stats: () => ({
      listeners: stats.listeners,
      frames: stats.frames,
      tiltFrames: stats.tiltFrames,
      mode: stats.mode,
      cards: spotCards.size,
      liveCards: Array.from(spotCards).filter((card) => card.isConnected).length,
      tilts: tilts.size,
      spotActive: spotRaf !== 0,
      tiltActive: tiltRaf !== 0,
      attachedLights: document.querySelectorAll('.spot-light').length,
      attachedTilts: document.querySelectorAll('.has-tilt').length,
    }),
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
