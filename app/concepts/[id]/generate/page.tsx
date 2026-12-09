"use client";
import Link from "next/link";
import { use, useCallback, useEffect, useState } from "react";
import type { Concept, GeneratedVideo, Shot } from "@/lib/db";
import { api, Badge, Button, cn, Label, Select, Spinner, Tabs } from "@/components/ui";

interface ProviderInfo { id: string; name: string; blurb: string; env: string[]; configured: boolean; models: { id: string; label: string; lastFrame: boolean; durations: number[] }[] }

type Job = GeneratedVideo & { segments: { done: number; total: number } | null };
const tone = (s: GeneratedVideo["status"]) => (s === "done" ? "final" : s === "error" ? "error" : s === "dry_run" ? "warn" : s === "cancelled" ? "neutral" : "working");

export default function GeneratePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [concept, setConcept] = useState<Concept | null>(null);
  const [shots, setShots] = useState<Shot[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [conc, setConc] = useState<{ remote: number; local: number } | null>(null);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [provider, setProvider] = useState("local-animatic");
  const [model, setModel] = useState("");
  const [mode, setMode] = useState<"long" | "short">("long");
  const [shortSeconds, setShortSeconds] = useState(30);
  const [shortSource, setShortSource] = useState<"story" | "remix">("story");
  const [narration, setNarration] = useState(true);
  const [ttsInfo, setTtsInfo] = useState<{ configured: boolean; models: { id: string; label: string; voices: string[] }[]; defaultModel: string; defaultVoice: string; defaultStyle: string } | null>(null);
  const [ttsModel, setTtsModel] = useState("");
  const [voice, setVoice] = useState("");
  const [voiceStyle, setVoiceStyle] = useState("");
  const [shortRes, setShortRes] = useState("1080p");
  const [kfMode, setKfMode] = useState<"via-mid" | "first-last">("via-mid");
  const [captions, setCaptions] = useState(true);
  const [chain, setChain] = useState(true);
  const [longRes, setLongRes] = useState("1080p");
  const [modelAudio, setModelAudio] = useState<"duck" | "mute">("duck");
  const [stitchStyle, setStitchStyle] = useState<"smart" | "crossfade" | "cut">("smart");
  const [scope, setScope] = useState<"all" | "final" | "selected">("all");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [look, setLook] = useState("");
  const [defaultLook, setDefaultLook] = useState("");
  const [polish, setPolish] = useState(true);
  const [polishInfo, setPolishInfo] = useState<{ configured: boolean; defaultPrompt: string; models: { id: string; label: string }[]; defaultModel: string } | null>(null);
  const [polishModel, setPolishModel] = useState("");
  const [polishPrompt, setPolishPrompt] = useState("");
  const [previews, setPreviews] = useState<Record<string, { lowpoly?: string; polished?: string; busy?: boolean; error?: string }>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [c, j] = await Promise.all([api<{ concept: Concept; shots: Shot[] }>(`/api/concepts/${id}`), api<{ jobs: Job[]; concurrency: { remote: number; local: number } }>(`/api/concepts/${id}/generate`)]);
    setConcept(c.concept); setShots(c.shots); setJobs(j.jobs); setConc(j.concurrency);
  }, [id]);
  useEffect(() => {
    load();
    api<{ providers: ProviderInfo[]; settings: Record<string, string>; defaultLook: string; polish: { configured: boolean; defaultPrompt: string; models: { id: string; label: string }[]; defaultModel: string } }>("/api/settings").then((s) => {
      setProviders(s.providers);
      setPolishInfo(s.polish);
      const t = (s as unknown as { tts: { configured: boolean; models: { id: string; label: string; voices: string[] }[]; defaultModel: string; defaultVoice: string; defaultStyle: string } }).tts;
      setTtsInfo(t);
      setTtsModel(s.settings["short.ttsModel"] ?? t.defaultModel);
      setVoice(s.settings["short.voice"] ?? t.defaultVoice);
      setVoiceStyle(s.settings["short.voiceStyle"] ?? t.defaultStyle);
      setPolishModel(s.settings["video.polishModel"] ?? s.polish.defaultModel);
      setPolishPrompt(s.settings["video.polishPrompt"] ?? s.polish.defaultPrompt);
      if (s.settings["video.polish"] === "0") setPolish(false);
      setDefaultLook(s.defaultLook);
      setLook(s.settings["video.look"] ?? s.defaultLook);
      const d = s.settings["video.provider"];
      if (d && s.providers.some((p) => p.id === d)) setProvider(d);
    });
  }, [load]);
  const running = jobs.some((j) => j.status === "queued" || j.status === "running");
  useEffect(() => { if (!running) return; const h = setInterval(load, 2000); return () => clearInterval(h); }, [running, load]);

  const prov = providers.find((p) => p.id === provider);
  useEffect(() => { if (prov) setModel(prov.models[0].id); }, [prov]);
  const finals = shots.filter((s) => s.status === "final");
  const targetShots = scope === "final" ? finals : scope === "selected" ? shots.filter((s) => picked.has(s.id)) : shots;
  const activeJobs = jobs.filter((j) => j.status === "queued" || j.status === "running").length;
  const toggle = (id: string) => { const n = new Set(picked); if (n.has(id)) n.delete(id); else n.add(id); setPicked(n); setScope(n.size ? "selected" : "all"); };
  const pickWhere = (pred: (s: Shot) => boolean) => { const n = new Set(shots.filter(pred).map((s) => s.id)); setPicked(n); setScope(n.size ? "selected" : "all"); };
  const typeKey = mode === "long" ? "long_segment" : "short";
  const lastOf = (id: string) => jobs.find((j) => j.shot_id === id && j.type === typeKey);

  async function makeSummaryShort() {
    setBusy(true);
    await api("/api/settings", { method: "POST", json: { "video.provider": provider, "video.look": look } });
    await api("/api/settings", { method: "POST", json: { "short.ttsModel": ttsModel, "short.voice": voice, "short.voiceStyle": voiceStyle } });
    await api(`/api/concepts/${id}/generate`, { method: "POST", json: { type: "summary_short", provider, model, seconds: shortSeconds, source: shortSource, captions, narration, ttsModel, voice, voiceStyle, resolution: shortRes, look, polish, polishModel, polishPrompt } });
    await load(); setBusy(false);
  }
  async function start(type: "long" | "short") {
    setBusy(true);
    await api("/api/settings", { method: "POST", json: { "video.provider": provider, "video.look": look, "video.polish": polish ? "1" : "0", "video.polishModel": polishModel, "video.polishPrompt": polishPrompt } });
    await api(`/api/concepts/${id}/generate`, { method: "POST", json: { type, provider, model, shortSeconds, keyframeMode: kfMode, captions: type === "short" ? captions : false, shotIds: targetShots.map((s) => s.id), look, polish, polishModel, polishPrompt, chain, resolution: longRes } });
    await load(); setBusy(false);
  }
  async function preview(shotId: string) {
    setPreviews((p) => ({ ...p, [shotId]: { busy: true } }));
    await api("/api/settings", { method: "POST", json: { "video.polishModel": polishModel, "video.polishPrompt": polishPrompt } });
    try {
      const r = await api<{ lowpoly: string; polished: string }>(`/api/shots/${shotId}/polish`, { method: "POST", json: { model: polishModel, prompt: polishPrompt, aspect: mode === "short" ? "9:16" : concept?.aspect } });
      setPreviews((p) => ({ ...p, [shotId]: r }));
    } catch (e) { setPreviews((p) => ({ ...p, [shotId]: { error: (e as Error).message } })); }
  }
  const failedCount = (() => { const seen = new Set<string>(); let n = 0; for (const j of jobs) { if (j.type === "long_stitched") continue; const k = `${j.shot_id}:${j.type}`; if (seen.has(k)) continue; seen.add(k); if (j.status === "error" || j.status === "cancelled") n++; } return n; })();
  async function reveal(url?: string) {
    try { await api("/api/reveal", { method: "POST", json: { url } }); } catch (e) { alert((e as Error).message); }
  }
  async function retryAllFailed() { setBusy(true); await api(`/api/concepts/${id}/generate`, { method: "POST", json: { retry: "failed" } }); await load(); setBusy(false); }
  async function retryOne(jobId: string) { await api(`/api/jobs/${jobId}`, { method: "POST", json: { action: "retry" } }); await load(); }
  async function cancelAll() {
    if (!confirm(`Cancel all ${activeJobs} queued/running generations?`)) return;
    setBusy(true); await api(`/api/concepts/${id}/generate`, { method: "DELETE" }); await load(); setBusy(false);
  }
  async function stitch() {
    setBusy(true);
    await api("/api/settings", { method: "POST", json: { "short.ttsModel": ttsModel, "short.voice": voice, "short.voiceStyle": voiceStyle } });
    await api(`/api/concepts/${id}/stitch`, { method: "POST", json: { transitions: stitchStyle, narration, ttsModel, voice, voiceStyle, modelAudio } });
    await load(); setBusy(false);
  }

  const latest = (shotId: string, type: GeneratedVideo["type"]) => jobs.find((j) => j.shot_id === shotId && j.type === type);
  const stitched = jobs.filter((j) => j.type === "long_stitched");
  const summaries = jobs.filter((j) => j.type === "summary_short");
  const legacyShorts = jobs.some((j) => j.type === "short");
  const segDone = shots.filter((s) => jobs.some((j) => j.shot_id === s.id && j.type === "long_segment" && j.status === "done")).length;

  if (!concept) return <div className="grid h-96 place-items-center"><Spinner /></div>;

  return (
    <main className="mx-auto max-w-7xl px-6 py-8">
      <div className="mb-6 flex items-end justify-between">
        <div>
          <Link href={`/concepts/${id}`} className="text-xs text-ink-400 hover:text-ink-100">← back to shot editor</Link>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">Generate · {concept.title}</h1>
          <p className="mt-1 text-sm text-ink-400">{finals.length}/{shots.length} shots final · {Math.round(shots.reduce((a, s) => a + s.duration_seconds, 0))}s total</p>
        </div>
        <div className="flex items-center gap-2">
          {finals.length < shots.length && <Badge tone="warn">{shots.length - finals.length} shots still draft</Badge>}
          <Button size="sm" variant="outline" onClick={() => reveal(`/api/media/${id}/videos`)}>Open videos folder</Button>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[340px_1fr]">
        {/* controls */}
        <div className="space-y-5 rounded-xl border border-ink-800 bg-ink-900 p-4">
          {activeJobs > 0 && (
            <div className="flex items-center gap-2 rounded-md border border-cue/30 bg-cue/5 p-2.5 text-xs">
              <Spinner className="text-cue" /> <span className="flex-1">{activeJobs} queued/running{conc && <span className="text-ink-400"> · {provider === "local-animatic" ? conc.local : conc.remote} at a time</span>}</span>
              <Button size="sm" variant="danger" disabled={busy} onClick={cancelAll}>Cancel all</Button>
            </div>
          )}
          {failedCount > 0 && (
            <div className="flex items-center gap-2 rounded-md border border-red-400/30 bg-red-500/5 p-2.5 text-xs">
              <span className="flex-1">{failedCount} shot{failedCount > 1 ? "s" : ""} failed or cancelled. Retry reuses finished clips and polished frames.</span>
              <Button size="sm" disabled={busy} onClick={retryAllFailed}>Retry failed</Button>
            </div>
          )}
          <div>
            <Label>Video model</Label>
            <div className="space-y-1.5">
              {providers.map((p) => (
                <button key={p.id} onClick={() => setProvider(p.id)} className={cn("w-full rounded-md border p-2.5 text-left transition", provider === p.id ? "border-cue/60 bg-cue/5" : "border-ink-700 hover:border-ink-500")}>
                  <div className="flex items-center justify-between"><span className="text-sm font-medium">{p.name}</span>{p.configured ? <Badge tone="final">ready</Badge> : <Badge tone="warn">dry run</Badge>}</div>
                  {provider === p.id && <p className="mt-1 text-[11px] leading-snug text-ink-400">{p.blurb}{!p.configured && <> Set <code className="text-ink-300">{p.env.join(", ")}</code> in .env.local to call it for real.</>}</p>}
                </button>
              ))}
            </div>
          </div>
          {prov && (
            <div>
              <Label>Model</Label>
              <Select value={model} onChange={(e) => setModel(e.target.value)} className="w-full">
                {prov.models.map((m) => <option key={m.id} value={m.id}>{m.label}{m.lastFrame ? "" : " (first frame only)"}</option>)}
              </Select>
            </div>
          )}
          {provider !== "local-animatic" && (
            <div>
              <Label>Keyframe use</Label>
              <Tabs value={kfMode} onChange={setKfMode} items={[{ id: "via-mid", label: "start→mid→end" }, { id: "first-last", label: "start→end" }]} />
              <p className="mt-1 text-[11px] text-ink-400">{kfMode === "via-mid" ? (model.startsWith("kling/v4") ? "One continuous generation per shot (up to 30s), guided by start, end and in-between keyframes (about one every 8s)." : "Two clips per shot (start→mid, mid→end) so all three keyframes guide motion.") : "One clip per shot from start to end (split further only if longer than the model allows)."}</p>
            </div>
          )}
          {provider !== "local-animatic" && (
            <div className="rounded-md border border-reel/30 bg-reel/5 p-2.5">
              <label className="flex items-start gap-2 text-xs">
                <input type="checkbox" checked={polish} onChange={(e) => setPolish(e.target.checked)} className="mt-0.5 accent-[#f5b841]" />
                <span><b className="text-ink-100">Polish keyframes into 3D stills first</b> <span className="text-ink-400">(recommended)</span><br />
                  <span className="text-ink-400">Video models use keyframes as the literal frames, so the blocky sketch is redrawn as finished 3D before animating. ~$0.02/frame on fal.{polishInfo && !polishInfo.configured && " Needs FAL_KEY."}</span></span>
              </label>
              {polish && (
                <div className="mt-2 space-y-2">
                  <Select value={polishModel} onChange={(e) => setPolishModel(e.target.value)} className="h-8 w-full text-xs">
                    {polishInfo?.models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                    {polishModel && !polishInfo?.models.some((m) => m.id === polishModel) && <option value={polishModel}>{polishModel}</option>}
                  </Select>
                  <details>
                    <summary className="cursor-pointer text-[11px] text-ink-300">Polish instructions</summary>
                    <textarea value={polishPrompt} onChange={(e) => setPolishPrompt(e.target.value)} rows={8}
                      className="mt-1 w-full resize-y rounded-md border border-ink-700 bg-ink-900 px-2.5 py-2 text-[11px] leading-relaxed outline-none focus:border-cue/60" />
                    {polishInfo && polishPrompt !== polishInfo.defaultPrompt && <button onClick={() => setPolishPrompt(polishInfo.defaultPrompt)} className="text-[11px] text-ink-400 hover:text-ink-100">↺ reset</button>}
                  </details>
                  <p className="text-[11px] text-ink-400">Tip: use <b className="text-ink-300">Preview 3D</b> on a few shots below before generating videos.</p>
                </div>
              )}
            </div>
          )}
          <div>
            <Label>Look (added to every prompt)</Label>
            <textarea value={look} onChange={(e) => setLook(e.target.value)} rows={5}
              className="w-full resize-y rounded-md border border-ink-700 bg-ink-900 px-2.5 py-2 text-xs leading-relaxed outline-none focus:border-cue/60" />
            {look !== defaultLook && <button onClick={() => setLook(defaultLook)} className="mt-1 text-[11px] text-ink-400 hover:text-ink-100">↺ reset to default look</button>}
          </div>
          <div>
            <Label hint={`${targetShots.length} shots`}>Shots to generate</Label>
            <Tabs value={scope} onChange={(v) => setScope(v)} items={[{ id: "all", label: `All (${shots.length})` }, { id: "final", label: `Final (${finals.length})` }, { id: "selected", label: `Selected (${picked.size})` }]} />
            <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink-400">
              <span>Select:</span>
              <button className="hover:text-ink-100" onClick={() => pickWhere(() => true)}>all</button>
              <button className="hover:text-ink-100" onClick={() => pickWhere(() => false)}>none</button>
              <button className="hover:text-ink-100" onClick={() => pickWhere((s) => { const j = lastOf(s.id); return !!j && ["error", "cancelled", "dry_run"].includes(j.status); })}>failed / cancelled</button>
              <button className="hover:text-ink-100" onClick={() => pickWhere((s) => lastOf(s.id)?.status !== "done")}>not done ({mode})</button>
            </div>
          </div>
          <Tabs value={mode} onChange={setMode} items={[{ id: "long", label: "Long version" }, { id: "short", label: "Shorts" }]} />
          {mode === "long" ? (
            <div className="space-y-2">
              <p className="text-xs text-ink-400">One {concept.aspect} segment per shot using its keyframes + narrative, then stitch them in order.</p>
              {provider !== "local-animatic" && (
                <div>
                  <Label>Resolution</Label>
                  <Tabs value={longRes} onChange={setLongRes} items={[{ id: "720p", label: "720p" }, { id: "1080p", label: "1080p" }]} />
                  {model.startsWith("kling/v4") && <p className="mt-1 text-[11px] text-ink-400">≈ ${(targetShots.reduce((a, s) => a + s.duration_seconds, 0) * (longRes === "1080p" ? 0.235 : 0.157)).toFixed(0)} for {targetShots.length} shots at {longRes}.</p>}
                </div>
              )}
              <label className="flex items-start gap-2 text-xs text-ink-300">
                <input type="checkbox" checked={chain} onChange={(e) => setChain(e.target.checked)} className="mt-0.5 accent-[#4cc9f0]" />
                <span><b className="text-ink-100">Continuity</b>: shots marked &ldquo;continue&rdquo; start from the previous shot&apos;s real last frame, so the camera carries through the join ({shots.filter((s, i) => i > 0 && s.transition === "continue").length} of {Math.max(0, shots.length - 1)} joins). Those shots wait for the one before them.</span>
              </label>
              <Button variant="primary" className="w-full" disabled={busy || !targetShots.length} onClick={() => start("long")}>{scope === "selected" ? "Redo" : "Generate"} long video ({targetShots.length} segments)</Button>
              <div>
                <Label>Transitions when stitching</Label>
                <Tabs value={stitchStyle} onChange={setStitchStyle} items={[{ id: "smart", label: "Per shot" }, { id: "crossfade", label: "All dissolve" }, { id: "cut", label: "All cut" }]} />
                <p className="mt-1 text-[11px] text-ink-400">{stitchStyle === "smart" ? "continue → seamless 0.15s blend · dissolve → 0.6s crossfade · cut → hard cut (video and audio)." : stitchStyle === "crossfade" ? "0.6s crossfade (video and audio) between every shot." : "Hard cuts everywhere."}</p>
              </div>
              <div className="rounded-md border border-ink-700 p-2.5">
                <label className="flex items-center gap-2 text-xs text-ink-100"><input type="checkbox" checked={narration} onChange={(e) => setNarration(e.target.checked)} className="accent-[#4cc9f0]" /> Narration from each shot&apos;s VO lines{ttsInfo && !ttsInfo.configured && <span className="text-reel"> · needs FAL_KEY</span>}</label>
                {narration && ttsInfo && (
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <Select value={ttsModel} onChange={(e) => { setTtsModel(e.target.value); const m = ttsInfo.models.find((x) => x.id === e.target.value); if (m && !m.voices.includes(voice)) setVoice(m.voices[0]); }} className="h-8 text-xs">
                      {ttsInfo.models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                    </Select>
                    <Select value={voice} onChange={(e) => setVoice(e.target.value)} className="h-8 text-xs">
                      {(ttsInfo.models.find((m) => m.id === ttsModel)?.voices ?? []).map((v) => <option key={v} value={v}>{v}</option>)}
                    </Select>
                  </div>
                )}
                <div className="mt-2">
                  <Label>Video model&apos;s own sound</Label>
                  <Tabs value={modelAudio} onChange={setModelAudio} items={[{ id: "duck", label: "Keep quietly" }, { id: "mute", label: "Mute" }]} />
                  <p className="mt-1 text-[11px] text-ink-400">Final mix is loudness-normalised for YouTube (-14 LUFS). Use Mute for clips made before this update (they contain the model&apos;s own voices).</p>
                </div>
              </div>
              <Button variant="outline" className="w-full" disabled={busy || !segDone} onClick={stitch}>Stitch {segDone}/{shots.length} finished segments</Button>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-ink-400">One vertical short for the whole video: Claude writes a connected mini-story (hook → key steps → payoff) with a narration script; then it&apos;s rendered, captioned and narrated.</p>
              <div>
                <Label hint={`${shortSeconds}s`}>Short length</Label>
                <input type="range" min={15} max={60} step={5} value={shortSeconds} onChange={(e) => setShortSeconds(Number(e.target.value))} className="w-full accent-[#f5b841]" />
              </div>
              <div>
                <Label>Visuals</Label>
                <Tabs value={shortSource} onChange={setShortSource} items={[{ id: "story", label: "Continuous story" }, { id: "remix", label: "Remix finished clips" }]} />
                <p className="mt-1 text-[11px] text-ink-400">{shortSource === "story"
                  ? (model.startsWith("kling/v4")
                    ? `One continuous Kling 4.0 multi-shot generation (up to 30s per call${shortSeconds > 30 ? "; longer shorts continue from the last frame" : ""}). ≈ $${(shortSeconds * (shortRes === "1080p" ? 0.235 : 0.157)).toFixed(2)} at ${shortRes}.`
                    : "Pick fal.ai → Kling 4.0 for one continuous multi-shot generation. Other models make one clip per beat, each continuing from the previous clip's last frame.")
                  : `Free: cuts each beat from that shot's finished long clip and crops it to vertical (${segDone}/${shots.length} shots have one). Choppier than a continuous story.`}</p>
              </div>
              {shortSource === "story" && provider !== "local-animatic" && (
                <div>
                  <Label>Resolution</Label>
                  <Tabs value={shortRes} onChange={setShortRes} items={[{ id: "720p", label: "720p" }, { id: "1080p", label: "1080p" }]} />
                </div>
              )}
              <div className="rounded-md border border-ink-700 p-2.5">
                <label className="flex items-center gap-2 text-xs text-ink-100"><input type="checkbox" checked={narration} onChange={(e) => setNarration(e.target.checked)} className="accent-[#4cc9f0]" /> Narration (voice-over){ttsInfo && !ttsInfo.configured && <span className="text-reel"> · needs FAL_KEY</span>}</label>
                {narration && ttsInfo && (
                  <div className="mt-2 space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <Select value={ttsModel} onChange={(e) => { setTtsModel(e.target.value); const m = ttsInfo.models.find((x) => x.id === e.target.value); if (m && !m.voices.includes(voice)) setVoice(m.voices[0]); }} className="h-8 text-xs">
                        {ttsInfo.models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                      </Select>
                      <Select value={voice} onChange={(e) => setVoice(e.target.value)} className="h-8 text-xs">
                        {(ttsInfo.models.find((m) => m.id === ttsModel)?.voices ?? []).map((v) => <option key={v} value={v}>{v}</option>)}
                      </Select>
                    </div>
                    {ttsModel.startsWith("google/") && (
                      <textarea value={voiceStyle} onChange={(e) => setVoiceStyle(e.target.value)} rows={2} placeholder="Delivery style"
                        className="w-full resize-y rounded-md border border-ink-700 bg-ink-900 px-2 py-1.5 text-[11px] outline-none focus:border-cue/60" />
                    )}
                    <p className="text-[11px] text-ink-400">The model&apos;s own sound stays underneath at low volume.</p>
                  </div>
                )}
              </div>
              <label className="flex items-center gap-2 text-xs text-ink-300"><input type="checkbox" checked={captions} onChange={(e) => setCaptions(e.target.checked)} className="accent-[#4cc9f0]" /> Burn captions (timed to each beat)</label>
              <Button variant="primary" className="w-full" disabled={busy || !shots.length} onClick={makeSummaryShort}>Make {shortSeconds}s short</Button>
            </div>
          )}
        </div>

        {/* results */}
        <div className="space-y-6">
          {summaries.length > 0 && (
            <div className="rounded-xl border border-ink-800 bg-ink-900 p-4">
              <h2 className="mb-3 text-sm font-semibold">Shorts</h2>
              <div className="space-y-4">
                {summaries.slice(0, 4).map((j) => {
                  const plan = JSON.parse(j.generation_params || "{}").plan as { title: string; beats: { shot: number; seconds: number; caption: string; voiceover: string }[] } | undefined;
                  return (
                    <div key={j.id} className="flex gap-4 border-b border-ink-800 pb-4 last:border-0 last:pb-0">
                      <div className="w-56 shrink-0">
                        {j.video_url ? <video src={j.video_url} controls preload="metadata" className="aspect-[9/16] w-full rounded-lg bg-black" /> : (
                          <div className="grid aspect-[9/16] w-full place-items-center rounded-lg bg-ink-800 text-xs text-ink-400">{j.status === "running" || j.status === "queued" ? <Spinner /> : j.status}</div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1 space-y-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone={tone(j.status)}>{j.status}</Badge>
                          <span className="text-ink-400">{JSON.parse(j.generation_params || "{}").source === "remix" ? "remix" : `story · ${j.provider} · ${j.model}`} · {j.segments ? `beats ${j.segments.done}/${j.segments.total}` : "planning…"}</span>
                          <span className="ml-auto text-ink-400">{new Date(j.created_at + "Z").toLocaleString()}</span>
                        </div>
                        {(j.status === "running" || j.status === "queued") && <div className="h-1 overflow-hidden rounded bg-ink-700"><div className="h-full bg-cue transition-all" style={{ width: `${j.progress * 100}%` }} /></div>}
                        {plan?.beats && (
                          <ol className="space-y-1">
                            {plan.beats.map((b, i) => (
                              <li key={i} className="flex gap-2"><span className="w-14 shrink-0 font-mono text-ink-400">#{b.shot} · {Math.round(b.seconds * 10) / 10}s</span><span><b className="text-ink-100">{b.caption}</b> <span className="text-ink-400">— “{b.voiceover}”</span></span></li>
                            ))}
                          </ol>
                        )}
                        <div className="flex flex-wrap gap-3">
                          {j.video_url && <a href={j.video_url} download className="text-cue hover:underline">Download</a>}
                          {j.video_url && <button onClick={() => reveal(j.video_url!)} className="text-cue hover:underline">Show in Finder</button>}
                          {j.request_url && <a href={j.request_url} target="_blank" className="text-ink-300 hover:underline">Script (JSON)</a>}
                          {(j.status === "running" || j.status === "queued") && <button onClick={async () => { await api(`/api/jobs/${j.id}`, { method: "DELETE" }); load(); }} className="text-red-300 hover:underline">Cancel</button>}
                          {(j.status === "error" || j.status === "cancelled") && <button onClick={() => retryOne(j.id)} className="text-reel hover:underline">Retry</button>}
                        </div>
                        {j.error && <p className={j.status === "error" ? "text-red-300" : "text-ink-400"}>{j.error}</p>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {stitched.length > 0 && (
            <div className="rounded-xl border border-ink-800 bg-ink-900 p-4">
              <h2 className="mb-3 text-sm font-semibold">Stitched long video</h2>
              {stitched.slice(0, 1).map((j) => (
                <div key={j.id}>
                  {j.video_url ? <video src={j.video_url} controls className="w-full rounded-lg bg-black" /> : <Badge tone={tone(j.status)}>{j.status}</Badge>}
                  <div className="mt-2 flex items-center gap-3 text-xs">
                    {j.video_url && <a href={j.video_url} download className="text-cue hover:underline">Download mp4</a>}
                    {j.video_url && <button onClick={() => reveal(j.video_url!)} className="text-cue hover:underline">Show in Finder</button>}
                    {j.error && <span className="text-reel">{j.error}</span>}
                    <span className="ml-auto text-ink-400">{new Date(j.created_at + "Z").toLocaleString()}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="overflow-hidden rounded-xl border border-ink-800">
            <table className="w-full text-sm">
              <thead className="bg-ink-900 text-left text-[11px] uppercase tracking-wider text-ink-400">
                <tr><th className="p-3">Shot</th><th className="p-3">Long segment</th>{legacyShorts && <th className="p-3">Old per-shot shorts</th>}</tr>
              </thead>
              <tbody>
                {shots.map((s, i) => (
                  <tr key={s.id} className="border-t border-ink-800 align-top">
                    <td className="w-72 p-3">
                      <div className="flex gap-2">
                        <input type="checkbox" checked={picked.has(s.id)} onChange={() => toggle(s.id)} className="mt-1 accent-[#4cc9f0]" title="Select for redo" />
                        <div className="checker aspect-video w-24 shrink-0 overflow-hidden rounded">{s.mid_frame_url && <img src={s.mid_frame_url} alt="" className="h-full w-full object-cover" />}</div>
                        <div className="min-w-0">
                          <p className="font-mono text-[11px] text-ink-400">#{i + 1} · {s.duration_seconds}s {s.status === "final" ? <Badge tone="final">final</Badge> : null}</p>
                          <p className="line-clamp-3 text-[11px] text-ink-300">{s.narrative}</p>
                          {provider !== "local-animatic" && polish && (
                            <button disabled={previews[s.id]?.busy} onClick={() => preview(s.id)} className="mt-1 text-[11px] text-reel hover:underline disabled:opacity-50">
                              {previews[s.id]?.busy ? "polishing…" : previews[s.id]?.polished ? "↻ Preview 3D again" : "✦ Preview 3D"}
                            </button>
                          )}
                        </div>
                      </div>
                      {previews[s.id]?.error && <p className="mt-1 text-[11px] text-red-300">{previews[s.id]?.error}</p>}
                      {previews[s.id]?.polished && (
                        <div className="mt-2 grid grid-cols-2 gap-1">
                          <a href={previews[s.id]!.lowpoly} target="_blank"><img src={previews[s.id]!.lowpoly} alt="blockout" className="rounded opacity-70" /></a>
                          <a href={previews[s.id]!.polished} target="_blank"><img src={previews[s.id]!.polished} alt="3D" className="rounded ring-1 ring-reel/50" /></a>
                        </div>
                      )}
                    </td>
                    {(legacyShorts ? (["long_segment", "short"] as const) : (["long_segment"] as const)).map((type) => {
                      const j = latest(s.id, type);
                      return (
                        <td key={type} className="p-3">
                          {!j ? <span className="text-xs text-ink-400">—</span> : (
                            <div className="space-y-1.5">
                              <div className="flex items-center gap-2">
                                <Badge tone={tone(j.status)}>{j.status === "dry_run" ? "dry run" : j.status}</Badge>
                                <span className="truncate text-[11px] text-ink-400">{j.provider} · {j.model}</span>
                              </div>
                              {(j.segments || j.attempts > 0) && (
                                <p className="text-[11px] text-ink-400">{j.segments && <>clips {j.segments.done}/{j.segments.total}</>}{j.attempts > 0 && <> · attempt {j.attempts + (j.status === "queued" || j.status === "running" ? 1 : 0)}</>}</p>
                              )}
                              {(j.status === "running" || j.status === "queued") && <div className="h-1 overflow-hidden rounded bg-ink-700"><div className="h-full bg-cue transition-all" style={{ width: `${j.progress * 100}%` }} /></div>}
                              {(() => { const f: string[] = JSON.parse(j.generation_params || "{}").frames ?? []; return f.length > 0 && !j.video_url ? (
                                <div className="flex gap-1">{f.slice(0, 4).map((u) => <a key={u} href={u} target="_blank"><img src={u} alt="" className="h-10 rounded" /></a>)}</div>) : null; })()}
                              {j.video_url && <video src={j.video_url} controls preload="metadata" className={cn("rounded bg-black", type === "short" ? "h-48" : "w-full max-w-xs")} />}
                              <div className="flex flex-wrap gap-3 text-[11px]">
                                {j.video_url && <a href={j.video_url} download className="text-cue hover:underline">Download</a>}
                                {j.video_url && <button onClick={() => reveal(j.video_url!)} className="text-cue hover:underline">Show in Finder</button>}
                                {j.request_url && <a href={j.request_url} target="_blank" className="text-ink-300 hover:underline">Request + keyframes</a>}
                                {(j.status === "running" || j.status === "queued") && <button onClick={async () => { await api(`/api/jobs/${j.id}`, { method: "DELETE" }); load(); }} className="text-red-300 hover:underline">Cancel</button>}
                                {(j.status === "error" || j.status === "cancelled" || j.status === "dry_run") && <button onClick={() => retryOne(j.id)} className="text-reel hover:underline">Retry</button>}
                              </div>
                              {j.error && <p className={cn("text-[11px]", j.status === "dry_run" ? "text-reel" : j.status === "queued" || j.status === "running" ? "text-ink-400" : "text-red-300")}>{j.error}</p>}
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </main>
  );
}
