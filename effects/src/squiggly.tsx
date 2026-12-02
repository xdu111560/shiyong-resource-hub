/*
 * A1 — Aceternity `squiggly-text`, loaded as its own chunk.
 * Rendered only for the short burst requested by island.tsx.
 */

import { createRoot } from "react-dom/client";
import { SquigglyText } from "@/components/ui/squiggly-text";

export function createSquigglyBurst(node: HTMLElement, text: string): () => void {
  const root = createRoot(node);
  root.render(<SquigglyText className="sy-squiggle">{text}</SquigglyText>);
  return () => root.unmount();
}