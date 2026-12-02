/* From Uiverse.io by Mohammad-Rahme-576 - https://uiverse.io/Mohammad-Rahme-576/hard-starfish-64 */
/* MIT License, Copyright (c) Mohammad-Rahme-576 */
/* Share button design: "hard-starfish-64" by Mohammad-Rahme-576 — Uiverse.io — https://uiverse.io/Mohammad-Rahme-576/hard-starfish-64 */
/* Reused under Uiverse's terms; adapted for SHIYONG site/resource sharing. */
(function () {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var SY = window.SY || {};
  var el = SY.el;
  var uid = 0;
  var reduceMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  function make(tag, attrs, children) {
    if (typeof el === 'function') return el(tag, attrs, children);
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value === undefined || value === null || value === false) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'dataset') {
          Object.keys(value).forEach(function (dataKey) {
            node.dataset[dataKey] = value[dataKey];
          });
        } else if (value === true) node.setAttribute(key, '');
        else node.setAttribute(key, value);
      });
    }
    if (children) {
      [].concat(children).forEach(function (child) {
        if (child === null || child === undefined || child === false) return;
        node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
      });
    }
    return node;
  }

  function svg(paths, opts) {
    var config = opts || {};
    var node = document.createElementNS(NS, 'svg');
    node.setAttribute('viewBox', '0 0 24 24');
    node.setAttribute('width', String(config.size || 22));
    node.setAttribute('height', String(config.size || 22));
    node.setAttribute('aria-hidden', 'true');
    node.setAttribute('focusable', 'false');
    if (config.stroke) {
      node.setAttribute('fill', 'none');
      node.setAttribute('stroke', 'currentColor');
      node.setAttribute('stroke-width', config.strokeWidth || '2');
      node.setAttribute('stroke-linecap', 'round');
      node.setAttribute('stroke-linejoin', 'round');
      paths.forEach(function (d) {
        var path = document.createElementNS(NS, 'path');
        path.setAttribute('d', d);
        node.appendChild(path);
      });
    } else {
      node.setAttribute('fill', 'currentColor');
      paths.forEach(function (d) {
        var path = document.createElementNS(NS, 'path');
        path.setAttribute('d', d);
        node.appendChild(path);
      });
    }
    return node;
  }

  function shareGlyph() {
    return svg(['M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92s2.92-1.31 2.92-2.92c0-1.61-1.31-2.92-2.92-2.92zM18 4c.55 0 1 .45 1 1s-.45 1-1 1-1-.45-1-1 .45-1 1-1zM6 13c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1zm12 7.02c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1z'], { size: 24 });
  }

  function copyGlyph() {
    return svg(['M9 9h10v12H9z', 'M5 15V3h10'], { size: 17, stroke: true });
  }

  var SOCIAL = [
    {
      id: 'x',
      label: '分享到 X',
      href: function (url, title) {
        return 'https://twitter.com/intent/tweet?url=' + encodeURIComponent(url) + '&text=' + encodeURIComponent(title);
      },
      path: 'M18.9 2H22l-6.8 7.9L23 22h-6.3l-4.9-6.5L6.3 22H3.1l7.3-8.4L2.3 2h6.4l4.4 5.9L18.9 2Zm-1.1 18h1.7L7.9 3.7H6L17.8 20Z',
    },
    {
      id: 'facebook',
      label: '分享到 Facebook',
      href: function (url) {
        return 'https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(url);
      },
      path: 'M13.5 22v-8h2.7l.4-3.1h-3.1V8.9c0-.9.3-1.5 1.6-1.5h1.7V4.6c-.3 0-1.3-.1-2.5-.1-2.5 0-4.2 1.5-4.2 4.3v2.1H7.3V14H10v8h3.5Z',
    },
    {
      id: 'linkedin',
      label: '分享到 LinkedIn',
      href: function (url) {
        return 'https://www.linkedin.com/sharing/share-offsite/?url=' + encodeURIComponent(url);
      },
      path: 'M4.98 3.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5ZM3 9h4v12H3V9Zm6.5 0H13v1.7h.05c.5-.95 1.7-1.95 3.5-1.95 3.2 0 3.8 2.1 3.8 4.9V21h-4v-6.4c0-1.5-.03-3.4-2.1-3.4-2.1 0-2.4 1.6-2.4 3.3V21h-4V9Z',
    },
  ];

  function sensitivePage() {
    var path = window.location.pathname || '';
    var body = document.body;
    if (path.indexOf('/admin') === 0) return true;
    if (body && (body.getAttribute('data-page') === 'admin' || body.hasAttribute('data-admin'))) return true;
    return false;
  }

  function shareUrl(kind) {
    var path = kind === 'resource' ? window.location.pathname : '/';
    if (kind === 'resource' && !/^\/resources\/[1-9]\d*\/?$/.test(path)) return null;
    var canonical = document.querySelector('link[rel="canonical"]');
    if (canonical) {
      try {
        var parsed = new URL(canonical.href, window.location.href);
        if (parsed.origin === window.location.origin && parsed.pathname === path) {
          return parsed.origin + parsed.pathname;
        }
      } catch (error) { /* fall back to the current public route */ }
    }
    return window.location.origin + path;
  }

  function shareTitle(node, kind) {
    var explicit = node.getAttribute('data-sy-title');
    if (explicit) return explicit;
    var title = (document.title || '').replace(/\s*[·|｜-]\s*拾用\s*$/, '').trim();
    if (title) return title;
    return kind === 'resource' ? '资源分享' : '拾用 · 好用的资源，清楚地呈现';
  }

  function clipboardWrite(text) {
    var clipboard = navigator.clipboard;
    if (!clipboard || typeof clipboard.writeText !== 'function') return Promise.resolve(false);
    return new Promise(function (resolve) {
      var settled = false;
      var timer = window.setTimeout(function () {
        if (settled) return;
        settled = true;
        resolve(false);
      }, 800);
      function done(ok) {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(ok);
      }
      try {
        Promise.resolve(clipboard.writeText(text)).then(function () { done(true); }, function () { done(false); });
      } catch (error) { done(false); }
    });
  }

  function copyWithFallback(text) {
    return clipboardWrite(text).then(function (ok) {
      return ok ? true : legacyCopy(text);
    });
  }

  function legacyCopy(text) {
    var area = document.createElement('textarea');
    var previous = document.activeElement;
    area.value = text;
    area.setAttribute('readonly', '');
    area.setAttribute('aria-hidden', 'true');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.left = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, area.value.length);
    var ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (error) {
      ok = false;
    }
    area.remove();
    if (previous && typeof previous.focus === 'function') {
      try {
        previous.focus({ preventScroll: true });
      } catch (error) {
        /* ignore */
      }
    }
    return ok;
  }

  function ripple(button, event) {
    if (reduceMotion && reduceMotion.matches) return;
    var rect = button.getBoundingClientRect();
    var size = Math.max(rect.width, rect.height) * 2;
    var x = (event && typeof event.clientX === 'number' ? event.clientX : rect.left + rect.width / 2) - rect.left;
    var y = (event && typeof event.clientY === 'number' ? event.clientY : rect.top + rect.height / 2) - rect.top;
    var span = document.createElement('span');
    span.className = 'sy-share-ripple';
    span.setAttribute('aria-hidden', 'true');
    span.style.width = size + 'px';
    span.style.height = size + 'px';
    span.style.left = x - size / 2 + 'px';
    span.style.top = y - size / 2 + 'px';
    button.appendChild(span);
    span.addEventListener('animationend', function () {
      span.remove();
    });
    setTimeout(function () {
      span.remove();
    }, 700);
  }

  function mount(node) {
    if (!node || node.getAttribute('data-sy-ready') === '1') return;
    var kind = node.getAttribute('data-sy-share') === 'resource' ? 'resource' : 'site';
    var title = shareTitle(node, kind);
    var url = shareUrl(kind);
    if (!url) return;
    node.setAttribute('data-sy-ready', '1');
    var label = kind === 'resource' ? '分享资源' : '分享网站';
    var panelId = 'sy-share-panel-' + (++uid);

    var wrap = make('div', { class: 'sy-share' });
    var button = make('button', {
      type: 'button',
      class: 'sy-share-btn',
      'aria-expanded': 'false',
      'aria-controls': panelId,
      'aria-haspopup': 'dialog',
    }, [
      make('span', { class: 'sy-share-btn-label', text: label }),
      make('span', { class: 'sy-share-btn-icon' }, [shareGlyph()]),
    ]);

    var status = make('p', { class: 'sy-share-status', role: 'status', 'aria-live': 'polite' });
    var copyLabel = make('span', { text: '复制链接' });
    var copyButton = make('button', { type: 'button', class: 'sy-share-copy' }, [copyGlyph(), copyLabel]);
    var urlInput = make('input', {
      type: 'text',
      class: 'sy-share-url',
      readonly: true,
      value: url,
      'aria-label': '分享链接',
      spellcheck: 'false',
    });
    var socialRow = make('div', { class: 'sy-share-socials' });
    SOCIAL.forEach(function (item) {
      var link = make('a', {
        class: 'sy-share-social',
        href: item.href(url, title),
        target: '_blank',
        rel: 'noopener noreferrer',
        'aria-label': item.label,
        title: item.label,
        dataset: { network: item.id },
      }, [svg([item.path], { size: 24 })]);
      socialRow.appendChild(link);
    });

    var panel = make('div', {
      class: 'sy-share-panel',
      id: panelId,
      role: 'dialog',
      'aria-label': label,
      hidden: true,
      'aria-hidden': 'true',
    }, [
      make('p', { class: 'sy-share-head', text: '分享到' }),
      socialRow,
      copyButton,
      urlInput,
      status,
    ]);

    if (typeof navigator.share === 'function') {
      var nativeButton = make('button', {
        type: 'button',
        class: 'sy-share-social sy-share-native',
        'aria-label': '系统分享',
        title: '系统分享',
      }, [shareGlyph()]);
      nativeButton.addEventListener('click', function () {
        status.textContent = '';
        delete status.dataset.state;
        try {
          var result = navigator.share({ title: title, url: url });
          if (result && typeof result.then === 'function') {
            result.then(function () { status.dataset.state = 'success'; status.textContent = '分享已交给系统'; }).catch(function (error) {
              if (error && error.name === 'AbortError') return;
              status.dataset.state = 'error';
              status.textContent = '系统分享未完成，可复制链接';
            });
          }
        } catch (error) {
          if (!error || error.name !== 'AbortError') { status.dataset.state = 'error'; status.textContent = '系统分享未完成，可复制链接'; }
        }
      });
      socialRow.appendChild(nativeButton);
    }

    wrap.appendChild(button);
    node.appendChild(wrap);
    // A fixed portal keeps the original floating panel visible outside clipped hero/side cards.
    document.body.appendChild(panel);

    var open = false;
    var hoverOpened = false;
    var hoverTimer = 0;
    var closeTimer = 0;
    var hideTimer = 0;
    var statusTimer = 0;

    function positionPanel() {
      var margin = 12;
      var wrapRect = button.getBoundingClientRect();
      if (!wrap.isConnected || wrapRect.bottom < 0 || wrapRect.top > window.innerHeight) {
        setOpen(false);
        return;
      }
      var panelWidth = panel.offsetWidth;
      var panelHeight = panel.offsetHeight;
      var left = Math.max(margin, Math.min(wrapRect.left + wrapRect.width / 2 - panelWidth / 2, window.innerWidth - panelWidth - margin));
      var below = window.innerHeight - wrapRect.bottom - 8;
      var above = wrapRect.top - 8;
      var flip = below < panelHeight && above > below;
      var top = flip ? wrapRect.top - panelHeight - 8 : wrapRect.bottom + 8;
      top = Math.max(margin, Math.min(top, window.innerHeight - panelHeight - margin));
      panel.classList.toggle('sy-share--above', flip);
      panel.style.left = left + 'px';
      panel.style.top = top + 'px';
      panel.style.setProperty('--sy-share-arrow-x', Math.max(16, Math.min(panelWidth - 16, wrapRect.left + wrapRect.width / 2 - left)) + 'px');
    }

    function setOpen(next, opts) {
      window.clearTimeout(hoverTimer);
      if (next === open) return;
      open = next;
      button.setAttribute('aria-expanded', String(open));
      var options = opts || {};
      if (open) {
        window.clearTimeout(closeTimer);
        window.clearTimeout(hideTimer);
        panel.hidden = false;
        panel.inert = false;
        panel.removeAttribute('aria-hidden');
        void panel.offsetWidth;
        panel.classList.add('sy-share--open');
        positionPanel();
        if (options.focusPanel) {
          var first = panel.querySelector('a, button, input');
          if (first) first.focus({ preventScroll: true });
        }
      } else {
        if (options.restoreFocus && panel.contains(document.activeElement)) {
          try {
            button.focus({ preventScroll: true });
          } catch (error) {
            /* ignore */
          }
        }
        panel.classList.remove('sy-share--open');
        panel.setAttribute('aria-hidden', 'true');
        panel.inert = true;
        window.clearTimeout(hideTimer);
        hideTimer = window.setTimeout(function () {
          if (!open) panel.hidden = true;
        }, 220);
        hoverOpened = false;
      }
    }

    button.addEventListener('click', function (event) {
      ripple(button, event);
      if (open) {
        if (hoverOpened) {
          hoverOpened = false;
          return;
        }
        setOpen(false);
      } else {
        hoverOpened = false;
        setOpen(true, { focusPanel: event.detail === 0 });
      }
    });

    function enter() {
      if (window.matchMedia('(hover: none)').matches) return;
      window.clearTimeout(closeTimer);
      if (open) return;
      window.clearTimeout(hoverTimer);
      hoverTimer = window.setTimeout(function () {
        if (!open) {
          hoverOpened = true;
          setOpen(true);
        }
      }, 140);
    }

    function leave() {
      window.clearTimeout(hoverTimer);
      if (!open || !hoverOpened) return;
      window.clearTimeout(closeTimer);
      closeTimer = window.setTimeout(function () {
        if (open && hoverOpened && !wrap.contains(document.activeElement) && !panel.contains(document.activeElement)) setOpen(false);
      }, 260);
    }
    wrap.addEventListener('mouseenter', enter);
    wrap.addEventListener('mouseleave', leave);
    panel.addEventListener('mouseenter', enter);
    panel.addEventListener('mouseleave', leave);
    button.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setOpen(true, { focusPanel: true });
        panel.querySelector('a,button,input').focus({ preventScroll: true });
      }
    });
    function focusOut() {
      window.setTimeout(function () {
        if (open && !wrap.contains(document.activeElement) && !panel.contains(document.activeElement)) setOpen(false);
      }, 0);
    }
    wrap.addEventListener('focusout', focusOut);
    panel.addEventListener('focusout', focusOut);

    document.addEventListener('pointerdown', function (event) {
      if (open && !wrap.contains(event.target) && !panel.contains(event.target)) setOpen(false);
    }, true);

    document.addEventListener('keydown', function (event) {
      if ((event.key === 'Escape' || event.key === 'Esc') && open) {
        event.preventDefault();
        setOpen(false, { restoreFocus: true });
      }
    });

    window.addEventListener('resize', function () {
      if (open) positionPanel();
    });
    window.addEventListener('scroll', function () {
      if (open) positionPanel();
    }, { passive: true });
    new MutationObserver(function () {
      if (open && document.querySelector('dialog[open]')) setOpen(false);
      if (!node.isConnected) panel.remove();
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });

    urlInput.addEventListener('focus', function () {
      urlInput.select();
    });

    function resetCopyState() {
      status.textContent = '';
      delete status.dataset.state;
      copyLabel.textContent = '复制链接';
    }

    copyButton.addEventListener('click', function () {
      if (copyButton.disabled) return;
      copyButton.disabled = true;
      window.clearTimeout(statusTimer);
      status.textContent = '';
      copyLabel.textContent = '复制中…';
      copyWithFallback(url).then(function (ok) {
        copyButton.disabled = false;
        if (ok) {
          status.dataset.state = 'success';
          status.textContent = '已复制';
          copyLabel.textContent = '已复制';
          statusTimer = window.setTimeout(resetCopyState, 2000);
        } else {
          status.dataset.state = 'error';
          copyLabel.textContent = '复制链接';
          urlInput.focus();
          urlInput.select();
          status.textContent = '自动复制失败，请手动复制下面的链接';
        }
      });
    });
  }

  function scan() {
    var nodes = document.querySelectorAll('[data-sy-share]');
    for (var i = 0; i < nodes.length; i += 1) mount(nodes[i]);
  }

  function boot() {
    if (sensitivePage()) return;
    var queued = false;
    function schedule() {
      if (queued) return;
      queued = true;
      window.requestAnimationFrame(function () {
        queued = false;
        scan();
      });
    }
    scan();
    if (typeof MutationObserver === 'function' && document.body) {
      new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    }
    window.addEventListener('load', scan);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
