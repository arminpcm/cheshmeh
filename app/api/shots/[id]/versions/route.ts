import { NextResponse } from "next/server";
import { shots, versions } from "@/lib/db";

type P = { params: Promise<{ id: string }> };

export async function GET(_: Request, { params }: P) {
  const { id } = await params;
  return NextResponse.json(versions.list(id));
}

/** Restore a version. body: { versionId } */
export async function POST(req: Request, { params }: P) {
  const { id } = await params;
  const { versionId } = await req.json();
  const v = versions.get(versionId);
  const cur = shots.get(id);
  if (!v || !cur || v.shot_id !== id) return NextResponse.json({ error: "not found" }, { status: 404 });
  versions.snapshot(cur, "before restore");
  const f = JSON.parse(v.frames || "{}");
  return NextResponse.json(shots.update(id, {
    compact_code: v.compact_code, narrative: v.narrative, camera_notes: v.camera_notes,
    start_frame_url: f.start ?? null, mid_frame_url: f.mid ?? null, end_frame_url: f.end ?? null, rendered_code: v.compact_code,
  }));
}
