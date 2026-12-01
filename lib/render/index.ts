// Keyframe renderer registry — the extension point for swapping how SceneScript becomes PNGs.
// The default renderer paints the shared low-poly draw list with @napi-rs/canvas (no browser needed).
import { createCanvas } from "@napi-rs/canvas";
import { renderScene } from "../scene/render";
import { FRAME_T, type FrameName } from "../scene/types";

export interface KeyframeRenderer {
  id: string;
  name: string;
  /** Render SceneScript at time t (0..1) to a PNG buffer. */
  render(code: string, t: number, size: { w: number; h: number }): Promise<Buffer>;
}

export const lowPolyCanvasRenderer: KeyframeRenderer = {
  id: "lowpoly-canvas",
  name: "Low-poly Canvas (built-in)",
  async render(code, t, { w, h }) {
    const canvas = createCanvas(w, h);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    renderScene(canvas.getContext("2d") as any, code, t, w, h);
    return canvas.toBuffer("image/png");
  },
};

const renderers: Record<string, KeyframeRenderer> = { [lowPolyCanvasRenderer.id]: lowPolyCanvasRenderer };
export function registerRenderer(r: KeyframeRenderer) { renderers[r.id] = r; }
export function getRenderer(id?: string): KeyframeRenderer { return (id && renderers[id]) || lowPolyCanvasRenderer; }

export function frameSize(aspect: string, long = 640): { w: number; h: number } {
  const [a, b] = aspect.split(":").map(Number);
  if (!a || !b) return { w: long, h: Math.round((long * 9) / 16) };
  return a >= b ? { w: long, h: Math.round((long * b) / a) } : { w: Math.round((long * a) / b), h: long };
}

export async function renderKeyframes(code: string, aspect: string, rendererId?: string) {
  const r = getRenderer(rendererId);
  const size = frameSize(aspect);
  const out = {} as Record<FrameName, Buffer>;
  for (const f of ["start", "mid", "end"] as FrameName[]) out[f] = await r.render(code, FRAME_T[f], size);
  return out;
}
