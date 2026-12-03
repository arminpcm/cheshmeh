import { parseScene } from "../scene/parse";
import { SCENESCRIPT_SPEC, SAMPLE_SCENE } from "../scene/spec";
import { activeBackend, type LLMBackend } from "./backends";
import { mockPlan, mockSceneCode } from "./mock";

export interface PlannedShot { narrative: string; camera_notes: string; duration_seconds: number }
export interface PlanResult { title: string; style_bible: string; shots: PlannedShot[] }

const SYSTEM = `You are the previsualization engine of a storyboard tool for educational and kids' YouTube videos.
You plan videos as sequences of hard-cut ~10 second shots and write each shot as SceneScript, a compact
low-poly scene language. You answer with exactly the requested output format and nothing else.`;

function extractJson<T>(text: string): T {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fence ? fence[1] : text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  return JSON.parse(body) as T;
}
function extractScene(text: string): string {
  const fence = text.match(/```(?:scene|scenescript|txt|text)?\s*([\s\S]*?)```/);
  return (fence ? fence[1] : text).trim() + "\n";
}

export async function planShots(input: { prompt: string; style: string; shotCount: number; shotSeconds: number }): Promise<PlanResult & { backend: string }> {
  const be = await activeBackend();
  if (be.id === "mock") return { ...mockPlan(input.prompt, input.style, input.shotCount, input.shotSeconds), backend: be.id };
  const prompt = `Plan a video.

CONCEPT: ${input.prompt}
STYLE / VIBE: ${input.style || "(choose something fitting: bright, friendly, clear)"}
NUMBER OF SHOTS: exactly ${input.shotCount}, each about ${input.shotSeconds}s (shots are hard cuts; each shot is one clear visual beat).

Write a strong narrative arc: hook in shot 1, build understanding step by step, payoff, recap, outro.
Each shot's "narrative" is 1–3 sentences: what we SEE happen from start → middle → end of the shot, plus the voice-over line in quotes.
Also write a "style_bible": SceneScript lines (see spec) fixing the palette (sky, ground, sun/amb) and every recurring
character/prop with exact colors, e.g. "guide char c=#ef476f c2=#ffcda8 c3=#3d2b1f". Shots will copy these lines verbatim for consistency.

SceneScript spec for reference:
${SCENESCRIPT_SPEC}

Respond with ONLY a JSON object:
{"title": string, "style_bible": string, "shots": [{"narrative": string, "camera_notes": "static | push-in | pull-out | pan left | pan right | orbit | tilt up | low angle | ...", "duration_seconds": number}]}`;
  const out = await be.complete(SYSTEM, prompt);
  const j = extractJson<PlanResult>(out);
  if (!Array.isArray(j.shots) || !j.shots.length) throw new Error("Planner returned no shots");
  return {
    title: j.title || input.prompt.slice(0, 60),
    style_bible: j.style_bible || "",
    shots: j.shots.map((s) => ({ narrative: s.narrative ?? "", camera_notes: s.camera_notes ?? "", duration_seconds: Number(s.duration_seconds) || input.shotSeconds })),
    backend: be.id,
  };
}

async function sceneWithRepair(be: LLMBackend, prompt: string): Promise<string> {
  let code = extractScene(await be.complete(SYSTEM, prompt));
  let errs = parseScene(code).errors;
  if (errs.length) {
    const fix = `${prompt}\n\nYour previous answer:\n\`\`\`scene\n${code}\`\`\`\nhad these parse errors:\n${errs.map((e) => `line ${e.line}: ${e.message}`).join("\n")}\nReturn the corrected SceneScript only, in a \`\`\`scene block.`;
    code = extractScene(await be.complete(SYSTEM, fix));
    errs = parseScene(code).errors;
  }
  return code;
}

export async function writeShotCode(ctx: {
  conceptTitle: string; style: string; styleBible: string; aspect: string;
  shot: { narrative: string; camera_notes: string; duration_seconds: number }; index: number; total: number;
  prevNarrative?: string; nextNarrative?: string;
}): Promise<string> {
  const be = await activeBackend();
  if (be.id === "mock") return mockSceneCode(ctx.styleBible, ctx.shot, ctx.index);
  const prompt = `Write SceneScript for one shot.

VIDEO: "${ctx.conceptTitle}" — style: ${ctx.style || "bright, friendly low-poly"} — frame aspect ${ctx.aspect}
SHOT ${ctx.index + 1} of ${ctx.total} (${ctx.shot.duration_seconds}s, hard cut in and out)
NARRATIVE: ${ctx.shot.narrative}
CAMERA: ${ctx.shot.camera_notes || "your choice"}
${ctx.prevNarrative ? `PREVIOUS SHOT (context only): ${ctx.prevNarrative}\n` : ""}${ctx.nextNarrative ? `NEXT SHOT (context only): ${ctx.nextNarrative}\n` : ""}
STYLE BIBLE — copy these lines (same ids, same colors) whenever the entity appears; add p=/r= as needed:
${ctx.styleBible || "(none yet — choose a cohesive palette)"}

Rules: start/mid/end must tell the beat visually (use @mid/@end overrides for motion, camera moves, color or text changes).
Keep all important objects inside the camera view in all three keyframes. 4–16 objects. Use text labels sparingly
(short, big, readable). Comment the first line with a one-line summary.

SPEC:
${SCENESCRIPT_SPEC}
EXAMPLE:
\`\`\`scene
${SAMPLE_SCENE}\`\`\`

Return ONLY the SceneScript in a \`\`\`scene code block.`;
  return sceneWithRepair(be, prompt);
}

export async function reviseShot(ctx: {
  styleBible: string; narrative: string; camera_notes: string; code: string; instruction: string;
}): Promise<{ code: string; narrative: string; camera_notes: string }> {
  const be = await activeBackend();
  if (be.id === "mock") throw new Error("No AI backend available — install/log in to Claude Code or set ANTHROPIC_API_KEY (Settings).");
  const prompt = `Revise this shot according to the director's instruction.

INSTRUCTION: ${ctx.instruction}

CURRENT NARRATIVE: ${ctx.narrative}
CURRENT CAMERA NOTES: ${ctx.camera_notes}
STYLE BIBLE (keep consistent):
${ctx.styleBible}

CURRENT SCENESCRIPT:
\`\`\`scene
${ctx.code}\`\`\`

SPEC:
${SCENESCRIPT_SPEC}

Make the smallest change that fulfils the instruction; keep ids and everything else stable.
Respond with ONLY a JSON object: {"narrative": string, "camera_notes": string, "code": string}  (code = full revised SceneScript)`;
  const j = extractJson<{ narrative?: string; camera_notes?: string; code?: string }>(await be.complete(SYSTEM, prompt));
  let code = (j.code ?? ctx.code).trim() + "\n";
  if (parseScene(code).errors.length) code = await sceneWithRepair(be, `Fix this SceneScript so it parses. Keep its content.\nSPEC:\n${SCENESCRIPT_SPEC}\n\`\`\`scene\n${code}\`\`\`\nReturn ONLY SceneScript in a \`\`\`scene block.`);
  return { code, narrative: j.narrative ?? ctx.narrative, camera_notes: j.camera_notes ?? ctx.camera_notes };
}

/** Condense a shot into a standalone short-form script (hook → beat → payoff) for 9:16 shorts. */
export async function shortScript(ctx: { conceptTitle: string; narrative: string; seconds: number }): Promise<string> {
  const be = await activeBackend();
  if (be.id === "mock") return `${ctx.conceptTitle}: ${ctx.narrative} (standalone ${ctx.seconds}s short — hook, show, payoff.)`;
  return (await be.complete(SYSTEM, `Turn this storyboard shot into a standalone ${ctx.seconds}-second vertical short (YouTube Shorts / TikTok)
for the video "${ctx.conceptTitle}". It must work with no context: open with a 1-second hook, deliver the one idea, end on a payoff.
SHOT: ${ctx.narrative}
Respond with ONLY the video-generation prompt (max 120 words): visuals, motion, camera, mood, plus the voice-over line in quotes.`)).trim();
}

// ---------------------------------------------------------------- summary short
export interface ShortBeat { shot: number; seconds: number; caption: string; voiceover: string; prompt: string }
export interface ShortPlan { title: string; beats: ShortBeat[] }

/** Plan ONE vertical short (~30 s) that summarises the whole video, built from a handful of its shots. */
export async function planSummaryShort(ctx: { title: string; style: string; seconds: number; shots: { narrative: string }[] }): Promise<ShortPlan & { backend: string }> {
  const n = ctx.shots.length;
  const be = await activeBackend();
  let plan: ShortPlan;
  if (be.id === "mock" || n === 0) {
    const k = Math.max(1, Math.min(n, Math.round(ctx.seconds / 5)));
    plan = {
      title: ctx.title,
      beats: Array.from({ length: k }, (_, i) => {
        const s = ctx.shots[Math.round((i * (n - 1)) / Math.max(1, k - 1))];
        const vo = s?.narrative.match(/"([^"]+)"/)?.[1] ?? s?.narrative ?? "";
        return { shot: Math.round((i * (n - 1)) / Math.max(1, k - 1)) + 1, seconds: ctx.seconds / k, caption: vo.split(/\s+/).slice(0, 6).join(" "), voiceover: vo, prompt: s?.narrative ?? "" };
      }),
    };
  } else {
    const list = ctx.shots.map((s, i) => `${i + 1}. ${s.narrative.replace(/\s+/g, " ").slice(0, 260)}`).join("\n");
    const out = await be.complete(SYSTEM, `Create ONE ${ctx.seconds}-second vertical YouTube Short (9:16) that summarises this whole ${n}-shot video and makes people want to watch it.

VIDEO: "${ctx.title}"${ctx.style ? ` — style: ${ctx.style}` : ""}
SHOTS:
${list}

Rules:
- 5 to 8 beats, played as hard cuts. Seconds per beat between 3 and 7; all beats must sum to exactly ${ctx.seconds}.
- Beat 1 is the HOOK: the most surprising or visually striking moment, with a question or bold claim (first 2 seconds decide if people keep watching).
- Then the key steps of the story IN ORDER, one beat each, skipping minor ones.
- Last beat: payoff + "Full video on the channel".
- "shot": the 1-based number of the shot whose visuals this beat uses (the most visual moment for that step).
- "caption": on-screen text, max 6 words, punchy. "voiceover": one short spoken line. "prompt": what moves on screen in this beat (for a video model), one sentence.

Respond with ONLY JSON: {"title": string, "beats": [{"shot": number, "seconds": number, "caption": string, "voiceover": string, "prompt": string}]}`);
    plan = extractJson<ShortPlan>(out);
  }
  // sanitise: valid shots, ≥3 s each, durations summing to the target
  const beats = (plan.beats ?? []).filter((b) => b && Number.isFinite(Number(b.shot))).slice(0, 10)
    .map((b) => ({ ...b, shot: Math.min(n, Math.max(1, Math.round(Number(b.shot)))), seconds: Math.max(3, Number(b.seconds) || 4), caption: String(b.caption ?? ""), voiceover: String(b.voiceover ?? ""), prompt: String(b.prompt ?? "") }));
  if (!beats.length) throw new Error("Short planner returned no beats");
  const sum = beats.reduce((a, b) => a + b.seconds, 0);
  beats.forEach((b) => (b.seconds = Math.max(3, Math.round(((b.seconds * ctx.seconds) / sum) * 10) / 10)));
  return { title: plan.title || ctx.title, beats, backend: be.id };
}
