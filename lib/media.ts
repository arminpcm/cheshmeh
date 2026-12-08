import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./db";

// Storage abstraction: local filesystem under data/media, served by /api/media/[...path].
// Swap for S3 by reimplementing save/absPath/publicUrl.
export const MEDIA_DIR = path.join(DATA_DIR, "media");
mkdirSync(MEDIA_DIR, { recursive: true });

export function saveMedia(rel: string, buf: Buffer | Uint8Array): string {
  const abs = absPath(rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, buf);
  return mediaUrl(rel);
}
export function mediaUrl(rel: string) { return `/api/media/${rel.split(path.sep).join("/")}`; }
export function absPath(rel: string) {
  const abs = path.resolve(MEDIA_DIR, rel);
  const inside = path.relative(MEDIA_DIR, abs);
  // must stay INSIDE media/ (a prefix check would also allow sibling folders like media2/)
  if (inside.startsWith("..") || path.isAbsolute(inside)) throw new Error("bad path");
  return abs;
}
/** Convert a /api/media/... URL back to an absolute file path. */
export function urlToPath(url: string): string | null {
  if (!url.startsWith("/api/media/")) return null;
  const p = absPath(decodeURIComponent(url.slice("/api/media/".length)));
  return existsSync(p) ? p : null;
}
/** Publicly reachable URL for a media file (needed by providers that only accept https URLs, e.g. Luma). */
export function publicUrl(url: string): string | null {
  const base = process.env.PUBLIC_BASE_URL;
  return base ? base.replace(/\/$/, "") + url : null;
}
