"use client";
import { useEffect, useState } from "react";
import { api, Badge, Button, Input, Label } from "@/components/ui";

interface S {
  settings: Record<string, string>;
  active: string;
  backends: { id: string; name: string; ok: boolean; detail: string }[];
  providers: { id: string; name: string; blurb: string; env: string[]; configured: boolean }[];
}

export default function SettingsPage() {
  const [s, setS] = useState<S | null>(null);
  const [saved, setSaved] = useState(false);
  const load = () => api<S>("/api/settings").then(setS);
  useEffect(() => { load(); }, []);
  if (!s) return null;
  const backend = s.settings["ai.backend"] ?? "auto";
  const save = async (patch: Record<string, string>) => { await api("/api/settings", { method: "POST", json: patch }); await load(); setSaved(true); setTimeout(() => setSaved(false), 1200); };

  return (
    <main className="mx-auto max-w-3xl space-y-10 px-6 py-10">
      <section>
        <h1 className="text-2xl font-semibold tracking-tight">Settings {saved && <Badge tone="final">saved</Badge>}</h1>
        <p className="mt-1 text-sm text-ink-400">API keys live in <code className="text-ink-300">.env.local</code> (see .env.example); restart the dev server after changing them.</p>
      </section>

      <section>
        <Label>AI for planning & SceneScript</Label>
        <div className="space-y-2">
          {[{ id: "auto", name: "Auto", ok: true, detail: `currently using: ${s.active}` }, ...s.backends].map((b) => (
            <label key={b.id} className="flex cursor-pointer items-center gap-3 rounded-md border border-ink-700 p-3 hover:border-ink-500">
              <input type="radio" name="backend" checked={backend === b.id} onChange={() => save({ "ai.backend": b.id })} className="accent-[#4cc9f0]" />
              <span className="flex-1 text-sm">{b.name}</span>
              <span className="text-xs text-ink-400">{b.detail}</span>
              {b.id !== "auto" && (b.ok ? <Badge tone="final">available</Badge> : <Badge tone="error">unavailable</Badge>)}
            </label>
          ))}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <div>
            <Label hint="e.g. sonnet, opus">Claude Code model</Label>
            <Input defaultValue={s.settings["ai.model.claude-code"] ?? ""} placeholder="(CLI default)" onBlur={(e) => save({ "ai.model.claude-code": e.target.value })} />
          </div>
          <div>
            <Label hint="API model id">Anthropic API model</Label>
            <Input defaultValue={s.settings["ai.model.anthropic-api"] ?? ""} placeholder="claude-sonnet-5-5" onBlur={(e) => save({ "ai.model.anthropic-api": e.target.value })} />
          </div>
        </div>
        <p className="mt-2 text-xs text-ink-400">Claude Code runs as <code className="text-ink-300">claude -p --output-format json --tools &quot;&quot;</code> using your existing login. No API key needed.</p>
      </section>

      <section>
        <Label hint="remote API jobs run in parallel; the local animatic always uses 2">Parallel video generations</Label>
        <Input type="number" min={1} max={64} defaultValue={s.settings["video.concurrency"] ?? "8"} className="w-32" onBlur={(e) => save({ "video.concurrency": String(Math.max(1, Math.min(64, Number(e.target.value) || 8))) })} />
        <p className="mt-1 text-xs text-ink-400">Each shot is one job; fal/Runway mostly wait on the provider, so 8–16 is fine. Lower it if you hit your provider&apos;s rate limit (those are retried automatically).</p>
      </section>

      <section>
        <Label>Video models</Label>
        <div className="space-y-2">
          {s.providers.map((p) => (
            <div key={p.id} className="rounded-md border border-ink-700 p-3">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium">{p.name}</span>
                {p.configured ? <Badge tone="final">ready</Badge> : <Badge tone="warn">dry run</Badge>}
                {s.settings["video.provider"] === p.id ? <Badge>default</Badge> : <Button size="sm" variant="ghost" className="ml-auto" onClick={() => save({ "video.provider": p.id })}>Make default</Button>}
              </div>
              <p className="mt-1 text-xs text-ink-400">{p.blurb}</p>
              {p.env.length > 0 && <p className="mt-1 font-mono text-[11px] text-ink-300">{p.env.join("  ")}</p>}
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}
