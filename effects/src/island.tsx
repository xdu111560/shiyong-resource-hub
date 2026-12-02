/*
 * SHIYONG home-page effects island.
 *
 * Only index.html references the built files (public/assets/effects/island.js
 * and island.css). Every other page — admin, lists, detail, submit — loads
 * neither React, motion, nor three.js.
 *
 * A1: Aceternity `squiggly-text` — the real SVG turbulence component is
 *     mounted on the「值得用」keyword for a short burst on pointer enter or when
 *     the search box gains keyboard focus, then unmounts so the text is crisp
 *     the rest of the time. Reduced motion never mounts it.
 * A2: Aceternity `background-cubes-grid` — the real isometric three.js scene,
 *     lazily imported, mounted only while the hero is visible and the document
 *     is visible, with a static CSS grid fallback when WebGL is unavailable.
 */

import "./styles.css";

const BURST_MS = 2400;
const reduceQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
const reduced = () => reduceQuery.matches;

type SquigglyModule = typeof import("./squiggly");
let squigglyModule: SquigglyModule | null = null;
let squigglyLoading: Promise<SquigglyModule> | null = null;

function loadSquiggly(): Promise<SquigglyModule> {
  if (squigglyModule) return Promise.resolve(squigglyModule);
  if (!squigglyLoading) {
    squigglyLoading = import("./squiggly").then((mod) => {
      squigglyModule = mod;
      return mod;
    });
  }
  return squigglyLoading;
}

/* ------------------------------------------------------------------ A1 */

function initSquiggly() {
  const nodes = Array.from(
    document.querySelectorAll<HTMLElement>("[data-squiggly-text]"),
  );
  if (!nodes.length) return;

  for (const node of nodes) {
    const text = node.getAttribute("data-squiggly-text") || node.textContent || "";
    let unmount: (() => void) | null = null;
    let pending = false;
    let timer = 0;

    const settle = () => {
      window.clearTimeout(timer);
      timer = 0;
      if (unmount) {
        unmount();
        unmount = null;
      }
      node.textContent = text;
    };

    const burst = () => {
      if (reduced()) {
        settle();
        return;
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(settle, BURST_MS);
      if (unmount || pending) return;
      pending = true;
      loadSquiggly()
        .then((mod) => {
          pending = false;
          if (reduced() || unmount) return;
          unmount = mod.createSquigglyBurst(node, text);
        })
        .catch(() => {
          pending = false;
        });
    };

    node.addEventListener("pointerenter", burst);
    // Keyboard users reach the search box first; give them the same one-shot.
    const form = document.getElementById("home-search");
    if (form) form.addEventListener("focusin", burst, { once: true });

    reduceQuery.addEventListener("change", () => {
      if (reduced()) settle();
    });
  }
}

/* ------------------------------------------------------------------ A2 */

function hasWebGL(): boolean {
  try {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2") ||
      canvas.getContext("webgl") ||
      canvas.getContext("experimental-webgl");
    if (!gl) return false;
    const lose = (gl as WebGLRenderingContext).getExtension("WEBGL_lose_context");
    if (lose) lose.loseContext();
    return true;
  } catch {
    return false;
  }
}

function initCubes() {
  const host = document.querySelector<HTMLElement>("[data-cubes-grid]");
  if (!host) return;

  const startStatic = (failed: boolean) => {
    host.classList.add("is-static");
    if (failed) host.classList.add("is-failed");
  };

  if (reduced() || !hasWebGL()) {
    startStatic(!reduced());
    reduceQuery.addEventListener("change", () => {
      if (reduced()) startStatic(false);
    });
    return;
  }

  let dispose: (() => void) | null = null;
  let loading = false;
  let mounted = false;
  let stopped = false;

  const mount = () => {
    if (mounted || loading || stopped) return;
    loading = true;
    import("./cubes")
      .then((mod) => {
        loading = false;
        if (dispose || stopped) return;
        mounted = true;
        dispose = mod.createCubesStage(host);
      })
      .catch((error) => {
        loading = false;
        mounted = false;
        dispose = null;
        startStatic(true);
        if (window.console) console.warn("[effects] cubes island failed", error);
      });
  };

  const unmount = () => {
    if (!mounted || !dispose) return;
    const fn = dispose;
    dispose = null;
    mounted = false;
    fn();
  };

  const visible = () => document.visibilityState === "visible";
  let inView = true;
  // W6: the first-identity welcome layer pauses the hero scene while it is open.
  let welcomeOpen = false;

  const sync = () => {
    if (!welcomeOpen && inView && visible()) mount();
    else unmount();
  };

  document.addEventListener("sy-welcome-toggle", (event) => {
    const detail = (event as CustomEvent<{ open?: boolean }>).detail;
    welcomeOpen = Boolean(detail && detail.open);
    sync();
  });

  const hero = document.getElementById("hero") || host;
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) inView = entry.isIntersecting;
        sync();
      },
      { rootMargin: "120px 0px", threshold: 0.01 },
    );
    io.observe(hero);
  }
  document.addEventListener("visibilitychange", sync);
  sync();
}

/* ------------------------------------------------------------------ boot */

function boot() {
  try {
    initSquiggly();
    initCubes();
    // Warm the squiggly chunk during idle time so the first hover has no lag.
    const warm = () => {
      if (!reduced()) loadSquiggly().catch(() => {});
    };
    if ("requestIdleCallback" in window) {
      (window as unknown as { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => void })
        .requestIdleCallback(warm, { timeout: 3000 });
    } else {
      window.setTimeout(warm, 1500);
    }
  } catch (error) {
    if (window.console) console.warn("[effects] island boot failed", error);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot, { once: true });
} else {
  boot();
}