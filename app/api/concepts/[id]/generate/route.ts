import { NextResponse } from "next/server";
import { segments, videos } from "@/lib/db";
import { cancelAll, concurrency, resumeInterrupted, retryFailed, startGeneration, startSummaryShort } from "@/lib/video/jobs";

type P = { params: Promise<{ id: string }> };

/** Jobs for a concept, each with a clip summary { done, total } from the segments table. */
export async function GET(_: Request, { params }: P) {
  const { id } = await params;
  resumeInterrupted();
  const list = videos.byConcept(id);
  const sum = segments.summary(list.map((j) => j.id));
  return NextResponse.json({
    jobs: list.map((j) => ({ ...j, segments: sum[j.id] ?? null })),
    concurrency: { remote: concurrency("remote"), local: concurrency("local") },
  });
}

/** Start generation, or { retry: "failed", type? } to retry the latest failed/cancelled job of each shot. */
export async function POST(req: Request, { params }: P) {
  const { id } = await params;
  const b = await req.json();
  try {
    if (b.retry === "failed") return NextResponse.json({ retried: retryFailed(id, b.type) });
    if (b.type === "summary_short") return NextResponse.json(startSummaryShort(id, b));
    return NextResponse.json(startGeneration(id, b));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}

/** Cancel every queued/running generation job for this concept. */
export async function DELETE(_: Request, { params }: P) {
  const { id } = await params;
  return NextResponse.json({ cancelled: cancelAll(id) });
}
