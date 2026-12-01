"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, Badge, Button } from "@/components/ui";

interface Row { id: string; title: string; original_prompt: string; style: string; status: string; aspect: string; shot_count: number; final_count: number; thumb: string | null; updated_at: string; target_duration: number }

export default function Library() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const load = () => api<Row[]>("/api/concepts").then(setRows);
  useEffect(() => { load(); }, []);
  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <div className="mb-8 flex items-end justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Concept library</h1>
          <p className="mt-1 text-sm text-ink-400">Every video starts as a prompt, becomes a board of shots, and ships as long-form + shorts.</p>
        </div>
        <Link href="/new"><Button variant="primary">+ New concept</Button></Link>
      </div>
      {rows === null ? <p className="text-ink-400">Loading…</p> : rows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-ink-700 p-16 text-center">
          <p className="text-ink-300">No concepts yet.</p>
          <Link href="/new"><Button variant="primary" className="mt-4">Create your first concept</Button></Link>
        </div>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {rows.map((r) => {
            const pct = r.shot_count ? Math.round((r.final_count / r.shot_count) * 100) : 0;
            return (
              <div key={r.id} className="group overflow-hidden rounded-xl border border-ink-800 bg-ink-900 transition hover:border-ink-600">
                <Link href={`/concepts/${r.id}`} className="block">
                  <div className="checker relative aspect-video">
                    {r.thumb && <img src={r.thumb} alt="" className="h-full w-full object-cover" />}
                    <div className="absolute left-2 top-2 flex gap-1">
                      {r.status === "planning" && <Badge tone="working">planning…</Badge>}
                      {r.status === "error" && <Badge tone="error">plan failed</Badge>}
                      <Badge>{r.aspect}</Badge>
                    </div>
                  </div>
                  <div className="p-4">
                    <h3 className="truncate font-medium">{r.title || "Untitled"}</h3>
                    <p className="mt-1 line-clamp-2 h-9 text-xs text-ink-400">{r.original_prompt || r.style || "—"}</p>
                    <div className="mt-3 flex items-center gap-2 text-[11px] text-ink-400">
                      <div className="h-1 flex-1 overflow-hidden rounded bg-ink-700"><div className="h-full bg-emerald-400" style={{ width: `${pct}%` }} /></div>
                      {r.final_count}/{r.shot_count} final
                    </div>
                  </div>
                </Link>
                <div className="flex items-center justify-between border-t border-ink-800 px-3 py-2">
                  <span className="text-[11px] text-ink-400">Updated {new Date(r.updated_at + "Z").toLocaleString()}</span>
                  <div className="flex gap-1">
                    <Link href={`/concepts/${r.id}/generate`}><Button size="sm" variant="ghost">Generate</Button></Link>
                    <Button size="sm" variant="danger" onClick={async () => { if (confirm(`Delete "${r.title}"?`)) { await api(`/api/concepts/${r.id}`, { method: "DELETE" }); load(); } }}>Delete</Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </main>
  );
}
