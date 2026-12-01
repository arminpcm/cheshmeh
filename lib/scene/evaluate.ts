import { normColor } from "./parse";
import { GLOBAL_IDS, type FrameName, type GlobalId, type Props, type ResolvedScene, type SceneDoc, type Value } from "./types";

export const GLOBAL_DEFAULTS: Record<GlobalId, Props> = {
  cam: { p: [0, 3, 10], at: [0, 1, 0], fov: 45 },
  sun: { d: [-0.5, -1, -0.4], c: "#ffffff", i: 1 },
  amb: { c: "#ffffff", i: 0.45 },
  sky: { c: "#8ecae6", c2: "#f1faee", fog: 0 },
  ground: { c: "#90be6d", s: 40, hide: true },
};

/** Props an object/global has at each of the three keyframes (cumulative: mid inherits start, end inherits mid). */
export function framesFor(doc: SceneDoc) {
  const base = new Map<string, { props: Props; text?: string }>();
  const mid = new Map<string, { props: Props; text?: string }>();
  const end = new Map<string, { props: Props; text?: string }>();
  for (const g of GLOBAL_IDS) base.set(g, { props: { ...GLOBAL_DEFAULTS[g] } });
  for (const l of doc.lines) {
    if (l.kind === "global") {
      const b = base.get(l.id)!;
      b.props = { ...b.props, ...l.props };
      if (l.id === "ground" && !("hide" in l.props)) b.props.hide = false;
    } else if (l.kind === "object") base.set(l.id, { props: { ...l.props }, text: l.text });
  }
  for (const l of doc.lines) {
    if (l.kind !== "key") continue;
    const m = l.frame === "mid" ? mid : end;
    const cur = m.get(l.id) ?? { props: {} };
    m.set(l.id, { props: { ...cur.props, ...l.props }, text: l.text ?? cur.text });
  }
  const resolve = (frame: FrameName) => {
    const out = new Map<string, { props: Props; text?: string }>();
    for (const [id, b] of base) {
      let props = { ...b.props }, text = b.text;
      if (frame !== "start") { const o = mid.get(id); if (o) { props = { ...props, ...o.props }; text = o.text ?? text; } }
      if (frame === "end") { const o = end.get(id); if (o) { props = { ...props, ...o.props }; text = o.text ?? text; } }
      out.set(id, { props, text });
    }
    return out;
  };
  return { start: resolve("start"), mid: resolve("mid"), end: resolve("end") };
}

function hexToRgb(h: string): [number, number, number] {
  const c = normColor(h).slice(1);
  return [parseInt(c.slice(0, 2), 16), parseInt(c.slice(2, 4), 16), parseInt(c.slice(4, 6), 16)];
}
function rgbToHex([r, g, b]: number[]): string {
  return "#" + [r, g, b].map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, "0")).join("");
}

export function lerpValue(a: Value | undefined, b: Value | undefined, u: number): Value | undefined {
  if (a === undefined) return u >= 1 ? b : b; // appears via override: take target
  if (b === undefined) return a;
  if (typeof a === "number" && typeof b === "number") return a + (b - a) * u;
  if (typeof a === "number" && Array.isArray(b)) a = [a, a, a];
  if (Array.isArray(a) && typeof b === "number") b = [b, b, b];
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) return a.map((x, i) => x + ((b as number[])[i] - x) * u);
  if (typeof a === "string" && typeof b === "string" && a.startsWith("#") && b.startsWith("#")) {
    const ca = hexToRgb(a), cb = hexToRgb(b);
    return rgbToHex(ca.map((x, i) => x + (cb[i] - x) * u));
  }
  return u >= 1 ? b : a;
}

function lerpProps(a: Props, b: Props, u: number): Props {
  const out: Props = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const v = lerpValue(a[k], b[k], u);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

const ease = (u: number) => u; // linear keeps motion continuous through the mid keyframe

/** Resolve the scene at time t ∈ [0,1]. t=0 / 0.5 / 1 are exactly the start / mid / end keyframes. */
export function resolveAt(doc: SceneDoc, t: number): ResolvedScene {
  const f = framesFor(doc);
  const [A, B, u] = t <= 0.5 ? [f.start, f.mid, ease(t / 0.5)] : [f.mid, f.end, ease((t - 0.5) / 0.5)];
  const globals = {} as Record<GlobalId, Props>;
  for (const g of GLOBAL_IDS) globals[g] = lerpProps(A.get(g)!.props, B.get(g)!.props, u);
  const objects = doc.lines.flatMap((l) => {
    if (l.kind !== "object") return [];
    const a = A.get(l.id)!, b = B.get(l.id)!;
    const dot = l.id.lastIndexOf(".");
    return [{
      id: l.id,
      shape: l.shape,
      text: u >= 1 ? b.text : a.text,
      props: lerpProps(a.props, b.props, u),
      parent: dot > 0 ? l.id.slice(0, dot) : undefined,
    }];
  });
  return { globals, objects };
}
