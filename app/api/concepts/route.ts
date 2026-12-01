import { NextResponse } from "next/server";
import { concepts, shots } from "@/lib/db";
import { planConcept } from "@/lib/concepts";
import { SAMPLE_SCENE } from "@/lib/scene/spec";
import { renderShot } from "@/lib/shots";

export async function GET() {
  return NextResponse.json(concepts.list());
}

export async function POST(req: Request) {
  const b = await req.json();
  const shotSeconds = Number(b.shotSeconds) || 10;
  const targetDuration = Number(b.targetDuration) || 600;
  const shotCount = Math.max(1, Math.min(200, Number(b.shotCount) || Math.round(targetDuration / shotSeconds)));
  const c = concepts.create({
    title: b.title ?? "", original_prompt: b.prompt ?? "", style: b.style ?? "",
    target_duration: targetDuration, shot_seconds: shotSeconds, aspect: b.aspect ?? "16:9",
    status: b.mode === "blank" ? "draft" : "planning",
  });
  if (b.mode === "blank") {
    concepts.update(c.id, { title: c.title || "Untitled concept" });
    const s = shots.create({ concept_id: c.id, narrative: "Opening shot", compact_code: SAMPLE_SCENE, duration_seconds: shotSeconds });
    await renderShot(s.id, "created");
  } else {
    void planConcept(c.id, { prompt: b.prompt ?? "", style: b.style ?? "", shotCount, shotSeconds });
  }
  return NextResponse.json(concepts.get(c.id));
}
