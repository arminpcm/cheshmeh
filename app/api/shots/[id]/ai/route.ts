import { NextResponse } from "next/server";
import { concepts, shots, versions } from "@/lib/db";
import { reviseShot } from "@/lib/ai/tasks";
import { queueShotCode, renderShot } from "@/lib/shots";

type P = { params: Promise<{ id: string }> };
export const maxDuration = 300;

/** body: { mode: "revise", instruction } | { mode: "regenerate" } */
export async function POST(req: Request, { params }: P) {
  const { id } = await params;
  const b = await req.json();
  const shot = shots.get(id);
  if (!shot) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (b.mode === "regenerate") {
    versions.snapshot(shot, "before AI regenerate");
    queueShotCode(id);
    return NextResponse.json(shots.get(id));
  }
  const c = concepts.get(shot.concept_id)!;
  versions.snapshot(shot, "before AI edit");
  shots.update(id, { ai_status: "working", ai_error: null });
  try {
    const r = await reviseShot({ styleBible: c.style_bible, narrative: b.narrative ?? shot.narrative, camera_notes: shot.camera_notes, code: b.code ?? shot.compact_code, instruction: String(b.instruction ?? "") });
    shots.update(id, { compact_code: r.code, narrative: r.narrative, camera_notes: r.camera_notes, ai_status: "idle" });
    return NextResponse.json(await renderShot(id, `ai: ${String(b.instruction).slice(0, 60)}`));
  } catch (e) {
    shots.update(id, { ai_status: "error", ai_error: (e as Error).message });
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
