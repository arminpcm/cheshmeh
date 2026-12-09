import { NextResponse } from "next/server";
import { stitch } from "@/lib/video/jobs";
import { capText, safeModelId, safeName } from "@/lib/validate";

type P = { params: Promise<{ id: string }> };
export const maxDuration = 300;

export async function POST(req: Request, { params }: P) {
  const { id } = await params;
  const b = await req.json().catch(() => ({}));
  const style = ["smart", "crossfade", "cut"].includes(b.transitions) ? b.transitions : "smart";
  return NextResponse.json(await stitch(id, {
    transitions: style, narration: b.narration !== false, modelAudio: b.modelAudio === "mute" ? "mute" : "duck",
    ttsModel: safeModelId(b.ttsModel), voice: safeName(b.voice), voiceStyle: capText(b.voiceStyle, 1000),
  }));
}
