"use client";
import { useRef, useState } from "react";
import { addObject, deleteObject, duplicateObject, effectiveProps, listObjects, renameObject, setProp } from "@/lib/scene/edit";
import { parseScene } from "@/lib/scene/parse";
import { GLOBAL_IDS, SHAPES, type FrameName, type Shape, type Value } from "@/lib/scene/types";
import { Button, cn, Select } from "../ui";

type FieldType = "vec3" | "num" | "color" | "bool" | "text";
interface Field { key: string; label: string; type: FieldType; step?: number; min?: number; max?: number }

const XFORM: Field[] = [
  { key: "p", label: "Position", type: "vec3", step: 0.05 },
  { key: "r", label: "Rotation°", type: "vec3", step: 1 },
  { key: "s", label: "Scale", type: "vec3", step: 0.02 },
];
function fieldsFor(id: string, shape?: Shape): Field[] {
  switch (id) {
    case "cam": return [{ key: "p", label: "Position", type: "vec3", step: 0.05 }, { key: "at", label: "Look at", type: "vec3", step: 0.05 }, { key: "fov", label: "FOV°", type: "num", step: 0.5, min: 10, max: 120 }];
    case "sun": return [{ key: "d", label: "Direction", type: "vec3", step: 0.02 }, { key: "c", label: "Color", type: "color" }, { key: "i", label: "Intensity", type: "num", step: 0.02, min: 0, max: 3 }];
    case "amb": return [{ key: "c", label: "Color", type: "color" }, { key: "i", label: "Intensity", type: "num", step: 0.02, min: 0, max: 2 }];
    case "sky": return [{ key: "c", label: "Top", type: "color" }, { key: "c2", label: "Horizon", type: "color" }, { key: "fog", label: "Fog", type: "num", step: 0.002, min: 0, max: 0.3 }];
    case "ground": return [{ key: "c", label: "Color", type: "color" }, { key: "c2", label: "Checker", type: "color" }, { key: "s", label: "Size", type: "num", step: 1, min: 1 }, { key: "hide", label: "Hidden", type: "bool" }];
  }
  const f: Field[] = [];
  if (shape === "text") f.push({ key: "text", label: "Text", type: "text" });
  f.push(...XFORM);
  if (shape === "char") f.push({ key: "c", label: "Shirt", type: "color" }, { key: "c2", label: "Skin", type: "color" }, { key: "c3", label: "Hair/pants", type: "color" },
    { key: "la", label: "Left arm°", type: "num", step: 1 }, { key: "ra", label: "Right arm°", type: "num", step: 1 }, { key: "lg", label: "Leg swing°", type: "num", step: 1 });
  else if (shape === "tree") f.push({ key: "c", label: "Leaves", type: "color" }, { key: "c2", label: "Trunk", type: "color" });
  else if (shape !== "group") f.push({ key: "c", label: "Color", type: "color" });
  if (shape && ["sphere", "cyl", "cone", "torus"].includes(shape)) f.push({ key: "seg", label: "Detail", type: "num", step: 1, min: 3, max: 32 });
  f.push({ key: "o", label: "Opacity", type: "num", step: 0.01, min: 0, max: 1 }, { key: "hide", label: "Hidden", type: "bool" });
  return f;
}

function Scrub({ value, onChange, onCommit, step = 0.1, min, max, className }: { value: number; onChange: (v: number) => void; onCommit: () => void; step?: number; min?: number; max?: number; className?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const st = useRef<{ x: number; v: number } | null>(null);
  const clamp = (v: number) => Math.max(min ?? -Infinity, Math.min(max ?? Infinity, v));
  return (
    <input
      className={cn("h-7 w-full min-w-0 cursor-ew-resize rounded border border-ink-700 bg-ink-900 px-1.5 text-right font-mono text-xs outline-none focus:cursor-text focus:border-cue/60", className)}
      value={draft ?? String(Math.round(value * 1000) / 1000)}
      onPointerDown={(e) => { if (document.activeElement === e.currentTarget) return; st.current = { x: e.clientX, v: value }; (e.target as Element).setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => { if (!st.current) return; const dx = e.clientX - st.current.x; if (Math.abs(dx) > 2) onChange(clamp(Math.round((st.current.v + dx * step) / step) * step)); }}
      onPointerUp={(e) => { const moved = st.current && Math.abs(e.clientX - st.current.x) > 2; st.current = null; if (moved) { e.preventDefault(); onCommit(); (e.target as HTMLInputElement).blur(); } }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => { if (draft !== null) { const n = Number(draft); if (Number.isFinite(n)) { onChange(clamp(n)); onCommit(); } setDraft(null); } }}
      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
    />
  );
}

interface Props {
  code: string;
  frame: FrameName | null;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onChange: (code: string | null, commit: boolean) => void;
}

export default function Inspector({ code, frame, selected, onSelect, onChange }: Props) {
  const objs = listObjects(code);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [addShape, setAddShape] = useState<Shape>("box");
  const editFrame = frame ?? "start";
  const doc = parseScene(code);
  const selShape = objs.find((o) => o.id === selected)?.shape;
  const isGlobal = selected && (GLOBAL_IDS as readonly string[]).includes(selected);
  const eff = selected ? effectiveProps(code, selected, editFrame) : null;
  const overridden = new Set<string>();
  if (selected && editFrame !== "start")
    for (const l of doc.lines) if (l.kind === "key" && l.frame === editFrame && l.id === selected) { Object.keys(l.props).forEach((k) => overridden.add(k)); if (l.text !== undefined) overridden.add("text"); }

  const set = (key: string, v: Value | undefined, commit = true) => selected && onChange(setProp(code, selected, editFrame, key, v), commit);

  return (
    <div className="flex h-full flex-col gap-3 text-sm">
      {/* outliner */}
      <div className="flex max-h-[42%] min-h-[150px] flex-col rounded-md border border-ink-700">
        <div className="flex items-center gap-1 border-b border-ink-700 p-1.5">
          <Select value={addShape} onChange={(e) => setAddShape(e.target.value as Shape)} className="h-7 flex-1 text-xs">
            {SHAPES.map((s) => <option key={s} value={s}>{s}</option>)}
          </Select>
          <Button size="sm" onClick={() => { const r = addObject(code, addShape, { parent: selected && !isGlobal && selShape === "group" ? selected : undefined }); onChange(r.code, true); onSelect(r.id); }}>+ Add</Button>
          <Button size="sm" variant="ghost" disabled={!selected || !!isGlobal} onClick={() => { const r = duplicateObject(code, selected!); onChange(r.code, true); onSelect(r.id); }} title="Duplicate">⧉</Button>
          <Button size="sm" variant="danger" disabled={!selected || !!isGlobal} onClick={() => { onChange(deleteObject(code, selected!), true); onSelect(null); }} title="Delete">✕</Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto py-1 text-xs">
          <div className="flex flex-wrap gap-1 px-2 pb-1.5">
            {GLOBAL_IDS.map((g) => (
              <button key={g} onClick={() => onSelect(g)} className={cn("rounded px-1.5 py-0.5 font-mono", selected === g ? "bg-cue/20 text-cue" : "bg-ink-800 text-ink-300 hover:text-ink-100")}>{g}</button>
            ))}
          </div>
          {objs.map((o) => (
            <div key={o.id} onClick={() => onSelect(o.id)} onDoubleClick={() => setRenaming(o.id)}
              className={cn("flex cursor-pointer items-center gap-2 py-1 pr-2", selected === o.id ? "bg-cue/15 text-cue" : "hover:bg-ink-800")} style={{ paddingLeft: 8 + o.depth * 14 }}>
              <span className="w-12 shrink-0 font-mono text-[10px] text-ink-400">{o.shape}</span>
              {renaming === o.id ? (
                <input autoFocus defaultValue={o.id} className="h-5 flex-1 rounded bg-ink-900 px-1 font-mono outline-none ring-1 ring-cue/50"
                  onBlur={(e) => { const to = e.target.value.trim(); if (to && to !== o.id) { onChange(renameObject(code, o.id, to), true); onSelect(to); } setRenaming(null); }}
                  onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setRenaming(null); }} />
              ) : <span className="truncate font-mono">{o.name}</span>}
            </div>
          ))}
          {!objs.length && <p className="px-2 py-3 text-ink-400">No objects yet.</p>}
        </div>
      </div>

      {/* properties */}
      <div className="min-h-0 flex-1 overflow-auto">
        {!selected || !eff ? <p className="p-2 text-xs text-ink-400">Click an object in the viewport or the outliner. Double-click a name to rename. Dotted ids (kid.hat) are children.</p> : (
          <>
            <div className="mb-2 flex items-center justify-between">
              <span className="font-mono text-sm text-cue">{selected}</span>
              <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase", editFrame === "start" ? "bg-ink-700 text-ink-300" : "bg-reel/15 text-reel")}>
                {frame ? (editFrame === "start" ? "editing base (start)" : `editing @${editFrame}`) : "scrubbing — edits go to start"}
              </span>
            </div>
            <div className="space-y-1.5">
              {fieldsFor(selected, selShape).map((f) => {
                const raw = f.key === "text" ? eff.text : eff.props[f.key];
                const ov = overridden.has(f.key);
                return (
                  <div key={f.key} className="grid grid-cols-[84px_1fr_18px] items-center gap-2">
                    <span className={cn("truncate text-xs", ov ? "text-reel" : "text-ink-300")}>{f.label}</span>
                    <div className="min-w-0">
                      {f.type === "vec3" ? (
                        <div className="grid grid-cols-3 gap-1">
                          {[0, 1, 2].map((i) => {
                            const arr = Array.isArray(raw) ? raw : typeof raw === "number" ? [raw, raw, raw] : f.key === "s" ? [1, 1, 1] : [0, 0, 0];
                            return <Scrub key={i} value={arr[i] ?? 0} step={f.step}
                              className={["border-l-red-400/60", "border-l-green-400/60", "border-l-blue-400/60"][i] + " border-l-2"}
                              onChange={(v) => { const n = [...arr]; n[i] = v; set(f.key, n, false); }} onCommit={() => onChange(null, true)} />;
                          })}
                        </div>
                      ) : f.type === "num" ? (
                        <Scrub value={typeof raw === "number" ? raw : 0} step={f.step} min={f.min} max={f.max} onChange={(v) => set(f.key, v, false)} onCommit={() => onChange(null, true)} />
                      ) : f.type === "color" ? (
                        <div className="flex items-center gap-2">
                          <input type="color" value={typeof raw === "string" ? raw : "#cccccc"} onChange={(e) => set(f.key, e.target.value, false)} onBlur={() => onChange(null, true)} className="h-7 w-9 cursor-pointer" />
                          <span className="font-mono text-[11px] text-ink-400">{typeof raw === "string" ? raw : "default"}</span>
                        </div>
                      ) : f.type === "bool" ? (
                        <input type="checkbox" checked={raw === true} onChange={(e) => set(f.key, e.target.checked)} className="accent-[#4cc9f0]" />
                      ) : (
                        <input defaultValue={String(raw ?? "")} key={String(raw) + editFrame} onBlur={(e) => set("text", e.target.value)}
                          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                          className="h-7 w-full rounded border border-ink-700 bg-ink-900 px-2 text-xs outline-none focus:border-cue/60" />
                      )}
                    </div>
                    {editFrame !== "start" && ov ? (
                      <button title="Remove keyframe override" onClick={() => set(f.key, undefined)} className="text-xs text-ink-400 hover:text-red-300">↺</button>
                    ) : <span className={cn("mx-auto h-1.5 w-1.5 rounded-full", ov ? "bg-reel" : "bg-transparent")} />}
                  </div>
                );
              })}
            </div>
            {editFrame !== "start" && <p className="mt-3 text-[11px] leading-relaxed text-ink-400">Amber = keyed at @{editFrame}. Changing a value writes an <code className="text-ink-300">@{editFrame}</code> override; setting it back to the inherited value removes it.</p>}
          </>
        )}
      </div>
    </div>
  );
}
