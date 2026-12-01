import { NextResponse } from "next/server";
import { stitch } from "@/lib/video/jobs";

type P = { params: Promise<{ id: string }> };
export const maxDuration = 300;

export async function POST(_: Request, { params }: P) {
  const { id } = await params;
  return NextResponse.json(await stitch(id));
}
