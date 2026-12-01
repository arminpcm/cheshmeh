import { NextResponse } from "next/server";
import { shots } from "@/lib/db";

type P = { params: Promise<{ id: string }> };

export async function GET(_: Request, { params }: P) {
  const { id } = await params;
  const s = shots.get(id);
  return s ? NextResponse.json(s) : NextResponse.json({ error: "not found" }, { status: 404 });
}

export async function PATCH(req: Request, { params }: P) {
  const { id } = await params;
  return NextResponse.json(shots.update(id, await req.json()));
}

export async function DELETE(_: Request, { params }: P) {
  const { id } = await params;
  shots.remove(id);
  return NextResponse.json({ ok: true });
}
