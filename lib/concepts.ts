import { concepts, shots } from "./db";
import { planShots } from "./ai/tasks";
import { queueShotCode } from "./shots";

/** Background: plan shots for a concept with the active AI backend, then write SceneScript for each shot. */
export async function planConcept(conceptId: string, input: { prompt: string; style: string; shotCount: number; shotSeconds: number }) {
  try {
    const plan = await planShots(input);
    const c = concepts.get(conceptId);
    if (!c) return;
    concepts.update(conceptId, { title: c.title || plan.title, style_bible: plan.style_bible, status: "draft" });
    const created = plan.shots.map((s, i) =>
      shots.create({ concept_id: conceptId, ord: i, narrative: s.narrative, camera_notes: s.camera_notes, duration_seconds: s.duration_seconds, transition: s.transition }));
    for (const s of created) queueShotCode(s.id);
  } catch (e) {
    concepts.update(conceptId, { status: "error", style_bible: `# planning failed: ${(e as Error).message}` });
  }
}
