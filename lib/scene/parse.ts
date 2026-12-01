import { GLOBAL_IDS, SHAPES, type GlobalId, type Line, type Props, type SceneDoc, type Shape, type Value } from "./types";

const ID_RE = /^[A-Za-z_][\w.]*$/;

function tokenize(src: string): { tokens: string[]; comment?: string } {
  const tokens: string[] = [];
  let i = 0;
  let comment: string | undefined;
  while (i < src.length) {
    const ch = src[i];
    if (ch === " " || ch === "\t") { i++; continue; }
    if (ch === "#" && (i === 0 || src[i - 1] === " " || src[i - 1] === "\t") && !/^#[0-9a-fA-F]{3,8}\b/.test(src.slice(i))) {
      comment = src.slice(i + 1).trim();
      break;
    }
    if (ch === '"') {
      let j = i + 1, s = "";
      while (j < src.length && src[j] !== '"') { if (src[j] === "\\" && j + 1 < src.length) { s += src[j + 1]; j += 2; } else s += src[j++]; }
      tokens.push('"' + s); // marker for string token
      i = j + 1;
      continue;
    }
    // key="quoted value"
    let j = i, tok = "";
    while (j < src.length && src[j] !== " " && src[j] !== "\t") {
      if (src[j] === '"') {
        let k = j + 1, s = "";
        while (k < src.length && src[k] !== '"') s += src[k++];
        tok += '"' + s; j = k + 1; continue;
      }
      tok += src[j++];
    }
    tokens.push(tok);
    i = j;
  }
  return { tokens, comment };
}

export function parseValue(raw: string): Value {
  if (raw.startsWith('"')) return raw.slice(1);
  if (raw === "true" || raw === "on") return true;
  if (raw === "false" || raw === "off") return false;
  if (raw.startsWith("#")) return normColor(raw);
  if (raw.includes(",")) {
    const parts = raw.split(",").map(Number);
    if (parts.every((n) => Number.isFinite(n))) return parts;
  }
  const n = Number(raw);
  if (raw !== "" && Number.isFinite(n)) return n;
  return raw;
}

export function normColor(c: string): string {
  let h = c.replace("#", "");
  if (h.length === 3) h = h.split("").map((x) => x + x).join("");
  return "#" + h.slice(0, 6).toLowerCase();
}

function parseProps(tokens: string[], lineNo: number, errors: SceneDoc["errors"]): { props: Props; text?: string } {
  const props: Props = {};
  let text: string | undefined;
  for (const t of tokens) {
    if (t.startsWith('"')) { text = t.slice(1); continue; }
    const eq = t.indexOf("=");
    if (eq <= 0) { errors.push({ line: lineNo, message: `Expected key=value, got "${t}"` }); continue; }
    const key = t.slice(0, eq);
    props[key] = parseValue(t.slice(eq + 1));
  }
  return { props, text };
}

export function parseScene(src: string): SceneDoc {
  const errors: SceneDoc["errors"] = [];
  const lines: Line[] = src.replace(/\r/g, "").split("\n").map((text, idx): Line => {
    const lineNo = idx + 1;
    const trimmed = text.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) return { kind: "raw", text };
    const { tokens, comment } = tokenize(trimmed);
    if (!tokens.length) return { kind: "raw", text };
    const head = tokens[0];
    if (head === "@mid" || head === "@end") {
      const id = tokens[1];
      if (!id || !ID_RE.test(id)) { errors.push({ line: lineNo, message: `Keyframe line needs a target id` }); return { kind: "raw", text }; }
      const { props, text: t } = parseProps(tokens.slice(2), lineNo, errors);
      return { kind: "key", frame: head === "@mid" ? "mid" : "end", id, props, text: t, comment };
    }
    if ((GLOBAL_IDS as readonly string[]).includes(head)) {
      const { props } = parseProps(tokens.slice(1), lineNo, errors);
      return { kind: "global", id: head as GlobalId, props, comment };
    }
    if (!ID_RE.test(head)) { errors.push({ line: lineNo, message: `Invalid id "${head}"` }); return { kind: "raw", text }; }
    const shape = tokens[1];
    if (!shape || !(SHAPES as readonly string[]).includes(shape)) {
      errors.push({ line: lineNo, message: `Unknown shape "${shape ?? ""}" (use ${SHAPES.join(", ")})` });
      return { kind: "raw", text };
    }
    const { props, text: t } = parseProps(tokens.slice(2), lineNo, errors);
    return { kind: "object", id: head, shape: shape as Shape, props, text: t, comment };
  });
  // duplicate id check
  const seen = new Set<string>();
  lines.forEach((l, i) => {
    if (l.kind === "object") {
      if (seen.has(l.id)) errors.push({ line: i + 1, message: `Duplicate id "${l.id}"` });
      seen.add(l.id);
    }
  });
  return { lines, errors };
}

// ---------- serialization ----------
export function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const r = Math.round(n * 1000) / 1000;
  return String(Object.is(r, -0) ? 0 : r);
}

export function fmtValue(v: Value): string {
  if (typeof v === "number") return fmtNum(v);
  if (Array.isArray(v)) return v.map(fmtNum).join(",");
  if (typeof v === "boolean") return v ? "true" : "false";
  if (v.startsWith("#")) return v;
  if (/^[\w.\-]+$/.test(v)) return v;
  return `"${v.replace(/"/g, '\\"')}"`;
}

const KEY_ORDER = ["p", "r", "s", "c", "c2", "c3", "o", "at", "fov", "d", "i", "fog", "la", "ra", "seg", "hide"];
function propsToString(props: Props): string {
  const keys = Object.keys(props).sort((a, b) => {
    const ia = KEY_ORDER.indexOf(a), ib = KEY_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  return keys.map((k) => `${k}=${fmtValue(props[k])}`).join(" ");
}

export function lineToString(l: Line): string {
  const c = (l.kind !== "raw" && l.comment) ? `  # ${l.comment}` : "";
  const txt = (t?: string) => (t !== undefined ? ` "${t.replace(/"/g, '\\"')}"` : "");
  switch (l.kind) {
    case "raw": return l.text;
    case "global": return `${l.id} ${propsToString(l.props)}`.trimEnd() + c;
    case "object": return `${l.id} ${l.shape}${txt(l.text)} ${propsToString(l.props)}`.trimEnd() + c;
    case "key": return `@${l.frame} ${l.id}${txt(l.text)} ${propsToString(l.props)}`.trimEnd() + c;
  }
}

export function serialize(doc: SceneDoc): string {
  return doc.lines.map(lineToString).join("\n");
}
