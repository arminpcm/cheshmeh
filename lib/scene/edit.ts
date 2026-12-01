// Structured edits on SceneScript source. Every edit rewrites only the lines it touches,
// so comments and hand formatting elsewhere survive round-trips through the visual editor.
import { framesFor } from "./evaluate";
import { parseScene, serialize } from "./parse";
import { GLOBAL_IDS, type FrameName, type GlobalId, type Line, type Props, type Shape, type Value } from "./types";

const isGlobal = (id: string): id is GlobalId => (GLOBAL_IDS as readonly string[]).includes(id);

function sameValue(a: Value | undefined, b: Value | undefined) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function effectiveProps(src: string, id: string, frame: FrameName): { props: Props; text?: string } {
  const f = framesFor(parseScene(src));
  return f[frame].get(id) ?? { props: {} };
}

/** Set a property for an object/global at a given keyframe. Start edits the base line; mid/end write @mid/@end overrides. */
export function setProp(src: string, id: string, frame: FrameName, key: string, value: Value | undefined): string {
  const doc = parseScene(src);
  const lines = doc.lines.slice();
  if (frame === "start") {
    let idx = lines.findIndex((l) => (l.kind === "object" || l.kind === "global") && l.id === id);
    if (idx < 0) {
      if (!isGlobal(id)) return src;
      lines.unshift({ kind: "global", id, props: {} });
      idx = 0;
    }
    const l = lines[idx] as Extract<Line, { kind: "object" | "global" }>;
    const props = { ...l.props };
    if (key === "text" && l.kind === "object") { lines[idx] = { ...l, text: String(value ?? "") }; return serialize({ ...doc, lines }); }
    if (value === undefined) delete props[key]; else props[key] = value;
    lines[idx] = { ...l, props };
    return serialize({ ...doc, lines });
  }
  // keyframe override: compare with value inherited from previous frame
  const f = framesFor(doc);
  const prev = frame === "mid" ? f.start.get(id) : f.mid.get(id);
  const inherited = key === "text" ? prev?.text : prev?.props[key];
  let idx = lines.findIndex((l) => l.kind === "key" && l.frame === frame && l.id === id && (key in l.props || (key === "text" && l.text !== undefined)));
  if (idx < 0) idx = lines.findIndex((l) => l.kind === "key" && l.frame === frame && l.id === id);
  const remove = value === undefined || sameValue(value, inherited);
  if (idx < 0) {
    if (remove) return src;
    const newLine: Line = key === "text"
      ? { kind: "key", frame, id, text: String(value), props: {} }
      : { kind: "key", frame, id, props: { [key]: value! } };
    // insert after the last keyframe line of the same frame, else at end
    let at = -1;
    lines.forEach((l, i) => { if (l.kind === "key" && (l.frame === frame || (frame === "end" && l.frame === "mid"))) at = i; });
    if (at < 0) {
      while (lines.length && lines[lines.length - 1].kind === "raw" && !(lines[lines.length - 1] as { text: string }).text.trim()) lines.pop();
      lines.push({ kind: "raw", text: "" });
      lines.push(newLine);
    } else lines.splice(at + 1, 0, newLine);
    return serialize({ ...doc, lines });
  }
  const l = lines[idx] as Extract<Line, { kind: "key" }>;
  const props = { ...l.props };
  let text = l.text;
  if (key === "text") text = remove ? undefined : String(value);
  else if (remove) delete props[key]; else props[key] = value!;
  if (!Object.keys(props).length && text === undefined) lines.splice(idx, 1);
  else lines[idx] = { ...l, props, text };
  return serialize({ ...doc, lines });
}

export function addObject(src: string, shape: Shape, opts: { id?: string; parent?: string; props?: Props; text?: string } = {}): { code: string; id: string } {
  const doc = parseScene(src);
  const ids = new Set(doc.lines.flatMap((l) => (l.kind === "object" ? [l.id] : [])));
  const baseName = opts.id ?? (opts.parent ? `${opts.parent}.${shape}` : shape);
  let id = baseName, n = 2;
  while (ids.has(id)) id = `${baseName}${n++}`;
  const line: Line = {
    kind: "object", id, shape,
    text: shape === "text" ? opts.text ?? "Title" : undefined,
    props: opts.props ?? { p: [0, shape === "plane" ? 0.01 : 0.5, 0], c: "#e76f51" },
  };
  const lines = doc.lines.slice();
  let at = -1;
  lines.forEach((l, i) => { if (l.kind === "object" && (!opts.parent || l.id === opts.parent || l.id.startsWith(opts.parent + "."))) at = i; });
  if (at < 0) lines.forEach((l, i) => { if (l.kind === "global") at = i; });
  lines.splice(at + 1, 0, line);
  return { code: serialize({ ...doc, lines }), id };
}

export function deleteObject(src: string, id: string): string {
  const doc = parseScene(src);
  const hit = (x: string) => x === id || x.startsWith(id + ".");
  const lines = doc.lines.filter((l) => !((l.kind === "object" || l.kind === "key") && hit(l.id)));
  return serialize({ ...doc, lines });
}

export function renameObject(src: string, from: string, to: string): string {
  if (!/^[A-Za-z_][\w.]*$/.test(to)) return src;
  const doc = parseScene(src);
  const map = (x: string) => (x === from ? to : x.startsWith(from + ".") ? to + x.slice(from.length) : x);
  const lines = doc.lines.map((l) => (l.kind === "object" || l.kind === "key" ? { ...l, id: map(l.id) } : l));
  return serialize({ ...doc, lines });
}

export function duplicateObject(src: string, id: string): { code: string; id: string } {
  const doc = parseScene(src);
  const l = doc.lines.find((x) => x.kind === "object" && x.id === id) as Extract<Line, { kind: "object" }> | undefined;
  if (!l) return { code: src, id };
  const p = (Array.isArray(l.props.p) ? l.props.p : [0, 0, 0]) as number[];
  const dot = id.lastIndexOf(".");
  return addObject(src, l.shape, {
    id: id + "_copy",
    parent: dot > 0 ? id.slice(0, dot) : undefined,
    props: { ...l.props, p: [p[0] + 1, p[1], p[2]] },
    text: l.text,
  });
}

/** Objects in source order, with depth for an outliner tree. */
export function listObjects(src: string) {
  const doc = parseScene(src);
  return doc.lines.flatMap((l) => (l.kind === "object" ? [{ id: l.id, shape: l.shape, depth: l.id.split(".").length - 1, name: l.id.split(".").pop()! }] : []));
}
