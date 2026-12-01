import { NextResponse } from "next/server";
import { concepts, shots } from "@/lib/db";
import { planConcept } from "@/lib/concepts";

type P = { params: Promise<{ id: string }> };

/** (Re)plan a concept from its original prompt. Existing shots are replaced. */
export async function POST(_: Request, { params }: P) {
  const { id } = await params;
  const c = concepts.get(id);
  if (!c) return NextResponse.json({ error: "not found" }, { status: 404 });
  for (const s of shots.byConcept(id)) shots.remove(s.id);
  concepts.update(id, { status: "planning" });
  void planConcept(id, { prompt: c.original_prompt, style: c.style, shotCount: Math.max(1, Math.round(c.target_duration / c.shot_seconds)), shotSeconds: c.shot_seconds });
  return NextResponse.json(concepts.get(id));
}
