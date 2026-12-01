import { NextResponse } from "next/server";
import { concepts, shots } from "@/lib/db";

type P = { params: Promise<{ id: string }> };

export async function GET(_: Request, { params }: P) {
  const { id } = await params;
  const c = concepts.get(id);
  if (!c) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ concept: c, shots: shots.byConcept(id) });
}

export async function PATCH(req: Request, { params }: P) {
  const { id } = await params;
  return NextResponse.json(concepts.update(id, await req.json()));
}

export async function DELETE(_: Request, { params }: P) {
  const { id } = await params;
  concepts.remove(id);
  return NextResponse.json({ ok: true });
}
