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

/** Concatenate clips (any size/codec) into one mp4 normalised to w×h @24fps. */
export async function concat(files: string[], out: string, w: number, h: number) {
  if (!files.length) throw new Error("nothing to concat");
  mkdirSync(path.dirname(out), { recursive: true });
  const inputs = files.flatMap((f) => ["-i", f]);
  const norm = files.map((_, i) => `[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,format=yuv420p[v${i}]`).join(";");
  const chain = files.map((_, i) => `[v${i}]`).join("") + `concat=n=${files.length}:v=1:a=0[out]`;
  await run([...inputs, "-filter_complex", `${norm};${chain}`, "-map", "[out]", "-c:v", "libx264", "-preset", "veryfast", "-movflags", "+faststart", out]);
}

export function writeJson(file: string, data: unknown) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2));
}
