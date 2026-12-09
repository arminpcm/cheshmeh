// Generation jobs: per-shot long segments, per-shot shorts, and stitching. Runs in-process (local app).
import { copyFileSync, existsSync, renameSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { concepts, newId, segments, shots, videos, type Concept, type GeneratedVideo, type Shot, type VideoSegment as VideoSegmentT } from "../db";
import { absPath, mediaUrl, saveMedia } from "../media";
import { getRenderer, frameSize } from "../render";
import { settings } from "../db";
import { condensePrompts, isModerationError, planSummaryShort, rephraseForModeration, shortScript, type ShortBeat, type ShortPlan } from "../ai/tasks";
import { tts, ttsConfigured } from "./narrate";
import { createCanvas } from "@napi-rs/canvas";
import { concat, concatWithTransitions, FFPROBE, lastFrame, mixNarration, probe, run, writeJson } from "./ffmpeg";
import { capText, safeModelId, safeName } from "../validate";
import { fitPrompt, getProvider, KLING_SHOT_PROMPT_MAX, PermanentError, type ClipRequest, type FrameRef } from "./providers";
import { polishConfigured, polishFrame } from "./stylize";

export interface GenOptions {
  type: "long" | "short";
  provider: string;
  model?: string;
  shortSeconds?: number;        // shorts only (default 25)
  keyframeMode?: "via-mid" | "first-last"; // via-mid: start→mid, mid→end as two clips (uses all 3 keyframes)
  captions?: boolean;
  shotIds?: string[];
  look?: string;                // render-style direction appended to every prompt
  // (resolution: long videos default to 1080p from the UI; shorts default to 1080p)
  chain?: boolean;              // long: shots marked "continue" start from the previous shot's real last frame (default on)
  polish?: boolean;             // turn low-poly keyframes into finished 3D stills before video generation (default on)
  polishModel?: string;         // fal image-edit model id
  polishPrompt?: string;        // override the polish instructions
  // summary short only
  seconds?: number;             // total length (default 30)
  source?: "story" | "remix";   // story = one continuous multi-shot generation; remix = cut from finished long clips
  narration?: boolean;          // TTS voice-over (default on)
  ttsModel?: string; voice?: string; voiceStyle?: string;
  resolution?: string;          // shorts default 1080p
}

export const DEFAULT_LOOK =
  "Look: a polished, high-end 3D animated feature film — fully dimensional characters and sets with real depth, soft global illumination, " +
  "gentle shadows, textured materials, volumetric light, smooth natural character animation and expressive faces, cinematic camera with depth of field. " +
  "Stylized and family-friendly, NOT photoreal live action. " +
  "The keyframes come from a rough blocky sketch of the scene: use them only for WHERE things are (layout, camera, positions, motion path, colors). " +
  "Never reproduce a blocky, faceted, low-poly or untextured look — every object must read as a finished, detailed 3D object.";

type Pool = "remote" | "local";
type Task = { run: () => Promise<void>; pool: Pool };
const g = globalThis as unknown as { __vidQ2?: QState };
type QState = { running: Record<Pool, number>; q: Task[]; aborts: Map<string, AbortController>; resumed?: boolean };
const Q: QState = g.__vidQ2 ?? (g.__vidQ2 = { running: { remote: 0, local: 0 }, q: [], aborts: new Map() });

/** Remote API jobs mostly wait on the provider, so run many at once; the local animatic is CPU-bound. */
export function concurrency(pool: Pool) {
  if (pool === "local") return Number(process.env.LOCAL_VIDEO_CONCURRENCY ?? 2);
  return Math.max(1, Number(settings.get("video.concurrency") ?? process.env.VIDEO_CONCURRENCY ?? 8));
}
function pump() {
  for (let k = 0; k < Q.q.length; k++) {
    const t = Q.q[k];
    if (Q.running[t.pool] >= concurrency(t.pool)) continue;
    Q.q.splice(k--, 1);
    Q.running[t.pool]++;
    t.run().catch(() => {}).finally(() => { Q.running[t.pool]--; pump(); });
  }
}
const MAX_AUTO_RETRIES = 2;

/** Queue (or re-queue) a job. The job's options live in generation_params, so this also works after a restart. */
function enqueue(jobId: string, delayMs = 0) {
  const j = videos.get(jobId);
  if (!j) return;
  const opts = JSON.parse(j.generation_params || "{}") as GenOptions;
  const ac = new AbortController();
  Q.aborts.get(jobId)?.abort();
  Q.aborts.set(jobId, ac);
  const push = () => {
    if (ac.signal.aborted) return;
    Q.q.push({ pool: j.provider === "local-animatic" ? "local" : "remote", run: () => (j.type === "summary_short" ? runSummaryShort : runShotJob)(jobId, opts, ac.signal).finally(() => { if (Q.aborts.get(jobId) === ac) Q.aborts.delete(jobId); }) });
    pump();
  };
  if (delayMs) setTimeout(push, delayMs); else push();
}

/** On server start: jobs left queued/running by a previous process are resumed (finished clips and accepted provider requests are reused). */
export function resumeInterrupted() {
  if (Q.resumed) return;
  Q.resumed = true;
  for (const j of videos.active()) {
    if (j.type === "long_stitched") { videos.update(j.id, { status: "error", error: "interrupted — stitch again" }); continue; }
    videos.update(j.id, { status: "queued" });
    enqueue(j.id);
  }
}

/** Retry jobs (manually). Keeps the same job folder, so finished clips and polished frames are reused. */
export function retryJobs(ids: string[]) {
  let n = 0;
  for (const id of ids) {
    const j = videos.get(id);
    if (!j || j.type === "long_stitched" || !["error", "cancelled", "dry_run"].includes(j.status)) continue;
    for (const sg of segments.byJob(id)) if (sg.status !== "done") segments.update(sg.id, { status: "pending", remote: sg.status === "error" ? "{}" : sg.remote, error: null });
    videos.update(id, { status: "queued", error: null, progress: 0, attempts: 0 });
    enqueue(id);
    n++;
  }
  return n;
}
/** Retry the latest failed/cancelled job of each shot (per type) for a concept. */
export function retryFailed(conceptId: string, type?: "long_segment" | "short" | "summary_short") {
  const latest = new Map<string, GeneratedVideo>();
  for (const j of videos.byConcept(conceptId)) {
    if (j.type === "long_stitched" || (type && j.type !== type)) continue;
    const key = `${j.shot_id}:${j.type}`;
    if (!latest.has(key)) latest.set(key, j);
  }
  return retryJobs([...latest.values()].filter((j) => j.status === "error" || j.status === "cancelled").map((j) => j.id));
}

/** Validate request-supplied ids that end up in provider URLs. */
function cleanOpts(o: GenOptions): GenOptions {
  return {
    ...o,
    model: safeModelId(o.model), polishModel: safeModelId(o.polishModel), ttsModel: safeModelId(o.ttsModel), voice: safeName(o.voice),
    look: capText(o.look, 4000), polishPrompt: capText(o.polishPrompt, 4000), voiceStyle: capText(o.voiceStyle, 1000),
    shotIds: Array.isArray(o.shotIds) ? o.shotIds.filter((x) => typeof x === "string").slice(0, 1000) : undefined,
    seconds: o.seconds ? Math.max(5, Math.min(120, Number(o.seconds) || 30)) : undefined,
    resolution: ["720p", "1080p", "4k"].includes(String(o.resolution)) ? o.resolution : undefined,
    shortSeconds: o.shortSeconds ? Math.max(5, Math.min(120, Number(o.shortSeconds) || 25)) : undefined,
  };
}

export function startGeneration(conceptId: string, rawOpts: GenOptions) {
  const opts = cleanOpts(rawOpts);
  const concept = concepts.get(conceptId);
  if (!concept) throw new Error("concept not found");
  const provider = getProvider(opts.provider);
  const modelId = opts.model || provider.models[0].id;
  const list = shots.byConcept(conceptId).filter((s) => !opts.shotIds || opts.shotIds.includes(s.id));
  const batch = newId();
  const jobs = list.map((s) =>
    videos.create({
      concept_id: conceptId, shot_id: s.id, type: opts.type === "long" ? "long_segment" : "short",
      provider: provider.id, model: modelId, batch_id: batch,
      generation_params: JSON.stringify({ ...opts, model: modelId }),
    }));
  for (const j of jobs) enqueue(j.id);
  return { batch, jobs };
}

export function cancelJob(id: string) {
  const j = videos.get(id);
  if (j && (j.status === "queued" || j.status === "running")) videos.update(id, { status: "cancelled", error: null });
  Q.aborts.get(id)?.abort();
}

/** Cancel every queued/running job for a concept. Returns how many were cancelled. */
export function cancelAll(conceptId: string): number {
  const active = videos.byConcept(conceptId).filter((j) => j.status === "queued" || j.status === "running");
  for (const j of active) cancelJob(j.id);
  return active.length;
}

async function renderFrame(code: string, t: number, aspect: string, rel: string): Promise<FrameRef> {
  if (existsSync(absPath(rel))) return { url: mediaUrl(rel), path: absPath(rel) };
  const buf = await getRenderer(settings.get("render.renderer")).render(code, t, frameSize(aspect, 1280));
  const url = saveMedia(rel, buf);
  return { url, path: absPath(rel) };
}

/** Spoken lines belong to the narration track, not the video model (which would invent a voice per clip). */
export function visualOnly(narrative: string) {
  return narrative.replace(/\bVO\b[^:"]{0,40}:\s*"[^"]*"/g, "").replace(/\s+/g, " ").trim();
}
export const AUDIO_DIRECTIVE = "Audio: soft natural ambient sound effects only. No speech, no dialogue, no narration, no singing, no music.";

function basePrompt(c: Concept, s: Shot, look: string) {
  return [
    visualOnly(s.narrative),
    s.camera_notes ? `Camera: ${s.camera_notes}.` : "",
    c.style ? `Style: ${c.style.replace(/\blow[- ]?poly\b\s*/gi, "")}.` : "", // keyframes are low-poly; the video shouldn't be
    look,
    "One continuous shot, no scene cuts.",
    AUDIO_DIRECTIVE,
  ].filter(Boolean).join(" ");
}

async function runShotJob(jobId: string, opts: GenOptions, signal: AbortSignal) {
  const job = videos.get(jobId)!;
  if (job.status !== "queued") return;
  const shot = shots.get(job.shot_id!)!;
  const concept = concepts.get(job.concept_id)!;
  const provider = getProvider(job.provider);
  const isShort = job.type === "short";
  const seconds = isShort ? opts.shortSeconds ?? 25 : shot.duration_seconds;
  const aspect = (isShort ? "9:16" : concept.aspect === "9:16" ? "9:16" : "16:9") as "16:9" | "9:16";
  const dir = `${concept.id}/videos/${job.id}`;

  // Continuity: a shot marked "continue" starts from the previous shot's REAL last frame, so the camera move and the
  // action carry straight through the join. If the previous shot is still being generated in this batch, wait for it.
  let carryFrame: FrameRef | undefined;
  if (job.type === "long_segment" && opts.chain !== false && shot.transition === "continue" && provider.id !== "local-animatic" && provider.configured()) {
    const list = shots.byConcept(concept.id);
    const prev = list[list.findIndex((x) => x.id === shot.id) - 1];
    if (prev) {
      const prevJobs = videos.byConcept(concept.id).filter((v) => v.type === "long_segment" && v.shot_id === prev.id);
      const same = prevJobs.find((v) => v.batch_id === job.batch_id);
      if (same && (same.status === "queued" || same.status === "running")) {
        videos.update(jobId, { error: `waiting for shot ${prev.ord + 1} to finish (continues from its last frame)` });
        enqueue(jobId, 20_000); // still "queued"; frees the slot while waiting
        return;
      }
      const done = (same?.status === "done" ? same : undefined) ?? prevJobs.find((v) => v.status === "done" && v.video_url);
      const src = done?.video_url ? absPath(decodeURIComponent(done.video_url.replace("/api/media/", ""))) : null;
      if (src && existsSync(src)) {
        const rel = `${dir}/carry-in.png`;
        if (!existsSync(absPath(rel))) await lastFrame(src, absPath(rel));
        carryFrame = { path: absPath(rel), url: mediaUrl(rel) };
      }
    }
  }

  videos.update(jobId, { status: "running", progress: 0.02, error: null });
  try {
    const look = (opts.look ?? DEFAULT_LOOK).trim();
    const prompt = isShort
      ? `${await shortScript({ conceptTitle: concept.title, narrative: shot.narrative, seconds })} ${look} One continuous shot, vertical framing.`.trim()
      : basePrompt(concept, shot, look) + (carryFrame ? " This shot continues seamlessly from the previous one: same place, lighting and characters; keep the camera moving smoothly from the opening frame." : "");
    const captionText = opts.captions ?? isShort ? (shot.narrative.match(/"([^"]+)"/)?.[1] ?? shot.narrative) : undefined;

    // How many clips? Long clips are split so each fits the model; "via-mid" always uses start→mid→end.
    const maxClip = provider.maxClipSeconds(job.model);
    const useLast = provider.supportsLastFrame(job.model);
    const maxMid = provider.maxMiddleFrames?.(job.model) ?? 0;
    let n = Math.ceil(seconds / maxClip);
    // "via-mid": models without middle-frame support get split start→mid, mid→end so the mid keyframe still guides motion
    if (provider.id !== "local-animatic" && maxMid === 0 && (opts.keyframeMode ?? "via-mid") === "via-mid" && useLast) n = Math.max(n, 2);
    if (provider.id === "local-animatic") n = 1;
    // models that accept middle frames get in-between keyframes instead (1 per ~8 s of clip)
    const midCount = maxMid > 0 && (opts.keyframeMode ?? "via-mid") === "via-mid" ? Math.min(maxMid, Math.max(1, Math.round(seconds / n / 8))) : 0;

    // Keyframes are deduplicated by time so a frame shared by two clips (end of one = start of the next) is identical.
    const isLocal = provider.id === "local-animatic";
    const frames = new Map<string, FrameRef>();
    const frameAt = async (t: number) => {
      const key = t.toFixed(4);
      if (!frames.has(key)) frames.set(key, await renderFrame(shot.compact_code, t, aspect, `${dir}/kf-${key}.png`));
      return key;
    };
    const plan: { t0: number; t1: number; first?: string; last?: string; mids: string[] }[] = [];
    for (let i = 0; i < n; i++) {
      const t0 = i / n, t1 = (i + 1) / n;
      const mids: string[] = [];
      if (!isLocal) for (let k = 1; k <= midCount; k++) mids.push(await frameAt(t0 + ((t1 - t0) * k) / (midCount + 1)));
      plan.push({ t0, t1, first: isLocal ? undefined : await frameAt(t0), last: !isLocal && useLast ? await frameAt(t1) : undefined, mids });
    }

    const FIRST = (0).toFixed(4);
    if (carryFrame && frames.has(FIRST)) frames.set(FIRST, carryFrame);
    // Polish pass: low-poly blockout → finished 3D stills (only when we'll actually call a real video model).
    const willRun = !isLocal && provider.configured();
    const doPolish = willRun && (opts.polish ?? true) && polishConfigured();
    if (doPolish) {
      const keys = [...frames.keys()].sort((a, b) => Number(a) - Number(b));
      let anchor: FrameRef | undefined = carryFrame; // continuing shots match the look of the frame they start from
      for (let k = 0; k < keys.length; k++) {
        if (signal.aborted) return;
        if (carryFrame && keys[k] === FIRST) continue; // already a finished frame
        videos.update(jobId, { progress: 0.03 + (0.12 * k) / keys.length });
        const cached = [".png", ".jpg", ".jpeg", ".webp"].map((x) => `${dir}/kf-${keys[k]}-3d${x}`).find((rel) => existsSync(absPath(rel)));
        const polished = cached ? { url: mediaUrl(cached), path: absPath(cached) } : await polishFrame({
          frame: frames.get(keys[k])!, refs: anchor ? [anchor] : [], scene: `${shot.narrative}${concept.style ? ` Style: ${concept.style}.` : ""}`,
          instructions: opts.polishPrompt, model: opts.polishModel, outRel: `${dir}/kf-${keys[k]}-3d.png`, signal,
        });
        frames.set(keys[k], polished);
        anchor ??= polished;
      }
    }
    const F = (k?: string) => (k ? frames.get(k)! : undefined);
    const reqs: ClipRequest[] = plan.map((p, i) => ({
      prompt: n > 1 ? `${prompt} (part ${i + 1} of ${n})` : prompt,
      first: F(p.first) ?? { url: "", path: "" }, last: F(p.last), mids: p.mids.length ? p.mids.map((m) => F(m)!) : undefined,
      seconds: seconds / n, aspect, model: job.model, outPath: absPath(`${dir}/seg-${i}.mp4`), code: shot.compact_code, t0: p.t0, t1: p.t1, caption: captionText,
      resolution: opts.resolution,
    }));
    if (!isLocal) {
      const params = JSON.parse(videos.get(jobId)?.generation_params || "{}");
      videos.update(jobId, { generation_params: JSON.stringify({ ...params, frames: [...frames.entries()].sort((a, b) => Number(a[0]) - Number(b[0])).map(([, f]) => f.url), polished: doPolish }) });
    }
    const manifest = {
      provider: provider.id, model: job.model, type: job.type, shot: { id: shot.id, ord: shot.ord, narrative: shot.narrative },
      seconds, aspect, prompt, polished: doPolish, continuesFrom: carryFrame?.url, segments: reqs.map((r) => ({ t0: r.t0, t1: r.t1, first: r.first.url || undefined, mids: r.mids?.map((m) => m.url), last: r.last?.url, request: provider.describe(r) })),
    };
    writeJson(absPath(`${dir}/request.json`), manifest);
    const requestUrl = mediaUrl(`${dir}/request.json`);

    if (signal.aborted) return;
    if (!provider.configured()) {
      videos.update(jobId, { status: "dry_run", progress: 1, request_url: requestUrl, error: `Dry run — set ${provider.env.join(" + ")} to call ${provider.name}.` });
      return;
    }
    videos.update(jobId, { request_url: requestUrl });
    // Each clip is a tracked segment: finished ones are skipped, accepted provider requests are resumed, failures are recorded.
    const outs: string[] = [];
    for (let i = 0; i < reqs.length; i++) {
      const sg = segments.ensure(jobId, i, reqs[i].t0, reqs[i].t1);
      if (sg.status === "done" && sg.out_path && existsSync(sg.out_path)) { outs.push(sg.out_path); continue; }
      segments.update(sg.id, { attempts: sg.attempts + 1, status: JSON.parse(sg.remote || "{}") && sg.remote !== "{}" ? "submitted" : "pending", error: null });
      let remote = JSON.parse(sg.remote || "{}");
      try {
        const gen = () => provider.generate(reqs[i], (p) => videos.update(jobId, { progress: 0.15 + (0.8 * (i + p)) / reqs.length }), signal, {
          get: () => remote,
          set: (v) => { remote = v; segments.update(sg.id, { remote: JSON.stringify(v), status: "submitted" }); },
        });
        let res;
        try { res = await gen(); }
        catch (e) {
          if (!isModerationError(e) || signal.aborted) throw e;
          // content filter false positive: Claude rewrites the prompt in neutral visual wording, then a fresh request
          reqs[i] = { ...reqs[i], prompt: await rephraseForModeration(reqs[i].prompt, 2000) };
          remote = {}; segments.update(sg.id, { remote: "{}" });
          res = await gen();
        }
        segments.update(sg.id, { status: "done", out_path: res.path, remote_url: res.remoteUrl ?? null });
        outs.push(res.path);
      } catch (e) {
        if (signal.aborted) throw e;
        // a provider-reported failure needs a fresh request next time; a network blip can keep polling the same one
        segments.update(sg.id, { status: "error", error: (e as Error).message, remote: e instanceof PermanentError ? "{}" : JSON.stringify(remote) });
        throw e;
      }
    }
    if (signal.aborted) return;
    const final = absPath(`${dir}/${isShort ? "short" : "segment"}.mp4`);
    if (outs.length === 1) renameSync(outs[0], final);
    else { const [w, h] = aspect === "9:16" ? [720, 1280] : [1280, 720]; await concat(outs, final, w, h); }
    videos.update(jobId, { status: "done", progress: 1, video_url: mediaUrl(path.relative(absPath(""), final)), error: null });
  } catch (e) {
    if (signal.aborted || videos.get(jobId)?.status === "cancelled") return;
    const attempts = (videos.get(jobId)?.attempts ?? 0) + 1;
    const transient = !(e instanceof PermanentError);
    if (transient && attempts <= MAX_AUTO_RETRIES) {
      videos.update(jobId, { status: "queued", attempts, error: `retrying (attempt ${attempts + 1}) after: ${(e as Error).message}`.slice(0, 500) });
      enqueue(jobId, 15_000 * attempts);
      return;
    }
    videos.update(jobId, { status: "error", attempts, error: (e as Error).message });
  }
}

/** Concatenate the latest finished long segment of every shot (in shot order) into the full video. */
export type TransitionStyle = "smart" | "crossfade" | "cut";
const FADE = { continue: 0.15, dissolve: 0.6, cut: 0 } as const;

export interface StitchOptions { transitions?: TransitionStyle; narration?: boolean; ttsModel?: string; voice?: string; voiceStyle?: string; modelAudio?: "duck" | "mute" }

/** The voice-over lines written in a shot's narrative (VO: "…"). */
export function voiceLines(narrative: string): string {
  return [...narrative.matchAll(/\bVO\b[^:"]{0,40}:\s*"([^"]*)"/g)].map((m) => m[1].trim()).filter(Boolean).join(" ");
}

export async function stitch(conceptId: string, styleOrOpts: TransitionStyle | StitchOptions = "smart"): Promise<GeneratedVideo> {
  const o: StitchOptions = typeof styleOrOpts === "string" ? { transitions: styleOrOpts } : styleOrOpts;
  const style = o.transitions ?? "smart";
  const concept = concepts.get(conceptId)!;
  const all = videos.byConcept(conceptId).filter((v) => v.type === "long_segment" && v.status === "done" && v.video_url);
  const list = shots.byConcept(conceptId);
  const files: string[] = [], fades: number[] = [], missing: number[] = [], used: Shot[] = [];
  let gap = false;
  for (const s of list) {
    const v = all.find((x) => x.shot_id === s.id); // byConcept is newest first
    const p = v?.video_url ? absPath(decodeURIComponent(v.video_url.replace("/api/media/", ""))) : null;
    if (p && existsSync(p)) {
      // smart: per-shot transition (a missing shot before this one turns "continue" into a dissolve)
      const t = style === "cut" ? "cut" : style === "crossfade" ? "dissolve" : gap && s.transition === "continue" ? "dissolve" : s.transition;
      fades.push(FADE[t] ?? FADE.dissolve);
      files.push(p);
      used.push(s);
      gap = false;
    } else { missing.push(s.ord + 1); gap = true; }
  }
  const narrate = o.narration !== false && ttsConfigured();
  const job = videos.create({ concept_id: conceptId, type: "long_stitched", provider: "ffmpeg", generation_params: JSON.stringify({ shots: list.length, missing, transitions: style, narration: narrate, modelAudio: o.modelAudio ?? "duck", voice: o.voice }) });
  if (!files.length) return videos.update(job.id, { status: "error", error: "No finished long segments to stitch yet." })!;
  videos.update(job.id, { status: "running", progress: 0.1 });
  try {
    const rel = `${concept.id}/videos/${job.id}/full.mp4`;
    // output at the clips' own quality: 1080p clips → 1080p video
    const tall = await new Promise<number>((res) => {
      const p = spawnSync(FFPROBE(), ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=height", "-of", "csv=p=0", files[0]]);
      res(Number(String(p.stdout).trim()) || 720);
    });
    const hq = tall >= 1000;
    const [w, h] = concept.aspect === "9:16" ? (hq ? [1080, 1920] : [720, 1280]) : (hq ? [1920, 1080] : [1280, 720]);
    const raw = absPath(`${concept.id}/videos/${job.id}/joined.mp4`);
    const { starts, durations } = await concatWithTransitions(files, fades, raw, w, h);
    videos.update(job.id, { progress: 0.6 });
    // narration: one consistent voice reads each shot's VO lines, starting just after the shot begins
    const items: { file: string; start: number; window: number }[] = [];
    if (narrate) {
      for (let i = 0; i < used.length; i++) {
        const text = voiceLines(used[i].narrative);
        if (!text) continue;
        const key = createHash("sha1").update([text, o.ttsModel, o.voice, o.voiceStyle].join("|")).digest("hex").slice(0, 12);
        const relN = `${concept.id}/narration/${used[i].id}-${key}.wav`;
        const cached = [".wav", ".mp3", ".ogg"].map((x) => absPath(relN.replace(/\.wav$/, x))).find((f) => existsSync(f));
        const file = cached ?? await tts({ text, outRel: relN, model: o.ttsModel, voice: o.voice, style: o.voiceStyle });
        items.push({ file, start: starts[i] + 0.4, window: durations[i] - 0.9 });
        videos.update(job.id, { progress: 0.6 + (0.3 * (i + 1)) / used.length });
      }
    }
    await mixNarration(raw, items, absPath(rel), o.modelAudio ?? "duck");
    return videos.update(job.id, {
      status: "done", progress: 1, video_url: mediaUrl(rel),
      error: missing.length ? `Stitched ${files.length}/${list.length} shots; missing shots: ${missing.join(", ")}` : null,
    })!;
  } catch (e) {
    return videos.update(job.id, { status: "error", error: (e as Error).message })!;
  }
}

// ================================================================ summary short
// ONE vertical short for the whole video.
//  - "story" (default): Claude writes a connected mini-story; Kling 4.0 renders it as ONE continuous multi-shot
//    generation (up to 30 s per call; longer shorts chain from the previous clip's real last frame).
//  - "remix": cuts each beat from that shot's finished long clip (free, but choppier).
// Then: captions timed per beat + a TTS narration track mixed over the model's own audio.

export function startSummaryShort(conceptId: string, rawOpts: GenOptions) {
  const opts = cleanOpts(rawOpts);
  const concept = concepts.get(conceptId);
  if (!concept) throw new Error("concept not found");
  const provider = getProvider(opts.provider);
  const model = opts.model || provider.models[0].id;
  const job = videos.create({
    concept_id: conceptId, type: "summary_short", provider: provider.id, model, batch_id: newId(),
    generation_params: JSON.stringify({ ...opts, type: "summary_short", model, seconds: opts.seconds ?? 30, source: opts.source ?? "story" }),
  });
  enqueue(job.id);
  return { job };
}

const SW = 1080, SH = 1920;

function captionPng(text: string): Buffer {
  const c = createCanvas(SW, SH);
  const ctx = c.getContext("2d");
  if (text.trim()) {
    const size = 78;
    ctx.font = `800 ${size}px "Helvetica Neue", Arial, sans-serif`;
    const words = text.trim().split(/\s+/), lines: string[] = [];
    let cur = "";
    for (const w of words) { const t = cur ? `${cur} ${w}` : w; if (ctx.measureText(t).width > SW * 0.8 && cur) { lines.push(cur); cur = w; } else cur = t; }
    if (cur) lines.push(cur);
    const lh = size * 1.18, boxH = lines.length * lh + 56, boxW = Math.min(SW * 0.9, Math.max(...lines.map((l) => ctx.measureText(l).width)) + 80);
    const x = (SW - boxW) / 2, y = SH * 0.68;
    ctx.fillStyle = "rgba(20,20,30,0.72)";
    ctx.beginPath(); ctx.roundRect(x, y, boxW, boxH, 36); ctx.fill();
    ctx.fillStyle = "#FFFFFF"; ctx.textAlign = "center"; ctx.textBaseline = "top";
    lines.forEach((l, i) => ctx.fillText(l, SW / 2, y + 28 + i * lh));
  }
  return c.toBuffer("image/png");
}

/** Cut [start, start+dur] of src, centre-crop to 9:16, 1080×1920 @30fps, keep audio. */
async function cropClip(src: string, start: number, dur: number, out: string) {
  await run([
    "-ss", start.toFixed(3), "-t", dur.toFixed(3), "-i", src,
    "-vf", `crop='min(iw,ih*9/16)':'min(ih,iw*16/9)',scale=${SW}:${SH},setsar=1,fps=30,format=yuv420p`,
    "-map", "0:v", "-map", "0:a?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-c:a", "aac", "-b:a", "192k", out,
  ]);
}

/** Burn per-beat captions and mix the narration over the video's own audio (ducked). */
async function finalizeShort(base: string, plan: ShortPlan, opts: GenOptions, dir: string, outRel: string, signal: AbortSignal) {
  const info = await probe(base);
  const L = info.duration;
  const inputs: string[] = ["-i", base];
  const vf: string[] = [];
  let prev = "[0:v]";
  let idx = 1;
  if (opts.captions !== false) {
    const total = plan.beats.reduce((a, b) => a + b.seconds, 0) || 1;
    let t = 0;
    plan.beats.forEach((b, i) => {
      const a = (t * L) / total, e = ((t + b.seconds) * L) / total;
      t += b.seconds;
      if (!b.caption.trim()) return;
      const png = absPath(`${dir}/caption-${i}.png`);
      writeFileSync(png, captionPng(b.caption));
      inputs.push("-loop", "1", "-t", L.toFixed(3), "-i", png);
      vf.push(`${prev}[${idx}:v]overlay=0:0:enable='between(t,${a.toFixed(2)},${e.toFixed(2)})'[v${idx}]`);
      prev = `[v${idx}]`;
      idx++;
    });
  }
  // narration
  let narr: string | undefined;
  if (opts.narration !== false && ttsConfigured()) {
    const text = plan.beats.map((b) => b.voiceover.trim()).filter(Boolean).join(" ");
    if (text) {
      const cached = [".wav", ".mp3", ".ogg"].map((x) => absPath(`${dir}/narration${x}`)).find((f) => existsSync(f));
      narr = cached ?? await tts({ text, outRel: `${dir}/narration.wav`, model: opts.ttsModel, voice: opts.voice, style: opts.voiceStyle, signal });
    }
  }
  const af: string[] = [];
  let aMap: string[] = ["-map", "0:a?"];
  if (narr) {
    const nd = (await probe(narr)).duration || 0;
    const room = Math.max(1, L - 0.6);
    const tempo = nd > room ? Math.min(1.25, nd / room) : 1; // speed up a long read slightly rather than cut it
    inputs.push("-i", narr);
    const vo = `[${idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,atempo=${tempo.toFixed(3)},adelay=300:all=1,apad,atrim=duration=${L.toFixed(3)}[vo]`;
    if (info.hasAudio) af.push(`[0:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=0.18[bg]`, vo, `[bg][vo]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11[aout]`);
    else af.push(vo.replace("[vo]", "[vo0]"), `[vo0]loudnorm=I=-14:TP=-1.5:LRA=11[aout]`);
    aMap = ["-map", "[aout]"];
  }
  const graph = [...vf, ...af].join(";");
  const vMap = vf.length ? ["-map", prev] : ["-map", "0:v"];
  await run([
    ...inputs, ...(graph ? ["-filter_complex", graph] : []), ...vMap, ...aMap,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-t", L.toFixed(3), "-movflags", "+faststart", absPath(outRel),
  ]);
}

async function runSummaryShort(jobId: string, opts: GenOptions, signal: AbortSignal) {
  const job = videos.get(jobId);
  if (!job || job.status !== "queued") return;
  const concept = concepts.get(job.concept_id)!;
  const provider = getProvider(job.provider);
  const list = shots.byConcept(concept.id);
  const dir = `${concept.id}/videos/${job.id}`;
  const seconds = opts.seconds ?? 30;
  const source = opts.source ?? "story";
  const look = (opts.look ?? DEFAULT_LOOK).trim();
  const resolution = opts.resolution ?? "1080p";
  videos.update(jobId, { status: "running", progress: 0.02 });
  try {
    // 1. script (kept across retries)
    const params = JSON.parse(videos.get(jobId)?.generation_params || "{}");
    let plan: ShortPlan = params.plan;
    if (!plan?.beats?.length) {
      plan = await planSummaryShort({ title: concept.title, style: concept.style, seconds, brief: concept.original_prompt, shots: list });
      videos.update(jobId, { generation_params: JSON.stringify({ ...params, plan }) });
    }
    // Multi-shot models take ONLY per-shot prompts (no overall prompt) capped at 512 chars (Kling 4.0). So the Look
    // style is condensed by Claude into a short style tag added to every shot, and over-long beats are REWRITTEN by
    // Claude to fit next to it — keeping action, camera and character looks, never just cut off. Saved with the plan.
    type FitPlan = ShortPlan & { fitFor?: string; styleTag?: string };
    const multiShot = source === "story" && (provider.supportsMultiShot?.(job.model) ?? false);
    if (multiShot) {
      const fp = plan as FitPlan;
      const key = `${KLING_SHOT_PROMPT_MAX}|${look}`;
      if (fp.fitFor !== key) {
        const styleTag = (await condensePrompts([{ prompt: `Style: ${look} Vertical 9:16 framing.` }], 120, ""))[0] ?? "Style: polished stylized 3D animated film, soft light, depth of field, vertical 9:16.";
        const room = KLING_SHOT_PROMPT_MAX - styleTag.length - 1;
        const fitted = await condensePrompts(plan.beats.map((b) => ({ prompt: b.prompt })), room, plan.cast);
        plan = { ...plan, beats: plan.beats.map((b, i) => ({ ...b, prompt: fitted[i] ?? b.prompt })), fitFor: key, styleTag } as FitPlan;
        const p2 = JSON.parse(videos.get(jobId)?.generation_params || "{}");
        videos.update(jobId, { generation_params: JSON.stringify({ ...p2, plan }) });
        const left = plan.beats.filter((b) => b.prompt.length > room).length;
        if (left) console.warn(`[shotforge] ${left} beat prompt(s) still over ${room} chars after rewriting; they will be trimmed at a sentence boundary`);
      }
    }
    writeJson(absPath(`${dir}/request.json`), { type: "summary_short", source, provider: provider.id, model: job.model, seconds, resolution, plan });
    videos.update(jobId, { request_url: mediaUrl(`${dir}/request.json`), progress: 0.06 });
    const isLocal = provider.id === "local-animatic";
    if (!isLocal && !provider.configured() && source === "story") throw new PermanentError(`${provider.name} has no API key — set ${provider.env.join(" + ")}.`);

    const polishedStart = async (shot: Shot, rel: string) => {
      let f = await renderFrame(shot.compact_code, 0.5, "9:16", `${rel}.png`);
      if (provider.configured() && (opts.polish ?? true) && polishConfigured()) {
        const prel = `${rel}-3d.png`;
        f = existsSync(absPath(prel)) ? { url: mediaUrl(prel), path: absPath(prel) }
          : await polishFrame({ frame: f, scene: `${shot.narrative} ${plan.cast}`, instructions: opts.polishPrompt, model: opts.polishModel, outRel: prel, signal });
      }
      return f;
    };
    const tracked = async (k: number, out: string, make: (sg: VideoSegmentT) => Promise<void>) => {
      const sg = segments.ensure(jobId, k, 0, 1);
      if (sg.status === "done" && existsSync(out)) return;
      segments.update(sg.id, { attempts: sg.attempts + 1, status: "pending", error: null });
      try { await make(sg); segments.update(sg.id, { status: "done", out_path: out }); }
      catch (e) { if (!signal.aborted) segments.update(sg.id, { status: "error", error: (e as Error).message, remote: e instanceof PermanentError ? "{}" : segments.byJob(jobId).find((x) => x.id === sg.id)?.remote ?? "{}" }); throw e; }
    };
    const resumeFor = (sg: VideoSegmentT) => {
      let remote = JSON.parse(sg.remote || "{}");
      return { get: () => remote, set: (v: Record<string, unknown>) => { remote = v; segments.update(sg.id, { remote: JSON.stringify(v), status: "submitted" }); } };
    };

    const pieces: string[] = [];
    if (source === "remix") {
      // cut each beat from that shot's finished long clip (newest), generating any that are missing
      const longDone = new Map<string, string>();
      for (const v of videos.byConcept(concept.id)) {
        if (v.type !== "long_segment" || v.status !== "done" || !v.video_url || !v.shot_id || longDone.has(v.shot_id)) continue;
        const p = absPath(decodeURIComponent(v.video_url.replace("/api/media/", "")));
        if (existsSync(p)) longDone.set(v.shot_id, p);
      }
      for (let i = 0; i < plan.beats.length; i++) {
        if (signal.aborted) return;
        const b = plan.beats[i], shot = list[b.shot - 1] ?? list[0];
        const out = absPath(`${dir}/beat-${i}.mp4`);
        await tracked(i, out, async (sg) => {
          let src = longDone.get(shot.id), start = 0;
          if (src) start = Math.max(0, ((await probe(src)).duration - b.seconds) / 2);
          else {
            if (!isLocal && !provider.configured()) throw new PermanentError(`Shot ${b.shot} has no finished long clip and ${provider.name} has no API key.`);
            src = absPath(`${dir}/beat-${i}-raw.mp4`);
            const first = isLocal ? { url: "", path: "" } : await polishedStart(shot, `${dir}/b${i}-start`);
            await provider.generate({ prompt: `${plan.cast} ${b.prompt} ${look}`, first, seconds: Math.max(3, b.seconds), aspect: "9:16", model: job.model, outPath: src, code: shot.compact_code, t0: 0, t1: 1, resolution },
              () => {}, signal, resumeFor(sg));
          }
          await cropClip(src, start, b.seconds, out);
        });
        pieces.push(out);
        videos.update(jobId, { progress: 0.1 + (0.7 * (i + 1)) / plan.beats.length });
      }
    } else if (isLocal) {
      // free preview: each beat animates its storyboard shot
      for (let i = 0; i < plan.beats.length; i++) {
        const b = plan.beats[i], shot = list[b.shot - 1] ?? list[0];
        const raw = absPath(`${dir}/beat-${i}-raw.mp4`), out = absPath(`${dir}/beat-${i}.mp4`);
        await tracked(i, out, async (sg) => {
          await provider.generate({ prompt: b.prompt, first: { url: "", path: "" }, seconds: b.seconds, aspect: "9:16", model: job.model, outPath: raw, code: shot.compact_code, t0: 0, t1: 1 }, () => {}, signal, resumeFor(sg));
          await cropClip(raw, 0, b.seconds, out);
        });
        pieces.push(out);
      }
    } else {
      // continuous story: chunks of ≤ maxClip seconds; multi-shot models render a whole chunk in ONE call
      const multi = provider.supportsMultiShot?.(job.model) ?? false;
      const maxClip = provider.maxClipSeconds(job.model);
      const chunks: ShortBeat[][] = [];
      for (const b of plan.beats) {
        const cur = chunks[chunks.length - 1];
        if (multi && cur && cur.reduce((a, x) => a + x.seconds, 0) + b.seconds <= maxClip) cur.push(b); else chunks.push([b]);
      }
      let prevRaw: string | undefined;
      for (let k = 0; k < chunks.length; k++) {
        if (signal.aborted) return;
        const ch = chunks[k], secs = ch.reduce((a, x) => a + x.seconds, 0);
        const raw = absPath(`${dir}/story-${k}-raw.mp4`), out = absPath(`${dir}/story-${k}.mp4`);
        await tracked(k, out, async (sg) => {
          if (!existsSync(raw)) {
            let first: FrameRef;
            if (k === 0) first = await polishedStart(list[ch[0].shot - 1] ?? list[0], `${dir}/start`);
            else { const p = absPath(`${dir}/story-${k}-start.png`); await lastFrame(prevRaw!, p); first = { path: p, url: mediaUrl(`${dir}/story-${k}-start.png`) }; }
            // beat prompts were rewritten to fit by Claude above; character notes are appended only when there is room
            const tag = (plan as ShortPlan & { styleTag?: string }).styleTag ?? "";
            const quiet = "Ambient sound only, no speech.";
            const shotsArg = multi ? ch.map((b) => ({ prompt: `${fitPrompt(b.prompt, plan.cast, KLING_SHOT_PROMPT_MAX - tag.length - quiet.length - 2)} ${tag} ${quiet}`.trim(), duration: b.seconds })) : undefined;
            await provider.generate({
              prompt: fitPrompt(`${multi ? "" : ch[0].prompt + " "}${look} Vertical 9:16 framing. One continuous, smoothly connected sequence.`, plan.cast, 2000),
              first, shots: shotsArg, seconds: secs, aspect: "9:16", model: job.model, outPath: raw,
              code: (list[ch[0].shot - 1] ?? list[0]).compact_code, t0: 0, t1: 1, resolution,
            }, (p) => videos.update(jobId, { progress: 0.1 + (0.7 * (k + p)) / chunks.length }), signal, resumeFor(sg));
          }
          await cropClip(raw, 0, secs, out);
        });
        prevRaw = raw;
        pieces.push(out);
      }
    }
    if (signal.aborted) return;
    // 3. join pieces, then captions + narration
    videos.update(jobId, { progress: 0.85 });
    const base = absPath(`${dir}/base.mp4`);
    if (pieces.length === 1) copyFileSync(pieces[0], base); else await concat(pieces, base, SW, SH);
    const rel = `${dir}/short.mp4`;
    await finalizeShort(base, plan, opts, dir, rel, signal);
    videos.update(jobId, { status: "done", progress: 1, video_url: mediaUrl(rel), error: null });
  } catch (e) {
    if (signal.aborted || videos.get(jobId)?.status === "cancelled") return;
    const attempts = (videos.get(jobId)?.attempts ?? 0) + 1;
    if (!(e instanceof PermanentError) && attempts <= MAX_AUTO_RETRIES) {
      videos.update(jobId, { status: "queued", attempts, error: `retrying (attempt ${attempts + 1}) after: ${(e as Error).message}`.slice(0, 500) });
      enqueue(jobId, 15_000 * attempts);
      return;
    }
    videos.update(jobId, { status: "error", attempts, error: (e as Error).message });
  }
}
