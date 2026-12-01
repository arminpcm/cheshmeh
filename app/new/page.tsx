"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, Button, Input, Label, Select, Spinner, Textarea } from "@/components/ui";

const STYLES = ["Bright low-poly kids cartoon, chunky shapes, warm sun", "Clean explainer, pastel palette, soft light", "Moody documentary, dusk lighting, fog", "Playful science lab, saturated primaries"];

export default function NewConcept() {
  const router = useRouter();
  const [prompt, setPrompt] = useState("");
  const [style, setStyle] = useState("");
  const [minutes, setMinutes] = useState(1);
  const [shotSeconds, setShotSeconds] = useState(10);
  const [aspect, setAspect] = useState("16:9");
  const [busy, setBusy] = useState(false);
  const [backend, setBackend] = useState<string>("");
  useEffect(() => { api<{ active: string }>("/api/settings").then((s) => setBackend(s.active)); }, []);
  const shotCount = Math.max(1, Math.round((minutes * 60) / shotSeconds));

  async function create(mode: "plan" | "blank") {
    setBusy(true);
    const c = await api<{ id: string }>("/api/concepts", { method: "POST", json: { prompt, style, targetDuration: minutes * 60, shotSeconds, shotCount, aspect, mode } });
    router.push(`/concepts/${c.id}`);
  }

  return (
    <main className="mx-auto max-w-3xl px-6 py-12">
      <h1 className="text-3xl font-semibold tracking-tight">What&apos;s the video about?</h1>
      <p className="mt-2 text-ink-400">Describe the topic, characters and vibe. The planner breaks it into ~{shotSeconds}s shots and blocks each one out as editable SceneScript.</p>
      <Textarea autoFocus rows={7} value={prompt} onChange={(e) => setPrompt(e.target.value)} className="mt-6 text-base leading-relaxed"
        placeholder="e.g. Why is the sky blue? A curious kid named Mia and her robot friend Bolt shrink down and ride a sunbeam through the atmosphere, watching blue light bounce around…" />
      <div className="mt-6 grid gap-5 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Label>Style / vibe</Label>
          <Input value={style} onChange={(e) => setStyle(e.target.value)} placeholder="Bright low-poly kids cartoon…" />
          <div className="mt-2 flex flex-wrap gap-1.5">
            {STYLES.map((s) => <button key={s} onClick={() => setStyle(s)} className="rounded-full border border-ink-700 px-2.5 py-1 text-xs text-ink-300 hover:border-ink-500 hover:text-ink-100">{s}</button>)}
          </div>
        </div>
        <div>
          <Label hint={`${minutes} min`}>Target length</Label>
          <input type="range" min={0.5} max={12} step={0.5} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} className="w-full accent-[#f5b841]" />
        </div>
        <div>
          <Label hint={`${shotSeconds}s`}>Shot length</Label>
          <input type="range" min={4} max={15} step={1} value={shotSeconds} onChange={(e) => setShotSeconds(Number(e.target.value))} className="w-full accent-[#f5b841]" />
        </div>
        <div>
          <Label>Aspect (long version)</Label>
          <Select value={aspect} onChange={(e) => setAspect(e.target.value)} className="w-full">
            <option value="16:9">16:9 landscape</option>
            <option value="9:16">9:16 vertical</option>
          </Select>
        </div>
        <div className="flex items-end text-sm text-ink-300">
          <span><b className="text-ink-100">{shotCount}</b> shots · {Math.round(shotCount * shotSeconds / 6) / 10} min</span>
        </div>
      </div>
      <div className="mt-8 flex items-center gap-3">
        <Button variant="primary" size="lg" disabled={!prompt.trim() || busy} onClick={() => create("plan")}>
          {busy ? <Spinner /> : null} Generate shot plan
        </Button>
        <Button variant="ghost" size="lg" disabled={busy} onClick={() => create("blank")}>Start blank</Button>
        <span className="ml-auto text-xs text-ink-400">Planner: <b className="text-ink-300">{backend || "…"}</b></span>
      </div>
      {shotCount > 24 && <p className="mt-3 text-xs text-reel">Heads-up: {shotCount} shots means {shotCount} Claude calls to block out scenes. They run in the background a few at a time.</p>}
    </main>
  );
}
