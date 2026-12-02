import { NextResponse } from "next/server";
import { segments, videos } from "@/lib/db";
import { cancelJob, retryJobs } from "@/lib/video/jobs";

type P = { params: Promise<{ id: string }> };

/** Job detail with per-clip segment status. */
export async function GET(_: Request, { params }: P) {
  const { id } = await params;
  const j = videos.get(id);
  return j ? NextResponse.json({ ...j, segments: segments.byJob(id) }) : NextResponse.json({ error: "not found" }, { status: 404 });
}

/** body: { action: "retry" } */
export async function POST(req: Request, { params }: P) {
  const { id } = await params;
  const b = await req.json().catch(() => ({}));
  if (b.action === "retry") return NextResponse.json({ retried: retryJobs([id]) });
  return NextResponse.json({ error: "unknown action" }, { status: 400 });
}

export async function DELETE(req: Request, { params }: P) {
  const { id } = await params;
  const hard = new URL(req.url).searchParams.get("remove") === "1";
  cancelJob(id);
  if (hard) videos.remove(id);
  return NextResponse.json({ ok: true });
}
