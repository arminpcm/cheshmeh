// Generation jobs: per-shot long segments, per-shot shorts, and stitching. Runs in-process (local app).
import { existsSync, renameSync } from "node:fs";
import path from "node:path";
import { concepts, newId, shots, videos, type Concept, type GeneratedVideo, type Shot } from "../db";
import { absPath, mediaUrl, saveMedia } from "../media";
import { getRenderer, frameSize } from "../render";
import { settings } from "../db";
import { shortScript } from "../ai/tasks";
import { concat, writeJson } from "./ffmpeg";
import { getProvider, type ClipRequest, type FrameRef } from "./providers";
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
}

export const DEFAULT_LOOK =
  "Look: a polished, high-end 3D animated feature film — fully dimensional characters and sets with real depth, soft global illumination, " +
  "gentle shadows, textured materials, volumetric light, smooth natural character animation and expressive faces, cinematic camera with depth of field. " +
  "Stylized and family-friendly, NOT photoreal live action. " +
  "The keyframes come from a rough blocky sketch of the scene: use them only for WHERE things are (layout, camera, positions, motion path, colors). " +
  "Never reproduce a blocky, faceted, low-poly or untextured look — every object must read as a finished, detailed 3D object.";

type Task = () => Promise<void>;
const g = globalThis as unknown as { __vidQ?: { running: number; q: Task[]; aborts: Map<string, AbortController> } };
const Q = g.__vidQ ?? (g.__vidQ = { running: 0, q: [] as Task[], aborts: new Map<string, AbortController>() });
const MAX = Number(process.env.VIDEO_CONCURRENCY ?? 2);
function pump() {
  while (Q.running < MAX && Q.q.length) {
    const t = Q.q.shift()!;
    Q.running++;
    t().catch(() => {}).finally(() => { Q.running--; pump(); });
  }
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
  for (const j of jobs) {
    const ac = new AbortController();
    Q.aborts.set(j.id, ac);
    Q.q.push(() => runShotJob(j.id, opts, ac.signal).finally(() => Q.aborts.delete(j.id)));
  }
  pump();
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
        const polished = await polishFrame({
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
    const outs: string[] = [];
    for (let i = 0; i < reqs.length; i++) {
      const res = await provider.generate(reqs[i], (p) => videos.update(jobId, { progress: 0.05 + (0.9 * (i + p)) / reqs.length }), signal);
      outs.push(res.path);
    }
    if (signal.aborted) return;
    const final = absPath(`${dir}/${isShort ? "short" : "segment"}.mp4`);
    if (outs.length === 1) renameSync(outs[0], final);
    else { const [w, h] = aspect === "9:16" ? [720, 1280] : [1280, 720]; await concat(outs, final, w, h); }
    videos.update(jobId, { status: "done", progress: 1, video_url: mediaUrl(path.relative(absPath(""), final)), error: null });
  } catch (e) {
    if (signal.aborted || videos.get(jobId)?.status === "cancelled") return;
    videos.update(jobId, { status: "error", error: (e as Error).message });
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
