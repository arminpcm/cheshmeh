// Shot-level services shared by API routes: keyframe rendering, background AI code generation.
import { concepts, shots, versions, type Shot } from "./db";
import { saveMedia } from "./media";
import { renderKeyframes } from "./render";
import { settings } from "./db";
import { writeShotCode } from "./ai/tasks";

export async function renderShot(shotId: string, label = "render"): Promise<Shot> {
  const shot = shots.get(shotId);
  if (!shot) throw new Error("shot not found");
  const concept = concepts.get(shot.concept_id)!;
  const frames = await renderKeyframes(shot.compact_code, concept.aspect, settings.get("render.renderer"));
  const stamp = Date.now();
  const urls = Object.fromEntries(
    Object.entries(frames).map(([f, buf]) => [f, saveMedia(`${concept.id}/${shot.id}/${stamp}-${f}.png`, buf)]),
  ) as Record<"start" | "mid" | "end", string>;
  const updated = shots.update(shotId, { start_frame_url: urls.start, mid_frame_url: urls.mid, end_frame_url: urls.end, rendered_code: shot.compact_code })!;
  versions.snapshot(updated, label);
  return updated;
}

// ---- tiny in-process job queue with limited concurrency (Claude Code processes are heavy) ----
type Task = () => Promise<void>;
const g = globalThis as unknown as { __aiQueue?: { running: number; q: Task[] } };
const Q = g.__aiQueue ?? (g.__aiQueue = { running: 0, q: [] });
const MAX = Number(process.env.AI_CONCURRENCY ?? 3);
function pump() {
  while (Q.running < MAX && Q.q.length) {
    const t = Q.q.shift()!;
    Q.running++;
    t().catch(() => {}).finally(() => { Q.running--; pump(); });
  }
}
export function enqueue(t: Task) { Q.q.push(t); pump(); }

export function queueShotCode(shotId: string) {
  shots.update(shotId, { ai_status: "working", ai_error: null });
  enqueue(async () => {
    const shot = shots.get(shotId);
    if (!shot) return;
    const c = concepts.get(shot.concept_id)!;
    const all = shots.byConcept(c.id);
    const i = all.findIndex((s) => s.id === shotId);
    try {
      const code = await writeShotCode({
        conceptTitle: c.title, style: c.style, styleBible: c.style_bible, aspect: c.aspect,
        shot, index: i, total: all.length, prevNarrative: all[i - 1]?.narrative, nextNarrative: all[i + 1]?.narrative,
      });
      shots.update(shotId, { compact_code: code, ai_status: "idle", ai_error: null });
      await renderShot(shotId, "ai: generated");
    } catch (e) {
      shots.update(shotId, { ai_status: "error", ai_error: (e as Error).message });
    }
  });
}
