import { NextResponse } from "next/server";
import { concepts, shots, settings } from "@/lib/db";
import { saveMedia, absPath } from "@/lib/media";
import { getRenderer, frameSize } from "@/lib/render";
import { polishConfigured, polishFrame } from "@/lib/video/stylize";
import { capText, safeModelId } from "@/lib/validate";

type P = { params: Promise<{ id: string }> };
export const maxDuration = 300;

/** Preview the 3D polish of one keyframe. body: { t?: number (default 0.5), aspect?, model?, prompt? } */
export async function POST(req: Request, { params }: P) {
  const { id } = await params;
  const b = await req.json().catch(() => ({}));
  const shot = shots.get(id);
  if (!shot) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (!polishConfigured()) return NextResponse.json({ error: "Set FAL_KEY in .env.local to preview the 3D polish." }, { status: 400 });
  const c = concepts.get(shot.concept_id)!;
  const aspect = b.aspect ?? c.aspect;
  const t = typeof b.t === "number" ? b.t : 0.5;
  const stamp = Date.now();
  const rel = `${c.id}/previews/${shot.id}/${stamp}-lowpoly.png`;
  const buf = await getRenderer(settings.get("render.renderer")).render(shot.compact_code, t, frameSize(aspect, 1280));
  const lowpoly = { url: saveMedia(rel, buf), path: absPath(rel) };
  try {
    const polished = await polishFrame({
      frame: lowpoly, scene: `${shot.narrative}${c.style ? ` Style: ${c.style}.` : ""}`,
      instructions: capText(b.prompt, 4000), model: safeModelId(b.model), outRel: `${c.id}/previews/${shot.id}/${stamp}-3d.png`,
    });
    return NextResponse.json({ lowpoly: lowpoly.url, polished: polished.url });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message, lowpoly: lowpoly.url }, { status: 500 });
  }
}
