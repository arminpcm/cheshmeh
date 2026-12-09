// Keyframe "polish" pass: turns the blocky low-poly keyframes into finished 3D-animation stills with an
// image-edit model, BEFORE they go to the video model. Image-to-video models use the keyframes as the literal
// first/middle/last frames, so prompting alone can't remove the low-poly look — the frames themselves must change.
import path from "node:path";
import { dataUri, download, jsonRetry, PermanentError, poll, type FrameRef } from "./providers";
import { absPath, mediaUrl } from "../media";
import { isModerationError, rephraseForModeration } from "../ai/tasks";

export const DEFAULT_IMAGE_MODEL = process.env.FAL_IMAGE_MODEL || "fal-ai/flux-3-image/edit";
export const IMAGE_MODELS = [
  { id: "fal-ai/flux-3-image/edit", label: "FLUX 3 Edit (~$0.02/frame)" },
  { id: "fal-ai/flux-2-max/edit", label: "FLUX.2 [max] Edit" },
];

export const DEFAULT_POLISH_PROMPT =
  "This image is a ROUGH BLOCKOUT SKETCH of a scene, built from simple blocky low-poly primitives. Treat it only as a map of WHERE things are: " +
  "camera angle, framing, positions, sizes, poses, and the color palette. Do NOT take it at surface level and do NOT keep its blocky, faceted, untextured look. " +
  "Redraw it as a finished frame from a high-end 3D animated feature film: replace every crude primitive with the real, detailed object it stands for " +
  "(box-and-sphere figures become fully modeled, appealing characters with expressive faces and clothing; cones and cylinders become real trees, rigs, pipes, " +
  "machines, rock layers; flat planes become rich textured ground, water or terrain). Add realistic materials and textures, soft global illumination, " +
  "shadows, ambient occlusion, atmospheric depth and gentle depth of field. Stylized and family-friendly, not photoreal live action. " +
  "Keep the exact same composition, camera, layout and colors. Keep any on-screen text labels short and legible. " +
  "Grid lines, seams or tiles on the ground are rendering artifacts of the sketch: replace them with natural, continuous terrain.";

export function polishConfigured() { return !!process.env.FAL_KEY; }

/** Polish one keyframe. `refs` are already-polished frames used to keep characters/materials consistent. */
/**
 * Polish with automatic recovery from false-positive content filters: 1) as is, 2) with the scene description
 * rewritten by Claude in neutral visual wording, 3) with no scene description at all.
 */
export async function polishFrame(opts: Parameters<typeof polishFrameOnce>[0]): Promise<FrameRef> {
  try {
    return await polishFrameOnce(opts);
  } catch (e) {
    if (!isModerationError(e) || opts.signal?.aborted) throw e;
    try {
      return await polishFrameOnce({ ...opts, scene: await rephraseForModeration(opts.scene, 900) });
    } catch (e2) {
      if (!isModerationError(e2) || opts.signal?.aborted) throw e2;
      return await polishFrameOnce({ ...opts, scene: "" });
    }
  }
}

async function polishFrameOnce(opts: {
  frame: FrameRef; refs?: FrameRef[]; scene: string; instructions?: string; model?: string; outRel: string; signal?: AbortSignal;
}): Promise<FrameRef> {
  const model = opts.model || DEFAULT_IMAGE_MODEL;
  const refNote = opts.refs?.length
    ? " Image 1 is the blockout to redraw. The other image(s) are already-finished frames of the SAME shot: match their character designs, materials, lighting and rendering style exactly."
    : "";
  const body = {
    prompt: `${opts.instructions || DEFAULT_POLISH_PROMPT}${refNote}${opts.scene ? `\nWhat the scene shows: ${opts.scene}` : ""}`,
    image_urls: [dataUri(opts.frame), ...(opts.refs ?? []).map(dataUri)],
    output_format: "png",
    aspect_ratio: "auto",
  };
  const headers = { Authorization: `Key ${process.env.FAL_KEY}`, "Content-Type": "application/json" };
  const sub = await jsonRetry("fal image", `${process.env.FAL_QUEUE_URL || "https://queue.fal.run"}/${model}`, { method: "POST", headers, body: JSON.stringify(body), signal: opts.signal });
  opts.signal?.addEventListener("abort", () => { if (sub.cancel_url) fetch(sub.cancel_url, { method: "PUT", headers }).catch(() => {}); });
  await poll(async () => {
    const s = await jsonRetry("fal image status", sub.status_url, { headers, signal: opts.signal });
    if (s.status === "FAILED" || s.error) throw new PermanentError(`fal image failed: ${JSON.stringify(s).slice(0, 300)}`);
    return s.status === "COMPLETED" ? s : null;
  }, () => {}, opts.signal, 5);
  const out = await jsonRetry("fal image result", sub.response_url, { headers, signal: opts.signal });
  const url = out.images?.[0]?.url ?? out.image?.url;
  if (!url) throw new PermanentError(`fal image returned nothing: ${JSON.stringify(out).slice(0, 300)}`);
  const rel = opts.outRel.replace(/\.\w+$/, path.extname(new URL(url).pathname) || ".png");
  await download(url, absPath(rel));
  return { path: absPath(rel), url: mediaUrl(rel) };
}
