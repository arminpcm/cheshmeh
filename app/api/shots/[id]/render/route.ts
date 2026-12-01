import { NextResponse } from "next/server";
import { shots } from "@/lib/db";
import { renderShot } from "@/lib/shots";

type P = { params: Promise<{ id: string }> };

/** Save (optional) edits, then regenerate the three keyframes. Each render is a version in history. */
export async function POST(req: Request, { params }: P) {
  const { id } = await params;
  const b = await req.json().catch(() => ({}));
  const patch: Record<string, unknown> = {};
  for (const k of ["compact_code", "narrative", "camera_notes", "notes", "duration_seconds"]) if (k in b) patch[k] = b[k];
  if (Object.keys(patch).length) shots.update(id, patch);
  try {
    return NextResponse.json(await renderShot(id, b.label ?? "manual edit"));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
