import { createRoot, type Root } from "react-dom/client";
import { BackgroundCubesGrid } from "@/components/ui/background-cubes-grid";

/*
 * A2 — Aceternity `background-cubes-grid` (variant "isometric").
 * Real component, real three.js. The island only owns its lifecycle: it is
 * mounted while the hero is on screen and the tab is visible, and unmounted
 * otherwise (the component's effect cleanup disposes renderer + listeners).
 */

const COLORS = {
  topColor: "#dceeff",
  leftColor: "#2a5cae",
  rightColor: "#2fd0cb",
  glowColor: "#9ec9ff",
};

function Stage({ mobile }: { mobile: boolean }) {
  return (
    <BackgroundCubesGrid
      variant="isometric"
      cellSize={mobile ? 78 : 60}
      gap={0.12}
      topColor={COLORS.topColor}
      leftColor={COLORS.leftColor}
      rightColor={COLORS.rightColor}
      amplitude={1.1}
      speed={6}
      damping={0.075}
      idleRipples={!mobile}
      idleDelay={2.6}
      glowColor={COLORS.glowColor}
      glow={0.4}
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