// SceneScript — the compact, line-based scene format that is the source of truth for every shot.
// See lib/scene/spec.ts for the human/LLM-facing reference.

export type Vec3 = [number, number, number];
export type Value = number | number[] | string | boolean;
export type Props = Record<string, Value>;

export const FRAMES = ["start", "mid", "end"] as const;
export type FrameName = (typeof FRAMES)[number];
export const FRAME_T: Record<FrameName, number> = { start: 0, mid: 0.5, end: 1 };

/** Global (singleton) entities. They take no shape token. */
export const GLOBAL_IDS = ["cam", "sun", "amb", "sky", "ground"] as const;
export type GlobalId = (typeof GLOBAL_IDS)[number];

export const PRIMITIVES = ["box", "sphere", "cyl", "cone", "pyramid", "plane", "torus", "text", "group"] as const;
export const PRESETS = ["char", "tree", "cloud"] as const;
export const SHAPES = [...PRIMITIVES, ...PRESETS] as const;
export type Shape = (typeof SHAPES)[number];

/** One parsed source line. Lines are kept 1:1 with the source so edits can rewrite a single line. */
export type Line =
  | { kind: "raw"; text: string } // blank / comment / unparseable (kept verbatim)
  | { kind: "global"; id: GlobalId; props: Props; comment?: string }
  | { kind: "object"; id: string; shape: Shape; text?: string; props: Props; comment?: string }
  | { kind: "key"; frame: "mid" | "end"; id: string; text?: string; props: Props; comment?: string };

export interface SceneDoc {
  lines: Line[];
  errors: { line: number; message: string }[];
}

/** A fully-resolved scene at a point in time t ∈ [0,1]. */
export interface ResolvedObject {
  id: string;
  shape: Shape;
  text?: string;
  props: Props;
  parent?: string;
}
export interface ResolvedScene {
  globals: Record<GlobalId, Props>;
  objects: ResolvedObject[];
}
