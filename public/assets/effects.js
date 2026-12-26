/**
 * 拾用 · 交互层（原生 JS，本地自托管）
 *
 * 1. 资源卡光标跟随高光：完全自写。指针位置直接换算成卡片内坐标，
 *    以 radial-gradient 画在两层 span 上，透明度交给 CSS transition 过渡。
 *    没有逐帧插值循环：指针不动就没有计算，页面隐藏也不会有定时器残留。
 * 2. 首页分类入口轻微倾斜：完全自写。把指针在小卡内的相对位置映射成
 *    ≤3° 的 rotateX / rotateY 与 ≤4px 抬升，过渡交给 CSS transition。
 * 3. 立方加载器：改编自 Uiverse（MIT），署名见 THIRD_PARTY_NOTICES.md。
 *
 * 共同约束：
 *   - 只在 hover: hover + pointer: fine 且未开启「减少动效」时启用指针动效；
 *   - 指针高光只在 document 上绑定一个监听器；重复 refresh（筛选、分页）只更新卡片集合，并淘汰已移除的节点；
 *   - 不改光标、不遮挡文字、不接管点击。
 *
 * 调试接口：window.SYEffect.stats() 返回活动状态与监听器数量，供浏览器验收断言使用。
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

  const ACTIVE_WINDOW = 400;

  const stats = {
    listeners: 0,
    frames: 0,
    tiltFrames: 0,
    mode: enabled() ? 'on' : 'off',
  };

  const spotCards = new Set();
  const tilts = new Set();
  let lastSpotAt = 0;
  let lastTiltAt = 0;

  const spotActive = () => lastSpotAt > 0 && Date.now() - lastSpotAt < ACTIVE_WINDOW;
  const tiltActive = () => lastTiltAt > 0 && Date.now() - lastTiltAt < ACTIVE_WINDOW;

  /* ---------- 1. 资源卡高光 ---------- */

  function paintLight(card, x, y, rect) {
    const state = card && card.__spot;
    if (!state) return;
    const rgb = (card.style.getPropertyValue('--card-brand-rgb') || '49, 90, 220').trim();
    state.light.style.background =
      `radial-gradient(circle 176px at ${x.toFixed(1)}px ${y.toFixed(1)}px, rgba(${rgb}, 0.14) 0%, rgba(102, 230, 212, 0.06) 44%, rgba(47, 224, 208, 0) 74%)`;
    state.edge.style.background =
      `radial-gradient(circle 220px at ${x.toFixed(1)}px ${y.toFixed(1)}px, rgba(${rgb}, 0.52) 0%, rgba(102, 230, 212, 0.26) 44%, rgba(47, 224, 208, 0) 76%)`;
    if (rect && rect.width && rect.height) {
      const px = x / rect.width;
      const py = y / rect.height;
      const ry = Math.max(-2.2, Math.min(2.2, (px - 0.5) * 4.4));
      const rx = Math.max(-2.2, Math.min(2.2, (0.5 - py) * 4.4));
      card.style.transform = `perspective(960px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) translate3d(0, -3px, 0)`;
    }
  }

  function showSpot(card) {
    const state = card && card.__spot;
    if (!state) return;
    state.light.style.opacity = '1';
    state.edge.style.opacity = '1';
  }

  function hideSpot(card) {
    const state = card && card.__spot;
    if (!state) return;
    state.light.style.opacity = '0';
    state.edge.style.opacity = '0';
    card.style.transform = '';
  }

  let litCard = null;

  function onDocMove(event) {
    if (!enabled() || event.pointerType === 'touch') return;
    const target = event.target;
    const card = target && target.closest ? target.closest('.grid-res .res, .sy-neon-card') : null;
    if (!card) {
      if (litCard) hideSpot(litCard);
      litCard = null;
      return;
    }
    if (litCard && litCard !== card) hideSpot(litCard);
    if (!card.__spot) bindSpotlight(card);
    const rect = card.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    paintLight(card, event.clientX - rect.left, event.clientY - rect.top, rect);
    showSpot(card);
    litCard = card;
    stats.frames += 1;
    lastSpotAt = Date.now();
  }

  function bindSpotlight(card) {
    if (!card) return;
    if (card.__spot) {
      // 节点仍在：不重复绑定监听。
      if (card.__spot.light.isConnected && card.__spot.edge.isConnected) return;
      // 节点被外部移除（调试或重渲染）：只重建两层装饰，复用已有监听。
      const light = document.createElement('span');
      light.className = 'spot-light';
      light.setAttribute('aria-hidden', 'true');
      const edge = document.createElement('span');
      edge.className = 'spot-edge';
      edge.setAttribute('aria-hidden', 'true');
      card.prepend(light);
      card.appendChild(edge);
      card.__spot = { light, edge };
      if (stats.mode === 'on') card.classList.add('has-spot');
      return;
    }
    const light = document.createElement('span');
    light.className = 'spot-light';
    light.setAttribute('aria-hidden', 'true');
    const edge = document.createElement('span');
    edge.className = 'spot-edge';
    edge.setAttribute('aria-hidden', 'true');
    card.prepend(light);
    card.appendChild(edge);
    card.__spot = { light, edge };
    spotCards.add(card);
    if (stats.mode === 'on') card.classList.add('has-spot');

    card.addEventListener('pointerleave', () => hideSpot(card));
    card.addEventListener('focusout', () => hideSpot(card));
  }

  function initSpotlight(root) {
    const scope = root || document;
    scope.querySelectorAll('.grid-res .res, .sy-neon-card').forEach(bindSpotlight);
    for (const card of Array.from(spotCards)) {
      if (!card.isConnected) {
        spotCards.delete(card);
        card.__spot = null;
      }
    }
  }

  /* ---------- 2. 首页分类入口倾斜 ---------- */

  function bindTilt(cat) {
    if (cat.__tilt) return;
    cat.__tilt = true;
    tilts.add(cat);
    if (stats.mode === 'on') cat.classList.add('has-tilt');
    cat.style.transition = 'transform 0.18s ease-out, box-shadow 0.18s ease-out';

    cat.addEventListener(
      'pointermove',
      (event) => {
        if (!enabled() || event.pointerType !== 'mouse') return;
        const rect = cat.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const px = (event.clientX - rect.left) / rect.width;
        const py = (event.clientY - rect.top) / rect.height;
        const ry = Math.max(-3, Math.min(3, (px - 0.5) * 6));
        const rx = Math.max(-3, Math.min(3, (0.5 - py) * 6));
        cat.style.transform = `perspective(900px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) translate3d(0, -4px, 0)`;
        cat.style.boxShadow = '0 18px 38px -26px rgba(11, 29, 58, 0.45)';
        stats.tiltFrames += 1;
        lastTiltAt = Date.now();
      },
      { passive: true }
    );

    const reset = () => {
      cat.style.transform = '';
      cat.style.boxShadow = '';
    };
    cat.addEventListener('pointerleave', reset);
    cat.addEventListener('blur', reset);
  }

  function initTilt() {
    document.querySelectorAll('.hero-cats .cat').forEach(bindTilt);
    for (const cat of Array.from(tilts)) {
      if (!cat.isConnected) tilts.delete(cat);
    }
  }

  /* ---------- 3. 立方加载器（Uiverse，MIT） ---------- */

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
    lastSpotAt = 0;
    lastTiltAt = 0;
    for (const card of spotCards) {
      if (!card.isConnected) continue;
      card.classList.remove('has-spot');
      hideSpot(card);
    }
    for (const cat of tilts) {
      cat.classList.remove('has-tilt');
      cat.style.transform = '';
      cat.style.boxShadow = '';
    }
    document.documentElement.classList.add('pointer-fx-off');
  }

  function enableEffects() {
    document.documentElement.classList.remove('pointer-fx-off');
    for (const card of spotCards) {
      if (card.isConnected) card.classList.add('has-spot');
    }
    for (const cat of tilts) {
      if (cat.isConnected) cat.classList.add('has-tilt');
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

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    lastSpotAt = 0;
    lastTiltAt = 0;
    for (const card of spotCards) hideSpot(card);
    for (const cat of tilts) {
      cat.style.transform = '';
      cat.style.boxShadow = '';
    }
  });

  /* ---------- 启动 ---------- */

  function refresh(root) {
    initSpotlight(root);
    initTilt();
  }

  function boot() {
    document.addEventListener('pointermove', onDocMove, { passive: true });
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
      spotActive: spotActive(),
      tiltActive: tiltActive(),
      attachedLights: document.querySelectorAll('.spot-light').length,
      attachedTilts: document.querySelectorAll('.has-tilt').length,
    }),
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
