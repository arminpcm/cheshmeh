import { NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { absPath, MEDIA_DIR } from "@/lib/media";

/**
 * Reveal a generated file in the OS file manager (Finder on macOS). The app runs locally, so the server's machine
 * is your machine. body: { url: "/api/media/..." } — only files inside the app's media folder can be revealed.
 */
export async function POST(req: Request) {
  const { url } = await req.json().catch(() => ({}));
  let file = MEDIA_DIR;
  if (typeof url === "string" && url.startsWith("/api/media/")) {
    try { file = absPath(decodeURIComponent(url.slice("/api/media/".length).split("?")[0])); } catch { return NextResponse.json({ error: "bad path" }, { status: 400 }); }
  }
  if (!existsSync(file)) file = existsSync(path.dirname(file)) ? path.dirname(file) : MEDIA_DIR;
  const isDir = statSync(file).isDirectory();
  const [cmd, args] =
    process.platform === "darwin" ? ["open", isDir ? [file] : ["-R", file]] :
    process.platform === "win32" ? ["explorer", isDir ? [file] : [`/select,${file}`]] :
    ["xdg-open", [isDir ? file : path.dirname(file)]];
  return new Promise<Response>((resolve) => {
    execFile(cmd, args as string[], (err) => {
      // explorer.exe returns exit code 1 even on success
      if (err && process.platform !== "win32") resolve(NextResponse.json({ error: `could not open file manager: ${err.message}`, path: file }, { status: 500 }));
      else resolve(NextResponse.json({ ok: true, path: file }));
    });
  });
}
