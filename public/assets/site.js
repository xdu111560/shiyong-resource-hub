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
  function initNav() {
    const nav = document.querySelector('[data-nav]') || document.querySelector('header.nav');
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
        // B3-R3：按钮名称与展开状态保持一致，屏幕阅读器读到的就是当前动作。
        toggle.setAttribute('aria-label', open ? '关闭菜单' : '打开菜单');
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

  const PRICING_LABELS = { free: '免费', freemium: '基础免费 · 含付费项', paid: '付费', unknown: '费用待核验' };
  const VERIFY_LABELS = { verified: '已核验', partial: '部分核验', pending: '待核验' };

  function resourceCard(item) {
    const platformTitle = (item.platformLinks?.length ? item.platformLinks.map(x => ({android:'Android',windows:'Windows',macos:'macOS',linux:'Linux',ios:'iOS'})[x.platform]).join(' / ') : item.platform === 'android' ? 'Android' : 'Windows');
    // B2-R3：跨平台条目直接列全平台名，用户不必点进详情才知道支持哪些平台；单平台保持原名。
    const platformLabel = platformTitle;
    const href = `/resources/${item.id}`;
    const top = el('div', { class: 'res-top' }, [
      el('span', { class: 'badge', text: item.type === 'website' ? '网站' : '软件' }),
      item.platform
        ? el('span', { class: 'badge platform', text: platformLabel, title: platformTitle })
        : null,
    ]);
    const title = el('h3', null, [el('span', { class: 'res-title', text: item.name })]);
    // B2-R3 返工：至少展示一句完整、非疑问的用途说明；余文两行截断，避免整句被裁掉。
    // 若摘要以「……吗？」这类提问开头，首句会连同其后的陈述句一起展示（提问不单独成句）。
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
      el('span', { class: 'res-price', text: pricingLabel }),
      // B2-R3：分类只在 meta 出现一次（原先平台/分类同时出现两处），弱化展示。
      el('span', { class: 'res-category', text: item.category ? item.category.name : (item.type === 'website' ? '网站' : '未分类') }),
      el('span', { class: `res-verify is-${state}`, text: statusText }),
    ]);
    const bay = el('div', { class: 'res-icon' }, [iconImage(item, 'res-icon-img', 48)]);
    // 推荐理由不再进入列表卡（详情页保留），避免「摘要 + 推荐」双重截断挤掉完整用途。
    const body = el('div', { class: 'res-body' }, [top, title, summary, meta]);
    // 整卡一个原生链接：中键 / Ctrl / 右键 / Tab+Enter 都由浏览器处理，卡内不放第二个 a。
    const link = el('a', { class: 'res-link', href, draggable: 'false' }, [bay, body]);
    link.addEventListener('click', () => {
      try { sessionStorage.setItem('sy:resourceReturn', JSON.stringify({id:String(item.id),type:item.type,href:location.pathname+location.search})); }
      catch { /* Public navigation works without storage. */ }
    });
    // 留言入口是整卡链接的兄弟节点：卡内不嵌套第二个链接，Tab 顺序仍然自然。
    const commentHref = `${href}#comments`;
    const count = Number(item.commentCount || 0);
    // B2-R3：0 条留言不再占一块按钮位（不抢主任务）；有留言时仍可直达留言区。
    const foot = count > 0
      ? el('div', { class: 'res-foot' }, [
        el('a', { class: 'res-comments', href: commentHref }, [
          el('span', { class: 'res-comments-icon', 'aria-hidden': 'true', text: '💬' }),
          el('span', { text: `留言 · ${count}` }),
        ]),
      ])
      : null;
    const article = el('article', { class: 'res', 'data-res-id': String(item.id) }, [link, foot].filter(Boolean));
    if (window.SY.library && ['home','software','websites'].includes(document.body.dataset.page)) {
      const save = el('button',{class:'quick-save',type:'button',text:'＋ 收藏','aria-label':'收藏 '+item.name});
      save.addEventListener('click',async()=>{
        if (!window.SY.visitor.requireIdentity('创建或恢复身份后即可收藏工具')) return;
        const key = window.SY.visitor.current()?.publicId;
        save.disabled=true;
        try {
          await window.SY.library.call('/resources/'+item.id+'/favorite',{method:'POST'});
          if (key===window.SY.visitor.current()?.publicId) toast('已收藏，可在个人菜单中查看');
        } catch(e) { toast(e.message,'error'); }
        finally { save.disabled=false; }
      });
      article.append(save);
    }
    return article;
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
    // Load the small brand interaction independently of page-specific effects and identity UI.
    if (document.querySelector('header[data-nav] .brand > img, header.nav .brand > img') && !document.querySelector('script[data-logo-interaction]')) {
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
    initHome();
    initFade();
    settings().then(applySettings);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
