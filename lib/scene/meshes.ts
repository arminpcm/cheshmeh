// Low-poly geometry for SceneScript primitives and presets. All primitives are unit-sized and
// centered at the origin (box = 1×1×1, sphere diameter 1, cyl/cone radius .5 height 1).
import type { Props, Shape, Vec3 } from "./types";

export type ColorKey = "c" | "c2" | "c3" | "ink" | "white";
export interface Poly { v: Vec3[]; k: ColorKey; ds?: boolean }

// ---- 3×4 affine matrices (row-major) ----
export type M = number[]; // [a,b,c,tx, d,e,f,ty, g,h,i,tz]
export const I: M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
export function mul(A: M, B: M): M {
  const o = new Array(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      o[r * 4 + c] = A[r * 4] * B[c] + A[r * 4 + 1] * B[4 + c] + A[r * 4 + 2] * B[8 + c] + (c === 3 ? A[r * 4 + 3] : 0);
    }
  }
  return o;
}
export const apply = (m: M, [x, y, z]: Vec3): Vec3 => [
  m[0] * x + m[1] * y + m[2] * z + m[3],
  m[4] * x + m[5] * y + m[6] * z + m[7],
  m[8] * x + m[9] * y + m[10] * z + m[11],
];
const D = Math.PI / 180;
export function trs(p: Vec3 = [0, 0, 0], r: Vec3 = [0, 0, 0], s: Vec3 = [1, 1, 1]): M {
  const [x, y, z] = r.map((a) => a * D);
  const cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y), cz = Math.cos(z), sz = Math.sin(z);
  // R = Ry * Rx * Rz
  const Ry: M = [cy, 0, sy, 0, 0, 1, 0, 0, -sy, 0, cy, 0];
  const Rx: M = [1, 0, 0, 0, 0, cx, -sx, 0, 0, sx, cx, 0];
  const Rz: M = [cz, -sz, 0, 0, sz, cz, 0, 0, 0, 0, 1, 0];
  const R = mul(mul(Ry, Rx), Rz);
  const S: M = [s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0];
  const m = mul(R, S);
  m[3] = p[0]; m[7] = p[1]; m[11] = p[2];
  return m;
}

// ---- primitives ----
function box(k: ColorKey = "c"): Poly[] {
  const h = 0.5;
  const v = (x: number, y: number, z: number): Vec3 => [x * h, y * h, z * h];
  return [
    { v: [v(-1, -1, 1), v(1, -1, 1), v(1, 1, 1), v(-1, 1, 1)], k },
    { v: [v(1, -1, -1), v(-1, -1, -1), v(-1, 1, -1), v(1, 1, -1)], k },
    { v: [v(1, -1, 1), v(1, -1, -1), v(1, 1, -1), v(1, 1, 1)], k },
    { v: [v(-1, -1, -1), v(-1, -1, 1), v(-1, 1, 1), v(-1, 1, -1)], k },
    { v: [v(-1, 1, 1), v(1, 1, 1), v(1, 1, -1), v(-1, 1, -1)], k },
    { v: [v(-1, -1, -1), v(1, -1, -1), v(1, -1, 1), v(-1, -1, 1)], k },
  ];
}
function sphere(seg = 10, k: ColorKey = "c"): Poly[] {
  const rings = Math.max(3, Math.round(seg * 0.6)), out: Poly[] = [];
  const pt = (i: number, j: number): Vec3 => {
    const th = (i / rings) * Math.PI, ph = (j / seg) * Math.PI * 2;
    return [0.5 * Math.sin(th) * Math.cos(ph), 0.5 * Math.cos(th), 0.5 * Math.sin(th) * Math.sin(ph)];
  };
  for (let i = 0; i < rings; i++)
    for (let j = 0; j < seg; j++) {
      const a = pt(i, j), b = pt(i, j + 1), c = pt(i + 1, j + 1), d = pt(i + 1, j);
      if (i === 0) out.push({ v: [a, c, d], k });
      else if (i === rings - 1) out.push({ v: [a, b, d], k });
      else out.push({ v: [a, b, c, d], k });
    }
  return out;
}
function cyl(seg = 10, top = 0.5, k: ColorKey = "c"): Poly[] {
  const out: Poly[] = [], bot: Vec3[] = [], tp: Vec3[] = [];
  for (let j = 0; j < seg; j++) {
    const a = (j / seg) * Math.PI * 2;
    bot.push([0.5 * Math.cos(a), -0.5, 0.5 * Math.sin(a)]);
    tp.push([top * Math.cos(a), 0.5, top * Math.sin(a)]);
  }
  for (let j = 0; j < seg; j++) {
    const n = (j + 1) % seg;
    if (top === 0) out.push({ v: [bot[j], [0, 0.5, 0], bot[n]], k });
    else out.push({ v: [bot[j], tp[j], tp[n], bot[n]], k });
  }
  out.push({ v: bot.slice(), k });
  if (top > 0) out.push({ v: tp.slice().reverse(), k });
  return out;
}
function torus(seg = 12, k: ColorKey = "c"): Poly[] {
  const R = 0.35, r = 0.15, tube = Math.max(4, Math.round(seg / 2)), out: Poly[] = [];
  const pt = (i: number, j: number): Vec3 => {
    const u = (i / seg) * Math.PI * 2, v = (j / tube) * Math.PI * 2;
    return [(R + r * Math.cos(v)) * Math.cos(u), r * Math.sin(v), (R + r * Math.cos(v)) * Math.sin(u)];
  };
  for (let i = 0; i < seg; i++) for (let j = 0; j < tube; j++) out.push({ v: [pt(i, j), pt(i + 1, j), pt(i + 1, j + 1), pt(i, j + 1)], k });
  return out;
}

export function primitive(shape: Shape, seg?: number, k: ColorKey = "c"): Poly[] {
  switch (shape) {
    case "box": return box(k);
    case "sphere": return sphere(seg ?? 10, k);
    case "cyl": return cyl(seg ?? 10, 0.5, k);
    case "cone": return cyl(seg ?? 10, 0, k);
    case "pyramid": return cyl(4, 0, k).map((p) => ({ ...p, v: p.v.map(([x, y, z]) => [x * 1.414, y, z * 1.414] as Vec3) }));
    case "plane": return [{ v: [[-0.5, 0, 0.5], [0.5, 0, 0.5], [0.5, 0, -0.5], [-0.5, 0, -0.5]], k, ds: true }];
    case "torus": return torus(seg ?? 12, k);
    default: return [];
  }
}

// ---- presets: composites built from primitives ----
export interface Part { shape: Shape; m: M; k: ColorKey; seg?: number }
const num = (v: unknown, d: number) => (typeof v === "number" ? v : d);

export function presetParts(shape: Shape, props: Props): Part[] {
  if (shape === "char") {
    // ~1.8 units tall, feet at y=0, faces +z (toward the default camera)
    const la = num(props.la, 10), ra = num(props.ra, 10), lg = num(props.lg, 0);
    const P = (shape: Shape, p: Vec3, s: Vec3, k: ColorKey, r: Vec3 = [0, 0, 0], seg?: number): Part => ({ shape, m: trs(p, r, s), k, seg });
    const arm = (side: 1 | -1, ang: number): Part => ({
      shape: "box", k: "c",
      m: mul(trs([0.33 * side, 1.32, 0], [0, 0, ang * side]), trs([0, -0.27, 0], [0, 0, 0], [0.14, 0.55, 0.16])),
    });
    const hand = (side: 1 | -1, ang: number): Part => ({
      shape: "sphere", k: "c2", seg: 6,
      m: mul(trs([0.33 * side, 1.32, 0], [0, 0, ang * side]), trs([0, -0.6, 0], [0, 0, 0], [0.15, 0.15, 0.15])),
    });
    const leg = (side: 1 | -1): Part => ({ shape: "box", k: "c3", m: mul(trs([0.12 * side, 0.78, 0], [lg * side, 0, 0]), trs([0, -0.39, 0], [0, 0, 0], [0.18, 0.78, 0.2])) });
    return [
      leg(1), leg(-1),
      P("box", [0, 1.05, 0], [0.5, 0.6, 0.3], "c"),
      arm(1, la), arm(-1, ra), hand(1, la), hand(-1, ra),
      P("sphere", [0, 1.6, 0], [0.44, 0.44, 0.42], "c2", [0, 0, 0], 10),
      P("sphere", [0, 1.71, -0.04], [0.48, 0.32, 0.46], "c3", [0, 0, 0], 10),
      P("box", [0.09, 1.62, 0.2], [0.06, 0.08, 0.03], "ink"),
      P("box", [-0.09, 1.62, 0.2], [0.06, 0.08, 0.03], "ink"),
      P("box", [0, 1.49, 0.19], [0.09, 0.025, 0.03], "ink"),
    ];
  }
  if (shape === "tree") {
    return [
      { shape: "cyl", k: "c2", seg: 6, m: trs([0, 0.4, 0], [0, 0, 0], [0.22, 0.8, 0.22]) },
      { shape: "cone", k: "c", seg: 7, m: trs([0, 1.2, 0], [0, 0, 0], [1.3, 1.1, 1.3]) },
      { shape: "cone", k: "c", seg: 7, m: trs([0, 1.8, 0], [0, 20, 0], [1, 0.9, 1]) },
    ];
  }
  if (shape === "cloud") {
    return [
      { shape: "sphere", k: "c", seg: 7, m: trs([0, 0, 0], [0, 0, 0], [1.2, 0.8, 0.8]) },
      { shape: "sphere", k: "c", seg: 7, m: trs([0.6, -0.1, 0.1], [0, 0, 0], [0.8, 0.6, 0.6]) },
      { shape: "sphere", k: "c", seg: 7, m: trs([-0.6, -0.1, 0], [0, 0, 0], [0.8, 0.6, 0.6]) },
    ];
  }
  return [];
}

export const PRESET_DEFAULTS: Record<string, Props> = {
  char: { c: "#219ebc", c2: "#ffcda8", c3: "#3d2b1f" },
  tree: { c: "#52b788", c2: "#7f5539" },
  cloud: { c: "#ffffff" },
};
