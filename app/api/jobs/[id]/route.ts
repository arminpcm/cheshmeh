import { NextResponse } from "next/server";
import { videos } from "@/lib/db";
import { cancelJob } from "@/lib/video/jobs";

type P = { params: Promise<{ id: string }> };

export async function DELETE(req: Request, { params }: P) {
  const { id } = await params;
  const hard = new URL(req.url).searchParams.get("remove") === "1";
  cancelJob(id);
  if (hard) videos.remove(id);
  return NextResponse.json({ ok: true });
}
