"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseScene } from "@/lib/scene/parse";
import { SCENESCRIPT_SPEC } from "@/lib/scene/spec";
import type { FrameName } from "@/lib/scene/types";
import type { Concept, Shot, ShotVersion } from "@/lib/db";
import { api, Badge, Button, cn, Input, Label, Spinner, Tabs, Textarea } from "../ui";
import CodeEditor from "./CodeEditor";
import Inspector from "./Inspector";
import Viewport from "./Viewport";

type Tab = "scene" | "code" | "history" | "bible";
const FRAME_T: Record<FrameName, number> = { start: 0, mid: 0.5, end: 1 };

export default function ShotEditor({ conceptId }: { conceptId: string }) {
  const [concept, setConcept] = useState<Concept | null>(null);
  const [shots, setShots] = useState<Shot[]>([]);
  const [selId, setSelId] = useState<string | null>(null);
  const shot = shots.find((s) => s.id === selId) ?? null;

  // ---- editable draft of the selected shot ----
  const [code, setCode] = useState("");
  const [narrative, setNarrative] = useState("");
  const [camNotes, setCamNotes] = useState("");
  const [notes, setNotes] = useState("");
  const [duration, setDuration] = useState(10);
  const [transition, setTransition] = useState<Shot["transition"]>("dissolve");
  const [stale, setStale] = useState(false);
  const hist = useRef<{ stack: string[]; i: number; at: number }>({ stack: [], i: -1, at: 0 });
  const [, force] = useState(0);
  const codeRef = useRef(code);
  codeRef.current = code;

  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [obj, setObj] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("scene");
  const [viewAspect, setViewAspect] = useState<"16:9" | "9:16">("16:9");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [instruction, setInstruction] = useState("");
  const [versions, setVersions] = useState<ShotVersion[]>([]);
  const [dragId, setDragId] = useState<string | null>(null);

  const editFrame: FrameName | null = t === 0 ? "start" : t === 0.5 ? "mid" : t === 1 ? "end" : null;
  const parsed = useMemo(() => parseScene(code), [code]);

  const loadDraft = useCallback((s: Shot) => {
    setCode(s.compact_code); setNarrative(s.narrative); setCamNotes(s.camera_notes); setNotes(s.notes); setDuration(s.duration_seconds); setTransition(s.transition ?? "dissolve");
    hist.current = { stack: [s.compact_code], i: 0, at: 0 };
    setStale(s.rendered_code !== null && s.rendered_code !== s.compact_code); setObj(null); setError(null);
  }, []);

  const refresh = useCallback(async () => {
    const r = await api<{ concept: Concept; shots: Shot[] }>(`/api/concepts/${conceptId}`);
    setConcept(r.concept);
    setShots((prev) => {
      // pick up AI results for the open shot
      const prevSel = prev.find((p) => p.id === selRef.current);
      const nowSel = r.shots.find((p) => p.id === selRef.current);
      if (prevSel && nowSel && prevSel.ai_status === "working" && nowSel.ai_status !== "working") loadDraft(nowSel);
      return r.shots;
    });
    return r;
  }, [conceptId, loadDraft]);
  const selRef = useRef<string | null>(null);
  selRef.current = selId;

  useEffect(() => {
    refresh().then((r) => { if (r.shots[0]) { setSelId(r.shots[0].id); loadDraft(r.shots[0]); } });
  }, [refresh, loadDraft]);

  // poll while planning / AI is working
  const working = concept?.status === "planning" || shots.some((s) => s.ai_status === "working");
  useEffect(() => {
    if (!working) return;
    const h = setInterval(async () => {
      const r = await refresh();
      if (!selRef.current && r.shots[0]) { setSelId(r.shots[0].id); loadDraft(r.shots[0]); }
    }, 2500);
    return () => clearInterval(h);
  }, [working, refresh, loadDraft]);

  // ---- autosave draft ----
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<Record<string, unknown> | null>(null);
  const flush = useCallback(async () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    const p = pending.current;
    pending.current = null;
    if (p && p.id) {
      const { id, ...body } = p;
      const s = await api<Shot>(`/api/shots/${id}`, { method: "PATCH", json: body });
      setShots((all) => all.map((x) => (x.id === s.id ? { ...x, ...s } : x)));
    }
  }, []);
  const queueSave = useCallback((patch: Record<string, unknown>) => {
    if (!selRef.current) return;
    pending.current = { ...(pending.current ?? {}), ...patch, id: selRef.current };
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flush, 700);
  }, [flush]);

  const applyCode = useCallback((next: string | null, commit: boolean) => {
    const cur = next ?? codeRef.current;
    if (next !== null) { setCode(next); setStale(true); queueSave({ compact_code: next }); }
    if (commit) {
      const h = hist.current;
      if (h.stack[h.i] === cur) return;
      const now = Date.now();
      h.stack = h.stack.slice(0, h.i + 1);
      if (now - h.at < 600 && h.stack.length > 1) h.stack[h.stack.length - 1] = cur; else h.stack.push(cur);
      h.i = h.stack.length - 1; h.at = now;
      force((n) => n + 1);
    }
  }, [queueSave]);
  const undo = () => { const h = hist.current; if (h.i > 0) { h.i--; h.at = 0; setCode(h.stack[h.i]); setStale(true); queueSave({ compact_code: h.stack[h.i] }); force((n) => n + 1); } };
  const redo = () => { const h = hist.current; if (h.i < h.stack.length - 1) { h.i++; h.at = 0; setCode(h.stack[h.i]); setStale(true); queueSave({ compact_code: h.stack[h.i] }); force((n) => n + 1); } };

  // ---- playback ----
  useEffect(() => {
    if (!playing) return;
    let raf = 0, t0 = performance.now() - t * duration * 1000;
    const step = (now: number) => {
      const nt = (now - t0) / (duration * 1000);
      if (nt >= 1) { setT(1); setPlaying(false); return; }
      setT(nt); raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  // keyboard shortcuts
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || (e.target as HTMLElement).closest(".cm-editor")) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      else if (e.key === "1") setT(0); else if (e.key === "2") setT(0.5); else if (e.key === "3") setT(1);
      else if (e.key === " ") { e.preventDefault(); if (t >= 1) setT(0); setPlaying((p) => !p); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });

  async function selectShot(id: string) {
    await flush();
    const s = shots.find((x) => x.id === id);
    if (!s) return;
    setSelId(id); loadDraft(s); setT(0); setPlaying(false);
    if (tab === "history") loadVersions(id);
  }

  async function regenerate(label = "manual edit") {
    if (!shot) return;
    setBusy("render"); setError(null);
    pending.current = null;
    try {
      const s = await api<Shot>(`/api/shots/${shot.id}/render`, { method: "POST", json: { compact_code: code, narrative, camera_notes: camNotes, notes, duration_seconds: duration, label } });
      setShots((all) => all.map((x) => (x.id === s.id ? s : x)));
      setStale(false);
      if (tab === "history") loadVersions(s.id);
    } catch (e) { setError((e as Error).message); }
    setBusy(null);
  }

  async function toggleFinal() {
    if (!shot) return;
    if (stale) await regenerate("finalize");
    const s = await api<Shot>(`/api/shots/${shot.id}`, { method: "PATCH", json: { status: shot.status === "final" ? "draft" : "final" } });
    setShots((all) => all.map((x) => (x.id === s.id ? s : x)));
  }

  async function askClaude(mode: "revise" | "regenerate") {
    if (!shot) return;
    await flush();
    setBusy("ai"); setError(null);
    try {
      if (mode === "regenerate") {
        await api(`/api/shots/${shot.id}`, { method: "PATCH", json: { narrative, camera_notes: camNotes } });
        await api(`/api/shots/${shot.id}/ai`, { method: "POST", json: { mode } });
        await refresh();
      } else {
        const s = await api<Shot>(`/api/shots/${shot.id}/ai`, { method: "POST", json: { mode, instruction, code, narrative } });
        setShots((all) => all.map((x) => (x.id === s.id ? s : x)));
        loadDraft(s); setInstruction("");
      }
    } catch (e) { setError((e as Error).message); await refresh(); }
    setBusy(null);
  }

  async function loadVersions(id = selId) { if (id) setVersions(await api<ShotVersion[]>(`/api/shots/${id}/versions`)); }
  useEffect(() => { if (tab === "history") loadVersions(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [tab]);

  async function restore(v: ShotVersion) {
    if (!shot) return;
    const s = await api<Shot>(`/api/shots/${shot.id}/versions`, { method: "POST", json: { versionId: v.id } });
    setShots((all) => all.map((x) => (x.id === s.id ? s : x)));
    loadDraft(s); loadVersions();
  }

  async function addShot(opts: { generate?: boolean; duplicateOf?: string; narrative?: string } = {}) {
    await flush();
    const s = await api<Shot>(`/api/concepts/${conceptId}/shots`, { method: "POST", json: { after: selId, narrative: "New shot", ...opts } });
    const r = await refresh();
    const ns = r.shots.find((x) => x.id === s.id)!;
    setSelId(ns.id); loadDraft(ns);
  }
  async function deleteShot(id: string) {
    if (!confirm("Delete this shot?")) return;
    await api(`/api/shots/${id}`, { method: "DELETE" });
    const r = await refresh();
    if (id === selId && r.shots[0]) { setSelId(r.shots[0].id); loadDraft(r.shots[0]); }
  }
  async function reorder(from: string, to: string) {
    if (from === to) return;
    const ids = shots.map((s) => s.id);
    ids.splice(ids.indexOf(from), 1);
    ids.splice(ids.indexOf(to) + (shots.findIndex((s) => s.id === from) < shots.findIndex((s) => s.id === to) ? 1 : 0), 0, from);
    setShots(ids.map((id, i) => ({ ...shots.find((s) => s.id === id)!, ord: i })));
    await api(`/api/concepts/${conceptId}/shots`, { method: "PUT", json: { ids } });
  }

  const finals = shots.filter((s) => s.status === "final").length;
  const idx = shots.findIndex((s) => s.id === selId);

  if (!concept) return <div className="grid h-[calc(100vh-3rem)] place-items-center text-ink-400"><Spinner /></div>;

  return (
    <div className="flex h-[calc(100vh-3rem)] flex-col">
      {/* concept bar */}
      <div className="flex items-center gap-4 border-b border-ink-800 px-4 py-2">
        <input value={concept.title} onChange={(e) => setConcept({ ...concept, title: e.target.value })}
          onBlur={() => api(`/api/concepts/${conceptId}`, { method: "PATCH", json: { title: concept.title } })}
          className="min-w-0 flex-1 bg-transparent text-base font-semibold outline-none" placeholder="Untitled concept" />
        {concept.status === "planning" && <Badge tone="working"><Spinner className="h-2.5 w-2.5" /> planning shots…</Badge>}
        {concept.status === "error" && <span className="flex items-center gap-2"><Badge tone="error"><span title={concept.style_bible}>planning failed</span></Badge><Button size="sm" variant="outline" onClick={async () => { await api(`/api/concepts/${conceptId}/plan`, { method: "POST" }); await refresh(); }}>Retry planning</Button></span>}
        <div className="flex items-center gap-2 text-xs text-ink-300">
          <div className="h-1.5 w-28 overflow-hidden rounded bg-ink-700"><div className="h-full bg-emerald-400 transition-all" style={{ width: `${shots.length ? (finals / shots.length) * 100 : 0}%` }} /></div>
          <b className="text-ink-100">{finals}</b> / {shots.length} shots final
        </div>
        <Link href={`/concepts/${conceptId}/generate`}><Button variant={finals === shots.length && shots.length ? "primary" : "outline"} size="sm">Generate video →</Button></Link>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* shot list */}
        <aside className="flex w-64 shrink-0 flex-col border-r border-ink-800 bg-ink-900/40">
          <div className="min-h-0 flex-1 space-y-1.5 overflow-auto p-2">
            {shots.map((s, i) => (
              <div key={s.id} draggable onDragStart={() => setDragId(s.id)} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (dragId) reorder(dragId, s.id); setDragId(null); }}
                onClick={() => selectShot(s.id)}
                className={cn("group cursor-pointer rounded-md border p-1.5 transition", s.id === selId ? "border-cue/60 bg-ink-800" : "border-transparent hover:bg-ink-800/60", dragId === s.id && "opacity-40")}>
                <div className="flex gap-2">
                  <div className="checker relative aspect-video w-24 shrink-0 overflow-hidden rounded">
                    {s.mid_frame_url && <img src={s.mid_frame_url} alt="" className="h-full w-full object-cover" />}
                    <span className="absolute left-1 top-0.5 font-mono text-[10px] font-bold text-white drop-shadow">{String(i + 1).padStart(2, "0")}</span>
                    {s.ai_status === "working" && <div className="absolute inset-0 grid place-items-center bg-black/50 text-cue"><Spinner /></div>}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-3 text-[11px] leading-snug text-ink-300">{s.narrative || <i>no narrative</i>}</p>
                  </div>
                </div>
                <div className="mt-1 flex items-center gap-1">
                  {s.status === "final" ? <Badge tone="final">final</Badge> : <Badge>draft</Badge>}
                  {s.ai_status === "error" && <Badge tone="error" className="cursor-help"><span title={s.ai_error ?? ""}>ai error</span></Badge>}
                  <span className="text-[10px] text-ink-400">{s.duration_seconds}s</span>
                  {i > 0 && <span className="text-[10px] text-ink-400" title={`From previous shot: ${s.transition}`}>{s.transition === "continue" ? "→ continue" : s.transition === "cut" ? "| cut" : "◐ dissolve"}</span>}
                  <span className="ml-auto hidden gap-0.5 group-hover:flex">
                    <button title="Duplicate" onClick={(e) => { e.stopPropagation(); addShot({ duplicateOf: s.id }); }} className="px-1 text-xs text-ink-400 hover:text-ink-100">⧉</button>
                    <button title="Delete" onClick={(e) => { e.stopPropagation(); deleteShot(s.id); }} className="px-1 text-xs text-ink-400 hover:text-red-300">✕</button>
                  </span>
                </div>
              </div>
            ))}
            {!shots.length && concept.status !== "planning" && <p className="p-3 text-xs text-ink-400">No shots yet.</p>}
          </div>
          <div className="grid grid-cols-2 gap-1.5 border-t border-ink-800 p-2">
            <Button size="sm" onClick={() => addShot()} title="Insert after the selected shot, copying its scene">+ Shot</Button>
            <Button size="sm" variant="outline" title="Describe a new shot and let Claude block it out" onClick={() => { const n = prompt("What happens in the new shot?"); if (n) addShot({ generate: true, narrative: n }); }}>✦ Claude shot</Button>
          </div>
        </aside>

        {!shot ? (
          <div className="grid flex-1 place-items-center text-ink-400">{concept.status === "planning" ? <div className="text-center"><Spinner className="mb-3 h-6 w-6 text-cue" /><p>Claude is planning the shots…</p></div> : "Select a shot"}</div>
        ) : (
          <>
            {/* center: viewport + keyframes + narrative */}
            <section className="flex min-w-0 flex-1 flex-col">
              <div className="flex items-center gap-2 border-b border-ink-800 px-3 py-1.5">
                <span className="font-mono text-xs text-ink-400">SHOT {String(idx + 1).padStart(2, "0")}</span>
                <Tabs<FrameName | "scrub"> value={editFrame ?? "scrub"} onChange={(f) => { if (f !== "scrub") { setT(FRAME_T[f]); setPlaying(false); } }} className="w-64"
                  items={[{ id: "start", label: "Start" }, { id: "mid", label: "Mid" }, { id: "end", label: "End" }]} />
                <button onClick={() => { if (t >= 1) setT(0); setPlaying(!playing); }} className="grid h-7 w-7 place-items-center rounded bg-ink-800 text-xs hover:bg-ink-700" title="Play (space)">{playing ? "❚❚" : "▶"}</button>
                <input type="range" min={0} max={1} step={0.001} value={t} onChange={(e) => { setPlaying(false); const v = Number(e.target.value); setT(Math.abs(v - 0.5) < 0.012 ? 0.5 : v < 0.01 ? 0 : v > 0.99 ? 1 : v); }} className="flex-1 accent-[#4cc9f0]" />
                <span className="w-14 text-right font-mono text-[11px] text-ink-400">{(t * duration).toFixed(1)}s</span>
                <Tabs<"16:9" | "9:16"> value={viewAspect} onChange={setViewAspect} items={[{ id: "16:9", label: "16:9" }, { id: "9:16", label: "9:16" }]} className="w-28" />
                <Button size="sm" variant="ghost" onClick={undo} disabled={hist.current.i <= 0} title="Undo (⌘Z)">↶</Button>
                <Button size="sm" variant="ghost" onClick={redo} disabled={hist.current.i >= hist.current.stack.length - 1} title="Redo (⇧⌘Z)">↷</Button>
              </div>
              <div className="relative min-h-0 flex-1 bg-ink-950 p-3">
                <Viewport code={code} t={t} editFrame={editFrame} aspect={viewAspect} selected={obj} onSelect={setObj} onChange={applyCode} />
                <div className="pointer-events-none absolute bottom-4 left-4 text-[10px] text-ink-400">
                  {editFrame ? <>drag: move · shift: lift · alt: turn · ctrl: snap · empty drag: orbit cam · wheel: dolly — editing <b className="text-reel">{editFrame}</b></> : "scrubbing preview — jump to a keyframe (1/2/3) to edit"}
                </div>
              </div>

              {/* keyframes */}
              <div className="border-t border-ink-800 bg-ink-900/50 px-3 pb-3 pt-2">
                <div className="mb-2 flex items-center gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-400">Rendered keyframes</span>
                  {stale && <Badge tone="warn">out of date</Badge>}
                  <div className="ml-auto flex gap-2">
                    <Button size="sm" onClick={() => regenerate()} disabled={busy !== null || parsed.errors.length > 0}>{busy === "render" ? <Spinner /> : "⟳"} Regenerate keyframes</Button>
                    <Button size="sm" variant={shot.status === "final" ? "outline" : "primary"} onClick={toggleFinal} disabled={busy !== null}>{shot.status === "final" ? "Unmark final" : "✓ Mark shot final"}</Button>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {(["start", "mid", "end"] as FrameName[]).map((f) => {
                    const url = shot[`${f}_frame_url` as const];
                    return (
                      <button key={f} onClick={() => { setT(FRAME_T[f]); setPlaying(false); }}
                        className={cn("checker relative aspect-video overflow-hidden rounded ring-1 transition", editFrame === f ? "ring-cue" : "ring-ink-700 hover:ring-ink-500", stale && "opacity-60")}>
                        {url ? <img src={url} alt={f} className="h-full w-full object-cover" /> : <span className="text-xs text-ink-400">not rendered</span>}
                        <span className="absolute bottom-1 left-1 rounded bg-black/60 px-1.5 py-0.5 font-mono text-[10px] uppercase text-white">{f}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* right panel */}
            <aside className="flex w-[400px] shrink-0 flex-col border-l border-ink-800">
              <div className="space-y-3 border-b border-ink-800 p-3">
                <div>
                  <Label hint={<span className="flex items-center gap-1">duration <input type="number" min={2} max={60} value={duration} onChange={(e) => { setDuration(Number(e.target.value)); queueSave({ duration_seconds: Number(e.target.value) }); }} className="w-10 rounded bg-ink-900 px-1 text-right text-ink-100 outline-none" />s</span>}>Narrative / prompt</Label>
                  <Textarea rows={3} value={narrative} onChange={(e) => { setNarrative(e.target.value); queueSave({ narrative: e.target.value }); }} className="text-[13px]" />
                </div>
                <div>
                  <Label hint="how this shot starts">From previous shot</Label>
                  <Tabs<Shot["transition"]> value={transition} onChange={(v) => { setTransition(v); queueSave({ transition: v }); }}
                    items={[{ id: "continue", label: "Continue" }, { id: "dissolve", label: "Dissolve" }, { id: "cut", label: "Cut" }]} />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div><Label>Camera motivation</Label><Input value={camNotes} onChange={(e) => { setCamNotes(e.target.value); queueSave({ camera_notes: e.target.value }); }} placeholder="push-in, pan, static…" className="h-8 text-xs" /></div>
                  <div><Label>Notes</Label><Input value={notes} onChange={(e) => { setNotes(e.target.value); queueSave({ notes: e.target.value }); }} placeholder="VO, sfx, todo…" className="h-8 text-xs" /></div>
                </div>
                <div className="rounded-md border border-ink-700 bg-ink-900 p-2">
                  <Textarea rows={2} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="Ask Claude: “make the kid wave at the end and push the camera in”"
                    className="border-0 bg-transparent p-1 text-[13px] focus:border-0"
                    onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && instruction.trim()) askClaude("revise"); }} />
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="primary" disabled={!instruction.trim() || busy !== null || shot.ai_status === "working"} onClick={() => askClaude("revise")}>{busy === "ai" ? <Spinner /> : "✦"} Edit with Claude</Button>
                    <Button size="sm" variant="ghost" disabled={busy !== null || shot.ai_status === "working"} onClick={() => askClaude("regenerate")} title="Rewrite the whole scene from the narrative">{shot.ai_status === "working" ? <Spinner /> : "↻"} Write from narrative</Button>
                  </div>
                </div>
                {(error || shot.ai_error) && <p className="rounded bg-red-500/10 p-2 text-xs text-red-300">{error ?? shot.ai_error}</p>}
              </div>
              <div className="px-3 pt-3">
                <Tabs<Tab> value={tab} onChange={setTab} items={[{ id: "scene", label: "Scene" }, { id: "code", label: "Code" }, { id: "history", label: "History" }, { id: "bible", label: "Bible" }]} />
              </div>
              <div className="min-h-0 flex-1 p-3">
                {tab === "scene" && <Inspector code={code} frame={editFrame} selected={obj} onSelect={setObj} onChange={applyCode} />}
                {tab === "code" && (
                  <div className="flex h-full flex-col">
                    <div className="min-h-0 flex-1"><CodeEditor value={code} onChange={(v) => applyCode(v, true)} errors={parsed.errors} /></div>
                    <details className="mt-2 text-[11px] text-ink-400">
                      <summary className="cursor-pointer select-none text-ink-300">SceneScript reference</summary>
                      <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap rounded bg-ink-900 p-2 font-mono text-[10.5px] leading-relaxed">{SCENESCRIPT_SPEC}</pre>
                    </details>
                  </div>
                )}
                {tab === "history" && (
                  <div className="h-full space-y-2 overflow-auto">
                    {versions.map((v, i) => {
                      const f = JSON.parse(v.frames || "{}");
                      return (
                        <div key={v.id} className="flex gap-2 rounded-md border border-ink-700 p-1.5">
                          <div className="checker aspect-video w-24 shrink-0 overflow-hidden rounded">{f.mid && <img src={f.mid} alt="" className="h-full w-full object-cover" />}</div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-xs text-ink-100">{v.label || "version"}</p>
                            <p className="text-[10px] text-ink-400">{new Date(v.created_at + "Z").toLocaleString()} · {v.compact_code.length} bytes</p>
                            {i > 0 || v.compact_code !== code ? <Button size="sm" variant="ghost" className="mt-1 h-6 px-1.5" onClick={() => restore(v)}>Restore</Button> : <span className="text-[10px] text-emerald-300">current</span>}
                          </div>
                        </div>
                      );
                    })}
                    {!versions.length && <p className="text-xs text-ink-400">Each keyframe render and AI edit is saved here.</p>}
                  </div>
                )}
                {tab === "bible" && (
                  <div className="flex h-full flex-col gap-2">
                    <Label hint="shared palette & recurring cast">Style bible</Label>
                    <Textarea value={concept.style_bible} onChange={(e) => setConcept({ ...concept, style_bible: e.target.value })} className="min-h-0 flex-1 font-mono text-xs"
                      onBlur={() => api(`/api/concepts/${conceptId}`, { method: "PATCH", json: { style_bible: concept.style_bible } })} />
                    <Label>Style / vibe</Label>
                    <Input value={concept.style} onChange={(e) => setConcept({ ...concept, style: e.target.value })} onBlur={() => api(`/api/concepts/${conceptId}`, { method: "PATCH", json: { style: concept.style } })} className="text-xs" />
                    <p className="text-[11px] text-ink-400">Claude copies these lines into every shot it writes, so characters keep the same ids and colors. Original prompt: <i>{concept.original_prompt || "—"}</i></p>
                  </div>
                )}
              </div>
            </aside>
          </>
        )}
      </div>
    </div>
  );
}
