// Request guard for a LOCAL app (Next 16 "proxy", formerly middleware).
// 1. Host allowlist: only localhost names are served. Blocks DNS-rebinding, where a malicious website points its
//    own hostname at 127.0.0.1 so the browser treats this app as same-origin with the attacker's page.
// 2. Cross-site requests to the API are refused. Without this, any web page you visit could POST to
//    http://localhost:3000 (e.g. a "simple" text/plain form post) and spend fal credits, delete concepts or
//    change settings. Browsers always send Origin / Sec-Fetch-Site on these requests, so they can be told apart.
import { NextResponse, type NextRequest } from "next/server";

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const extra = (process.env.SHOTFORGE_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);

function hostAllowed(host: string | null): boolean {
  if (!host) return false;
  const name = host.toLowerCase().replace(/:\d+$/, "");
  return LOCAL.has(name) || extra.includes(name);
}

export function proxy(req: NextRequest) {
  if (!hostAllowed(req.headers.get("host"))) {
    return new NextResponse("Forbidden: unknown host", { status: 403 });
  }
  if (req.nextUrl.pathname.startsWith("/api/")) {
    const origin = req.headers.get("origin");
    if (origin) {
      let ok = false;
      try { ok = hostAllowed(new URL(origin).host); } catch { ok = false; }
      if (!ok) return NextResponse.json({ error: "cross-origin request refused" }, { status: 403 });
    }
    const site = req.headers.get("sec-fetch-site");
    if (site === "cross-site" || site === "same-site") {
      return NextResponse.json({ error: "cross-site request refused" }, { status: 403 });
    }
    // bodies must be JSON: a cross-site page can't send application/json without a CORS preflight (which we never allow)
    const m = req.method;
    if ((m === "POST" || m === "PUT" || m === "PATCH") && Number(req.headers.get("content-length") ?? 0) > 0) {
      const ct = req.headers.get("content-type") ?? "";
      if (!ct.toLowerCase().startsWith("application/json")) {
        return NextResponse.json({ error: "content-type must be application/json" }, { status: 415 });
      }
    }
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
