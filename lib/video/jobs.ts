// Generation jobs: per-shot long segments, per-shot shorts, and stitching. Runs in-process (local app).
import { existsSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { concepts, newId, segments, shots, videos, type Concept, type GeneratedVideo, type Shot } from "../db";
import { absPath, mediaUrl, saveMedia } from "../media";
import { getRenderer, frameSize } from "../render";
import { settings } from "../db";
import { planSummaryShort, shortScript, type ShortPlan } from "../ai/tasks";
import { createCanvas } from "@napi-rs/canvas";
import { concat, probe, run, writeJson } from "./ffmpeg";
import { getProvider, PermanentError, type ClipRequest, type FrameRef } from "./providers";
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
  polish?: boolean;             // turn low-poly keyframes into finished 3D stills before video generation (default on)
  polishModel?: string;         // fal image-edit model id
  polishPrompt?: string;        // override the polish instructions
  // summary short only
  seconds?: number;             // total length (default 30)
  source?: "remix" | "generate"; // remix = cut from finished long clips (free); generate = new vertical clips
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

export function startGeneration(conceptId: string, opts: GenOptions) {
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

function basePrompt(c: Concept, s: Shot, look: string) {
  return [
    s.narrative,
    s.camera_notes ? `Camera: ${s.camera_notes}.` : "",
    c.style ? `Style: ${c.style.replace(/\blow[- ]?poly\b\s*/gi, "")}.` : "", // keyframes are low-poly; the video shouldn't be
    look,
    "One continuous shot, no scene cuts.",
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
  videos.update(jobId, { status: "running", progress: 0.02 });
  try {
    const look = (opts.look ?? DEFAULT_LOOK).trim();
    const prompt = isShort
      ? `${await shortScript({ conceptTitle: concept.title, narrative: shot.narrative, seconds })} ${look} One continuous shot, vertical framing.`.trim()
      : basePrompt(concept, shot, look);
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

    // Polish pass: low-poly blockout → finished 3D stills (only when we'll actually call a real video model).
    const willRun = !isLocal && provider.configured();
    const doPolish = willRun && (opts.polish ?? true) && polishConfigured();
    if (doPolish) {
      const keys = [...frames.keys()].sort((a, b) => Number(a) - Number(b));
      let anchor: FrameRef | undefined;
      for (let k = 0; k < keys.length; k++) {
        if (signal.aborted) return;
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
    }));
    if (!isLocal) {
      const params = JSON.parse(videos.get(jobId)?.generation_params || "{}");
      videos.update(jobId, { generation_params: JSON.stringify({ ...params, frames: [...frames.entries()].sort((a, b) => Number(a[0]) - Number(b[0])).map(([, f]) => f.url), polished: doPolish }) });
    }
    const manifest = {
      provider: provider.id, model: job.model, type: job.type, shot: { id: shot.id, ord: shot.ord, narrative: shot.narrative },
      seconds, aspect, prompt, polished: doPolish, segments: reqs.map((r) => ({ t0: r.t0, t1: r.t1, first: r.first.url || undefined, mids: r.mids?.map((m) => m.url), last: r.last?.url, request: provider.describe(r) })),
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
        const res = await provider.generate(reqs[i], (p) => videos.update(jobId, { progress: 0.15 + (0.8 * (i + p)) / reqs.length }), signal, {
          get: () => remote,
          set: (v) => { remote = v; segments.update(sg.id, { remote: JSON.stringify(v), status: "submitted" }); },
        });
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
export async function stitch(conceptId: string): Promise<GeneratedVideo> {
  const concept = concepts.get(conceptId)!;
  const all = videos.byConcept(conceptId).filter((v) => v.type === "long_segment" && v.status === "done" && v.video_url);
  const list = shots.byConcept(conceptId);
  const files: string[] = [], missing: number[] = [];
  for (const s of list) {
    const v = all.find((x) => x.shot_id === s.id); // byConcept is newest first
    const p = v?.video_url ? absPath(decodeURIComponent(v.video_url.replace("/api/media/", ""))) : null;
    if (p && existsSync(p)) files.push(p); else missing.push(s.ord + 1);
  }
  const job = videos.create({ concept_id: conceptId, type: "long_stitched", provider: "ffmpeg", generation_params: JSON.stringify({ shots: list.length, missing }) });
  if (!files.length) return videos.update(job.id, { status: "error", error: "No finished long segments to stitch yet." })!;
  videos.update(job.id, { status: "running", progress: 0.1 });
  try {
    const rel = `${concept.id}/videos/${job.id}/full.mp4`;
    const [w, h] = concept.aspect === "9:16" ? [720, 1280] : [1280, 720];
    await concat(files, absPath(rel), w, h);
    return videos.update(job.id, {
      status: "done", progress: 1, video_url: mediaUrl(rel),
      error: missing.length ? `Stitched ${files.length}/${list.length} shots; missing shots: ${missing.join(", ")}` : null,
    })!;
  } catch (e) {
    return videos.update(job.id, { status: "error", error: (e as Error).message })!;
  }
}

// ================================================================ summary short
// ONE vertical short for the whole video: Claude picks ~6 beats (hook → key steps → payoff), each beat takes a
// shot's visuals (cut from its finished long clip, or freshly generated in 9:16), captions are burned in, then joined.

export function startSummaryShort(conceptId: string, opts: GenOptions) {
  const concept = concepts.get(conceptId);
  if (!concept) throw new Error("concept not found");
  const provider = getProvider(opts.provider);
  const model = opts.model || provider.models[0].id;
  const job = videos.create({
    concept_id: conceptId, type: "summary_short", provider: provider.id, model, batch_id: newId(),
    generation_params: JSON.stringify({ ...opts, type: "summary_short", model, seconds: opts.seconds ?? 30, source: opts.source ?? "remix" }),
  });
  enqueue(job.id);
  return { job };
}

const SW = 1080, SH = 1920;

function captionPng(text: string): Buffer {
  const c = createCanvas(SW, SH);
  const ctx = c.getContext("2d");
  if (text.trim()) {
    const size = 76;
    ctx.font = `800 ${size}px "Helvetica Neue", Arial, sans-serif`;
    const words = text.trim().split(/\s+/), lines: string[] = [];
    let cur = "";
    for (const w of words) { const t = cur ? `${cur} ${w}` : w; if (ctx.measureText(t).width > SW * 0.8 && cur) { lines.push(cur); cur = w; } else cur = t; }
    if (cur) lines.push(cur);
    const lh = size * 1.18, boxH = lines.length * lh + 56, boxW = Math.min(SW * 0.9, Math.max(...lines.map((l) => ctx.measureText(l).width)) + 80);
    const x = (SW - boxW) / 2, y = SH * 0.66;
    ctx.fillStyle = "rgba(20,20,30,0.72)";
    ctx.beginPath(); ctx.roundRect(x, y, boxW, boxH, 36); ctx.fill();
    ctx.fillStyle = "#FFFFFF"; ctx.textAlign = "center"; ctx.textBaseline = "top";
    lines.forEach((l, i) => ctx.fillText(l, SW / 2, y + 28 + i * lh));
  }
  return c.toBuffer("image/png");
}

/** Cut [start, start+dur] of src, crop the centre to 9:16, scale to 1080×1920, burn the caption, keep audio. */
async function makeBeatClip(src: string, start: number, dur: number, caption: string, out: string) {
  const cap = out.replace(/\.mp4$/, "-caption.png");
  writeFileSync(cap, captionPng(caption));
  await run([
    "-ss", start.toFixed(3), "-t", dur.toFixed(3), "-i", src, "-loop", "1", "-t", dur.toFixed(3), "-i", cap,
    "-filter_complex", `[0:v]crop='min(iw,ih*9/16)':'min(ih,iw*16/9)',scale=${SW}:${SH},setsar=1,fps=30[v];[v][1:v]overlay=0:0:shortest=1,format=yuv420p[out]`,
    "-map", "[out]", "-map", "0:a?", "-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", "-t", dur.toFixed(3), out,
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
  const source = opts.source ?? "remix";
  const look = (opts.look ?? DEFAULT_LOOK).trim();
  videos.update(jobId, { status: "running", progress: 0.02 });
  try {
    // 1. script (kept across retries so a retry doesn't re-plan)
    const params = JSON.parse(videos.get(jobId)?.generation_params || "{}");
    let plan: ShortPlan = params.plan;
    if (!plan?.beats?.length) {
      plan = await planSummaryShort({ title: concept.title, style: concept.style, seconds, shots: list });
      videos.update(jobId, { generation_params: JSON.stringify({ ...params, plan }) });
    }
    writeJson(absPath(`${dir}/request.json`), { type: "summary_short", source, provider: provider.id, model: job.model, seconds, plan });
    videos.update(jobId, { request_url: mediaUrl(`${dir}/request.json`), progress: 0.08 });

    // latest finished long clip per shot (newest first)
    const longDone = new Map<string, string>();
    for (const v of videos.byConcept(concept.id)) {
      if (v.type !== "long_segment" || v.status !== "done" || !v.video_url || !v.shot_id || longDone.has(v.shot_id)) continue;
      const p = absPath(decodeURIComponent(v.video_url.replace("/api/media/", "")));
      if (existsSync(p)) longDone.set(v.shot_id, p);
    }

    // 2. one clip per beat, tracked as segments (finished ones are reused on retry)
    const beatFiles: string[] = [];
    for (let i = 0; i < plan.beats.length; i++) {
      if (signal.aborted) return;
      const b = plan.beats[i];
      const shot = list[b.shot - 1] ?? list[0];
      const sg = segments.ensure(jobId, i, 0, 1);
      const out = absPath(`${dir}/beat-${i}.mp4`);
      if (sg.status === "done" && existsSync(out)) { beatFiles.push(out); continue; }
      segments.update(sg.id, { attempts: sg.attempts + 1, status: "pending", error: null });
      try {
        let src = source === "remix" ? longDone.get(shot.id) : undefined;
        let start = 0;
        if (src) {
          const d = (await probe(src)).duration;
          start = Math.max(0, (d - b.seconds) / 2); // the middle of the shot is usually its clearest moment
        } else {
          // generate a fresh vertical clip for this beat
          const raw = absPath(`${dir}/beat-${i}-raw.mp4`);
          if (!existsSync(raw)) {
            const isLocal = provider.id === "local-animatic";
            const frames: FrameRef[] = [];
            if (!isLocal) for (const t of [0, 0.5, 1]) frames.push(await renderFrame(shot.compact_code, t, "9:16", `${dir}/b${i}-kf-${t}.png`));
            if (!isLocal && provider.configured() && (opts.polish ?? true) && polishConfigured()) {
              let anchor: FrameRef | undefined;
              for (let k = 0; k < frames.length; k++) {
                const rel = `${dir}/b${i}-kf-${k}-3d.png`;
                frames[k] = existsSync(absPath(rel)) ? { url: mediaUrl(rel), path: absPath(rel) } : await polishFrame({
                  frame: frames[k], refs: anchor ? [anchor] : [], scene: shot.narrative, instructions: opts.polishPrompt, model: opts.polishModel, outRel: rel, signal,
                });
                anchor ??= frames[k];
              }
            }
            if (!isLocal && !provider.configured()) throw new PermanentError(`${provider.name} has no API key — set ${provider.env.join(" + ")}, or use "Remix finished clips".`);
            const useLast = provider.supportsLastFrame(job.model), maxMid = provider.maxMiddleFrames?.(job.model) ?? 0;
            let remote = JSON.parse(sg.remote || "{}");
            await provider.generate({
              prompt: `${b.prompt} ${look} Vertical 9:16 framing, one continuous shot.`, first: frames[0] ?? { url: "", path: "" },
              last: useLast ? frames[2] : undefined, mids: maxMid > 0 && frames[1] ? [frames[1]] : undefined,
              seconds: Math.max(3, Math.round(b.seconds)), aspect: "9:16", model: job.model, outPath: raw, code: shot.compact_code, t0: 0, t1: 1,
            }, (p) => videos.update(jobId, { progress: 0.1 + (0.8 * (i + p)) / plan.beats.length }), signal, {
              get: () => remote, set: (v) => { remote = v; segments.update(sg.id, { remote: JSON.stringify(v), status: "submitted" }); },
            });
          }
          src = raw;
        }
        await makeBeatClip(src, start, b.seconds, opts.captions === false ? "" : b.caption, out);
        segments.update(sg.id, { status: "done", out_path: out });
        beatFiles.push(out);
        videos.update(jobId, { progress: 0.1 + (0.8 * (i + 1)) / plan.beats.length });
      } catch (e) {
        if (signal.aborted) throw e;
        segments.update(sg.id, { status: "error", error: (e as Error).message, remote: e instanceof PermanentError ? "{}" : sg.remote });
        throw e;
      }
    }
    if (signal.aborted) return;
    // 3. join
    const rel = `${dir}/short.mp4`;
    await concat(beatFiles, absPath(rel), SW, SH);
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
