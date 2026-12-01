import { createReadStream, statSync } from "node:fs";
import { Readable } from "node:stream";
import path from "node:path";
import { absPath } from "@/lib/media";

const TYPES: Record<string, string> = { ".png": "image/png", ".mp4": "video/mp4", ".json": "application/json", ".jpg": "image/jpeg" };

export async function GET(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const { path: parts } = await params;
  let file: string;
  try { file = absPath(parts.map(decodeURIComponent).join("/")); } catch { return new Response("bad path", { status: 400 }); }
  let size: number;
  try { size = statSync(file).size; } catch { return new Response("not found", { status: 404 }); }
  const type = TYPES[path.extname(file)] ?? "application/octet-stream";
  const headers: Record<string, string> = { "content-type": type, "accept-ranges": "bytes", "cache-control": "public, max-age=31536000, immutable" };
  if (type === "application/json") headers["cache-control"] = "no-store";
  const range = req.headers.get("range")?.match(/bytes=(\d*)-(\d*)/);
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    return new Response(Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream, {
      status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) },
    });
  }
  return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, { headers: { ...headers, "content-length": String(size) } });
}
