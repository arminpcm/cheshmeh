// Tiny flat-shaded low-poly renderer. Produces a depth-sorted 2D draw list that is painted with the
// standard Canvas 2D API, so the same code runs in the browser (live editor) and on the server
// (@napi-rs/canvas for keyframe PNGs). Swap it out via lib/render/index.ts if you want Three.js etc.
import { resolveAt } from "./evaluate";
import { apply, mul, presetParts, primitive, PRESET_DEFAULTS, trs, type ColorKey, type M } from "./meshes";
import { normColor, parseScene } from "./parse";
import type { Props, ResolvedObject, ResolvedScene, SceneDoc, Vec3 } from "./types";

type Ctx = CanvasRenderingContext2D;

export interface Camera { pos: Vec3; right: Vec3; up: Vec3; fwd: Vec3; fpx: number; w: number; h: number }
export type DrawItem =
  | { kind: "poly"; pts: number[]; fill: string; alpha: number; depth: number; id: string; layer: number }
  | { kind: "text"; x: number; y: number; size: number; text: string; fill: string; alpha: number; depth: number; id: string; layer: number };

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

export const v3 = (v: unknown, d: Vec3): Vec3 =>
  Array.isArray(v) && v.length >= 3 ? [v[0], v[1], v[2]] : typeof v === "number" ? [v, v, v] : d;
const n1 = (v: unknown, d: number) => (typeof v === "number" ? v : d);
const col = (v: unknown, d: string) => (typeof v === "string" && v.startsWith("#") ? normColor(v) : d);
function rgb(h: string): Vec3 { const c = h.slice(1); return [parseInt(c.slice(0, 2), 16), parseInt(c.slice(2, 4), 16), parseInt(c.slice(4, 6), 16)]; }
const css = (c: Vec3) => `rgb(${c.map((x) => Math.max(0, Math.min(255, Math.round(x)))).join(",")})`;

export function makeCamera(g: Props, w: number, h: number): Camera {
  const pos = v3(g.p, [0, 3, 10]), at = v3(g.at, [0, 1, 0]);
  const fwd = norm(sub(at, pos));
  let right = cross(fwd, [0, 1, 0]);
  if (Math.hypot(...right) < 1e-6) right = [1, 0, 0];
  right = norm(right);
  const up = cross(right, fwd);
  // vertical FOV is defined against a 16:9 frame; portrait frames keep the same horizontal coverage height-wise
  const fov = n1(g.fov, 45) * Math.PI / 180;
  const fpx = (Math.min(h, (w * 9) / 16) / 2) / Math.tan(fov / 2);
  return { pos, right, up, fwd, fpx, w, h };
}

const NEAR = 0.1;
function toCam(cam: Camera, p: Vec3): Vec3 { const d = sub(p, cam.pos); return [dot(d, cam.right), dot(d, cam.up), dot(d, cam.fwd)]; }
function clipNear(poly: Vec3[]): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const ain = a[2] >= NEAR, bin = b[2] >= NEAR;
    if (ain) out.push(a);
    if (ain !== bin) {
      const t = (NEAR - a[2]) / (b[2] - a[2]);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, NEAR]);
    }
  }
  return out;
}

function worldMatrices(objs: ResolvedObject[]) {
  const byId = new Map(objs.map((o) => [o.id, o]));
  const cache = new Map<string, { m: M; hidden: boolean; alpha: number }>();
  const get = (id: string): { m: M; hidden: boolean; alpha: number } => {
    if (cache.has(id)) return cache.get(id)!;
    const o = byId.get(id)!;
    const local = trs(v3(o.props.p, [0, 0, 0]), v3(o.props.r, [0, 0, 0]), v3(o.props.s, [1, 1, 1]));
    const parent = o.parent && byId.has(o.parent) ? get(o.parent) : { m: undefined, hidden: false, alpha: 1 };
    const res = {
      m: parent.m ? mul(parent.m, local) : local,
      hidden: parent.hidden || o.props.hide === true,
      alpha: parent.alpha * n1(o.props.o, 1),
    };
    cache.set(id, res);
    return res;
  };
  return get;
}

export function buildDrawList(scene: ResolvedScene, w: number, h: number): { items: DrawItem[]; cam: Camera } {
  const { globals: g } = scene;
  const cam = makeCamera(g.cam, w, h);
  const sunDir = norm(v3(g.sun.d, [-0.5, -1, -0.4]));
  const sunC = rgb(col(g.sun.c, "#ffffff")).map((x) => x / 255) as Vec3;
  const ambC = rgb(col(g.amb.c, "#ffffff")).map((x) => x / 255) as Vec3;
  const sunI = n1(g.sun.i, 1), ambI = n1(g.amb.i, 0.45);
  const fogK = n1(g.sky.fog, 0), horizon = rgb(col(g.sky.c2, col(g.sky.c, "#ffffff")));
  const items: DrawItem[] = [];

  const shadePoly = (world: Vec3[], base: Vec3, alpha: number, id: string, layer: number, ds = false) => {
    if (world.length < 3) return;
    let n = norm(cross(sub(world[1], world[0]), sub(world[2], world[0])));
    const c: Vec3 = [0, 0, 0];
    world.forEach((p) => { c[0] += p[0] / world.length; c[1] += p[1] / world.length; c[2] += p[2] / world.length; });
    const toEye = sub(cam.pos, c);
    if (dot(n, toEye) <= 0) { if (!ds) return; n = [-n[0], -n[1], -n[2]]; }
    const lam = Math.max(0, -dot(n, sunDir));
    const sky = 0.08 * Math.max(0, n[1]);
    let color = base.map((b, i) => b * (ambI * ambC[i] + sky + sunI * sunC[i] * lam * 0.6)) as Vec3;
    const camPts = clipNear(world.map((p) => toCam(cam, p)));
    if (camPts.length < 3) return;
    const depth = camPts.reduce((s, p) => s + p[2], 0) / camPts.length;
    if (fogK > 0) { const f = 1 - Math.exp(-fogK * depth); color = color.map((x, i) => x + (horizon[i] - x) * f) as Vec3; }
    const pts: number[] = [];
    for (const p of camPts) pts.push(w / 2 + (p[0] / p[2]) * cam.fpx, h / 2 - (p[1] / p[2]) * cam.fpx);
    items.push({ kind: "poly", pts, fill: css(color), alpha, depth, id, layer });
  };

  // ground (layer 0 → always painted before objects)
  if (g.ground.hide !== true) {
    const size = n1(g.ground.s, 40), N = 14, step = size / N;
    const gc = rgb(col(g.ground.c, "#90be6d"));
    const gc2 = typeof g.ground.c2 === "string" ? rgb(col(g.ground.c2, "#000000")) : null;
    for (let i = 0; i < N; i++)
      for (let j = 0; j < N; j++) {
        const x0 = -size / 2 + i * step, z0 = -size / 2 + j * step;
        const base = gc2 && (i + j) % 2 ? gc2 : gc.map((x) => x * (1 + (((i * 7 + j * 13) % 5) - 2) * 0.012)) as Vec3;
        shadePoly([[x0, 0, z0 + step], [x0 + step, 0, z0 + step], [x0 + step, 0, z0], [x0, 0, z0]], base, 1, "ground", 0);
      }
  }

  const world = worldMatrices(scene.objects);
  for (const o of scene.objects) {
    const W = world(o.id);
    if (W.hidden) continue;
    const props = { ...(PRESET_DEFAULTS[o.shape] ?? {}), ...o.props };
    const colors: Record<ColorKey, Vec3> = {
      c: rgb(col(props.c, "#cccccc")), c2: rgb(col(props.c2, col(props.c, "#cccccc"))), c3: rgb(col(props.c3, col(props.c, "#cccccc"))),
      ink: [30, 30, 36], white: [255, 255, 255],
    };
    const root = o.id.split(".")[0] === o.id ? o.id : o.id;
    if (o.shape === "text") {
      const p = apply(W.m, [0, 0, 0]);
      const cp = toCam(cam, p);
      if (cp[2] < NEAR) continue;
      const hgt = v3(props.s, [0.5, 0.5, 0.5])[1];
      items.push({
        kind: "text", x: w / 2 + (cp[0] / cp[2]) * cam.fpx, y: h / 2 - (cp[1] / cp[2]) * cam.fpx,
        size: Math.max(4, (hgt / cp[2]) * cam.fpx), text: o.text ?? "", fill: css(colors.c), alpha: W.alpha, depth: cp[2] - 0.01, id: root, layer: 1,
      });
      continue;
    }
    const seg = typeof props.seg === "number" ? props.seg : undefined;
    const parts = presetParts(o.shape, props);
    const polys = parts.length
      ? parts.flatMap((pt) => primitive(pt.shape, pt.seg, pt.k).map((pl) => ({ ...pl, v: pl.v.map((v) => apply(pt.m, v)) })))
      : primitive(o.shape, seg);
    for (const pl of polys) shadePoly(pl.v.map((v) => apply(W.m, v)), colors[pl.k], W.alpha, root, 1, pl.ds);
  }
  items.sort((a, b) => a.layer - b.layer || b.depth - a.depth);
  return { items, cam };
}

export interface DrawOpts { selected?: string | null; wireframe?: boolean }

export function paint(ctx: Ctx, scene: ResolvedScene, items: DrawItem[], w: number, h: number, opts: DrawOpts = {}) {
  const top = col(scene.globals.sky.c, "#8ecae6"), bottom = col(scene.globals.sky.c2, top);
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, top); grad.addColorStop(1, bottom);
  ctx.globalAlpha = 1;
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  ctx.lineJoin = "round";
  for (const it of items) {
    ctx.globalAlpha = it.alpha;
    if (it.kind === "poly") {
      ctx.beginPath();
      ctx.moveTo(it.pts[0], it.pts[1]);
      for (let i = 2; i < it.pts.length; i += 2) ctx.lineTo(it.pts[i], it.pts[i + 1]);
      ctx.closePath();
      ctx.fillStyle = it.fill;
      ctx.fill();
      ctx.strokeStyle = opts.wireframe ? "rgba(0,0,0,.35)" : it.fill;
      ctx.lineWidth = opts.wireframe ? 0.6 : 0.8;
      ctx.stroke();
    } else {
      ctx.font = `700 ${Math.round(it.size)}px "Helvetica Neue", Arial, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineWidth = Math.max(2, it.size / 8);
      ctx.strokeStyle = "rgba(20,20,30,.85)";
      ctx.strokeText(it.text, it.x, it.y);
      ctx.fillStyle = it.fill;
      ctx.fillText(it.text, it.x, it.y);
    }
  }
  ctx.globalAlpha = 1;
  if (opts.selected) {
    const sel = opts.selected;
    ctx.strokeStyle = "#22d3ee";
    ctx.lineWidth = 1.2;
    for (const it of items) {
      if (!(it.id === sel || it.id.startsWith(sel + "."))) continue;
      if (it.kind === "poly") {
        ctx.beginPath();
        ctx.moveTo(it.pts[0], it.pts[1]);
        for (let i = 2; i < it.pts.length; i += 2) ctx.lineTo(it.pts[i], it.pts[i + 1]);
        ctx.closePath();
        ctx.stroke();
      } else {
        const tw = it.text.length * it.size * 0.55;
        ctx.strokeRect(it.x - tw / 2 - 3, it.y - it.size / 2 - 3, tw + 6, it.size + 6);
      }
    }
  }
}

/** Render SceneScript source at time t onto any Canvas2D context. */
export function renderScene(ctx: Ctx, src: string | SceneDoc, t: number, w: number, h: number, opts: DrawOpts = {}) {
  const doc = typeof src === "string" ? parseScene(src) : src;
  const scene = resolveAt(doc, t);
  const { items, cam } = buildDrawList(scene, w, h);
  paint(ctx, scene, items, w, h, opts);
  return { items, cam, scene };
}

// ---------- interaction helpers (browser) ----------
function inPoly(pts: number[], x: number, y: number) {
  let inside = false;
  for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
    const xi = pts[i], yi = pts[i + 1], xj = pts[j], yj = pts[j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function pick(items: DrawItem[], x: number, y: number): string | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === "poly" && inPoly(it.pts, x, y)) return it.id;
    if (it.kind === "text") {
      const tw = it.text.length * it.size * 0.55;
      if (Math.abs(x - it.x) < tw / 2 && Math.abs(y - it.y) < it.size / 2) return it.id;
    }
  }
  return null;
}
/** World-space ray through a screen pixel. */
export function screenRay(cam: Camera, x: number, y: number): { o: Vec3; d: Vec3 } {
  const sx = (x - cam.w / 2) / cam.fpx, sy = -(y - cam.h / 2) / cam.fpx;
  return { o: cam.pos, d: norm([cam.fwd[0] + cam.right[0] * sx + cam.up[0] * sy, cam.fwd[1] + cam.right[1] * sx + cam.up[1] * sy, cam.fwd[2] + cam.right[2] * sx + cam.up[2] * sy]) };
}
/** Intersect a ray with the horizontal plane y = h. */
export function rayPlaneY(r: { o: Vec3; d: Vec3 }, h: number): Vec3 | null {
  if (Math.abs(r.d[1]) < 1e-6) return null;
  const t = (h - r.o[1]) / r.d[1];
  return t > 0 ? [r.o[0] + r.d[0] * t, h, r.o[2] + r.d[2] * t] : null;
}
