import { createRoot, type Root } from "react-dom/client";
import { BackgroundCubesGrid } from "@/components/ui/background-cubes-grid";

/*
 * A2 — Aceternity `background-cubes-grid` (variant "isometric").
 * Real component, real three.js. The island only owns its lifecycle: it is
 * mounted while the hero is on screen and the tab is visible, and unmounted
 * otherwise (the component's effect cleanup disposes renderer + listeners).
 */

const COLORS = {
  topColor: "#122139",
  leftColor: "#1d4282",
  rightColor: "#177b96",
  glowColor: "#66e6d4",
};

function Stage({ mobile }: { mobile: boolean }) {
  return (
    <BackgroundCubesGrid
      variant="isometric"
      cellSize={mobile ? 76 : 58}
      gap={0.14}
      topColor={COLORS.topColor}
      leftColor={COLORS.leftColor}
      rightColor={COLORS.rightColor}
      amplitude={0.9}
      speed={4.4}
      damping={0.032}
      idleRipples={false}
      idleDelay={4}
      glowColor={COLORS.glowColor}
      glow={0.58}
    />
  );
}

/** Mounts the real three.js stage into `host`; returns a disposer. */
export function createCubesStage(host: HTMLElement): () => void {
  const root: Root = createRoot(host);
  const query = window.matchMedia("(max-width: 900px), (pointer: coarse)");
  const render = () => root.render(<Stage mobile={query.matches} />);

  render();
  const onChange = () => render();
  if (typeof query.addEventListener === "function") {
    query.addEventListener("change", onChange);
  }

  return () => {
    if (typeof query.removeEventListener === "function") {
      query.removeEventListener("change", onChange);
    }
    root.unmount();
  };
}