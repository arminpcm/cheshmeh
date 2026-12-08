import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

export const FFMPEG = () => process.env.FFMPEG_PATH || "ffmpeg";

export function run(args: string[], stdin?: AsyncIterable<Buffer>): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG(), ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: [stdin ? "pipe" : "ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr!.on("data", (d) => (err += d));
    p.on("error", (e) => reject(new Error(`ffmpeg not available (${e.message}). Install ffmpeg or set FFMPEG_PATH.`)));
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg failed: ${err.slice(-800)}`))));
    if (stdin) {
      (async () => {
        try {
          for await (const chunk of stdin) if (!p.stdin!.write(chunk)) await new Promise((r) => p.stdin!.once("drain", r));
        } catch (e) { p.kill(); reject(e); }
        p.stdin!.end();
      })();
    }
  });
}

/** Encode a stream of PNG frames into an H.264 mp4. */
export function encodePngs(frames: AsyncIterable<Buffer>, fps: number, out: string) {
  mkdirSync(path.dirname(out), { recursive: true });
  return run(["-f", "image2pipe", "-framerate", String(fps), "-i", "-", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-r", "24", "-movflags", "+faststart", out], frames);
}

export const FFPROBE = () => process.env.FFPROBE_PATH || (process.env.FFMPEG_PATH ? process.env.FFMPEG_PATH.replace(/ffmpeg(\.exe)?$/, "ffprobe$1") : "ffprobe");

/** Video duration (seconds) and whether the file has an audio stream. */
export function probe(file: string): Promise<{ duration: number; hasAudio: boolean }> {
  return new Promise((resolve, reject) => {
    const p = spawn(FFPROBE(), ["-v", "error", "-show_entries", "stream=codec_type,duration:format=duration", "-of", "json", file]);
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => reject(new Error(`ffprobe not available (${e.message}). Install ffmpeg or set FFPROBE_PATH.`)));
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(`ffprobe failed on ${file}: ${err.slice(-300)}`));
      const j = JSON.parse(out || "{}");
      const streams: { codec_type: string; duration?: string }[] = j.streams ?? [];
      const v = streams.find((s) => s.codec_type === "video");
      const duration = Number(v?.duration) || Number(j.format?.duration) || 0;
      resolve({ duration, hasAudio: streams.some((s) => s.codec_type === "audio") });
    });
  });
}

/**
 * Concatenate clips (any size/codec) into one mp4 normalised to w×h @24fps.
 * Audio is kept: every clip's audio is resampled to 48 kHz stereo and padded/trimmed to that clip's video length
 * (so it never drifts out of sync); clips without audio get matching silence. If no clip has audio, output is video-only.
 */
export async function concat(files: string[], out: string, w: number, h: number) {
  if (!files.length) throw new Error("nothing to concat");
  mkdirSync(path.dirname(out), { recursive: true });
  const info = await Promise.all(files.map(probe));
  const withAudio = info.some((x) => x.hasAudio);
  const inputs = files.flatMap((f) => ["-i", f]);
  const parts: string[] = [];
  files.forEach((_, i) => {
    const d = info[i].duration.toFixed(3);
    parts.push(`[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,format=yuv420p,trim=duration=${d},setpts=PTS-STARTPTS[v${i}]`);
    if (withAudio) {
      parts.push(info[i].hasAudio
        ? `[${i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${d},asetpts=PTS-STARTPTS[a${i}]`
        : `anullsrc=r=48000:cl=stereo,atrim=duration=${d},aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`);
    }
  });
  const chain = files.map((_, i) => (withAudio ? `[v${i}][a${i}]` : `[v${i}]`)).join("") + `concat=n=${files.length}:v=1:a=${withAudio ? 1 : 0}[outv]${withAudio ? "[outa]" : ""}`;
  const maps = withAudio ? ["-map", "[outv]", "-map", "[outa]", "-c:a", "aac", "-b:a", "192k"] : ["-map", "[outv]"];
  await run([...inputs, "-filter_complex", `${parts.join(";")};${chain}`, ...maps, "-c:v", "libx264", "-preset", "veryfast", "-movflags", "+faststart", out]);
}

/**
 * Join clips with per-join transitions: fades[i] (seconds) is the crossfade INTO clip i (fades[0] ignored).
 * 0 → hard cut (one-frame blend), ~0.15 → seamless join for continuous shots, ~0.6 → soft dissolve.
 * Video uses xfade, audio uses acrossfade (silence for clips without audio). Output w×h @24fps.
 */
export async function concatWithTransitions(files: string[], fades: number[], out: string, w: number, h: number) {
  if (files.length === 1) return concat(files, out, w, h);
  mkdirSync(path.dirname(out), { recursive: true });
  const info = await Promise.all(files.map(probe));
  const withAudio = info.some((x) => x.hasAudio);
  const inputs = files.flatMap((f) => ["-i", f]);
  const parts: string[] = [];
  const dur = info.map((x) => Math.max(0.5, x.duration));
  // a fade can't be longer than either neighbour allows
  const F = fades.map((f, i) => (i === 0 ? 0 : Math.max(1 / 24, Math.min(f || 1 / 24, dur[i - 1] / 2, dur[i] / 2))));
  files.forEach((_, i) => {
    const d = dur[i].toFixed(3);
    parts.push(`[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,format=yuv420p,trim=duration=${d},setpts=PTS-STARTPTS[v${i}]`);
    if (withAudio) parts.push(info[i].hasAudio
      ? `[${i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${d},asetpts=PTS-STARTPTS[a${i}]`
      : `anullsrc=r=48000:cl=stereo,atrim=duration=${d},aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`);
  });
  let vPrev = "[v0]", aPrev = "[a0]", running = dur[0];
  for (let i = 1; i < files.length; i++) {
    const offset = Math.max(0, running - F[i]);
    const vOut = i === files.length - 1 ? "[outv]" : `[vx${i}]`;
    parts.push(`${vPrev}[v${i}]xfade=transition=fade:duration=${F[i].toFixed(3)}:offset=${offset.toFixed(3)}${vOut}`);
    vPrev = vOut;
    if (withAudio) {
      const aOut = i === files.length - 1 ? "[outa]" : `[ax${i}]`;
      parts.push(`${aPrev}[a${i}]acrossfade=d=${F[i].toFixed(3)}:c1=tri:c2=tri${aOut}`);
      aPrev = aOut;
    }
    running = running + dur[i] - F[i];
  }
  const maps = withAudio ? ["-map", "[outv]", "-map", "[outa]", "-c:a", "aac", "-b:a", "192k"] : ["-map", "[outv]"];
  await run([...inputs, "-filter_complex", parts.join(";"), ...maps, "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-movflags", "+faststart", out]);
}

/** Save the last frame of a video as PNG (used to chain continuous clips). */
export async function lastFrame(video: string, out: string) {
  mkdirSync(path.dirname(out), { recursive: true });
  await run(["-sseof", "-0.08", "-i", video, "-frames:v", "1", "-update", "1", out]);
}

export function writeJson(file: string, data: unknown) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2));
}
