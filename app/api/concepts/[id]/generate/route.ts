import { NextResponse } from "next/server";
import { videos } from "@/lib/db";
import { cancelAll, startGeneration } from "@/lib/video/jobs";

type P = { params: Promise<{ id: string }> };

export async function GET(_: Request, { params }: P) {
  const { id } = await params;
  return NextResponse.json(videos.byConcept(id));
}

export async function POST(req: Request, { params }: P) {
  const { id } = await params;
  try {
    return NextResponse.json(startGeneration(id, await req.json()));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}

/** Cancel every queued/running generation job for this concept. */
export async function DELETE(_: Request, { params }: P) {
  const { id } = await params;
  return NextResponse.json({ cancelled: cancelAll(id) });
}
