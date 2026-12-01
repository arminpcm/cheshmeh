import { NextResponse } from "next/server";
import { concepts, shots } from "@/lib/db";
import { queueShotCode, renderShot } from "@/lib/shots";

type P = { params: Promise<{ id: string }> };

/** Add a shot. body: { after?: shotId, narrative?, camera_notes?, code?, generate?: boolean } */
export async function POST(req: Request, { params }: P) {
  const { id } = await params;
  const b = await req.json();
  const c = concepts.get(id)!;
  const list = shots.byConcept(id);
  const afterIdx = b.after ? list.findIndex((s) => s.id === b.after) : list.length - 1;
  const src = b.duplicateOf ? shots.get(b.duplicateOf) : undefined;
  const s = shots.create({
    concept_id: id, ord: list.length,
    narrative: src?.narrative ?? b.narrative ?? "New shot", camera_notes: src?.camera_notes ?? b.camera_notes ?? "",
    compact_code: src?.compact_code ?? b.code ?? (list[afterIdx]?.compact_code ?? ""), duration_seconds: src?.duration_seconds ?? c.shot_seconds,
  });
  const ids = list.map((x) => x.id);
  ids.splice(afterIdx + 1, 0, s.id);
  shots.reorder(id, ids);
  if (b.generate) queueShotCode(s.id);
  else if (s.compact_code) await renderShot(s.id, "created");
  return NextResponse.json(shots.get(s.id));
}

/** Reorder. body: { ids: string[] } */
export async function PUT(req: Request, { params }: P) {
  const { id } = await params;
  const { ids } = await req.json();
  shots.reorder(id, ids);
  return NextResponse.json(shots.byConcept(id));
}
