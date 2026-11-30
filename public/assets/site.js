/* 拾用 — shared UI runtime.
   No frameworks, no external requests. All user data inserted as text nodes. */
(function () {
  'use strict';

  // ---------- utilities ----------
  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const key of Object.keys(attrs)) {
        const value = attrs[key];
        if (value === undefined || value === null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'dataset') {
          for (const dataKey of Object.keys(value)) node.dataset[dataKey] = value[dataKey];
        } else if (key.startsWith('on') && typeof value === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), value);
        } else if (value === true) node.setAttribute(key, '');
        else node.setAttribute(key, value);
      }
    }
    if (children) {
      for (const child of [].concat(children)) {
        if (child === null || child === undefined || child === false) continue;
        node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
      }
    }
    return node;
  }

  async function api(path, options) {
    const opts = Object.assign({ credentials: 'same-origin', headers: {} }, options || {});
    if (opts.body !== undefined && typeof opts.body !== 'string') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    const response = await fetch(path, opts);
    const isJson = (response.headers.get('content-type') || '').includes('application/json');
    const data = isJson ? await response.json() : null;
    if (!response.ok) {
      const message = (data && data.error && data.error.message) || `请求失败（${response.status}）`;
      const error = new Error(message);
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  function formatDate(iso, withTime) {
    if (!iso) return '—';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '—';
    const pad = (n) => String(n).padStart(2, '0');
    const base = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    return withTime ? `${base} ${pad(date.getHours())}:${pad(date.getMinutes())}` : base;
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    const value = n / Math.pow(1024, i);
    return `${value >= 10 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
  }

  function toast(message, type) {
    let host = document.querySelector('.toast-host');
    if (!host) {
      host = el('div', { class: 'toast-host', role: 'status', 'aria-live': 'polite' });
      document.body.appendChild(host);
    }
    const node = el('div', { class: `toast${type === 'error' ? ' error' : ''}`, text: message });
    host.appendChild(node);
    setTimeout(() => {
      node.remove();
    }, 4200);
  }

  function params(extra) {
    const search = new URLSearchParams(window.location.search);
    const out = {};
    for (const [key, value] of search.entries()) out[key] = value;
    return Object.assign(out, extra || {});
  }

  function arrowSvg() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M2 8h11M9 3.5 13.5 8 9 12.5');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.6');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    return svg;
  }

  function isReducedMotion() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const smooth = (t) => t * t * (3 - 2 * t);
  const vh = () => window.innerHeight || 800;

  // ---------- site settings (one request per page) ----------
  let settingsPromise = null;
  let cachedSettings = null;

  function settings() {
    if (!settingsPromise) {
      settingsPromise = api('/api/settings')
        .then((data) => {
          cachedSettings = (data && data.settings) || null;
          return cachedSettings;
        })
        .catch(() => null);
    }
    return settingsPromise;
  }

  function pageTitle(settingsValue) {
    const siteName = (settingsValue && settingsValue.siteName) || '拾用';
    const body = document.body;
    if (!body) return `${siteName} · 好用的资源，清楚地呈现`;
    const fixed = body.getAttribute('data-page-title');
    if (fixed) return fixed.includes('·') ? fixed : `${fixed} · ${siteName}`;
    return `${siteName} · 好用的资源，清楚地呈现`;
  }

  function applySettings(settingsValue) {
    if (!settingsValue) return;
    const siteName = settingsValue.siteName || '拾用';
    document.querySelectorAll('[data-site-name]').forEach((node) => {
      node.textContent = siteName;
    });
    document.querySelectorAll('[data-site-tagline]').forEach((node) => {
      if (settingsValue.tagline) node.textContent = settingsValue.tagline;
    });
    document.querySelectorAll('[data-site-description]').forEach((node) => {
      if (settingsValue.description) node.textContent = settingsValue.description;
    });
    document.querySelectorAll('[data-announcement]').forEach((node) => {
      const text = (settingsValue.announcement || '').trim();
      if (text) {
        node.textContent = text;
        node.hidden = false;
      } else {
        node.textContent = '';
        node.hidden = true;
      }
    });
    const meta = document.querySelector('meta[name="description"]');
    const descriptionNode = document.querySelector('[data-site-description]');
    if (meta && descriptionNode && settingsValue.description) {
      meta.setAttribute('content', settingsValue.description);
    }
    if (document.body && !document.body.hasAttribute('data-title-locked')) {
      document.title = pageTitle(settingsValue);
    }
    const year = new Date().getFullYear();
    document.querySelectorAll('[data-year]').forEach((node) => {
      node.textContent = String(year);
    });
  }

  // ---------- navigation ----------
  function initNav() {
    const nav = document.querySelector('[data-nav]');
    if (!nav) return;
    const onScroll = () => {
      nav.classList.toggle('is-scrolled', window.scrollY > 24);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });

    const toggle = document.querySelector('.nav-toggle');
    const menu = document.querySelector('.mobile-menu');
    if (toggle && menu) {
      const setOpen = (open) => {
        menu.classList.toggle('is-open', open);
        toggle.setAttribute('aria-expanded', String(open));
      };
      toggle.addEventListener('click', () => setOpen(!menu.classList.contains('is-open')));
      menu.addEventListener('click', (event) => {
        if (event.target.closest('a')) setOpen(false);
      });
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && menu.classList.contains('is-open')) {
          setOpen(false);
          toggle.focus();
        }
      });
    }

    document.querySelectorAll('[data-year]').forEach((node) => {
      node.textContent = String(new Date().getFullYear());
    });
  }

  // ---------- per-character reveal ----------
  const CHAR_STYLES = {
    hero: { final: [11, 29, 58], accent: [63, 124, 255], ghost: [255, 255, 255] },
    statement: { final: [11, 29, 58], accent: [63, 124, 255], ghost: [126, 163, 191] },
    dark: { final: [255, 255, 255], accent: [143, 230, 244], ghost: [92, 111, 146] },
  };

  function splitChars(root) {
    const chars = [];
    const walk = (node) => {
      const children = Array.from(node.childNodes);
      for (const child of children) {
        if (child.nodeType === Node.TEXT_NODE) {
          if (!child.nodeValue) continue;
          const fragment = document.createDocumentFragment();
          for (const ch of Array.from(child.nodeValue)) {
            if (/\s/.test(ch)) {
              fragment.appendChild(document.createTextNode(ch));
              continue;
            }
            const span = document.createElement('span');
            span.className = 'ch';
            span.setAttribute('aria-hidden', 'true');
            span.textContent = ch;
            span.style.opacity = '0';
            span.style.filter = 'blur(8px)';
            fragment.appendChild(span);
            chars.push(span);
          }
          node.replaceChild(fragment, child);
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          if (child.tagName === 'BR') continue;
          walk(child);
        }
      }
    };
    walk(root);
    return chars;
  }

  function paintChars(chars, p, spread, mode) {
    const palette = CHAR_STYLES[mode] || CHAR_STYLES.hero;
    const n = chars.length;
    if (!n) return;
    const { final, accent, ghost } = palette;
    for (let i = 0; i < n; i += 1) {
      const span = chars[i];
      if (!span) continue;
      const t = clamp((p * (1 + spread) - i / n) / spread, 0, 1);
      let opacity = 0;
      let blur = 8;
      let color = ghost;
      if (t <= 0) {
        opacity = 0;
        blur = 8;
        color = ghost;
      } else if (t <= 0.35) {
        const k = t / 0.35;
        opacity = k;
        blur = 8 - 6.5 * k;
        color = ghost;
      } else if (t <= 0.7) {
        const k = (t - 0.35) / 0.35;
        opacity = 1;
        blur = 1.5 * (1 - k);
        color = ghost.map((v, idx) => v + (accent[idx] - v) * k);
      } else {
        const k = (t - 0.7) / 0.3;
        opacity = 1;
        blur = 0;
        color = accent.map((v, idx) => v + (final[idx] - v) * k);
      }
      span.style.opacity = opacity.toFixed(3);
      span.style.filter = `blur(${blur.toFixed(2)}px)`;
      span.style.color = `rgb(${Math.round(color[0])} ${Math.round(color[1])} ${Math.round(color[2])})`;
    }
  }

  // ---------- hero bowl of light ----------
  function initHeroCanvas() {
    const canvas = document.getElementById('hero-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    const W = 96;
    const H = 60;
    canvas.width = W;
    canvas.height = H;
    const image = ctx.createImageData(W, H);
    const data = image.data;

    const KEYS = [
      { q: 0, tip: 0.34, half: 0.4, soft: 0.16 },
      { q: 0.03, tip: 0.5, half: 0.42, soft: 0.19 },
      { q: 0.08, tip: 0.66, half: 0.4, soft: 0.2 },
      { q: 0.18, tip: 0.8, half: 0.38, soft: 0.22 },
      { q: 0.4, tip: 0.95, half: 0.38, soft: 0.19 },
      { q: 0.66, tip: 1.05, half: 0.46, soft: 0.16 },
      { q: 0.87, tip: 1.05, half: 0.66, soft: 0.13 },
      { q: 1.15, tip: 1.1, half: 0.9, soft: 0.1 },
      { q: 1.43, tip: 1.3, half: 1.6, soft: 0.1 },
      { q: 1.8, tip: 2.4, half: 3.0, soft: 0.1 },
    ];

    function sample(q) {
      let i = 0;
      while (i < KEYS.length - 2 && q > KEYS[i + 1].q) i += 1;
      const a = KEYS[i];
      const b = KEYS[Math.min(i + 1, KEYS.length - 1)];
      const span = b.q - a.q || 1;
      const t = clamp((q - a.q) / span, 0, 1);
      return {
        tip: a.tip + (b.tip - a.tip) * t,
        half: a.half + (b.half - a.half) * t,
        soft: a.soft + (b.soft - a.soft) * t,
      };
    }

    const ASPECT = 1.7; // 96 × 60 画布被拉伸到视口：按常见桌面宽高比取值
    const POINTS = 40;
    function buildCurve(tip, half) {
      const pts = new Float64Array((POINTS + 1) * 2);
      for (let i = 0; i <= POINTS; i += 1) {
        const yy = -0.3 + (tip + 0.3) * (i / POINTS);
        const cx = half * ASPECT * Math.pow(Math.max(0, 1 - yy / tip), 0.72);
        pts[i * 2] = cx;
        pts[i * 2 + 1] = yy;
      }
      return pts;
    }

    function mix(a, b, t) {
      return a + (b - a) * t;
    }

    function render(target) {
      const tip = Math.max(0.36, target.tip);
      const half = Math.max(0.12, target.half);
      const soft = Math.max(0.05, target.soft);
      const curve = buildCurve(tip, half);
      const aspect = ASPECT;

      for (let y = 0; y < H; y += 1) {
        const py = y / H;
        for (let x = 0; x < W; x += 1) {
          const px = Math.abs(x / W - 0.5) * aspect;
          // distance to the bowl's right wall, sampled as a polyline
          let best = Infinity;
          for (let i = 0; i < POINTS; i += 1) {
            const ax = curve[i * 2];
            const ay = curve[i * 2 + 1];
            const bx = curve[i * 2 + 2];
            const by = curve[i * 2 + 3];
            const dx = bx - ax;
            const dy = by - ay;
            const len2 = dx * dx + dy * dy || 1e-6;
            let t = ((px - ax) * dx + (py - ay) * dy) / len2;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            const qx = ax + dx * t - px;
            const qy = ay + dy * t - py;
            const d2 = qx * qx + qy * qy;
            if (d2 < best) best = d2;
          }
          const dist = Math.sqrt(best);
          const widthAt = half * aspect * Math.pow(Math.max(0, 1 - py / tip), 0.72);
          const inside = py <= tip && px <= widthAt;
          const sd = (inside ? -dist : dist) - 0.25;
          const g = 0.94 * (1 - smooth(clamp((sd + soft) / (2 * soft), 0, 1)));

          let r;
          let gc;
          let b;
          if (g < 0.38) {
            const k = smooth(clamp(g / 0.38, 0, 1));
            r = mix(255, 210, k);
            gc = mix(255, 218, k);
            b = mix(255, 255, k);
          } else {
            const k = smooth(clamp((g - 0.38) / 0.62, 0, 1));
            r = mix(210, 143, k);
            gc = mix(218, 213, k);
            b = mix(255, 241, k);
          }
          const idx = (y * W + x) * 4;
          data[idx] = r;
          data[idx + 1] = gc;
          data[idx + 2] = b;
          data[idx + 3] = 255;
        }
      }
      ctx.putImageData(image, 0, 0);
    }

    const reduce = isReducedMotion();
    let current = { tip: 0.3, half: 0.34, soft: 0.22 };
    let raf = 0;
    let running = false;
    let lastFrame = 0;
    const FRAME = 1000 / 30;
    const startedAt = performance.now();
    let introDone = false;

    function qNow() {
      return window.scrollY / Math.max(1, vh());
    }

    function stop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      running = false;
    }

    function loop(now) {
      if (!running) return;
      raf = requestAnimationFrame(loop);
      if (document.hidden) return;
      if (now - lastFrame < FRAME) return;
      lastFrame = now;
      const q = qNow();
      if (q > 2.6) {
        stop();
        return;
      }

      const elapsed = now - startedAt;
      if (!introDone && elapsed < 1300) {
        // Intro: nothing → band → bowl; assign directly while the box blooms in.
        const phase = clamp((elapsed - 250) / 1050, 0, 1);
        const base = sample(0);
        const k = smooth(phase);
        current = {
          tip: mix(-0.3, base.tip, k),
          half: mix(0.3, base.half, k),
          soft: mix(0.1, base.soft, k),
        };
      } else {
        introDone = true;
        const target = sample(q);
        target.tip += Math.sin(now * 0.00033 + 1.3) * 0.02;
        target.half += Math.sin(now * 0.0005) * 0.015;
        current = {
          tip: current.tip + (target.tip - current.tip) * 0.12,
          half: current.half + (target.half - current.half) * 0.12,
          soft: current.soft + (target.soft - current.soft) * 0.12,
        };
      }
      render(current);
    }

    function start() {
      if (reduce || running) return;
      if (document.hidden) return;
      running = true;
      lastFrame = 0;
      raf = requestAnimationFrame(loop);
    }

    if (reduce) {
      render(sample(0));
      return;
    }
    render({ tip: -0.3, half: 0.3, soft: 0.1 });
    start();
    window.addEventListener('scroll', () => start(), { passive: true });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stop();
      else start();
    });
  }

  // ---------- home page choreography ----------
  function initHome() {
    if (document.body.getAttribute('data-page') !== 'home') return;
    const title = document.getElementById('hero-title');
    const stmt = document.getElementById('stmt');
    const h2 = document.getElementById('split-h2');
    const navCta = document.querySelector('[data-nav] .nav-cta');
    const reduce = isReducedMotion();

    document.body.classList.add('ready');

    // 静态降级：不拆字、不加动画，标题与索引内容直接以最终状态呈现。
    if (reduce) {
      if (navCta) navCta.classList.add('is-on');
      return;
    }

    // 逐字动画会把可见字符设为 aria-hidden；先在容器上保留完整可访问名称。
    for (const node of [title, stmt, h2]) {
      if (!node || node.getAttribute('aria-label')) continue;
      const text = node.textContent.replace(/\s+/g, ' ').trim();
      if (text) node.setAttribute('aria-label', text);
    }

    const heroChars = title ? splitChars(title) : [];
    const stmtChars = stmt ? splitChars(stmt) : [];
    const darkChars = h2 ? splitChars(h2) : [];    const mountedAt = performance.now();
    let painted = -1;

    function heroFrame(now) {
      const p = clamp((now - mountedAt - 120) / 1250, 0, 1);
      if (Math.abs(p - painted) > 0.002 || p === 1) {
        painted = p;
        paintChars(heroChars, p, 0.35, 'hero');
      }
      if (p < 1) requestAnimationFrame(heroFrame);
    }
    requestAnimationFrame(heroFrame);

    if (navCta) {
      window.setTimeout(() => navCta.classList.add('is-on'), 650);
    }

    // 短标题一次性入场：进入视口时逐字绘制到最终状态，之后不再监听滚动。
    function revealOnce(chars, mode) {
      if (!chars.length) return;
      const start = performance.now();
      function frame(now) {
        const p = clamp((now - start) / 820, 0, 1);
        paintChars(chars, p, 0.45, mode);
        if (p < 1) requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    }

    const targets = [
      { node: stmt, chars: stmtChars, mode: 'statement' },
      { node: h2, chars: darkChars, mode: 'dark' },
    ].filter((item) => item.node && item.chars.length);

    if (targets.length && 'IntersectionObserver' in window) {
      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const target = targets.find((item) => item.node === entry.target);
            observer.unobserve(entry.target);
            if (target) revealOnce(target.chars, target.mode);
          }
        },
        { rootMargin: '0px 0px -14% 0px', threshold: 0.25 }
      );
      targets.forEach((item) => observer.observe(item.node));
    } else {
      targets.forEach((item) => paintChars(item.chars, 1, 0.45, item.mode));
    }
  }

  // ---------- simple scroll fade ----------
  function initFade() {
    const nodes = Array.from(document.querySelectorAll('[data-fade]'));
    if (!nodes.length || isReducedMotion() || !('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.style.opacity = '1';
            observer.unobserve(entry.target);
          }
        }
      },
      { rootMargin: '0px 0px -12% 0px' }
    );
    nodes.forEach((node) => {
      node.style.opacity = '0';
      node.style.transition = 'opacity .7s cubic-bezier(.22,.7,.2,1)';
      observer.observe(node);
    });
  }

  /* ---------- 资源图标 ---------- */
  const ICON_DIR = '/assets/icons/';
  const FALLBACK_ICON = ICON_DIR + 'fallback.svg';
  let iconManifest = null;
  let iconManifestPromise = null;

  function loadIconManifest() {
    if (!iconManifestPromise) {
      iconManifestPromise = fetch(ICON_DIR + 'manifest.json', { credentials: 'same-origin' })
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => {
          iconManifest = data && data.icons ? data.icons : {};
          return iconManifest;
        })
        .catch(() => {
          iconManifest = {};
          return iconManifest;
        });
    }
    return iconManifestPromise;
  }

  /* 名称命中关键词时给出兜底图标，避免未登记条目没有可视入口 */
  const ICON_RULES = [
    [/浏览器|浏览|导航|网址/i, 'globe'],
    [/视频|剪辑|录屏|影像/i, 'film'],
    [/音乐|音频|播放/i, 'music'],
    [/下载|解析|网盘/i, 'download'],
    [/终端|命令行|shell|harness/i, 'terminal'],
    [/代码|编辑器|ide|开发/i, 'brackets'],
    [/卸载|清理|清理器/i, 'trash'],
    [/驱动|芯片|固件/i, 'chip'],
    [/设计|三维|3d|渲染/i, 'cube'],
    [/文献|论文|笔记|书/i, 'book'],
    [/远控|远程|桌面/i, 'screens'],
    [/素材|图库|图片/i, 'swatch'],
    [/投稿|审核/i, 'share'],
  ];

  function iconFor(item) {
    if (!item) return FALLBACK_ICON;
    const name = item.name || '';
    if (iconManifest && iconManifest[name]) return iconManifest[name];
    for (const [pattern, slug] of ICON_RULES) {
      if (pattern.test(name)) return ICON_DIR + 'cat-' + slug + '.svg';
    }
    return FALLBACK_ICON;
  }

  /* 图片加载失败时退回 fallback，保证永远有可视图标 */
  function iconImage(item, className, size) {
    const image = el('img', {
      class: className,
      src: iconFor(item),
      alt: '',
      width: size,
      height: size,
      loading: 'lazy',
      decoding: 'async',
    });
    image.dataset.iconName = (item && item.name) || '';
    image.addEventListener('error', function onIconError() {
      image.removeEventListener('error', onIconError);
      image.src = FALLBACK_ICON;
    });
    return image;
  }

  function refreshRenderedIcons() {
    const images = document.querySelectorAll('img[data-icon-name]');
    images.forEach((image) => {
      const name = image.dataset.iconName;
      const next = iconFor({ name });
      if (next && image.getAttribute('src') !== next) image.setAttribute('src', next);
    });
  }

  function bootIcons() {
    loadIconManifest().then(() => {
      refreshRenderedIcons();
      document.documentElement.classList.add('icons-ready');
      window.dispatchEvent(new CustomEvent('sy:iconsready'));
    });
  }

  function resourceCard(item) {
    const href = `/resources/${item.id}`;
    const top = el('div', { class: 'res-top' }, [
      el('span', { class: 'badge', text: item.type === 'website' ? '网站' : '软件' }),
      item.platform
        ? el('span', { class: 'badge platform', text: item.platform === 'android' ? 'Android' : 'Windows' })
        : null,
      el('span', { text: item.category ? item.category.name : '未分类' }),
    ]);
    const title = el('h3', null, [el('span', { class: 'res-title', text: item.name })]);
    const summary = el('p', { class: 'summary', text: item.summary || '暂无简介' });
    const tags = el(
      'div',
      { class: 'tags' },
      (item.tags || []).slice(0, 3).map((tag) => el('span', { class: 'tag-pill', text: tag }))
    );
    const meta = el('div', { class: 'meta' }, [
      el('span', { text: item.type === 'software' && item.file ? formatBytes(item.file.size) : '阅读介绍' }),
      el('span', { text: formatDate(item.updatedAt) }),
    ]);
    const bay = el('div', { class: 'res-icon' }, [iconImage(item, 'res-icon-img', 48)]);
    const body = el('div', { class: 'res-body' }, [top, title, summary, tags, meta]);
    // 整卡一个原生链接：中键 / Ctrl / 右键 / Tab+Enter 都由浏览器处理，卡内不放第二个 a。
    const link = el('a', { class: 'res-link', href, draggable: 'false' }, [bay, body]);
    return el('article', { class: 'res', 'data-res-id': String(item.id) }, [link]);
  }

  window.SY = {
    el,
    api,
    formatDate,
    formatBytes,
    toast,
    params,
    arrowSvg,
    isReducedMotion,
    resourceCard,
    iconFor,
    iconImage,
    refreshRenderedIcons,
    loadIconManifest,
    settings,
    applySettings,
    pageTitle,
  };

  /* C2：整卡链接 + 文本拖选。
     只有「同一次主指针手势压在同一张卡上、并且从这张卡里拖出了距离或选区」才取消导航；
     键盘激活（Enter，detail === 0）、Ctrl/中键、页面别处的既有选区都不受影响。 */
  function initCardSelectionGuard() {
    let press = null;

    const linkOf = (node) => (node instanceof Element ? node.closest('.res-link') : null);

    const reset = () => {
      press = null;
    };

    document.addEventListener(
      'pointerdown',
      (event) => {
        if (!event.isPrimary || event.button !== 0) {
          reset();
          return;
        }
        const link = linkOf(event.target);
        press = link
          ? { link, pointerId: event.pointerId, x: event.clientX, y: event.clientY }
          : null;
      },
      true
    );

    document.addEventListener(
      'pointercancel',
      (event) => {
        if (press && event.pointerId === press.pointerId) reset();
      },
      true
    );

    document.addEventListener(
      'pointerup',
      (event) => {
        if (!press) return;
        if (event.pointerId !== press.pointerId) {
          reset();
          return;
        }
        press.releasedX = event.clientX;
        press.releasedY = event.clientY;
      },
      true
    );

    document.addEventListener(
      'click',
      (event) => {
        const state = press;
        reset();
        const link = linkOf(event.target);
        if (!state || !link || link !== state.link) return;
        /* 键盘激活（Enter/Space）detail 为 0；带修饰键的点击交给浏览器开新标签。 */
        if (event.detail === 0) return;
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const moved =
          Math.hypot(event.clientX - state.x, event.clientY - state.y) > 4 ||
          (state.releasedX !== undefined &&
            Math.hypot(state.releasedX - state.x, state.releasedY - state.y) > 4);
        const selection = window.getSelection();
        const selected =
          Boolean(selection && !selection.isCollapsed && selection.toString().trim()) &&
          link.contains(selection.anchorNode) &&
          link.contains(selection.focusNode);
        if (moved || selected) event.preventDefault();
      },
      true
    );
  }

  function init() {
    initCardSelectionGuard();
    bootIcons();
    initNav();
    initHeroCanvas();
    initHome();
    initFade();
    settings().then(applySettings);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
