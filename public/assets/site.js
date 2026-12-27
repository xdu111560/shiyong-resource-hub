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

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const LUCIDE_ICONS = {
    chevronDown: [['path', { d: 'm6 9 6 6 6-6' }]],
    search: [['circle', { cx: '11', cy: '11', r: '7' }], ['path', { d: 'm20 20-3.5-3.5' }]],
    heart: [['path', { d: 'M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z' }]],
    heartFill: [['path', { d: 'M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z', fill: 'currentColor' }]],
    message: [['path', { d: 'M7.9 20A9 9 0 1 0 4 16.1L2 22Z' }]],
    external: [['path', { d: 'M15 3h6v6' }], ['path', { d: 'M10 14 21 3' }], ['path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }]],
    flag: [['path', { d: 'M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z' }], ['line', { x1: '4', x2: '4', y1: '22', y2: '15' }]],
    bookmark: [['path', { d: 'm19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z' }]],
    clock: [['circle', { cx: '12', cy: '12', r: '9' }], ['path', { d: 'M12 7v5l3 2' }]],
    user: [['circle', { cx: '12', cy: '8', r: '4' }], ['path', { d: 'M20 21a8 8 0 0 0-16 0' }]],
    key: [['circle', { cx: '7.5', cy: '15.5', r: '4.5' }], ['path', { d: 'm21 2-9.6 9.6' }], ['path', { d: 'm15.5 7.5 3 3L22 7l-3-3' }]],
    logout: [['path', { d: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4' }], ['polyline', { points: '16 17 21 12 16 7' }], ['line', { x1: '21', x2: '9', y1: '12', y2: '12' }]],
    sparkles: [['path', { d: 'm12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z' }]],
    globe: [['circle', { cx: '12', cy: '12', r: '9' }], ['path', { d: 'M3 12h18' }], ['path', { d: 'M12 3a14.5 14.5 0 0 0 0 18 14.5 14.5 0 0 0 0-18' }]],
    monitor: [['rect', { x: '2', y: '3', width: '20', height: '14', rx: '2' }], ['path', { d: 'M8 21h8' }], ['path', { d: 'M12 17v4' }]],
    close: [['path', { d: 'M18 6 6 18' }], ['path', { d: 'm6 6 12 12' }]],
    arrowRight: [['path', { d: 'M5 12h14' }], ['path', { d: 'm12 5 7 7-7 7' }]],
    edit: [['path', { d: 'M12 20h9' }], ['path', { d: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z' }]],
    plus: [['path', { d: 'M12 5v14' }], ['path', { d: 'M5 12h14' }]],
    check: [['path', { d: 'M20 6 9 17l-5-5' }]],
  };

  function svgIcon(name, size, className) {
    const shapes = LUCIDE_ICONS[name];
    const svg = document.createElementNS(SVG_NS, 'svg');
    const px = String(size || 16);
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', px);
    svg.setAttribute('height', px);
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.9');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    if (className) svg.setAttribute('class', className);
    if (shapes) {
      for (const [tag, attrs] of shapes) {
        const node = document.createElementNS(SVG_NS, tag);
        for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
        svg.appendChild(node);
      }
    }
    return svg;
  }

  function arrowSvg() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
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
    if (!body) return `${siteName} · 网站与软件目录`;
    const fixed = body.getAttribute('data-page-title');
    if (fixed) return fixed.includes('·') ? fixed : `${fixed} · ${siteName}`;
    return `${siteName} · 网站与软件目录`;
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
  function initNavMore(nav) {
    const links = nav.querySelector('.nav-links');
    if (!links || links.querySelector('.nav-more')) return;
    const secondary = Array.from(links.querySelectorAll(':scope > a')).filter((a) => {
      const href = a.getAttribute('href') || '';
      return href === '/about' || href === '/submit';
    });
    if (!secondary.length) return;

    const hasCurrent = secondary.some((a) => a.getAttribute('aria-current') === 'page');
    const menuId = 'nav-more-menu';
    const trigger = el(
      'button',
      {
        type: 'button',
        class: 'nav-more-btn',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        'aria-controls': menuId,
        dataset: hasCurrent ? { current: 'true' } : undefined,
      },
      [el('span', { text: '更多' }), svgIcon('chevronDown', 14, 'nav-more-caret')]
    );
    const panel = el('div', { class: 'nav-more-panel', id: menuId, role: 'menu', 'aria-label': '更多页面', hidden: true });
    for (const link of secondary) {
      link.setAttribute('role', 'menuitem');
      link.classList.add('nav-more-item');
      panel.appendChild(link);
    }
    const group = el('div', { class: 'nav-more' }, [trigger, panel]);
    links.appendChild(group);

    const items = () => Array.from(panel.querySelectorAll('a[role="menuitem"]'));
    const isOpen = () => !panel.hidden;
    const setOpen = (open, focusTarget) => {
      panel.hidden = !open;
      group.classList.toggle('is-open', open);
      trigger.setAttribute('aria-expanded', String(open));
      if (open && focusTarget) focusTarget.focus();
    };

    trigger.addEventListener('click', () => {
      const opening = !isOpen();
      setOpen(opening, opening ? items()[0] : null);
    });

    trigger.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        setOpen(true, items()[0]);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        const list = items();
        setOpen(true, list[list.length - 1]);
      } else if (event.key === 'Escape' && isOpen()) {
        event.preventDefault();
        setOpen(false);
        trigger.focus();
      }
    });

    panel.addEventListener('keydown', (event) => {
      const list = items();
      const idx = list.indexOf(document.activeElement);
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        trigger.focus();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (list.length) list[(idx + 1 + list.length) % list.length].focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (list.length) list[(idx - 1 + list.length) % list.length].focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        if (list.length) list[0].focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        if (list.length) list[list.length - 1].focus();
      } else if (event.key === 'Tab') {
        setOpen(false);
      }
    });

    document.addEventListener('pointerdown', (event) => {
      if (!isOpen()) return;
      if (group.contains(event.target)) return;
      setOpen(false);
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && isOpen()) {
        setOpen(false);
        trigger.focus();
      }
    });
  }

  function initNav() {
    const nav = document.querySelector('[data-nav]') || document.querySelector('header.nav');
    if (!nav) return;
    if (document.body && document.body.dataset.page !== 'admin') {
      initNavMore(nav);
    }
    const onScroll = () => {
      nav.classList.toggle('is-scrolled', window.scrollY > 20);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });

    const toggle = document.querySelector('.nav-toggle');
    const menu = document.querySelector('.mobile-menu');
    if (toggle && menu) {
      const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
      menu.querySelectorAll('a').forEach((link) => {
        const href = (link.getAttribute('href') || '').replace(/\/+$/, '') || '/';
        if (href === pathname) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      });
      const setOpen = (open) => {
        menu.classList.toggle('is-open', open);
        toggle.setAttribute('aria-expanded', String(open));
        // B3-R3：按钮名称与展开状态保持一致，屏幕阅读器读到的就是当前动作。
        toggle.setAttribute('aria-label', open ? '关闭菜单' : '打开菜单');
      };
      toggle.addEventListener('click', () => setOpen(!menu.classList.contains('is-open')));
      menu.addEventListener('click', (event) => {
        if (event.target.closest('a')) setOpen(false);
      });
      document.addEventListener('pointerdown', (event) => {
        if (!menu.classList.contains('is-open')) return;
        if (menu.contains(event.target) || toggle.contains(event.target)) return;
        setOpen(false);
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

  // ---------- home page ----------
  // 标题与导航 CTA 直接以最终样式呈现，不做拆字、模糊或延迟观察。
  function initHome() {
    if (document.body.getAttribute('data-page') !== 'home') return;
    document.body.classList.add('ready');
    const navCta = document.querySelector('[data-nav] .nav-cta');
    if (navCta) navCta.classList.add('is-on');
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
    if (item.iconUrl) return item.iconUrl;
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
    if (item && item.iconUrl) image.dataset.managedIcon = 'true';
    image.addEventListener('error', function onIconError() {
      image.removeEventListener('error', onIconError);
      image.src = FALLBACK_ICON;
    });
    return image;
  }

  function refreshRenderedIcons() {
    const images = document.querySelectorAll('img[data-icon-name]');
    images.forEach((image) => {
      // A resource's uploaded/curated icon takes precedence over the legacy name map.
      // Keep an error fallback too: loading the manifest must not retry a failed icon.
      if (image.dataset.managedIcon === 'true' || (image.getAttribute('src') || '').startsWith('/media/icons/')) return;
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

  /* ---------- 同源图标低强度提色（R8） ---------- */
  const DEFAULT_BRAND_RGB = '49, 90, 220';
  const brandColorCache = new Map();
  let sampleCanvas = null;
  let sampleCtx = null;

  function sampleIconColor(img) {
    try {
      const src = img.currentSrc || img.getAttribute('src') || '';
      if (!src) return DEFAULT_BRAND_RGB;
      const url = new URL(src, window.location.origin);
      if (url.origin !== window.location.origin) return DEFAULT_BRAND_RGB;
      const key = url.pathname + url.search;
      if (brandColorCache.has(key)) return brandColorCache.get(key);
      if (!img.naturalWidth || !img.naturalHeight) return DEFAULT_BRAND_RGB;
      if (!sampleCanvas) {
        sampleCanvas = document.createElement('canvas');
        sampleCanvas.width = 16;
        sampleCanvas.height = 16;
        sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
      }
      if (!sampleCtx) return DEFAULT_BRAND_RGB;
      sampleCtx.clearRect(0, 0, 16, 16);
      sampleCtx.drawImage(img, 0, 0, 16, 16);
      const data = sampleCtx.getImageData(0, 0, 16, 16).data;
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let wSum = 0;
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3];
        if (a < 140) continue;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const lum = (max + min) / 510;
        if (lum < 0.12 || lum > 0.92) continue;
        const sat = max === 0 ? 0 : (max - min) / max;
        if (sat < 0.2) continue;
        const weight = sat * (a / 255);
        rSum += r * weight;
        gSum += g * weight;
        bSum += b * weight;
        wSum += weight;
      }
      if (wSum < 0.35) {
        brandColorCache.set(key, DEFAULT_BRAND_RGB);
        return DEFAULT_BRAND_RGB;
      }
      const r = Math.min(235, Math.max(48, Math.round(rSum / wSum)));
      const g = Math.min(235, Math.max(64, Math.round(gSum / wSum)));
      const b = Math.min(245, Math.max(92, Math.round(bSum / wSum)));
      const rgb = `${r}, ${g}, ${b}`;
      brandColorCache.set(key, rgb);
      return rgb;
    } catch {
      return DEFAULT_BRAND_RGB;
    }
  }

  function applyBrandTint(target, img) {
    if (!target || !img) return;
    target.style.setProperty('--card-brand-rgb', DEFAULT_BRAND_RGB);
    const apply = () => {
      if (!target.isConnected) return;
      target.style.setProperty('--card-brand-rgb', sampleIconColor(img));
    };
    if (img.complete && img.naturalWidth > 0) apply();
    else img.addEventListener('load', apply, { once: true });
  }

  const PRICING_LABELS = { free: '免费', freemium: '基础免费 · 含付费项', paid: '付费', unknown: '费用待核验' };
  const VERIFY_LABELS = { verified: '已核验', partial: '部分核验', pending: '待核验' };

  function resourceCard(item) {
    const platformTitle = (item.platformLinks?.length ? item.platformLinks.map(x => ({android:'Android',windows:'Windows',macos:'macOS',linux:'Linux',ios:'iOS'})[x.platform]).join(' / ') : item.platform === 'android' ? 'Android' : 'Windows');
    const platformLabel = platformTitle;
    const href = `/resources/${item.id}`;
    const img = iconImage(item, 'res-icon-img', 48);
    const bay = el('div', { class: 'res-icon' }, [img]);
    const typeTag = el('span', { class: 'badge res-type-badge', text: item.type === 'website' ? '网站' : '软件' });
    const title = el('h3', null, [el('span', { class: 'res-title', text: item.name || '未命名资源' })]);
    const headCopy = el('div', { class: 'res-head-copy' }, [title, typeTag]);
    const head = el('div', { class: 'res-head' }, [bay, headCopy]);

    const raw = (item.summary || '').trim() || '暂无简介';
    const usage = raw.replace(/^[^？。]{1,32}？(?=.{10})/u,'');
    const segments = usage.match(/[^。！？!?；;\n]+[。！？!?；;]?/g) || [usage];
    let leadText = '';
    for (const segment of segments) {
      leadText += segment;
      if (/[。！；;]$/.test(segment) && leadText.trim().length >= 8) break;
      if (leadText.trim().length > 140) break;
    }
    leadText = leadText.trim();
    const restText = usage.slice(usage.indexOf(leadText) + leadText.length).trim();
    const summary = el('p', { class: 'summary' }, [
      el('span', { class: 'summary-lead', text: leadText }),
      restText ? el('span', { class: 'summary-rest', text: restText }) : null,
    ]);
    const pricing = item.pricing || { type: 'unknown', note: '' };
    const pricingLabel = PRICING_LABELS[pricing.type] || PRICING_LABELS.unknown;
    const state = item.verificationState || 'pending';
    const statusText = `${VERIFY_LABELS[state] || VERIFY_LABELS.pending}`;
    const meta = el('div', { class: 'meta res-meta' }, [
      item.platform
        ? el('span', { class: 'badge platform', text: platformLabel, title: platformTitle })
        : null,
      el('span', { class: 'res-price', text: pricingLabel }),
      el('span', { class: 'res-category', text: item.category ? item.category.name : (item.type === 'website' ? '网站' : '未分类') }),
      el('span', { class: `res-verify is-${state}`, text: statusText }),
    ]);
    const body = el('div', { class: 'res-body' }, [head, summary, meta]);
    // 整卡一个原生链接：中键 / Ctrl / 右键 / Tab+Enter 都由浏览器处理，卡内不放第二个 a。
    const link = el('a', { class: 'res-link', href, draggable: 'false' }, [body]);
    link.addEventListener('click', () => {
      try { sessionStorage.setItem('sy:resourceReturn', JSON.stringify({id:String(item.id),type:item.type,href:location.pathname+location.search})); }
      catch { /* Public navigation works without storage. */ }
    });
    const commentHref = `${href}#comments`;
    const count = Number(item.commentCount || 0);
    const foot = count > 0
      ? el('div', { class: 'res-foot' }, [
        el('a', { class: 'res-comments', href: commentHref }, [
          svgIcon('message', 13, 'res-comments-svg'),
          el('span', { text: `留言 · ${count}` }),
        ]),
      ])
      : null;
    const article = el('article', { class: 'res', 'data-res-id': String(item.id) }, [link, foot].filter(Boolean));
    applyBrandTint(article, img);
    if (window.SY.library && ['home','software','websites','resource'].includes(document.body.dataset.page)) {
      const save = el('button', {
        class: 'quick-save',
        type: 'button',
        'aria-pressed': 'false',
        'aria-label': '收藏 ' + (item.name || '资源'),
      });
      window.SY.library.bindFavoriteButton(save, item.id, item.name || '资源');
      article.append(save);
    }
    return article;
  }

  // Keep the permutation when returning from a detail page, reshuffle on a fresh first-page visit.
  function randomSeed() {
    const key = 'sy:shuffle:' + location.pathname;
    const fresh = String(Math.floor(Math.random() * 2147483647));
    try {
      const first = !new URLSearchParams(location.search).has('page');
      const returning = performance.getEntriesByType('navigation')[0]?.type === 'back_forward';
      const seed = (first && !returning ? null : sessionStorage.getItem(key)) || fresh;
      sessionStorage.setItem(key, seed);
      return seed;
    } catch { return fresh; }
  }

  window.SY = {
    randomSeed,
    el,
    api,
    formatDate,
    formatBytes,
    toast,
    params,
    arrowSvg,
    svgIcon,
    applyBrandTint,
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

  /* ---------- R6: Global quick search palette (Ctrl+K / Cmd+K + mobile button) ---------- */
  function initQuickSearch() {
    if (!document.body || document.body.dataset.page === 'admin') return;
    const navSide = document.querySelector('header.nav .nav-side');
    if (!navSide || navSide.querySelector('.nav-search-btn')) return;

    const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
    const kbdLabel = isMac ? '⌘K' : 'Ctrl K';
    const triggerBtn = el(
      'button',
      {
        type: 'button',
        class: 'nav-search-btn',
        'aria-label': '快捷搜索（' + kbdLabel + '）',
        'aria-haspopup': 'dialog',
      },
      [
        svgIcon('search', 16, 'nav-search-ic'),
        el('span', { class: 'nav-search-label', text: '搜索' }),
        el('kbd', { class: 'nav-search-kbd', text: kbdLabel }),
      ]
    );
    navSide.insertBefore(triggerBtn, navSide.firstChild);

    let dialogEl = null;
    let searchInput = null;
    let resultsEl = null;
    let statusEl = null;
    let prevFocus = null;
    let selectedType = '';
    let seq = 0;
    let timer = 0;
    let abortCtrl = null;
    let composing = false;
    let activeIdx = -1;

    function options() {
      return resultsEl ? Array.from(resultsEl.querySelectorAll('[role="option"]')) : [];
    }

    function setActive(idx) {
      const list = options();
      activeIdx = idx;
      list.forEach((node, i) => {
        const active = i === idx;
        node.setAttribute('aria-selected', String(active));
        node.classList.toggle('is-active', active);
      });
      if (idx >= 0 && list[idx]) {
        searchInput.setAttribute('aria-activedescendant', list[idx].id);
        list[idx].scrollIntoView({ block: 'nearest' });
      } else if (searchInput) {
        searchInput.removeAttribute('aria-activedescendant');
      }
    }

    function fullSearchUrl(queryText) {
      const qs = new URLSearchParams();
      if (queryText) qs.set('q', queryText);
      if (selectedType) qs.set('type', selectedType);
      return '/' + (qs.toString() ? '?' + qs.toString() : '');
    }

    function closePalette() {
      window.clearTimeout(timer);
      if (abortCtrl) { abortCtrl.abort(); abortCtrl = null; }
      if (dialogEl && dialogEl.open) dialogEl.close();
    }

    function renderIdle() {
      if (!resultsEl) return;
      resultsEl.textContent = '';
      activeIdx = -1;
      statusEl.textContent = '输入名称或用途快速直达，按 Enter 查看全部搜索结果';
      resultsEl.appendChild(el('div', { class: 'cmdk-group', text: '试试搜索' }));
      let i = 0;
      for (const kw of ['画流程图', '传文件', '剪视频', '谷歌浏览器']) {
        const btn = el(
          'button',
          { type: 'button', class: 'cmdk-item', id: `cmdk-opt-${i++}`, role: 'option', 'aria-selected': 'false' },
          [svgIcon('search', 15, 'cmdk-item-ic'), el('span', { class: 'cmdk-item-name', text: kw })]
        );
        btn.addEventListener('click', () => {
          searchInput.value = kw;
          searchInput.focus();
          runQuery(kw);
        });
        resultsEl.appendChild(btn);
      }
      resultsEl.appendChild(el('div', { class: 'cmdk-group', text: '快捷入口' }));
      for (const [href, label, icon] of [['/websites', '找网站', 'globe'], ['/software', '找软件', 'monitor'], ['/saved', '我的收藏', 'bookmark']]) {
        const link = el(
          'a',
          { class: 'cmdk-item', id: `cmdk-opt-${i++}`, role: 'option', 'aria-selected': 'false', href },
          [svgIcon(icon, 15, 'cmdk-item-ic'), el('span', { class: 'cmdk-item-name', text: label })]
        );
        resultsEl.appendChild(link);
      }
    }

    function renderResults(queryText, items, errorMessage) {
      resultsEl.textContent = '';
      activeIdx = -1;
      let i = 0;
      if (errorMessage) {
        statusEl.textContent = errorMessage;
      } else if (!items.length) {
        statusEl.textContent = `没有直接匹配「${queryText}」的建议，仍可按 Enter 提交完整搜索`;
      } else {
        statusEl.textContent = `找到 ${items.length} 条建议，上下键选择、Enter 打开`;
        const appendGroup = (label, list) => {
          if (!list.length) return;
          resultsEl.appendChild(el('div', { class: 'cmdk-group', text: label }));
          for (const item of list) {
            const href = '/resources/' + item.id;
            const link = el(
              'a',
              { class: 'cmdk-item', id: `cmdk-opt-${i++}`, role: 'option', 'aria-selected': 'false', href },
              [
                el('span', { class: 'cmdk-thumb' }, [iconImage(item, 'cmdk-icon', 28)]),
                el('span', { class: 'cmdk-copy' }, [
                  el('span', { class: 'cmdk-item-name', text: item.name }),
                  el('span', { class: 'cmdk-item-sub', text: (item.summary || '暂无简介').trim() }),
                ]),
                svgIcon('arrowRight', 14, 'cmdk-go'),
              ]
            );
            link.addEventListener('click', () => {
              try {
                sessionStorage.setItem(
                  'sy:resourceReturn',
                  JSON.stringify({ id: String(item.id), type: item.type, href: window.location.pathname + window.location.search })
                );
              } catch {}
            });
            resultsEl.appendChild(link);
          }
        };
        appendGroup('网站', items.filter((x) => x.type === 'website'));
        appendGroup('软件', items.filter((x) => x.type === 'software'));
      }

      const fullLink = el(
        'a',
        { class: 'cmdk-item cmdk-submit-all', id: `cmdk-opt-${i++}`, role: 'option', 'aria-selected': 'false', href: fullSearchUrl(queryText) },
        [
          svgIcon('search', 15, 'cmdk-item-ic'),
          el('span', { class: 'cmdk-item-name', text: `提交完整搜索「${queryText}」` }),
          svgIcon('arrowRight', 14, 'cmdk-go'),
        ]
      );
      resultsEl.appendChild(fullLink);
    }

    async function runQuery(queryText) {
      const q = (queryText || '').trim().slice(0, 80);
      if (!q) { renderIdle(); return; }
      const mySeq = ++seq;
      if (abortCtrl) abortCtrl.abort();
      abortCtrl = new AbortController();
      const slowTimer = window.setTimeout(() => {
        if (mySeq === seq && statusEl) statusEl.textContent = '正在搜索建议…（也可直接按 Enter 提交完整搜索）';
      }, 180);
      const qs = new URLSearchParams({ q, pageSize: '6', suggest: '1' });
      if (selectedType) qs.set('type', selectedType);
      try {
        const data = await api('/api/resources?' + qs.toString(), { signal: abortCtrl.signal });
        window.clearTimeout(slowTimer);
        if (mySeq !== seq) return;
        renderResults(q, Array.isArray(data.items) ? data.items : [], '');
      } catch (err) {
        window.clearTimeout(slowTimer);
        if (mySeq !== seq || (err && err.name === 'AbortError')) return;
        renderResults(q, [], '网络较慢或建议暂不可用，按 Enter 仍可提交完整搜索');
      }
    }

    function schedule() {
      window.clearTimeout(timer);
      const q = searchInput.value.trim().slice(0, 80);
      if (!q) { renderIdle(); return; }
      timer = window.setTimeout(() => runQuery(q), 250);
    }

    function buildDialog() {
      if (dialogEl) return dialogEl;
      searchInput = el('input', {
        type: 'search',
        id: 'sy-cmdk-input',
        class: 'cmdk-input',
        maxlength: '80',
        autocomplete: 'off',
        spellcheck: 'false',
        placeholder: '搜索工具名称或用途…',
        'aria-label': '全站快捷搜索',
        role: 'combobox',
        'aria-autocomplete': 'list',
        'aria-controls': 'sy-cmdk-list',
        'aria-expanded': 'true',
      });
      const closeBtn = el('button', { type: 'button', class: 'cmdk-close', 'aria-label': '关闭搜索面板' }, [svgIcon('close', 16)]);
      closeBtn.addEventListener('click', closePalette);
      const typeBar = el('div', { class: 'cmdk-types', role: 'group', 'aria-label': '按类型筛选' });
      for (const [val, label] of [['', '全部'], ['website', '网站'], ['software', '软件']]) {
        const chip = el('button', { type: 'button', class: 'cmdk-type', 'aria-pressed': String(val === selectedType), text: label });
        chip.addEventListener('click', () => {
          selectedType = val;
          typeBar.querySelectorAll('.cmdk-type').forEach((b) => b.setAttribute('aria-pressed', String(b === chip)));
          if (searchInput.value.trim()) runQuery(searchInput.value);
          searchInput.focus();
        });
        typeBar.appendChild(chip);
      }
      statusEl = el('p', { class: 'cmdk-status', role: 'status', 'aria-live': 'polite' });
      resultsEl = el('div', { class: 'cmdk-list', id: 'sy-cmdk-list', role: 'listbox', 'aria-label': '搜索结果' });
      const formEl = el('form', { class: 'cmdk-head', role: 'search' }, [
        svgIcon('search', 18, 'cmdk-lead-ic'),
        searchInput,
        closeBtn,
      ]);
      formEl.addEventListener('submit', (event) => {
        event.preventDefault();
        const q = searchInput.value.trim().slice(0, 80);
        if (!q) return;
        window.location.assign(fullSearchUrl(q));
      });
      const panel = el('div', { class: 'cmdk-panel' }, [formEl, typeBar, statusEl, resultsEl]);
      dialogEl = el('dialog', { class: 'sy-cmdk', 'aria-label': '全站快捷搜索' }, [panel]);
      dialogEl.addEventListener('click', (event) => {
        if (event.target === dialogEl) closePalette();
      });
      dialogEl.addEventListener('close', () => {
        window.clearTimeout(timer);
        if (abortCtrl) { abortCtrl.abort(); abortCtrl = null; }
        if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
          prevFocus.focus();
        }
        prevFocus = null;
      });
      dialogEl.addEventListener('keydown', (event) => {
        if (event.key === 'Tab') {
          const focusables = Array.from(dialogEl.querySelectorAll('input, button:not([disabled]), a[href]')).filter((n) => n.offsetParent !== null);
          if (!focusables.length) return;
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }
      });
      searchInput.addEventListener('compositionstart', () => { composing = true; window.clearTimeout(timer); });
      searchInput.addEventListener('compositionend', () => { composing = false; schedule(); });
      searchInput.addEventListener('blur', () => { composing = false; });
      searchInput.addEventListener('input', () => { if (!composing) schedule(); });
      searchInput.addEventListener('keydown', (event) => {
        const list = options();
        if (event.key === 'Escape') {
          event.preventDefault();
          closePalette();
        } else if (event.key === 'ArrowDown') {
          event.preventDefault();
          if (list.length) setActive((activeIdx + 1) % list.length);
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          if (list.length) setActive((activeIdx - 1 + list.length) % list.length);
        } else if (event.key === 'Enter' && activeIdx >= 0 && list[activeIdx]) {
          event.preventDefault();
          list[activeIdx].click();
        }
      });
      document.body.appendChild(dialogEl);
      return dialogEl;
    }

    function openPalette() {
      if (document.querySelector('dialog[open]:not(.sy-cmdk)')) return;
      prevFocus = document.activeElement;
      const dlg = buildDialog();
      if (!dlg.open) dlg.showModal();
      if (!searchInput.value.trim()) renderIdle();
      searchInput.focus();
      searchInput.select();
    }

    triggerBtn.addEventListener('click', openPalette);
    document.addEventListener('keydown', (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (String(event.key || '').toLowerCase() !== 'k') return;
      if (document.body.dataset.page === 'admin') return;
      if (dialogEl && dialogEl.open) {
        event.preventDefault();
        closePalette();
        return;
      }
      const active = document.activeElement;
      const inField = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable);
      if (inField) return;
      if (document.querySelector('dialog[open], [role="dialog"]:not([hidden])')) return;
      event.preventDefault();
      openPalette();
    });
  }

  function mountAiLauncher() {
    if (!document.body.hasAttribute('data-star-theme') || ['ai', 'admin'].includes(document.body.dataset.page)) {
      return;
    }
    const detailMatch = /^\/resources\/(\d+)$/.exec(location.pathname);
    const resourceId = detailMatch ? Number(detailMatch[1]) : null;
    const fullHref = resourceId ? `/ai?resource=${resourceId}` : '/ai';

    const launcher = el('button', {
      type: 'button',
      class: 'ai-launch',
      'aria-label': '打开拾用 AI 助手',
      'aria-expanded': 'false',
      'aria-controls': 'sy-ai-drawer',
      title: '拾用 AI 帮你选工具',
    }, [
      el('img', { src: '/assets/ai-star.svg', width: 26, height: 26, alt: '' }),
      el('span', { class: 'ai-launch-label', text: '拾用 AI' }),
    ]);
    document.body.append(launcher);

    document.getElementById('ask-home')?.addEventListener('click', () => {
      try {
        const input = document.getElementById('home-q');
        if (input && input.value) sessionStorage.setItem('sy:ai-draft', input.value);
      } catch {}
    });

    let drawer = null;
    let backdrop = null;
    let mounted = null;
    let loading = false;

    // 首页首屏顶部与搜索区已有 AI 入口，向下滚动后再柔和显现悬浮球，避免首屏视觉重复。
    const syncLauncherVisibility = () => {
      if (document.body.dataset.page !== 'home') return;
      const drawerOpen = Boolean(drawer && !drawer.hidden);
      launcher.classList.toggle('is-hero-hidden', !drawerOpen && window.scrollY < 320);
    };
    if (document.body.dataset.page === 'home') {
      syncLauncherVisibility();
      window.addEventListener('scroll', syncLauncherVisibility, { passive: true });
    }

    function loadAssetOnce(tag, attr, url) {
      return new Promise((resolve, reject) => {
        if (document.querySelector(`${tag}[${attr}="${url}"]`)) return resolve();
        const node = document.createElement(tag);
        if (tag === 'link') {
          node.rel = 'stylesheet';
          node.href = url;
        } else {
          node.src = url;
          node.defer = true;
        }
        node.onload = () => resolve();
        node.onerror = () => reject(new Error('资源加载失败'));
        document.head.append(node);
      });
    }

    function closeDrawer() {
      if (!drawer || drawer.hidden) return;
      if (mounted) mounted.closeRail();
      drawer.hidden = true;
      backdrop.hidden = true;
      launcher.setAttribute('aria-expanded', 'false');
      launcher.focus();
    }

    function buildDrawerDom() {
      backdrop = el('div', { class: 'ai-drawer-backdrop', hidden: true });
      const railToggle = el('button', { type: 'button', 'data-ai-rail-toggle': '', 'aria-expanded': 'false', text: '历史' });
      const fullLink = el('a', { href: fullHref, text: '完整页 ↗' });
      const closeBtn = el('button', { type: 'button', 'aria-label': '关闭拾用 AI', text: '×' });

      const head = el('div', { class: 'ai-drawer-head' }, [
        el('span', { class: 'ai-drawer-title' }, [
          el('img', { src: '/assets/ai-star.svg', width: 20, height: 20, alt: '' }),
          '拾用 AI',
        ]),
        el('div', { class: 'ai-drawer-head-actions' }, [railToggle, fullLink, closeBtn]),
      ]);

      const body = el('div', { class: 'ai-drawer-body' }, [
        el('div', { class: 'ai-rail-backdrop', 'data-ai-rail-backdrop': '', 'aria-hidden': 'true' }),
        el('aside', { class: 'ai-rail', 'data-ai-rail': '', 'aria-label': '历史对话' }, [
          el('div', { class: 'ai-rail-head' }, [
            el('strong', { text: '历史对话' }),
            el('div', { class: 'ai-rail-actions' }, [
              el('button', { type: 'button', 'data-ai-new': '', text: '＋ 新对话' }),
              el('button', { type: 'button', class: 'ai-rail-close', 'data-ai-rail-close': '', 'aria-label': '收起历史', text: '×' }),
            ]),
          ]),
          el('div', { class: 'ai-rail-head' }, [
            el('small', { text: '最近 7 天' }),
            el('button', { type: 'button', 'data-ai-clear': '', text: '清空' }),
          ]),
          el('div', { class: 'ai-history', 'data-ai-history': '' }),
          el('p', { class: 'ai-quota', 'data-ai-quota': '', 'aria-live': 'polite', text: '正在确认身份…' }),
        ]),
        el('section', { class: 'ai-stage', 'aria-label': '工具咨询' }, [
          el('div', { class: 'ai-intro', 'data-ai-intro': '' }, [
            el('img', { class: 'ai-mark', src: '/assets/ai-star.svg', width: 56, height: 56, alt: '' }),
            el('h2', {}, ['想找什么', el('span', { text: '好用的工具？' })]),
            el('p', { text: '说出用途、设备和预算，我来检索拾用目录帮你对比挑选' }),
            el('div', { class: 'ai-presets', 'data-ai-presets': '' }),
          ]),
          el('div', { class: 'ai-messages', 'data-ai-messages': '', role: 'log', 'aria-label': '对话' }),
          el('div', { class: 'ai-bottom' }, [
            el('div', { class: 'ai-status', 'data-ai-status': '', role: 'status', 'aria-live': 'polite' }),
            el('form', { class: 'ai-compose', 'data-ai-compose': '' }, [
              el('textarea', { 'data-ai-text': '', 'aria-label': '你的问题', rows: 2, maxlength: 1000, placeholder: '说说你想做什么，或问两款工具怎么选' }),
              el('div', { class: 'ai-controls' }, [
                el('button', { type: 'button', 'data-ai-device-toggle': '', 'aria-expanded': 'false', text: '＋ 偏好' }),
                el('span', { class: 'ai-len', 'data-ai-len': '', text: '0 / 1000' }),
                el('button', { type: 'button', 'data-ai-stop': '', hidden: true, text: '停止' }),
                el('button', { type: 'submit', 'data-ai-send': '', 'aria-label': '发送问题', text: '发送 ↑' }),
              ]),
              el('input', { 'data-ai-device': '', hidden: true, maxlength: 120, 'aria-label': '设备和偏好', placeholder: '选填，例如 Windows 11、优先免费' }),
            ]),
            el('p', { class: 'ai-notice' }, [
              '发送即同意将问题、偏好和近期对话摘要交由第三方 AI 服务处理。服务繁忙时可能自动切换，仅备用服务成功回答时扣次。勿填隐私或密钥。记录保留 7 天。',
              el('a', { href: fullHref, text: '完整页' }),
            ]),
          ]),
        ]),
      ]);

      drawer = el('aside', {
        id: 'sy-ai-drawer',
        class: 'ai-drawer',
        role: 'dialog',
        'aria-label': '拾用 AI 助手',
        hidden: true,
      }, [head, body]);

      closeBtn.addEventListener('click', closeDrawer);
      backdrop.addEventListener('click', closeDrawer);
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && drawer && !drawer.hidden) {
          if (mounted && mounted.isRailOpen()) {
            mounted.closeRail();
          } else {
            closeDrawer();
          }
        }
      });

      document.body.append(backdrop, drawer);
      return { body, railToggle };
    }

    launcher.addEventListener('click', async () => {
      if (drawer && !drawer.hidden) {
        closeDrawer();
        return;
      }
      if (loading) return;
      loading = true;
      try {
        await loadAssetOnce('link', 'href', '/assets/ai.css');
        if (!window.SY.library) {
          await loadAssetOnce('script', 'src', '/assets/resource-experience.js');
        }
        if (!window.SY.mountAI) {
          await loadAssetOnce('script', 'src', '/assets/ai.js');
        }
        if (!drawer) {
          const { body, railToggle } = buildDrawerDom();
          mounted = window.SY.mountAI(body, { drawer: true, resourceId, railToggle });
        }
        drawer.hidden = false;
        backdrop.hidden = false;
        launcher.setAttribute('aria-expanded', 'true');
        if (mounted) mounted.focusInput();
      } catch {
        location.href = fullHref;
      } finally {
        loading = false;
      }
    });
  }

  function init() {
    mountAiLauncher();
    // Load the small brand interaction independently if not already bundled in core JS/CSS.
    if (!window.__SY_LOGO_BUNDLED__ && document.querySelector('header[data-nav] .brand > img, header.nav .brand > img') && !document.querySelector('script[data-logo-interaction]')) {
      const logoStyle = document.createElement('link');
      logoStyle.rel = 'stylesheet';
      logoStyle.href = '/assets/logo-interaction.css';
      document.head.append(logoStyle);
      const logoScript = document.createElement('script');
      logoScript.src = '/assets/logo-interaction.js';
      logoScript.dataset.logoInteraction = '';
      document.head.append(logoScript);
    }
    initCardSelectionGuard();
    bootIcons();
    initNav();
    initQuickSearch();
    initHome();
    initFade();
    settings().then(applySettings);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
