// Video model backends. Each provider turns (prompt, first frame, optional last frame) into a clip.
// Providers without an API key run in "dry run" mode: the exact request is written to disk instead.
// Add a provider by implementing VideoProvider and appending it to PROVIDERS.
import { createCanvas } from "@napi-rs/canvas";
import { readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import path from "node:path";
import { renderScene } from "../scene/render";
import { encodePngs } from "./ffmpeg";
import { mediaUrl, publicUrl } from "../media";

export interface FrameRef { path: string; url: string } // absolute path on disk + /api/media URL
export interface ClipRequest {
  prompt: string;
  first: FrameRef;
  last?: FrameRef;
  mids?: FrameRef[]; // extra in-between keyframes for models that accept them (e.g. Kling 4.0)
  shots?: { prompt: string; duration: number }[]; // multi-shot: one continuous generation with per-shot prompts (Kling 4.0)
  resolution?: string; // e.g. "1080p"; provider default otherwise
  seconds: number;
  aspect: "16:9" | "9:16";
  model: string;
  outPath: string; // absolute path of the mp4 to write
  // for providers that can render straight from SceneScript (local animatic)
  code: string; t0: number; t1: number; caption?: string;
}
export interface ClipResult { kind: "video"; path: string; remoteUrl?: string; raw?: unknown }
export interface VideoProvider {
  id: string;
  name: string;
  blurb: string;
  env: string[];
  models: { id: string; label: string; lastFrame: boolean; durations: number[] }[];
  maxClipSeconds: (model: string) => number;
  supportsLastFrame: (model: string) => boolean;
  /** How many in-between keyframes the model accepts in one call (0 = none). */
  maxMiddleFrames?: (model: string) => number;
  /** Can generate several shots in one continuous call (per-shot prompts). */
  supportsMultiShot?: (model: string) => boolean;
  configured(): boolean;
  /** Request body that would be sent (also used for dry runs). Binary frames are referenced, not inlined. */
  describe(req: ClipRequest): unknown;
  /** `resume` persists provider request ids in the DB so a restarted job keeps polling instead of paying twice. */
  generate(req: ClipRequest, progress: (p: number) => void, signal?: AbortSignal, resume?: Resume): Promise<ClipResult>;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface Resume { get(): Record<string, any>; set(v: Record<string, unknown>): void }
/** A failure that retrying the same request won't fix (bad request, auth, content filter, provider-reported failure). */
export class PermanentError extends Error {}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const dataUri = (f: FrameRef) => `data:image/png;base64,${readFileSync(f.path).toString("base64")}`;
function snap(durations: number[], s: number) { return durations.reduce((a, b) => (Math.abs(b - s) < Math.abs(a - s) ? b : a)); }
/** fetch with retries on network errors, 429 and 5xx (exponential backoff, honours Retry-After). */
export async function fetchRetry(url: string, init: RequestInit = {}, tries = 5): Promise<Response> {
  let last: unknown;
  for (let a = 0; a < tries; a++) {
    if (init.signal?.aborted) throw new Error("cancelled");
    try {
      const r = await fetch(url, init);
      if (r.status !== 429 && r.status < 500) return r;
      last = new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
      const ra = Number(r.headers.get("retry-after"));
      await sleep(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 2000 * 2 ** a);
    } catch (e) {
      if (init.signal?.aborted) throw e;
      last = e;
      await sleep(2000 * 2 ** a);
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}
/** POST/GET JSON; 4xx after retries → PermanentError. */
export async function jsonRetry(label: string, url: string, init: RequestInit = {}) {
  const r = await fetchRetry(url, init);
  const text = await r.text();
  let j: unknown;
  try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 300) }; }
  if (!r.ok) throw new PermanentError(`${label} ${r.status}: ${JSON.stringify(j).slice(0, 300)}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return j as any;
}
export async function download(url: string, out: string, headers: Record<string, string> = {}) {
  const r = await fetchRetry(url, { headers, redirect: "follow" });
  if (!r.ok) throw new Error(`download failed ${r.status}`);
  mkdirSync(path.dirname(out), { recursive: true });
  const tmp = out + ".part";
  writeFileSync(tmp, Buffer.from(await r.arrayBuffer()));
  renameSync(tmp, out); // atomic: a half-written file never looks finished
}
/** Poll until fn returns a value. Transient errors are tolerated (up to 8 in a row); PermanentError stops immediately. */
export async function poll<T>(fn: () => Promise<T | null>, progress: (p: number) => void, signal?: AbortSignal, maxMin = 30): Promise<T> {
  const start = Date.now();
  let errors = 0;
  while (Date.now() - start < maxMin * 60_000) {
    if (signal?.aborted) throw new Error("cancelled");
    try {
      const r = await fn();
      errors = 0;
      if (r) return r;
    } catch (e) {
      if (e instanceof PermanentError || signal?.aborted || ++errors >= 8) throw e;
    }
    progress(Math.min(0.95, (Date.now() - start) / (3 * 60_000)));
    await sleep(5000);
  }
  throw new Error("timed out waiting for provider");
}
/** Trim text to at most n characters, preferring a sentence end, else a word boundary. */
export function clipText(t: string, n: number): string {
  t = t.replace(/\s+/g, " ").trim();
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (sentence > n * 0.6) return cut.slice(0, sentence + 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > n * 0.5 ? cut.slice(0, sp) : cut).replace(/[,;:\s]+$/, "");
}
/** Fit a shot prompt (plus optional character notes, if there's room) into a model's per-prompt limit. */
export function fitPrompt(main: string, extra: string, max: number, label = "Characters: "): string {
  const clean = (x: string) => x.replace(/\blow[- ]?poly\b\s*/gi, "").replace(/\s+/g, " ").trim();
  const base = clipText(clean(main), max);
  const room = max - base.length - label.length - 1;
  return extra && room > 60 ? `${base} ${label}${clipText(clean(extra), room)}` : base;
}
export const KLING_SHOT_PROMPT_MAX = 512;
export const KLING_PROMPT_MAX = 2500;

const model = (p: VideoProvider, id: string) => p.models.find((m) => m.id === id) ?? p.models[0];

// ---------------------------------------------------------------- local animatic
export const localAnimatic: VideoProvider = {
  id: "local-animatic",
  name: "Local animatic (SceneScript → mp4)",
  blurb: "Renders the shot's SceneScript frame-by-frame and encodes it with ffmpeg. Free, instant, perfect for timing reviews.",
  env: [],
  models: [
    { id: "12fps", label: "12 fps (fast)", lastFrame: true, durations: [] },
    { id: "24fps", label: "24 fps (smooth)", lastFrame: true, durations: [] },
  ],
  maxClipSeconds: () => 600,
  supportsLastFrame: () => true,
  configured: () => true,
  describe: (r) => ({ renderer: "lowpoly-canvas", seconds: r.seconds, aspect: r.aspect, t0: r.t0, t1: r.t1 }),
  async generate(r, progress, signal) {
    const fps = r.model === "24fps" ? 24 : 12;
    const [w, h] = r.aspect === "9:16" ? [540, 960] : [960, 540];
    const n = Math.max(2, Math.round(r.seconds * fps));
    async function* frames() {
      const canvas = createCanvas(w, h);
      const ctx = canvas.getContext("2d");
      for (let i = 0; i < n; i++) {
        if (signal?.aborted) throw new Error("cancelled");
        // yield to the event loop so the web server stays responsive (and can receive a cancel)
        await new Promise((res) => setImmediate(res));
        const t = r.t0 + ((r.t1 - r.t0) * i) / (n - 1);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        renderScene(ctx as any, r.code, t, w, h);
        if (r.caption) drawCaption(ctx as unknown as CanvasRenderingContext2D, r.caption, w, h);
        if (i % 10 === 0) progress(i / n);
        yield canvas.toBuffer("image/png");
      }
    }
    await encodePngs(frames(), fps, r.outPath);
    return { kind: "video", path: r.outPath };
  },
};

function drawCaption(ctx: CanvasRenderingContext2D, text: string, w: number, h: number) {
  const size = Math.round(w / 22);
  ctx.font = `600 ${size}px "Helvetica Neue", Arial, sans-serif`;
  const words = text.split(/\s+/), lines: string[] = [];
  let cur = "";
  for (const wd of words) {
    const t = cur ? cur + " " + wd : wd;
    if (ctx.measureText(t).width > w * 0.86 && cur) { lines.push(cur); cur = wd; } else cur = t;
  }
  if (cur) lines.push(cur);
  const shown = lines.slice(0, 4);
  const boxH = shown.length * size * 1.3 + size;
  const y0 = h - boxH - h * 0.08;
  ctx.fillStyle = "rgba(0,0,0,.55)";
  ctx.fillRect(w * 0.04, y0, w * 0.92, boxH);
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  shown.forEach((l, i) => ctx.fillText(l, w / 2, y0 + size / 2 + i * size * 1.3));
}

// ---------------------------------------------------------------- Runway
export const runway: VideoProvider = {
  id: "runway",
  name: "Runway",
  blurb: "Runway API image_to_video. gen4_turbo uses the first frame only; veo3.1 models accept first + last.",
  env: ["RUNWAYML_API_SECRET"],
  models: [
    { id: "gen4_turbo", label: "Gen-4 Turbo", lastFrame: false, durations: [5, 10] },
    { id: "veo3.1_fast", label: "Veo 3.1 Fast (via Runway)", lastFrame: true, durations: [4, 6, 8] },
    { id: "veo3.1", label: "Veo 3.1 (via Runway)", lastFrame: true, durations: [4, 6, 8] },
  ],
  maxClipSeconds: (m) => Math.max(...model(runway, m).durations),
  supportsLastFrame: (m) => model(runway, m).lastFrame,
  configured: () => !!process.env.RUNWAYML_API_SECRET,
  describe(r) {
    const m = model(runway, r.model);
    const imgs = [{ uri: r.first.url, position: "first" }, ...(r.last && m.lastFrame ? [{ uri: r.last.url, position: "last" }] : [])];
    return { endpoint: "POST https://api.dev.runwayml.com/v1/image_to_video", body: { model: m.id, promptImage: imgs, promptText: r.prompt.slice(0, 1000), ratio: r.aspect === "9:16" ? "720:1280" : "1280:720", duration: snap(m.durations, r.seconds) } };
  },
  async generate(r, progress, signal, resume) {
    const body = this.describe(r) as { body: { promptImage: { uri: string; position: string }[] } };
    body.body.promptImage = body.body.promptImage.map((p) => ({ ...p, uri: dataUri(p.position === "first" ? r.first : r.last!) }));
    const headers = { Authorization: `Bearer ${process.env.RUNWAYML_API_SECRET}`, "X-Runway-Version": "2024-11-06", "Content-Type": "application/json" };
    let j = resume?.get() ?? {};
    if (!j?.id) {
      j = await jsonRetry("Runway", "https://api.dev.runwayml.com/v1/image_to_video", { method: "POST", headers, body: JSON.stringify(body.body), signal });
      resume?.set({ id: j.id });
    }
    signal?.addEventListener("abort", () => { fetch(`https://api.dev.runwayml.com/v1/tasks/${j.id}`, { method: "DELETE", headers }).catch(() => {}); });
    const task = await poll(async () => {
      const t = await jsonRetry("Runway task", `https://api.dev.runwayml.com/v1/tasks/${j.id}`, { headers, signal });
      if (t.status === "FAILED") throw new PermanentError(`Runway failed: ${t.failure ?? "unknown"}`);
      return t.status === "SUCCEEDED" ? t : null;
    }, progress, signal);
    await download(task.output[0], r.outPath);
    return { kind: "video", path: r.outPath, remoteUrl: task.output[0], raw: task };
  },
};

// ---------------------------------------------------------------- Luma
export const luma: VideoProvider = {
  id: "luma",
  name: "Luma Dream Machine",
  blurb: "Ray 2 with frame0/frame1 keyframes. Luma needs public image URLs: set PUBLIC_BASE_URL (e.g. an ngrok tunnel).",
  env: ["LUMAAI_API_KEY", "PUBLIC_BASE_URL"],
  models: [
    { id: "ray-2", label: "Ray 2", lastFrame: true, durations: [5, 9] },
    { id: "ray-flash-2", label: "Ray 2 Flash", lastFrame: true, durations: [5, 9] },
  ],
  maxClipSeconds: () => 9,
  supportsLastFrame: () => true,
  configured: () => !!process.env.LUMAAI_API_KEY && !!process.env.PUBLIC_BASE_URL,
  describe(r) {
    const kf: Record<string, unknown> = { frame0: { type: "image", url: publicUrl(r.first.url) ?? r.first.url } };
    if (r.last) kf.frame1 = { type: "image", url: publicUrl(r.last.url) ?? r.last.url };
    return { endpoint: "POST https://api.lumalabs.ai/dream-machine/v1/generations", body: { prompt: r.prompt, model: r.model, keyframes: kf, aspect_ratio: r.aspect, duration: `${snap([5, 9], r.seconds)}s`, loop: false } };
  },
  async generate(r, progress, signal, resume) {
    const { body } = this.describe(r) as { body: unknown };
    const headers = { authorization: `Bearer ${process.env.LUMAAI_API_KEY}`, "content-type": "application/json", accept: "application/json" };
    let j = resume?.get() ?? {};
    if (!j?.id) {
      j = await jsonRetry("Luma", "https://api.lumalabs.ai/dream-machine/v1/generations", { method: "POST", headers, body: JSON.stringify(body), signal });
      resume?.set({ id: j.id });
    }
    const g = await poll(async () => {
      const t = await jsonRetry("Luma status", `https://api.lumalabs.ai/dream-machine/v1/generations/${j.id}`, { headers, signal });
      if (t.state === "failed") throw new PermanentError(`Luma failed: ${t.failure_reason ?? "unknown"}`);
      return t.state === "completed" ? t : null;
    }, progress, signal);
    await download(g.assets.video, r.outPath);
    return { kind: "video", path: r.outPath, remoteUrl: g.assets.video, raw: g };
  },
};

// ---------------------------------------------------------------- Google Veo (Gemini API)
export const veo: VideoProvider = {
  id: "veo",
  name: "Google Veo (Gemini API)",
  blurb: "predictLongRunning with image + lastFrame. Model ids change often — override with VEO_MODEL if needed.",
  env: ["GEMINI_API_KEY"],
  models: [
    { id: process.env.VEO_MODEL || "veo-3.1-generate-001", label: "Veo 3.1", lastFrame: true, durations: [4, 6, 8] },
    { id: "veo-3.1-fast-generate-001", label: "Veo 3.1 Fast", lastFrame: true, durations: [4, 6, 8] },
  ],
  maxClipSeconds: () => 8,
  supportsLastFrame: () => true,
  configured: () => !!process.env.GEMINI_API_KEY,
  describe(r) {
    const inst: Record<string, unknown> = { prompt: r.prompt, image: { bytesBase64Encoded: `<${r.first.url}>`, mimeType: "image/png" } };
    if (r.last) inst.lastFrame = { bytesBase64Encoded: `<${r.last.url}>`, mimeType: "image/png" };
    return { endpoint: `POST https://generativelanguage.googleapis.com/v1beta/models/${r.model}:predictLongRunning`, body: { instances: [inst], parameters: { aspectRatio: r.aspect, durationSeconds: snap([4, 6, 8], r.seconds) } } };
  },
  async generate(r, progress, signal, resume) {
    const base = "https://generativelanguage.googleapis.com/v1beta";
    const headers = { "x-goog-api-key": process.env.GEMINI_API_KEY!, "Content-Type": "application/json" };
    const b64 = (f: FrameRef) => readFileSync(f.path).toString("base64");
    const inst: Record<string, unknown> = { prompt: r.prompt, image: { bytesBase64Encoded: b64(r.first), mimeType: "image/png" } };
    if (r.last) inst.lastFrame = { bytesBase64Encoded: b64(r.last), mimeType: "image/png" };
    let op = resume?.get() ?? {};
    if (!op?.name) {
      op = await jsonRetry("Veo", `${base}/models/${r.model}:predictLongRunning`, { method: "POST", headers, signal, body: JSON.stringify({ instances: [inst], parameters: { aspectRatio: r.aspect, durationSeconds: snap([4, 6, 8], r.seconds) } }) });
      resume?.set({ name: op.name });
    }
    const done = await poll(async () => {
      const s = await jsonRetry("Veo status", `${base}/${op.name}`, { headers, signal });
      if (s.error) throw new PermanentError(`Veo failed: ${s.error.message}`);
      return s.done ? s : null;
    }, progress, signal);
    const uri = done.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri;
    if (!uri) throw new PermanentError("Veo returned no video (possibly filtered)");
    await download(uri, r.outPath, { "x-goog-api-key": process.env.GEMINI_API_KEY! });
    return { kind: "video", path: r.outPath, remoteUrl: uri, raw: done };
  },
};

// ---------------------------------------------------------------- fal.ai (Kling & friends)
// Kling 4.0 takes start + up to 8 middle + end frames in one call (3–30 s). Older Kling 2.x uses image_url/tail_image_url.
const FAL_V4 = "kling/v4/image-to-video";
export const fal: VideoProvider = {
  id: "fal",
  name: "fal.ai (Kling)",
  blurb: "fal queue API. Default Kling 4.0: start + mid + end keyframes in a single 3–30 s generation (always outputs audio). Kling 2.5 Turbo is the cheaper legacy option.",
  env: ["FAL_KEY"],
  models: [
    { id: FAL_V4, label: "Kling 4.0 (start+mid+end)", lastFrame: true, durations: [] },
    { id: "fal-ai/kling-video/v2.5-turbo/pro/image-to-video", label: "Kling 2.5 Turbo Pro (legacy)", lastFrame: true, durations: [5, 10] },
  ],
  maxClipSeconds: (m) => (m === FAL_V4 ? 30 : 10),
  supportsLastFrame: (m) => model(fal, m).lastFrame,
  maxMiddleFrames: (m) => (m === FAL_V4 ? 8 : 0),
  supportsMultiShot: (m) => m === FAL_V4,
  configured: () => !!process.env.FAL_KEY,
  describe(r) {
    if (r.model === FAL_V4) {
      const body: Record<string, unknown> = {
        prompt: clipText(r.prompt, KLING_PROMPT_MAX - 100), start_image_url: r.first.url, resolution: r.resolution || process.env.FAL_RESOLUTION || "720p",
      };
      // multi-shot: total length is the sum of the shot durations, so no separate duration; each shot prompt ≤ 512 chars
      // fal accepts EITHER prompt OR multi_prompt, never both
      if (r.shots?.length) { delete body.prompt; body.multi_prompt = r.shots.map((x) => ({ prompt: clipText(x.prompt, KLING_SHOT_PROMPT_MAX), duration: Math.max(3, Math.round(x.duration)) })); }
      else body.duration = Math.max(3, Math.min(30, Math.round(r.seconds)));
      if (r.mids?.length) body.middle_image_urls = r.mids.map((m) => m.url);
      if (r.last) body.end_image_url = r.last.url;
      return { endpoint: `POST https://queue.fal.run/${r.model}`, body };
    }
    const body: Record<string, unknown> = { prompt: r.prompt, image_url: r.first.url, duration: String(snap([5, 10], r.seconds)), aspect_ratio: r.aspect };
    if (r.last) body.tail_image_url = r.last.url;
    return { endpoint: `POST https://queue.fal.run/${r.model}`, body };
  },
  async generate(r, progress, signal, resume) {
    const { body } = this.describe(r) as { body: Record<string, unknown> };
    // swap /api/media URLs for inline data URIs (fal accepts data URIs)
    if (r.model === FAL_V4) {
      body.start_image_url = dataUri(r.first);
      if (r.mids?.length) body.middle_image_urls = r.mids.map(dataUri);
      if (r.last) body.end_image_url = dataUri(r.last);
    } else {
      body.image_url = dataUri(r.first);
      if (r.last) body.tail_image_url = dataUri(r.last);
    }
    const headers = { Authorization: `Key ${process.env.FAL_KEY}`, "Content-Type": "application/json" };
    let sub = resume?.get() ?? {};
    if (!sub?.status_url) {
      const r0 = await jsonRetry("fal", `${process.env.FAL_QUEUE_URL || "https://queue.fal.run"}/${r.model}`, { method: "POST", headers, body: JSON.stringify(body), signal });
      sub = { request_id: r0.request_id, status_url: r0.status_url, response_url: r0.response_url, cancel_url: r0.cancel_url };
      resume?.set(sub);
    }
    // best-effort: also cancel on fal's side so cancelled jobs stop billing
    signal?.addEventListener("abort", () => { if (sub.cancel_url) fetch(sub.cancel_url, { method: "PUT", headers }).catch(() => {}); });
    // use status_url / response_url exactly as returned (rebuilding them from the model path returns 405)
    await poll(async () => {
      const s = await jsonRetry("fal status", sub.status_url, { headers, signal });
      if (s.status === "FAILED" || s.error) throw new PermanentError(`fal failed: ${JSON.stringify(s).slice(0, 300)}`);
      return s.status === "COMPLETED" ? s : null;
    }, progress, signal);
    const out = await jsonRetry("fal result", sub.response_url, { headers, signal });
    const url = out.video?.url;
    if (!url) throw new PermanentError(`fal returned no video: ${JSON.stringify(out).slice(0, 300)}`);
    await download(url, r.outPath);
    return { kind: "video", path: r.outPath, remoteUrl: url, raw: out };
  },
};

export const PROVIDERS: VideoProvider[] = [localAnimatic, runway, veo, luma, fal];
export const getProvider = (id: string) => PROVIDERS.find((p) => p.id === id) ?? localAnimatic;
export { mediaUrl };
