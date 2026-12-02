/**
 * 新身份首次欢迎层（第十二轮 W1/W2/W5/W6）。
 *
 * 只在「服务器说这个身份还没看过欢迎」并且已经安全关闭恢复凭证提示后由
 * /assets/visitor.js 动态 import；普通首页、游客、老身份、恢复身份都不加载。
 *
 * 背景视觉取自用户提供的 Uiverse 组件（深色渐变 / cyber-lines / card-glare /
 * glowing-elements / particles / corner-elements / scan-line），全部改名为
 * sy-welcome-* 并限定在欢迎层内，pointer-events:none，不会覆盖卡片或按钮。
 * 中央 3D 卡片是真实 Aceternity CardContainer/CardBody/CardItem（由
 * /assets/effects/welcome.js 懒加载）；脚本或网络失败时退回同结构的静态卡，
 * 关闭按钮始终可用，不会留下不可关闭的遮罩。
 *
 * 来源与许可（原样保留）：
 *   From Uiverse.io by 00Kubi - https://uiverse.io/00Kubi/cowardly-eagle-56
 *   MIT License, Copyright (c) kennyotsu (kotsu), 00Kubi (Kubi)
 *   From Uiverse.io by vinodjangid07 - https://uiverse.io/vinodjangid07/curly-crab-71
 *   MIT License, Copyright (c) vinodjangid07 (Vinod Jangid)
 */

const CSS_HREF = '/assets/welcome.css';
const ISLAND_URL = '/assets/effects/welcome.js';
const AUTO_CLOSE_MS = 5000;
const CLOSE_MS = 240;
const PHASE2_MS = 400;
const PHASE3_MS = 1100;

const SVG_NS = 'http://www.w3.org/2000/svg';
const ARROW_PATH =
  'M10 7.519l-.939-.344h0l.939.344zm14.386-1.205l-.981-.192.981.192zm1.276 5.509l.537.843.148-.094.107-.139-.792-.611zm4.819-4.304l-.385-.923h0l.385.923zm7.227.707a1 1 0 0 0 0-1.414L31.343.448a1 1 0 0 0-1.414 0 1 1 0 0 0 0 1.414l5.657 5.657-5.657 5.657a1 1 0 0 0 1.414 1.414l6.364-6.364zM1 7.519l.554.833.029-.019.094-.061.361-.23 1.277-.77c1.054-.609 2.397-1.32 3.629-1.787.617-.234 1.17-.392 1.623-.455.477-.066.707-.008.788.034.025.013.031.021.039.034a.56.56 0 0 1 .058.235c.029.327-.047.906-.39 1.842l1.878.689c.383-1.044.571-1.949.505-2.705-.072-.815-.45-1.493-1.16-1.865-.627-.329-1.358-.332-1.993-.244-.659.092-1.367.305-2.056.566-1.381.523-2.833 1.297-3.921 1.925l-1.341.808-.385.245-.104.068-.028.018c-.011.007-.011.007.543.84zm8.061-.344c-.198.54-.328 1.038-.36 1.484-.032.441.024.94.325 1.364.319.45.786.64 1.21.697.403.054.824-.001 1.21-.09.775-.179 1.694-.566 2.633-1.014l3.023-1.554c2.115-1.122 4.107-2.168 5.476-2.524.329-.086.573-.117.742-.115s.195.038.161.014c-.15-.105.085-.139-.076.685l1.963.384c.192-.98.152-2.083-.74-2.707-.405-.283-.868-.37-1.28-.376s-.849.069-1.274.179c-1.65.43-3.888 1.621-5.909 2.693l-2.948 1.517c-.92.439-1.673.743-2.221.87-.276.064-.429.065-.492.057-.043-.006.066.003.155.127.07.099.024.131.038-.063.014-.187.078-.49.243-.94l-1.878-.689zm14.343-1.053c-.361 1.844-.474 3.185-.413 4.161.059.95.294 1.72.811 2.215.567.544 1.242.546 1.664.459a2.34 2.34 0 0 0 .502-.167l.15-.076.049-.028.018-.011c.013-.008.013-.008-.524-.852l-.536-.844.019-.012c-.038.018-.064.027-.084.032-.037.008.053-.013.125.056.021.02-.151-.135-.198-.895-.046-.734.034-1.887.38-3.652l-1.963-.384zm2.257 5.701l.791.611.024-.031.08-.101.311-.377 1.093-1.213c.922-.954 2.005-1.894 2.904-2.27l-.771-1.846c-1.31.547-2.637 1.758-3.572 2.725l-1.184 1.314-.341.414-.093.117-.025.032c-.01.013-.01.013.781.624zm5.204-3.381c.989-.413 1.791-.42 2.697-.307.871.108 2.083.385 3.437.385v-2c-1.197 0-2.041-.226-3.19-.369-1.114-.139-2.297-.146-3.715.447l.771 1.846z';

let cssPromise = null;
let open = false;
let teardown = null;
let started = false;

function ensureCss() {
  if (cssPromise) return cssPromise;
  cssPromise = new Promise((resolve) => {
    const existing = document.querySelector(`link[href="${CSS_HREF}"]`);
    if (existing) {
      resolve();
      return;
    }
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = CSS_HREF;
    link.addEventListener('load', () => resolve(), { once: true });
    link.addEventListener('error', () => resolve(), { once: true });
    document.head.append(link);
    setTimeout(resolve, 1200);
  });
  return cssPromise;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function arrowSvg() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('xmlns', SVG_NS);
  svg.setAttribute('width', '50');
  svg.setAttribute('height', '20');
  svg.setAttribute('viewBox', '0 0 38 15');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('fill', 'currentColor');
  path.setAttribute('d', ARROW_PATH);
  svg.append(path);
  return svg;
}

function ctaButton(label, onClose) {
  const button = el('button', 'sy-welcome-cta');
  button.type = 'button';
  button.append(el('span', 'sy-welcome-cta-text', label));
  const svgWrap = el('span', 'sy-welcome-cta-svg');
  svgWrap.setAttribute('aria-hidden', 'true');
  svgWrap.append(arrowSvg());
  button.append(svgWrap);
  button.addEventListener('click', onClose);
  return button;
}

/** 静态回退卡：与 React 卡同样的信息层级，脚本失败时也能正常关闭。 */
function staticCard(visitor, logoUrl, onClose) {
  const card = el('div', 'sy-welcome-card sy-welcome-card-static');
  const brand = el('div', 'sy-welcome-brand');
  const logo = el('img', 'sy-welcome-logo');
  logo.src = logoUrl;
  logo.alt = '';
  logo.width = 28;
  logo.height = 28;
  brand.append(logo, el('span', 'sy-welcome-brand-name', '拾用'));

  const avatarWrap = el('div', 'sy-welcome-avatar');
  const avatar = el('img');
  avatar.src = visitor.avatarUrl || '';
  avatar.alt = '';
  avatar.width = 96;
  avatar.height = 96;
  avatarWrap.append(avatar);

  card.append(
    brand,
    avatarWrap,
    el('p', 'sy-welcome-name', visitor.nickname || ''),
    el('h2', 'sy-welcome-title', '欢迎加入拾用'),
    el('p', 'sy-welcome-sub', '发现好工具 · 分享使用体验')
  );
  const ctaWrap = el('div', 'sy-welcome-cta-wrap');
  ctaWrap.append(ctaButton('开始探索', onClose));
  card.append(ctaWrap);
  if (visitor.isPreview) {
    card.append(el('p', 'sy-welcome-preview-note', '动画预览，不影响用户记录'));
  }
  return card;
}

function backdrop() {
  const bg = el('div', 'sy-welcome-bg');
  bg.setAttribute('aria-hidden', 'true');

  const lines = el('div', 'sy-welcome-bg-lines');
  for (let i = 0; i < 4; i += 1) lines.append(el('span'));
  const glows = el('div', 'sy-welcome-bg-glows');
  for (let i = 0; i < 3; i += 1) glows.append(el('div', `sy-welcome-bg-glow sy-welcome-bg-glow-${i + 1}`));
  const particles = el('div', 'sy-welcome-bg-particles');
  for (let i = 0; i < 6; i += 1) particles.append(el('span'));
  const corners = el('div', 'sy-welcome-bg-corners');
  for (let i = 0; i < 4; i += 1) corners.append(el('span'));
  const scan = el('div', 'sy-welcome-bg-scan');
  const glare = el('div', 'sy-welcome-bg-glare');

  bg.append(lines, glows, particles, corners, scan, glare);
  return bg;
}

async function claimWelcome(csrf) {
  if (!csrf) return { granted: false };
  try {
    const res = await fetch('/api/visitor/welcome/claim', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: '{}',
    });
    if (!res.ok) return { granted: false };
    const data = await res.json();
    return { granted: Boolean(data && data.granted), visitor: data && data.visitor };
  } catch {
    return { granted: false };
  }
}

export function isWelcomeOpen() {
  return open;
}

// React 岛只加载一次；提前在 start() 开头预取，缩短静态卡被替换的等待。
let islandPromise = null;
function loadIsland() {
  if (!islandPromise) islandPromise = import(ISLAND_URL).catch(() => null);
  return islandPromise;
}

/**
 * 自动首次播放（前台路径）：条件判断 + 服务器原子 claim 一律不可绕过。
 * @param {{ visitor?: object, csrf?: string }} options
 */
export async function start(options = {}) {
  if (started || open) return false;
  const session = (window.SY && window.SY.visitor && window.SY.visitor.state && window.SY.visitor.state.session) || null;
  if (!session) return false;
  const visitor = options.visitor || (window.SY.visitor.current && window.SY.visitor.current());
  if (!visitor) return false;
  if (visitor.welcomePending === false) return false;
  if (document.querySelector('dialog[open]')) return false;
  if (document.hidden) return false;

  started = true;
  loadIsland();
  await ensureCss();

  const claimed = await claimWelcome(options.csrf || session.csrf);
  if (!claimed.granted) {
    started = false;
    return false;
  }
  return render(claimed.visitor || visitor, { preview: false });
}

// 预览用的固定虚拟身份：不读取管理员昵称、头像或任何账号信息。
const PREVIEW_NICKNAME = '预览用户';
const PREVIEW_AVATAR =
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">' +
      '<rect width="96" height="96" rx="48" fill="#20303c"/>' +
      '<circle cx="48" cy="38" r="16" fill="#7fe3c4"/>' +
      '<path d="M20 84c0-15 13-24 28-24s28 9 28 24" fill="#7fe3c4"/>' +
      '</svg>',
  );

/**
 * 后台手动预览：只做客户端渲染。
 * 不请求 /api/visitor/welcome/claim，不创建/修改 visitor、session、comment、welcomePending。
 */
export async function preview() {
  if (started || open) return false;
  if (document.querySelector('dialog[open]')) return false;
  if (document.hidden) return false;
  started = true;
  loadIsland();
  await ensureCss();
  return render(
    { nickname: PREVIEW_NICKNAME, avatarUrl: PREVIEW_AVATAR, isPreview: true },
    { preview: true },
  );
}

/**
 * 渲染欢迎层（自动播放与手动预览共用同一套 DOM/动画/清理）。
 * @param {{ nickname?: string, avatarUrl?: string }} safeVisitor
 * @param {{ preview?: boolean }} opts
 */
function render(safeVisitor, opts = {}) {
  const previewMode = Boolean(opts.preview);
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // 站点 Logo 固定使用原始字节（public/assets/logo.svg），不做任何替换或重绘。
  const logoUrl = '/assets/logo.svg';

  const dlg = el('dialog', 'sy-welcome');
  dlg.id = 'sy-welcome';
  dlg.setAttribute('aria-label', previewMode ? '欢迎动画预览' : '欢迎加入拾用');
  if (previewMode) dlg.dataset.preview = '1';
  dlg.dataset.phase = '0';
  if (reduceMotion) dlg.dataset.reduced = '1';

  const skip = el('button', 'sy-welcome-skip');
  skip.type = 'button';
  skip.textContent = '跳过';

  const stage = el('div', 'sy-welcome-stage');
  const host = el('div', 'sy-welcome-card-host');
  host.id = 'sy-welcome-card';
  stage.append(host);

  const timers = [];
  let rootUnmount = null;
  let closed = false;
  const prevHtmlOverflow = document.documentElement.style.overflow;
  const prevBodyOverflow = document.body.style.overflow;

  function clearTimers() {
    while (timers.length) clearTimeout(timers.pop());
  }

  // 自动关闭计时：页面隐藏时暂停，回到前台按剩余时间继续，不在后台空转。
  let autoTimer = null;
  let autoDeadline = 0;
  function scheduleAuto(ms) {
    autoDeadline = Date.now() + ms;
    autoTimer = setTimeout(() => close('auto'), ms);
    timers.push(autoTimer);
  }
  function pauseAuto() {
    if (autoTimer) {
      clearTimeout(autoTimer);
      autoTimer = null;
    }
  }
  function resumeAuto() {
    if (autoTimer || closed) return;
    const left = Math.max(autoDeadline - Date.now(), 400);
    scheduleAuto(left);
  }
  function onVisibilityChange() {
    if (closed) return;
    if (document.hidden) {
      dlg.dataset.paused = '1';
      pauseAuto();
    } else {
      delete dlg.dataset.paused;
      resumeAuto();
    }
  }

  // 焦点回归与监听清理：记住打开前的焦点，关闭时按 SPEC W6 还回去。
  let opener = null;
  let focusCleanup = null;

  function teardownWelcome(reason) {
    try {
      document.removeEventListener('keydown', onKeydown, true);
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (focusCleanup) {
        try {
          focusCleanup();
        } catch {
          /* 监听移除失败不影响关闭 */
        }
        focusCleanup = null;
      }
      if (rootUnmount) {
        try {
          rootUnmount();
        } catch {
          /* 卸载失败不影响关闭 */
        }
        rootUnmount = null;
      }
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
      if (window.__syWelcomeDebug) {
        window.__syWelcomeDebug.closedAt = Date.now();
        window.__syWelcomeDebug.afterRestore = document.documentElement.style.overflow;
        window.__syWelcomeDebug.reason = reason || 'close';
      }
      document.documentElement.classList.remove('sy-welcome-open');
      if (dlg.open) dlg.close();
      dlg.remove();
      // 关闭后把焦点还给打开欢迎层之前的元素（通常是「我已保存」按钮所在的对话框已关闭，则回 body）。
      const target = opener;
      opener = null;
      if (target && target.isConnected && !dlg.contains(target) && typeof target.focus === 'function') {
        try {
          target.focus({ preventScroll: true });
        } catch {
          /* 目标已不可聚焦时交给浏览器默认行为 */
        }
      }
    } catch (error) {
      window.__syWelcomeError = String((error && error.stack) || error);
      if (dlg.parentNode) dlg.remove();
      document.documentElement.classList.remove('sy-welcome-open');
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
    }
    open = false;
    started = false;
    teardown = null;
    document.dispatchEvent(new CustomEvent('sy-welcome-toggle', { detail: { open: false, reason: reason || 'close' } }));
  }

  function close(reason) {
    if (closed) return;
    closed = true;
    if (window.__syWelcomeDebug) window.__syWelcomeDebug.step = 'close-entered:' + (reason || 'close');
    clearTimers();
    document.removeEventListener('keydown', onKeydown, true);
    document.removeEventListener('pointermove', onPointerMove);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    // 低动效/未真正打开时立即撤场；否则先播约 240ms 的淡出再移除，避免硬切。
    if (reduceMotion || !dlg.open || !dlg.isConnected) {
      teardownWelcome(reason);
      return;
    }
    dlg.dataset.phase = 'closing';
    timers.push(setTimeout(() => teardownWelcome(reason), CLOSE_MS));
  }

  function onKeydown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      close('escape');
    }
  }

  // 背景装饰的轻微位移由欢迎层统一驱动（不产生新的 transform 系统争抢）
  function onPointerMove(event) {
    if (reduceMotion) return;
    const dx = (event.clientX / window.innerWidth - 0.5) * -14;
    const dy = (event.clientY / window.innerHeight - 0.5) * -10;
    dlg.style.setProperty('--sy-bg-dx', `${dx.toFixed(2)}px`);
    dlg.style.setProperty('--sy-bg-dy', `${dy.toFixed(2)}px`);
  }

  skip.addEventListener('click', () => close('skip'));
  dlg.addEventListener('cancel', (event) => {
    event.preventDefault();
    close('escape');
  });

  dlg.append(backdrop(), skip, stage);
  if (previewMode) {
    const note = el('p', 'sy-welcome-preview-note', '动画预览，不影响用户记录');
    note.dataset.previewNote = '1';
    dlg.append(note);
  }
  dlg.append(staticCard(safeVisitor, logoUrl, () => close('cta')));
  document.body.append(dlg);

  document.documentElement.classList.add('sy-welcome-open');
  document.documentElement.style.overflow = 'hidden';
  document.body.style.overflow = 'hidden';
  // 诊断用最小状态（不含凭证/身份敏感信息），便于验收脚本定位滚动锁异常。
  window.__syWelcomeDebug = {
    opens: ((window.__syWelcomeDebug && window.__syWelcomeDebug.opens) || 0) + 1,
    prevHtmlOverflow,
    prevBodyOverflow,
    openedAt: Date.now(),
  };

  // SPEC W6：分享浮层不能和欢迎层叠开——先收起已展开的分享面板（只点它自己的按钮，不改分享组件）。
  document.querySelectorAll('.sy-share-btn[aria-expanded="true"]').forEach((btn) => btn.click());

  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  dlg.showModal();
  open = true;
  teardown = () => close('teardown');
  const cta = dlg.querySelector('.sy-welcome-cta');
  if (cta) cta.focus({ preventScroll: true });

  document.addEventListener('keydown', onKeydown, true);
  document.addEventListener('pointermove', onPointerMove, { passive: true });
  document.addEventListener('visibilitychange', onVisibilityChange);
  document.dispatchEvent(new CustomEvent('sy-welcome-toggle', { detail: { open: true } }));

  if (!reduceMotion) {
    timers.push(setTimeout(() => { if (!closed) dlg.dataset.phase = '1'; }, PHASE2_MS));
    timers.push(setTimeout(() => { if (!closed) dlg.dataset.phase = '2'; }, PHASE3_MS));
  } else {
    dlg.dataset.phase = '2';
  }
  scheduleAuto(AUTO_CLOSE_MS);

  // 真实 Aceternity 3D 卡：懒加载。静态卡先可见，成功的挂载会替换它；
  // 网络慢或失败时静态卡继续可用，不会出现空场或无法关闭的遮罩。
  let mountAttempted = false;
  const mountIsland = (mod) => {
    if (closed || mountAttempted || !mod || typeof mod.mountWelcome !== 'function') return;
    mountAttempted = true;
    try {
      const unmount = mod.mountWelcome(host, {
        nickname: safeVisitor.nickname || '',
        avatarUrl: safeVisitor.avatarUrl || '',
        logoUrl,
        greeting: '欢迎加入拾用',
        tagline: '发现好工具 · 分享使用体验',
        ctaLabel: '开始探索',
        onClose: () => close('cta'),
      });
      rootUnmount = unmount;
      const fallback = dlg.querySelector('.sy-welcome-card-static');
      if (fallback) fallback.remove();
      dlg.dataset.enhanced = '1';
      // 静态卡被替换、或任何原因让焦点掉出欢迎层时，把焦点拉回主按钮。
      const pullFocus = () => {
        if (closed) return;
        setTimeout(() => {
          if (closed || dlg.contains(document.activeElement)) return;
          const target = dlg.querySelector('.sy-welcome-cta') || dlg.querySelector('.sy-welcome-skip');
          if (target) target.focus({ preventScroll: true });
        }, 0);
      };
      dlg.addEventListener('focusout', pullFocus);
      focusCleanup = () => dlg.removeEventListener('focusout', pullFocus);
      // React 渲染是异步的：真实按钮出现前反复补焦点，避免焦点停在 body。
      let poll = 0;
      const ensureFocus = () => {
        if (closed) return;
        if (dlg.contains(document.activeElement)) return;
        const target = dlg.querySelector('.sy-welcome-cta');
        if (target) {
          target.focus({ preventScroll: true });
          return;
        }
        if (poll < 40) {
          poll += 1;
          // 登记进 timers：关闭时统一 clear，避免残留回调在关闭后继续跑。
          timers.push(setTimeout(ensureFocus, 100));
        }
      };
      ensureFocus();
    } catch {
      mountAttempted = false;
    }
  };
  loadIsland().then(mountIsland);

  return true;
}

/** 供页面卸载/异常时兜底：立即关闭并清理。 */
export function forceClose() {
  if (teardown) teardown();
}