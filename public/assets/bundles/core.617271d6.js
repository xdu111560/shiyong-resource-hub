/* traffic.js */
(() => {
  if (navigator.doNotTrack==='1' || navigator.globalPrivacyControl || window.top!==window.self) return;
  const match=location.pathname.match(/^\/resources\/(\d+)\/?$/);
  const resource=match?Number(match[1]):null;
  if (!resource && !/^\/(?:software|websites|saved|about|ai|submit|friends|c\/[\w-]+)?\/?$/.test(location.pathname)) return;
  const params=new URLSearchParams(location.search);
  let ref='';
  try {
    const u=new URL(document.referrer);
    if(u.host!==location.host) ref=u.hostname;
  } catch {}
  function send(event,extra={}) {
    return fetch('/api/traffic',{method:'POST',keepalive:true,referrerPolicy:'origin',
      headers:{'content-type':'application/json','x-sy-traffic':'1'},
      body:JSON.stringify({event,resource,...extra})}).catch(()=>{});
  }
  let started;
  function begin(){
    if (!document.hidden && !started) started=send('page',{channel:params.get('utm_source'),ref,width:screen.width});
  }
  begin();
  document.addEventListener('visibilitychange',begin);
  let last=Date.now(), previous='';
  for(const evt of ['pointerdown','keydown','scroll','focus']) window.addEventListener(evt,()=>{last=Date.now()},{passive:true});
  setInterval(()=>{if(started && !document.hidden && Date.now()-last<90000)send('active')},60000);
  window.addEventListener('sy:result',({detail})=>{
    const term=detail.term?.trim()||'';
    if (!term) {previous='';return;}
    if (!started || term===previous || term.length>36 || /[@:/]|\d{5}|密码|令牌|邮箱|密钥|token/i.test(term))return;
    previous=term;
    started.then(()=>send('search',{term,empty:detail.empty}));
  });
  function trackClick(e){
    const link=e.target.closest?.('a.resource-official,a[data-official-id]');
    if(link && /^https?:/.test(link.protocol) && e.button<=1)send('out',{resource:Number(link.dataset.officialId)||resource});
  }
  document.addEventListener('click',trackClick,true);
  document.addEventListener('auxclick',trackClick,true);
})();
;
/* home-stars.js */
/* From Uiverse.io by amir_6539 - https://uiverse.io/amir_6539/red-duck-82
MIT License, Copyright (c) amir_6539 (Amir_Code_09) */
/* SHIYONG adaptation: CSS-only star movement, event-driven pause control, no animation loop. */
(function () {
  'use strict';
  const field = document.getElementById('home-stars');
  if (!field || field.dataset.ready) return;
  field.dataset.ready = 'true';
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const preferenceKey = 'sy.homeStars.paused';
  let welcomeOpen = false;
  // Retire the manual-pause preference so old visits also animate normally.
  try { window.localStorage.removeItem(preferenceKey); } catch {}

  function sync() {
    const paused = reduced.matches || document.hidden || welcomeOpen;
    field.dataset.paused = String(paused);
  }
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pageshow', sync);
  reduced.addEventListener('change', sync);
  document.addEventListener('sy-welcome-toggle', function (event) {
    welcomeOpen = Boolean(event.detail && event.detail.open);
    sync();
  });
  sync();
})();
;
/* site.js */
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
;
/* recovery-file.js */
/* Recovery file parsing is local-only; never persist the credential in browser storage. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SYRecoveryFile = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  function parse(text) {
    if (typeof text !== 'string' || new TextEncoder().encode(text).length > 16384) throw Error('文件过大，请选择下载的恢复凭证文件（最多16 KB）');
    const matches = text.match(/(?<![a-f0-9])(?:[a-f0-9]{8}-){7}[a-f0-9]{8}(?![a-f0-9])|(?<![a-f0-9])[a-f0-9]{64}(?![a-f0-9])/gi) || [];
    const values = [...new Set(matches.map(v => v.replace(/-/g, '').toLowerCase()))];
    if (values.length !== 1) throw Error('未找到唯一有效的恢复凭证，请选择拾用导出的 .txt 文件');
    return values[0].match(/.{8}/g).join('-').toUpperCase();
  }
  return { parse };
});
;
/* visitor.js */
'use strict';

/**
 * 访客身份前端（V1–V6）
 *
 * 身份状态完全来自服务端 /api/visitor/session：
 * - 没有任何会话 = 游客（可读不可留言），「进入」菜单里可创建身份或恢复身份
 * - 有会话 = 已进入，右上角显示头像 + 昵称，可改资料 / 备份凭证 / 切换为游客
 *
 * 这里不保存恢复凭证到 localStorage，只在创建成功的那一次把明文显示在对话框里，
 * 让用户自己复制或下载；关闭对话框后明文不再出现在页面上。
 */
(function () {
  const SY = (window.SY = window.SY || {});
  const GUEST_FLAG = 'shiyong.visitor.guest';
  const BUILTIN = ['orbit', 'grid', 'wave', 'prism', 'leaf', 'spark', 'ring', 'stack'];
  const BIO_MAX = 100;
  const NICKNAME_MIN = 2;
  const NICKNAME_MAX = 20;

  const state = {
    session: null, // { visitor, csrf, expiresAt } | null
    authMethods: { github: false, email: false, bound: [] },
    loading: true,
    guest: false,
    listeners: [],
  };

  const listeners = {
    add(fn) {
      state.listeners.push(fn);
      return () => {
        state.listeners = state.listeners.filter((item) => item !== fn);
      };
    },
    emit() {
      for (const fn of state.listeners.slice()) {
        try {
          fn(state.session ? state.session.visitor : null);
        } catch (err) {
          /* 订阅方出错不影响身份 UI */
        }
      }
    },
  };

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const key of Object.keys(attrs)) {
        const value = attrs[key];
        if (value === undefined || value === null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'dataset') Object.assign(node.dataset, value);
        else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value === true ? '' : String(value));
      }
    }
    const list = Array.isArray(children) ? children : children ? [children] : [];
    for (const child of list) {
      if (child === null || child === undefined) continue;
      node.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  async function request(path, options) {
    const opts = Object.assign({ credentials: 'same-origin' }, options || {});
    opts.headers = Object.assign({}, opts.headers || {});
    if (opts.body !== undefined && typeof opts.body !== 'string' && !(opts.body instanceof Blob)) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(path, opts);
    const isJson = (res.headers.get('content-type') || '').includes('application/json');
    const data = isJson ? await res.json().catch(() => ({})) : {};
    if (!res.ok) {
      const error = (data && data.error) || {};
      error.status = res.status;
      error.retryAfter = res.headers.get('retry-after');
      throw error;
    }
    return data;
  }

  function csrfHeader() {
    return state.session && state.session.csrf ? { 'x-csrf-token': state.session.csrf } : {};
  }

  // -------------------------------------------------------------------------
  // 状态
  // -------------------------------------------------------------------------

  async function refresh() {
    try {
      const data = await request('/api/visitor/session');
      state.session = data.visitor ? data : null;
    } catch (err) {
      state.session = null;
    }
    try {
      const m = await request('/api/visitor/auth/methods');
      state.authMethods = {
        github: Boolean(m && m.github),
        email: Boolean(m && m.email),
        bound: Array.isArray(m && m.bound) ? m.bound : [],
      };
    } catch {
      state.authMethods = { github: false, email: false, bound: [] };
    }
    state.loading = false;
    renderHeader();
    listeners.emit();
    return state.session;
  }

  function current() {
    return state.session ? state.session.visitor : null;
  }

  function isGuestMode() {
    try {
      return localStorage.getItem(GUEST_FLAG) === '1';
    } catch (err) {
      return false;
    }
  }

  function setGuestMode(on) {
    try {
      if (on) localStorage.setItem(GUEST_FLAG, '1');
      else localStorage.removeItem(GUEST_FLAG);
    } catch (err) {
      /* 隐私模式下忽略 */
    }
    state.guest = on && !state.session;
  }

  function avatarNode(visitor, size) {
    const box = el('span', { class: `v-avatar v-avatar-${size || 'md'}` });
    const url = visitor && visitor.avatarUrl ? visitor.avatarUrl : '';
    if (url) box.append(el('img', { src: url, alt: '', loading: 'lazy' }));
    else box.append(el('span', { class: 'v-avatar-fallback', text: '游' }));
    return box;
  }

  // -------------------------------------------------------------------------
  // 右上角入口
  // -------------------------------------------------------------------------

  let popover = null;
  let entryButton = null;

  function closePopover() {
    if (!popover) return;
    popover.hidden = true;
    if (entryButton && current()) entryButton.setAttribute('aria-expanded', 'false');
  }

  function menuItem(label, hint, onClick, iconName) {
    const ic = iconName && SY.svgIcon ? SY.svgIcon(iconName, 16, 'identity-item-ic') : null;
    const textWrap = el('span', { class: 'identity-item-copy' }, [
      el('span', { class: 'identity-item-label', text: label }),
      hint ? el('span', { class: 'identity-item-hint', text: hint }) : null,
    ]);
    return el(
      'button',
      {
        type: 'button',
        class: 'identity-item',
        role: 'menuitem',
        onclick: () => {
          closePopover();
          onClick();
        },
        onkeydown: (event) => {
          if (event.key === 'Escape') {
            closePopover();
            if (entryButton) entryButton.focus();
          }
        },
      },
      [ic, textWrap]
    );
  }

  function buildPopover() {
    if (popover) return popover;
    popover = el('div', { class: 'identity-pop', id: 'identity-pop', role: 'menu', 'aria-label': '进入方式', hidden: true });
    document.body.append(popover);
    document.addEventListener('pointerdown', (event) => {
      if (!popover || popover.hidden) return;
      if (popover.contains(event.target) || (entryButton && entryButton.contains(event.target))) return;
      closePopover();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closePopover();
    });
    return popover;
  }

  function openPopover() {
    const pop = buildPopover();
    const visitor = current();
    pop.textContent = '';
    if (visitor) {
      const card = el('div', { class: 'identity-card' }, [
        avatarNode(visitor, 'lg'),
        el('div', { class: 'identity-card-text' }, [
          el('strong', { text: visitor.nickname }),
          el('span', { class: 'identity-card-bio', text: visitor.bio || '还没有填写简介' }),
        ]),
      ]);
      pop.append(card);
      const boundSummary = state.authMethods.bound.length
        ? '已绑 ' + state.authMethods.bound.map((b) => (b.provider === 'github' ? 'GitHub ' + b.label : '邮箱 ' + b.label)).join(' · ')
        : '绑定 GitHub 或邮箱，换设备免记凭证';
      pop.append(menuItem('账号绑定（GitHub / 邮箱）', boundSummary, openBindings, 'user'));
      pop.append(menuItem('编辑资料与头像', '昵称锁定，可改简介和头像', openProfile, 'edit'));
      pop.append(menuItem('我的留言', '查看内容、审核状态与回复', openMyComments, 'message'));
      pop.append(menuItem('最近浏览', '仅保留在当前标签页', () => location.assign('/saved#recent'), 'clock'));
      pop.append(menuItem('我的收藏', '下次回来继续使用', () => location.assign('/saved'), 'bookmark'));
      pop.append(menuItem('我的反馈', '查看资源问题的处理进度', () => location.assign('/saved?tab=reports'), 'flag'));
      pop.append(menuItem('备份 / 恢复凭证', '换设备时用它找回身份', openBackup, 'key'));
      pop.append(
        menuItem('切换为游客', '只退出本浏览器，不删除资料与留言', () => {
          confirmDialog('切换为游客？', '当前浏览器会退出这个身份，资料与已提交的留言都会保留。换回来需要恢复凭证。', '切换为游客', async () => {
            await request('/api/visitor/logout', { method: 'POST', headers: csrfHeader(), body: {} });
            try { sessionStorage.removeItem('sy:recent'); } catch {}
            setGuestMode(true);
            await refresh();
            toast('已切换为游客');
          });
        }, 'logout')
      );
    }
    pop.hidden = false;
    if (entryButton) entryButton.setAttribute('aria-expanded', 'true');
    const first = pop.querySelector('button, [tabindex]');
    if (first) first.focus();
  }

  function renderHeader() {
    const side = document.querySelector('.nav-side');
    if (!side) return;
    const visitor = current();
    if (!entryButton) {
      entryButton = el('button', {
        type: 'button',
        class: 'identity-btn',
        id: 'identity-btn',
        'aria-haspopup': 'menu',
        onclick: () => {
          if (!current()) openAuth();
          else if (popover && !popover.hidden) closePopover();
          else openPopover();
        },
      });
      const holder = el('div', { class: 'nav-identity' }, [entryButton]);
      side.insertBefore(holder, side.firstChild);
    }
    entryButton.setAttribute('aria-haspopup', visitor ? 'menu' : 'dialog');
    if (visitor) {
      entryButton.setAttribute('aria-controls', 'identity-pop');
      entryButton.setAttribute('aria-expanded', 'false');
    } else {
      entryButton.removeAttribute('aria-controls');
      entryButton.removeAttribute('aria-expanded');
    }
    entryButton.textContent = '';
    entryButton.classList.toggle('is-identified', Boolean(visitor));
    entryButton.classList.toggle('has-avatar', Boolean(visitor) || isGuestMode());
    if (visitor) {
      entryButton.append(avatarNode(visitor, 'sm'));
      entryButton.append(el('span', { class: 'identity-name', text: visitor.nickname }));
      entryButton.setAttribute('aria-label', `${visitor.nickname}，打开身份菜单`);
    } else if (isGuestMode()) {
      entryButton.append(el('span', { class: 'v-avatar sm is-fallback', text: '游', 'aria-hidden': 'true' }));
      entryButton.append(el('span', { class: 'identity-name', text: '游客' }));
      entryButton.setAttribute('aria-label', '游客身份，打开登录窗口');
    } else {
      // 未进入：不显示头像，避免与「进入」文案叠成一个字
      entryButton.append(el('span', { class: 'identity-name', text: '登录' }));
      entryButton.setAttribute('aria-label', '登录、创建身份或以游客身份浏览');
    }
  }

  // -------------------------------------------------------------------------
  // 通用对话框
  // -------------------------------------------------------------------------

  /* F2：必填星号。星号仅视觉提示，真正必填仍由服务端归一化与校验决定。 */
  function starMark() {
    return el('span', { class: 'req-star', 'aria-hidden': 'true', text: '*' });
  }

  function requiredLabel(text, forId) {
    const label = el('label', { for: forId });
    label.append(document.createTextNode(text), starMark());
    return label;
  }

  function dialog(title, bodyNodes, footerNodes, onClose) {
    const dlg = el('dialog', { class: 'modal identity-modal' });
    const closeBtn = el('button', { type: 'button', class: 'modal-close', 'aria-label': '关闭', text: '×', onclick: () => dlg.close() });
    const head = el('div', { class: 'modal-head' }, [el('h2', { text: title }), closeBtn]);
    const body = el('div', { class: 'modal-body' }, bodyNodes);
    const foot = el('div', { class: 'modal-foot' }, footerNodes || []);
    dlg.append(head, body, foot);
    dlg.addEventListener('close', () => {
      dlg.remove();
      if (typeof onClose === 'function') onClose();
    });
    document.body.append(dlg);
    dlg.showModal();
    return dlg;
  }

  function confirmDialog(title, text, okLabel, onOk) {
    const error = el('p', { class: 'form-error', hidden: true });
    const ok = el('button', {
      type: 'button',
      class: 'btn-solid',
      text: okLabel,
      onclick: async () => {
        ok.disabled = true;
        try {
          await onOk();
          dlg.close();
        } catch (err) {
          error.hidden = false;
          error.textContent = err.message || '操作失败，请稍后再试';
        } finally {
          ok.disabled = false;
        }
      },
    });
    const dlg = dialog(title, [el('p', { class: 'identity-text', text }), error], [
      el('button', { type: 'button', class: 'btn-line', text: '取消', onclick: () => dlg.close() }),
      ok,
    ]);
    return dlg;
  }

  function toast(message) {
    if (SY.toast) SY.toast(message);
    else {
      const tip = el('div', { class: 'identity-toast', role: 'status', text: message });
      document.body.append(tip);
      setTimeout(() => tip.remove(), 2600);
    }
  }

  // -------------------------------------------------------------------------
  // 头像选择器
  // -------------------------------------------------------------------------

  function avatarPicker(picked, onChange) {
    const wrap = el('div', { class: 'avatar-picker' });
    const grid = el('div', { class: 'avatar-grid', role: 'radiogroup', 'aria-label': '选择头像' });
    for (const key of BUILTIN) {
      const btn = el('button', {
        type: 'button',
        class: 'avatar-choice',
        role: 'radio',
        'aria-checked': String(picked.kind === 'builtin' && picked.key === key),
        'aria-label': `头像 ${key}`,
        onclick: () => {
          onChange({ kind: 'builtin', key });
          for (const other of grid.querySelectorAll('.avatar-choice')) other.setAttribute('aria-checked', 'false');
          btn.setAttribute('aria-checked', 'true');
          preview.textContent = '';
          preview.append(el('img', { src: `/assets/visitor-avatars/${key}.svg`, alt: '' }));
        },
      }, [el('img', { src: `/assets/visitor-avatars/${key}.svg`, alt: '', loading: 'lazy' })]);
      grid.append(btn);
    }
    const preview = el('div', { class: 'avatar-preview' });
    preview.append(
      el('img', {
        src: picked.previewUrl || (picked.kind === 'builtin' ? `/assets/visitor-avatars/${picked.key || BUILTIN[0]}.svg` : ''),
        alt: '',
      })
    );
    const input = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', class: 'sr-only', id: 'avatar-file' });
    const status = el('p', { class: 'hint', text: 'PNG / JPEG / WebP 单帧图片，不超过 2MB，建议 256×256。' });
    const uploadRow = el('div', { class: 'avatar-upload' }, [
      el('label', { class: 'btn-line sm', for: 'avatar-file', text: '上传图片' }),
      input,
      el('span', { class: 'hint', text: '选择后会先预览，保存后才生效' }),
    ]);
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
        status.textContent = '只支持 PNG、JPEG、WebP 图片。';
        return;
      }
      if (file.size > 2 * 1024 * 1024) {
        status.textContent = '图片不能超过 2MB。';
        return;
      }
      status.textContent = '正在处理图片…';
      try {
        const result = await uploadAvatarFile(file);
        onChange({ kind: 'upload', token: result.token, previewUrl: result.previewUrl });
        preview.textContent = '';
        preview.append(el('img', { src: result.previewUrl, alt: '' }));
        status.textContent = '已就绪，保存后生效。';
        for (const other of grid.querySelectorAll('.avatar-choice')) other.setAttribute('aria-checked', 'false');
      } catch (err) {
        status.textContent = err.message || '上传失败，请重试。';
      }
    });
    wrap.append(preview, grid, uploadRow, status);
    return wrap;
  }

  async function uploadAvatarFile(file) {
    const headers = { 'Content-Type': file.type };
    if (state.session && state.session.csrf) headers['x-csrf-token'] = state.session.csrf;
    else await request('/api/visitor/avatar-ticket', { method: 'POST', body: {} });
    // File extends Blob: request() sends it as binary instead of JSON-serializing an ArrayBuffer.
    return request('/api/visitor/avatar', { method: 'POST', headers, body: file });
  }

  // -------------------------------------------------------------------------
  // 创建 / 恢复 / 资料 / 备份
  // -------------------------------------------------------------------------

  function openCreate() {
    const nickname = el('input', { id: 'identity-nickname', name: 'nickname', maxlength: String(NICKNAME_MAX), autocomplete: 'off', placeholder: '例如：夜航船', 'aria-required': 'true' });
    const bio = el('textarea', { id: 'identity-bio', name: 'bio', maxlength: String(BIO_MAX), rows: '2', placeholder: '一句话介绍（最多 100 字）' });
    const bioCount = el('span', { class: 'field-count', text: `0 / ${BIO_MAX}` });
    bio.addEventListener('input', () => {
      bioCount.textContent = `${Array.from(bio.value).length} / ${BIO_MAX}`;
    });
    const picked = { kind: 'builtin', key: BUILTIN[0] };
    const picker = avatarPicker(picked, (next) => Object.assign(picked, next, { kind: next.kind, key: next.key, token: next.token, previewUrl: next.previewUrl }));
    const error = el('p', { class: 'form-error', hidden: true });
    const submit = el('button', {
      type: 'button',
      class: 'btn-solid',
      text: '创建身份',
      onclick: async () => {
        error.hidden = true;
        const name = nickname.value.trim();
        const codePoints = Array.from(name).length;
        if (codePoints < NICKNAME_MIN || codePoints > NICKNAME_MAX) {
          error.hidden = false;
          error.textContent = `昵称需要 ${NICKNAME_MIN}–${NICKNAME_MAX} 个字`;
          nickname.focus();
          return;
        }
        submit.disabled = true;
        try {
          const payload = {
            nickname: name,
            bio: bio.value.trim(),
            avatarKind: picked.kind,
          };
          if (picked.kind === 'builtin') payload.avatarKey = picked.key;
          else payload.avatarToken = picked.token;
          const data = await request('/api/visitor/identities', { method: 'POST', body: payload });
          state.session = { visitor: data.visitor, csrf: data.csrf, expiresAt: data.expiresAt };
          setGuestMode(false);
          renderHeader();
          listeners.emit();
          dlg.close();
          showRecovery(data.recovery, true, () => maybeWelcome());
        } catch (err) {
          error.hidden = false;
          error.textContent = err.message || '创建失败，请稍后再试';
        } finally {
          submit.disabled = false;
        }
      },
    });
    const dlg = dialog(
      '创建我的身份',
      [
        el('p', { class: 'identity-text', text: '免注册：设置昵称、头像和一句简介即可参与交流。昵称创建后不可自行修改。' }),
        el('p', { class: 'req-legend', text: '标 * 为必填项' }),
        el('div', { class: 'field' }, [requiredLabel('昵称（2–20 字，全站唯一）', 'identity-nickname'), nickname]),
        el('div', { class: 'field' }, [el('label', { for: 'identity-bio', text: '简介（可选，最多 100 字）' }), bio, bioCount]),
        el('div', { class: 'field' }, [el('span', { class: 'field-label', text: '头像' }), picker]),
        error,
      ],
      [el('button', { type: 'button', class: 'btn-line', text: '取消', onclick: () => dlg.close() }), submit]
    );
    nickname.focus();
  }

  function openRestore() {
    const input = el('textarea', { id: 'identity-recovery', rows: '3', placeholder: '粘贴恢复凭证，例如：xxxx-xxxx-xxxx-…', class: 'recovery-input', 'aria-required': 'true' });
    const error = el('p', { class: 'form-error', hidden: true });
    error.setAttribute('role', 'alert');
    const file = el('input', { type: 'file', accept: '.txt,text/plain', id: 'identity-recovery-file' });
    file.addEventListener('change', async () => {
      error.hidden = true;
      try {
        const selected = file.files[0];
        if (!selected) return;
        if (selected.size > 16384 || !/\.txt$/i.test(selected.name)) throw Error('请选择最多16 KB的 .txt 恢复凭证文件');
        if (!window.SYRecoveryFile) throw Error('凭证工具未加载，请刷新页面后重试');
        input.value = window.SYRecoveryFile.parse(await selected.text());
        input.focus();
      } catch (err) { error.textContent = err.message; error.hidden = false; }
      finally { file.value = ''; }
    });
    const submit = el('button', {
      type: 'button',
      class: 'btn-solid',
      text: '恢复身份',
      onclick: async () => {
        error.hidden = true;
        submit.disabled = true;
        try {
          const data = await request('/api/visitor/restore', { method: 'POST', body: { recovery: input.value } });
          state.session = { visitor: data.visitor, csrf: data.csrf, expiresAt: data.expiresAt };
          setGuestMode(false);
          renderHeader();
          listeners.emit();
          dlg.close();
          toast(`已恢复身份：${data.visitor.nickname}`);
        } catch (err) {
          error.hidden = false;
          error.textContent = err.message || '恢复凭证无效，请检查后重试';
        } finally {
          submit.disabled = false;
        }
      },
    });
    const dlg = dialog(
      '恢复身份',
      [
        el('p', { class: 'identity-text', text: '用保存的凭证找回昵称、头像、简介、收藏、留言和反馈。每台设备都可以恢复同一身份，原设备不会退出。' }),
        el('p', { class: 'req-legend', text: '标 * 为必填项' }),
        el('div', { class: 'field' }, [requiredLabel('恢复凭证', 'identity-recovery'), input]),
        el('div', { class: 'field' }, [el('label', { for: 'identity-recovery-file', text: '或导入恢复文件（.txt）' }), file, el('p', { class: 'hint', text: '文件只在当前浏览器读取，点击“恢复身份”后才验证凭证' })]),
        el('details', { class: 'identity-note' }, [el('summary', { text: '找不到恢复凭证？' }), el('p', { text: '若还有设备保持登录，请在那台设备右上角打开“备份 / 恢复凭证”，生成并保存新凭证。若所有设备都已退出且没有备份，无法凭昵称找回身份，也无法合并到新身份。' })]),
        error,
      ],
      [el('button', { type: 'button', class: 'btn-line', text: '取消', onclick: () => dlg.close() }), submit]
    );
    input.focus();
  }

  function openProfile() {
    const visitor = current();
    if (!visitor) return;
    const bio = el('textarea', { id: 'profile-bio', rows: '2', maxlength: String(BIO_MAX) });
    bio.value = visitor.bio || '';
    const count = el('span', { class: 'field-count', text: `${Array.from(visitor.bio || '').length} / ${BIO_MAX}` });
    bio.addEventListener('input', () => {
      count.textContent = `${Array.from(bio.value).length} / ${BIO_MAX}`;
    });
    const picked = { kind: 'keep', previewUrl: visitor.avatarUrl };
    if (visitor.avatarUrl && visitor.avatarUrl.includes('/assets/visitor-avatars/')) {
      picked.kind = 'builtin';
      picked.key = visitor.avatarUrl.split('/').pop().replace('.svg', '');
    }
    const picker = avatarPicker(picked, (next) => Object.assign(picked, next));
    const error = el('p', { class: 'form-error', hidden: true });
    const save = el('button', {
      type: 'button',
      class: 'btn-solid',
      text: '保存资料',
      onclick: async () => {
        error.hidden = true;
        save.disabled = true;
        try {
          const payload = { bio: bio.value.trim() };
          if (picked.kind === 'upload' && picked.token) {
            payload.avatarKind = 'upload';
            payload.avatarToken = picked.token;
          } else if (picked.kind === 'builtin' && picked.key) {
            payload.avatarKind = 'builtin';
            payload.avatarKey = picked.key;
          } else if (picked.kind === 'keep') {
            payload.avatarKind = 'keep';
          }
          const data = await request('/api/visitor/profile', {
            method: 'PATCH',
            headers: csrfHeader(),
            body: payload,
          });
          state.session.visitor = data.visitor;
          renderHeader();
          listeners.emit();
          dlg.close();
          toast('资料已更新');
        } catch (err) {
          error.hidden = false;
          error.textContent = err.message || '保存失败，请重试';
        } finally {
          save.disabled = false;
        }
      },
    });
    const dlg = dialog(
      '我的资料',
      [
        el('div', { class: 'identity-head' }, [avatarNode(visitor, 'lg'), el('div', {}, [el('strong', { text: visitor.nickname }), el('p', { class: 'hint', text: '昵称创建后不可自行修改；如需更正请联系站长。' })])]),
        el('div', { class: 'field' }, [el('label', { for: 'profile-bio', text: '简介' }), bio, count]),
        el('div', { class: 'field' }, [el('span', { class: 'field-label', text: '头像' }), picker]),
        error,
      ],
      [
        el('button', { type: 'button', class: 'btn-line', text: '备份凭证', onclick: () => openBackup() }),
        el('button', { type: 'button', class: 'btn-line', text: '取消', onclick: () => dlg.close() }),
        save,
      ]
    );
  }

  function openMyComments() {
    const visitor = current();
    if (!visitor) return;
    const owner = visitor.publicId;
    const status = el('p', { class: 'hint', role: 'status', 'aria-live': 'polite', text: '正在读取留言…' });
    const list = el('ol', { class: 'my-comment-list' });
    const retry = el('button', { type: 'button', class: 'btn-line sm', hidden: true, text: '重新加载', onclick: () => load(page) });
    const pageText = el('span', { class: 'my-comment-page' });
    const previous = el('button', { type: 'button', class: 'btn-line sm', disabled: true, text: '上一页', onclick: () => load(page - 1) });
    const next = el('button', { type: 'button', class: 'btn-line sm', disabled: true, text: '下一页', onclick: () => load(page + 1) });
    let page = 1;
    let sequence = 0;
    let controller = null;
    let unsubscribe = () => {};
    const dlg = dialog('我的留言', [
      el('p', { class: 'identity-text', text: '这里只显示你发过的留言，其他人看不到这份记录。' }), status, list, retry,
    ], [previous, pageText, next, el('button', { type: 'button', class: 'btn-line sm', text: '关闭', onclick: () => dlg.close() })], () => {
      sequence += 1;
      if (controller) controller.abort();
      unsubscribe();
    });
    dlg.classList.add('my-comments-modal');
    dlg.setAttribute('aria-label', '我的留言');
    unsubscribe = listeners.add((value) => {
      if (!value || value.publicId !== owner) {
        sequence += 1;
        if (controller) controller.abort();
        list.textContent = '';
        status.textContent = '';
        pageText.textContent = '';
        dlg.close();
      }
    });
    const labels = { pending: '待审核', approved: '已通过', rejected: '未通过', hidden: '已隐藏', trashed: '已移入回收站' };
    function dateLabel(value) {
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? '时间未知' : date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
    }
    async function load(requestedPage) {
      const ticket = ++sequence;
      if (controller) controller.abort();
      controller = new AbortController();
      previous.disabled = true;
      next.disabled = true;
      retry.hidden = true;
      list.textContent = '';
      list.setAttribute('aria-busy', 'true');
      status.textContent = '正在读取留言…';
      pageText.textContent = '';
      try {
        const data = await request('/api/visitor/comments?page=' + requestedPage, { signal: controller.signal, cache: 'no-store' });
        if (ticket !== sequence || !dlg.isConnected || !current() || current().publicId !== owner) return;
        page = data.page;
        status.textContent = data.total ? '共 ' + data.total + ' 条留言' : '你还没有发过留言，可以在资源详情页分享使用体验。';
        for (const item of data.items) {
          const title = el('h3');
          if (item.resource) title.append(el('a', { href: item.resource.url, text: item.resource.name }));
          else title.textContent = '资源暂不可用';
          const entry = el('li', { class: 'my-comment-item' }, [
            el('div', { class: 'my-comment-head' }, [title, el('span', { class: 'my-comment-status', 'data-status': item.status, text: labels[item.status] || '状态未知' })]),
            el('p', { class: 'my-comment-body', text: item.body }),
            el('time', { class: 'my-comment-time', datetime: item.createdAt, text: '提交于 ' + dateLabel(item.createdAt) }),
          ]);
          if (item.reply) entry.append(el('div', { class: 'my-comment-reply' }, [el('strong', { text: '管理员回复' }), el('p', { text: item.reply.body })]));
          list.append(entry);
        }
        previous.disabled = page <= 1;
        next.disabled = page >= data.totalPages;
        pageText.textContent = '第 ' + page + ' / ' + data.totalPages + ' 页';
        dlg.querySelector('.modal-body').scrollTop = 0;
      } catch (err) {
        if (ticket !== sequence || err.name === 'AbortError' || !dlg.isConnected) return;
        status.textContent = err.status && err.message ? err.message : '暂时无法读取留言，请重试';
        retry.hidden = err.status === 401;
        if (err.status === 401) await refresh();
      } finally {
        if (ticket === sequence) list.setAttribute('aria-busy', 'false');
      }
    }
    load(1);
  }

  function openBackup() {
    const visitor = current();
    if (!visitor) return;
    const status = el('p', { class: 'hint', text: '恢复凭证只在生成时显示一次，请保存到安全的地方。' });
    const box = el('div', { class: 'recovery-box', hidden: true });
    const regen = el('button', {
      type: 'button',
      class: 'btn-solid',
      text: '生成新的恢复凭证',
      onclick: () => {
        confirmDialog(
          '生成新的恢复凭证？',
          '生成后，之前备份的恢复凭证会立即失效；已经进入这个身份的设备不受影响。',
          '生成新凭证',
          async () => {
            const data = await request('/api/visitor/recovery', { method: 'POST', headers: csrfHeader(), body: {} });
            showRecoveryInto(box, data.recovery, false);
            box.hidden = false;
            status.textContent = '新凭证已生成，旧凭证从现在起失效。';
          }
        );
      },
    });
    const dlg = dialog(
      '备份 / 恢复凭证',
      [
        el('p', { class: 'identity-text', text: `当前身份：${visitor.nickname}` }),
        el('p', { class: 'identity-text', text: '换设备或清除浏览器数据后，用恢复凭证找回昵称、头像、简介、收藏、留言和反馈。凭证等同于钥匙，不要发给别人。' }),
        status,
        box,
        el('p', { class: 'identity-note', text: '多设备可以各自用恢复凭证回来；旧设备不会自动退出。' }),
      ],
      [el('button', { type: 'button', class: 'btn-line', text: '关闭', onclick: () => dlg.close() }), regen]
    );
  }

  function recoveryText(value) {
    return String(value || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .replace(/(.{8})(?=.)/g, '$1-');
  }

  function showRecoveryInto(container, recovery, firstTime) {
    container.textContent = '';
    const text = recoveryText(recovery);
    const field = el('textarea', { class: 'recovery-input', rows: '2', readonly: true, 'aria-label': '恢复凭证' });
    field.value = text;
    const copy = el('button', {
      type: 'button',
      class: 'btn-line sm',
      text: '复制',
      onclick: async () => {
        field.select();
        try {
          await navigator.clipboard.writeText(field.value);
          toast('恢复凭证已复制');
        } catch (err) {
          const copied = document.execCommand('copy');
          toast(copied ? '恢复凭证已复制' : '复制未成功，请长按凭证复制，或下载恢复文件');
        }
      },
    });
    const download = el('button', {
      type: 'button',
      class: 'btn-line sm',
      text: '下载 .txt',
      onclick: () => {
        const blob = new Blob([`拾用 · 访客身份恢复凭证\n网站：${location.origin}\n昵称：${current()?.nickname || ''}\n\n${field.value}\n\n在网站右上角选择“恢复身份”，可导入本文件或粘贴凭证。\n凭证可访问此身份的资料、收藏、留言和反馈，请保存在密码管理器或私人备份中，不要分享。\n生成新凭证后此凭证立即失效；丢失凭证且没有已登录设备时无法找回身份。\n`], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = el('a', { href: url, download: 'shiyong-recovery.txt' });
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      },
    });
    container.append(
      el('p', { class: 'recovery-warn', text: firstTime ? '这是唯一一次显示，请立刻保存。关闭后无法再次查看。' : '请保存新凭证；旧凭证已失效。' }),
      field,
      el('div', { class: 'recovery-actions' }, [copy, download])
    );
  }

  function showRecovery(recovery, firstTime, onClosed) {
    const box = el('div', { class: 'recovery-box' });
    showRecoveryInto(box, recovery, firstTime);
    const dlg = dialog('保存你的恢复凭证', [
      el('p', { class: 'identity-text', text: '以后换设备、清除浏览器数据时，用它找回同一个身份及收藏、留言和反馈。建议下载一份私人备份；所有设备退出后，没有凭证就无法找回。' }),
      box,
    ], [el('button', { type: 'button', class: 'btn-solid', text: '我已保存', onclick: () => dlg.close() })]);
    // W5：欢迎层必须等恢复凭证界面关闭后再出现，绝不叠开。
    if (typeof onClosed === 'function') {
      dlg.addEventListener('close', () => onClosed(), { once: true });
    }
    return dlg;
  }

  /**
   * 新身份首次欢迎（W1/W5）。
   *
   * 只有服务器把这个身份标记为 `welcomePending` 时才加载独立的欢迎岛；
   * 游客、老账号、恢复身份之后 welcomePending 都是 false，因此不会播放。
   * 加载失败只记一条警告，不影响页面与其他交互（不出现死罩）。
   */
  let welcomeRequested = false;

  // 欢迎层关闭（或没打开）后解除 gate：同一页面里再建身份时仍能欢迎，
  // 是否真的再播一次仍由服务端 welcome_pending 决定（幂等）。
  function onWelcomeToggle(event) {
    if (!event.detail || !event.detail.open) welcomeRequested = false;
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('sy-welcome-toggle', onWelcomeToggle);
  }

  function maybeWelcome() {
    if (welcomeRequested) return;
    const viewer = current();
    if (!viewer || !viewer.welcomePending) return;
    if (!state.session || !state.session.csrf) return;
    welcomeRequested = true;
    import('/assets/welcome.js')
      .then((mod) => mod.start({ visitor: viewer, csrf: state.session.csrf }))
      .then((shown) => {
        if (!shown) welcomeRequested = false;
      })
      .catch((err) => {
        welcomeRequested = false;
        if (window.console) console.warn('[visitor] welcome island unavailable', err);
      });
  }

  function currentReturnPath() {
    const u = new URL(location.href);
    u.searchParams.delete('auth_ok');
    u.searchParams.delete('auth_error');
    return u.pathname + u.search + u.hash;
  }

  function githubStartHref(mode) {
    return `/api/visitor/auth/github/start?mode=${encodeURIComponent(mode)}&returnTo=${encodeURIComponent(currentReturnPath())}`;
  }

  function buildEmailOtpBlock({ purpose, onSuccess }) {
    const emailInput = el('input', {
      type: 'email',
      autocomplete: 'email',
      maxlength: 120,
      placeholder: 'name@example.com',
      id: 'auth-' + purpose + '-email',
      'aria-label': '邮箱地址',
    });
    const codeInput = el('input', {
      type: 'text',
      inputmode: 'numeric',
      autocomplete: 'one-time-code',
      maxlength: 6,
      placeholder: '6 位数字',
      id: 'auth-' + purpose + '-code',
      'aria-label': '6 位数字验证码',
    });
    const nickInput = purpose === 'login'
      ? el('input', {
          type: 'text',
          maxlength: NICKNAME_MAX,
          placeholder: '2–20 字，留空自动生成',
          autocomplete: 'nickname',
          'aria-label': '选填昵称',
        })
      : null;

    const sendBtn = el('button', { type: 'button', class: 'btn-line auth-send-btn', text: '获取验证码' });
    const submitBtn = el('button', {
      type: 'submit',
      class: 'btn-solid auth-submit-btn',
      text: purpose === 'bind' ? '验证并绑定邮箱' : '验证并登录',
    });
    const statusMsg = el('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });
    const errMsg = el('p', { class: 'form-error', role: 'alert', hidden: true });

    let timer = null;
    let leftSec = 0;
    function startCooldown(seconds) {
      if (!sendBtn.isConnected) return;
      clearInterval(timer);
      leftSec = Math.max(1, Number(seconds) || 60);
      sendBtn.disabled = true;
      sendBtn.textContent = `${leftSec}s 后重发`;
      timer = setInterval(() => {
        leftSec -= 1;
        if (leftSec <= 0) {
          clearInterval(timer);
          timer = null;
          sendBtn.disabled = !state.authMethods.email;
          sendBtn.textContent = '获取验证码';
        } else {
          sendBtn.textContent = `${leftSec}s 后重发`;
        }
      }, 1000);
    }

    if (!state.authMethods.email) {
      sendBtn.disabled = true;
      submitBtn.disabled = true;
      statusMsg.textContent = '邮箱验证码服务尚未在服务端配置发信通道，可先使用 GitHub 或恢复凭证。';
    }

    sendBtn.addEventListener('click', async () => {
      errMsg.hidden = true;
      const email = emailInput.value.trim();
      if (!email) {
        errMsg.hidden = false;
        errMsg.textContent = '请先输入邮箱地址';
        emailInput.focus();
        return;
      }
      if (!emailInput.reportValidity()) return;
      statusMsg.textContent = '';
      sendBtn.disabled = true;
      sendBtn.textContent = '发送中…';
      try {
        const res = await request('/api/visitor/auth/email/send', {
          method: 'POST',
          headers: purpose === 'bind' ? csrfHeader() : {},
          body: { email, purpose },
        });
        statusMsg.textContent = `验证码已发送至 ${res.maskedEmail}，10 分钟内有效（如未收到请检查垃圾箱）`;
        startCooldown(res.cooldownSeconds || 60);
        codeInput.focus();
      } catch (err) {
        errMsg.hidden = false;
        errMsg.textContent = err.message || '发送失败，请稍后重试';
        if (err.status === 429 && err.retryAfter) {
          startCooldown(Number(err.retryAfter));
        } else {
          sendBtn.disabled = false;
          sendBtn.textContent = '获取验证码';
        }
      }
    });

    const form = el('form', { class: 'auth-email-form' }, [
      el('div', { class: 'field' }, [el('label', { for: emailInput.id, text: '邮箱地址' }), emailInput]),
      el('div', { class: 'field' }, [
        el('label', { for: codeInput.id, text: '验证码' }),
        el('div', { class: 'auth-code-row' }, [codeInput, sendBtn]),
      ]),
      nickInput ? el('details', { class: 'login-nickname' }, [
        el('summary', { text: '首次注册？设置昵称（选填）' }),
        nickInput,
      ]) : null,
      statusMsg,
      errMsg,
      submitBtn,
    ]);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitBtn.disabled) return;
      errMsg.hidden = true;
      const email = emailInput.value.trim();
      const code = codeInput.value.trim();
      if (!email) {
        errMsg.hidden = false;
        errMsg.textContent = '请输入邮箱地址';
        return;
      }
      if (!/^\d{6}$/.test(code)) {
        errMsg.hidden = false;
        errMsg.textContent = '请输入 6 位数字验证码';
        codeInput.focus();
        return;
      }
      submitBtn.disabled = true;
      const oldText = submitBtn.textContent;
      submitBtn.textContent = '验证中…';
      try {
        const payload = { email, code, purpose };
        if (nickInput && nickInput.parentElement.open && nickInput.value.trim()) payload.nickname = nickInput.value.trim();
        const data = await request('/api/visitor/auth/email/verify', {
          method: 'POST',
          headers: purpose === 'bind' ? csrfHeader() : {},
          body: payload,
        });
        clearInterval(timer);
        if (typeof onSuccess === 'function') await onSuccess(data);
      } catch (err) {
        errMsg.hidden = false;
        errMsg.textContent = err.message || '验证失败，请检查验证码后重试';
        submitBtn.disabled = false;
        submitBtn.textContent = oldText;
      }
    });

    return { form, cleanup: () => clearInterval(timer) };
  }

  function openAuth(promptText) {
    if (document.querySelector('.login-dialog[open]')) return;
    const { email, github } = state.authMethods;
    const body = [el('p', {
      class: 'login-intro',
      text: typeof promptText === 'string' && promptText || '同步你的收藏，参与留言，使用拾用 AI',
    })];
    const emailBlock = email && buildEmailOtpBlock({
      purpose: 'login',
      onSuccess: async (data) => {
        setGuestMode(false);
        dlg.close();
        await refresh();
        toast(data && data.isNew ? '邮箱验证成功，已创建拾用身份' : '邮箱登录成功');
        if (data && data.isNew) maybeWelcome();
      },
    });
    if (email) {
      body.push(emailBlock.form, el('p', { class: 'login-note', text: '未注册的邮箱验证后将自动创建账号' }));
    }
    if (github) {
      if (email) body.push(el('div', { class: 'auth-divider', text: '或' }));
      body.push(el('a', { class: 'auth-gh-btn', href: githubStartHref('login') }, [
        el('img', { src: '/assets/github-signin.svg', width: 20, height: 20, alt: '' }),
        el('span', { text: '使用 GitHub 登录' }),
      ]));
    }
    const action = (text, next) => el('button', {
      type: 'button', text, onclick: () => { dlg.close(); next(); },
    });
    const dlg = dialog('登录拾用', body, [
      action('创建匿名身份', openCreate),
      action('凭证找回', openRestore),
      action('游客浏览', () => {
        setGuestMode(true);
        renderHeader();
        toast('以游客身份浏览');
      }),
    ], () => { if (emailBlock) emailBlock.cleanup(); });
    dlg.classList.add('login-dialog');
    dlg.setAttribute('aria-label', '登录拾用');
    dlg.querySelector('h2').prepend(el('img', { src: '/assets/logo.svg', alt: '', width: 36, height: 36 }));
    if (email && matchMedia('(pointer: fine)').matches) emailBlock.form.querySelector('input').focus();
  }

  function openBindings() {
    const visitor = current();
    if (!visitor) return;
    let cleanupEmail = null;
    const bound = state.authMethods.bound || [];
    const ghBound = bound.find((b) => b.provider === 'github');
    const emailBound = bound.find((b) => b.provider === 'email');

    const unbind = (provider, label) => {
      confirmDialog(
        `解除 ${label} 绑定？`,
        '解绑后将无法再通过该方式直接登录此身份；已保存的恢复凭证或其他已绑方式仍可使用。',
        '确认解绑',
        async () => {
          await request(`/api/visitor/auth/${provider}`, { method: 'DELETE', headers: csrfHeader(), body: {} });
          await refresh();
          toast(`已解除 ${label} 绑定`);
          dlg.close();
          openBindings();
        }
      );
    };

    const ghRow = el('div', { class: 'auth-bind-row' }, [
      el('div', { class: 'auth-bind-info' }, [
        el('strong', { text: 'GitHub 账号' }),
        el('span', { class: 'hint', text: ghBound ? `已绑定 ${ghBound.label}` : (state.authMethods.github ? '未绑定，绑定后可一键登录' : '服务端暂未配置 GitHub OAuth') }),
      ]),
      ghBound
        ? el('button', { type: 'button', class: 'btn-line sm', text: '解绑', onclick: () => unbind('github', 'GitHub') })
        : (state.authMethods.github
            ? el('a', { class: 'btn-solid sm', href: githubStartHref('bind'), text: '绑定 GitHub' })
            : el('button', { type: 'button', class: 'btn-line sm', disabled: true, text: '暂未配置' })),
    ]);

    const emailBody = el('div', { class: 'auth-bind-email-wrap' });
    const emailRow = el('div', { class: 'auth-bind-row' }, [
      el('div', { class: 'auth-bind-info' }, [
        el('strong', { text: '电子邮箱' }),
        el('span', { class: 'hint', text: emailBound ? `已绑定 ${emailBound.label}（库内仅存哈希，不公开显示）` : (state.authMethods.email ? '未绑定，绑定后可用验证码找回身份' : '服务端暂未配置发信通道') }),
      ]),
      emailBound
        ? el('button', { type: 'button', class: 'btn-line sm', text: '解绑', onclick: () => unbind('email', '邮箱') })
        : null,
    ]);

    if (!emailBound) {
      const block = buildEmailOtpBlock({
        purpose: 'bind',
        onSuccess: async () => {
          await refresh();
          toast('邮箱绑定成功');
          dlg.close();
          openBindings();
        },
      });
      cleanupEmail = block.cleanup;
      emailBody.append(block.form);
    }

    const dlg = dialog(
      '账号绑定管理',
      [
        el('p', { class: 'identity-text', text: `当前身份：${visitor.nickname}。绑定 GitHub 或邮箱后，换浏览器也能直接找回全部收藏与记录，无需记忆恢复凭证。` }),
        el('div', { class: 'auth-bind-card' }, [ghRow]),
        el('div', { class: 'auth-bind-card' }, [emailRow, emailBody]),
      ],
      [
        el('button', { type: 'button', class: 'btn-line', text: '备份恢复凭证', onclick: () => { dlg.close(); openBackup(); } }),
        el('button', { type: 'button', class: 'btn-solid', text: '完成', onclick: () => dlg.close() }),
      ],
      () => { if (cleanupEmail) cleanupEmail(); }
    );
  }

  function handleOAuthReturnNotice() {
    const params = new URLSearchParams(location.search);
    const ok = params.get('auth_ok');
    const err = params.get('auth_error');
    if (!ok && !err) return;
    const okMap = {
      github: '已通过 GitHub 登录',
      github_new: '已通过 GitHub 创建并登录拾用身份',
      github_bound: 'GitHub 账号绑定成功',
    };
    const errMap = {
      github_taken: '该 GitHub 账号已绑定其他身份，可直接用该账号登录',
      oauth_cancelled: '已取消 GitHub 授权',
      oauth_expired: '授权已超时，请重新点击 GitHub 登录',
      oauth_state: '授权校验失败，请重试',
      oauth_unavailable: 'GitHub 登录暂未配置',
      auth_required: '请先登录身份后再绑定',
      banned: '该身份已被封禁，无法登录',
      oauth_failed: 'GitHub 登录未完成，请稍后重试',
    };
    if (ok) toast(okMap[ok] || '登录成功');
    if (err) toast(errMap[err] || '认证失败，请重试', 'error');
    params.delete('auth_ok');
    params.delete('auth_error');
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
  }

  // -------------------------------------------------------------------------
  // 对外接口
  // -------------------------------------------------------------------------

  SY.visitor = {
    state,
    current,
    refresh,
    isGuestMode,
    setGuestMode,
    openAuth,
    openBindings,
    openCreate,
    openRestore,
    openProfile,
    openMyComments,
    openBackup,
    logout: () => {
      confirmDialog('切换为游客？', '当前浏览器会退出这个身份，资料与已提交的留言都会保留。下次可通过已绑定的 GitHub、邮箱或恢复凭证回来。', '切换为游客', async () => {
        await request('/api/visitor/logout', { method: 'POST', headers: csrfHeader(), body: {} });
        try { sessionStorage.removeItem('sy:recent'); } catch {}
        setGuestMode(true);
        await refresh();
        toast('已切换为游客');
      });
    },
    avatarNode,
    onChange: (fn) => listeners.add(fn),
    requireIdentity(promptText) {
      if (current()) return true;
      openAuth(promptText);
      return false;
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      refresh().then(() => handleOAuthReturnNotice());
    });
  } else {
    refresh().then(() => handleOAuthReturnNotice());
  }
})();
;
/* effects.js */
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
;
/* logo-interaction.js */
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
