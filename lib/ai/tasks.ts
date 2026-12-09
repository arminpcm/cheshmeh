import { parseScene } from "../scene/parse";
import { SCENESCRIPT_SPEC, SAMPLE_SCENE } from "../scene/spec";
import { activeBackend, type LLMBackend } from "./backends";
import { mockPlan, mockSceneCode } from "./mock";

export interface PlannedShot { narrative: string; camera_notes: string; duration_seconds: number; transition?: "continue" | "dissolve" | "cut" }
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
NUMBER OF SHOTS: exactly ${input.shotCount}, each about ${input.shotSeconds}s.
${input.shotSeconds >= 20
  ? `Each shot is ONE continuous ${input.shotSeconds}-second camera take rendered in a single video generation, so give it real development:
2–4 connected moments (what we see at the start, around the middle, and at the end), with the camera moving through the scene
(follow, push in, orbit, pan, rise up, dive into a cutaway). Narrative: 3–5 sentences, then 2–3 voice-over lines in quotes
(≈2.3 spoken words per second of shot).`
  : `Each shot is one clear visual beat. Narrative: 1–3 sentences (start → middle → end), plus the voice-over line in quotes.`}

Write a strong narrative arc: hook in shot 1, build understanding step by step, payoff, recap, outro.
The video should feel like one flowing film, not a slideshow. For each shot set "transition" = how it connects FROM the previous shot:
- "continue": same place and moment — the camera keeps moving and the action carries straight on (its first frame is the previous shot's last frame). Use it generously, whenever the story stays in one location.
- "dissolve": a soft crossfade to a new place or time.
- "cut": a deliberate hard cut (rare; for surprise or comedic beats). Shot 1 is always "cut".
When a shot will "continue", end the previous shot on a frame that naturally leads into it.
Do NOT depict human children (video/image models' safety filters often reject them): use the recurring cartoon cast,
animals or stylized adult characters instead, even if the concept mentions a kid.
Write each spoken line as VO: "…" — narration is recorded separately, so the narrative itself should describe only what we see.
Also write a "style_bible": SceneScript lines (see spec) fixing the palette (sky, ground, sun/amb) and every recurring
character/prop with exact colors, e.g. "guide char c=#ef476f c2=#ffcda8 c3=#3d2b1f". Shots will copy these lines verbatim for consistency.

SceneScript spec for reference:
${SCENESCRIPT_SPEC}

Respond with ONLY a JSON object:
{"title": string, "style_bible": string, "shots": [{"narrative": string, "camera_notes": "static | push-in | pull-out | pan left | pan right | orbit | tilt up | low angle | follow | ...", "duration_seconds": number, "transition": "continue" | "dissolve" | "cut"}]}`;
  const out = await be.complete(SYSTEM, prompt);
  const j = extractJson<PlanResult>(out);
  if (!Array.isArray(j.shots) || !j.shots.length) throw new Error("Planner returned no shots");
  return {
    title: j.title || input.prompt.slice(0, 60),
    style_bible: j.style_bible || "",
    shots: j.shots.map((s, i) => ({
      narrative: s.narrative ?? "", camera_notes: s.camera_notes ?? "", duration_seconds: Number(s.duration_seconds) || input.shotSeconds,
      transition: i === 0 ? "cut" : (["continue", "dissolve", "cut"].includes(String(s.transition)) ? s.transition : "dissolve"),
    })),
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
export interface ShortPlan { title: string; cast: string; beats: ShortBeat[] }

/**
 * Plan ONE vertical short (~30 s) that tells the whole video as a single connected mini-story.
 * Beats are whole seconds (they become Kling multi-shot segments) and flow into each other; the voiceover lines
 * together form one narration script (~2.3 words per second) read by a single TTS voice.
 */
export async function planSummaryShort(ctx: { title: string; style: string; seconds: number; brief: string; shots: { narrative: string }[] }): Promise<ShortPlan & { backend: string }> {
  const n = ctx.shots.length;
  const be = await activeBackend();
  let plan: ShortPlan;
  if (be.id === "mock" || n === 0) {
    const k = Math.max(1, Math.min(n, Math.round(ctx.seconds / 5)));
    plan = {
      title: ctx.title, cast: "",
      beats: Array.from({ length: k }, (_, i) => {
        const idx = Math.round((i * (n - 1)) / Math.max(1, k - 1));
        const s = ctx.shots[idx];
        const vo = s?.narrative.match(/"([^"]+)"/)?.[1] ?? s?.narrative ?? "";
        return { shot: idx + 1, seconds: ctx.seconds / k, caption: vo.split(/\s+/).slice(0, 6).join(" "), voiceover: vo, prompt: s?.narrative ?? "" };
      }),
    };
  } else {
    const list = ctx.shots.map((s, i) => `${i + 1}. ${s.narrative.replace(/\s+/g, " ").slice(0, 260)}`).join("\n");
    const words = Math.round(ctx.seconds * 2.3);
    const out = await be.complete(SYSTEM, `Write ONE ${ctx.seconds}-second vertical YouTube Short (9:16) that tells the story of this whole ${n}-shot video and makes people want to watch the full version.

VIDEO: "${ctx.title}"${ctx.style ? ` — style: ${ctx.style}` : ""}
ORIGINAL BRIEF (cast, tone): ${ctx.brief.replace(/\s+/g, " ").slice(0, 1500)}
SHOTS:
${list}

It will be generated as ONE continuous multi-shot video, so it must feel like a single flowing mini-story, NOT a slideshow of separate clips:
- 4 to 6 beats. "seconds" are WHOLE numbers between 3 and 8 and must add up to exactly ${ctx.seconds}.
- Beat 1 is the HOOK (most surprising or visual moment + a question or bold claim). Then the key steps IN ORDER. Last beat: payoff.
- Each beat's "prompt" must connect to the previous one: carry the same characters through, and describe how we get there (camera follows, pushes in, pans across, match cut on motion). Describe characters by appearance every time, exactly as in "cast". Rich, cinematic, stylized 3D animation; no on-screen text.
- "shot": the 1-based number of the storyboard shot that best matches this beat (beat 1's shot gives the opening frame).
- "voiceover": the narration spoken during that beat. All voiceover lines together are ONE natural, conversational narration of about ${words} words (≈2.3 words per second; at most ${Math.round(words * 1.1)}). The last line ends with a nudge to watch the full video.
- "caption": max 5 punchy words shown on screen during that beat.
- "cast": describe every recurring character's look precisely (colors, clothing, shape) so they stay identical across beats — at most 300 characters.
- LENGTH LIMIT: each "prompt" must be at most 380 characters (the video model rejects longer shot prompts). Be vivid but tight.
- Never call the look "low-poly" or "blocky": it is a polished, dimensional, stylized 3D animated film.

Respond with ONLY JSON: {"title": string, "cast": string, "beats": [{"shot": number, "seconds": number, "caption": string, "voiceover": string, "prompt": string}]}`);
    plan = extractJson<ShortPlan>(out);
  }
  const beats = (plan.beats ?? []).filter((b) => b && Number.isFinite(Number(b.shot))).slice(0, 8)
    .map((b) => ({ shot: Math.min(n, Math.max(1, Math.round(Number(b.shot)))), seconds: Math.max(3, Number(b.seconds) || 5), caption: String(b.caption ?? ""), voiceover: String(b.voiceover ?? ""), prompt: String(b.prompt ?? "") }));
  if (!beats.length) throw new Error("Short planner returned no beats");
  // whole seconds, each ≥ 3, summing exactly to the target
  const sum = beats.reduce((a, b) => a + b.seconds, 0);
  beats.forEach((b) => (b.seconds = Math.max(3, Math.round((b.seconds * ctx.seconds) / sum))));
  let diff = ctx.seconds - beats.reduce((a, b) => a + b.seconds, 0);
  for (let k = 0; diff !== 0 && k < 200; k++) {
    const b = beats[k % beats.length];
    if (diff > 0) { b.seconds++; diff--; } else if (b.seconds > 3) { b.seconds--; diff++; }
  }
  return { title: plan.title || ctx.title, cast: String(plan.cast ?? ""), beats, backend: be.id };
}

/**
 * Rewrite video-model prompts that exceed `max` characters so they fit WITHOUT losing meaning: Claude keeps the
 * action, the camera movement, the connection to the previous beat and each character's key look. Returns one
 * prompt per input (unchanged if it already fits). Falls back to null for an item if no AI backend is available.
 */
export async function condensePrompts(items: { prompt: string; context?: string }[], max: number, cast: string): Promise<(string | null)[]> {
  const need = items.map((it, i) => ({ ...it, i })).filter((it) => it.prompt.length > max);
  const out: (string | null)[] = items.map((it) => (it.prompt.length <= max ? it.prompt : null));
  if (!need.length) return out;
  const be = await activeBackend();
  if (be.id === "mock") return out;
  const target = Math.floor(max * 0.88); // leave headroom: models count characters slightly differently
  const ask = async (list: typeof need, limit: number) => {
    const res = await be.complete(SYSTEM, `Rewrite each video-generation shot prompt below so it is AT MOST ${limit} characters (count carefully), without losing meaning.
Keep, in this order of priority: (1) what happens / the action, (2) camera movement and how it connects to the previous shot, (3) each character's key look (use short tags from the cast, e.g. "Drip (glossy black droplet, white eyes)"), (4) mood/lighting. Drop filler words, repetition and style boilerplate (style is set elsewhere). Never say "low-poly". Plain prose, no lists.

CAST: ${cast}

PROMPTS:
${list.map((it, k) => `${k + 1}. (${it.prompt.length} chars) ${it.prompt}`).join("\n")}

Respond with ONLY a JSON array of ${list.length} strings, in the same order.`);
    try {
      const arr = JSON.parse(res.slice(res.indexOf("["), res.lastIndexOf("]") + 1));
      return Array.isArray(arr) ? arr.map(String) : [];
    } catch { return []; }
  };
  let rewritten = await ask(need, target);
  need.forEach((it, k) => { const r = (rewritten[k] ?? "").trim(); if (r && r.length <= max) out[it.i] = r; });
  // one stricter pass for any that are still too long
  const still = need.filter((it) => out[it.i] === null);
  if (still.length) {
    rewritten = await ask(still, Math.floor(max * 0.7));
    still.forEach((it, k) => { const r = (rewritten[k] ?? "").trim(); if (r && r.length <= max) out[it.i] = r; });
  }
  return out;
}

/** Does this error come from a provider's content filter (often a false positive on harmless kids' content)? */
export function isModerationError(e: unknown): boolean {
  return /content_policy|content checker|flagged|moderat|safety (check|filter)|nsfw/i.test(String((e as Error)?.message ?? e));
}

/**
 * Rewrite a scene/video prompt so it passes strict automated content filters, keeping the visuals.
 * Used only after a provider rejected the original as flagged content.
 */
export async function rephraseForModeration(text: string, maxChars: number): Promise<string> {
  const basic = (t: string) => t
    .replace(/VO[^:]*:\s*"[^"]*"/g, "").replace(/"[^"]*"/g, "")              // spoken lines aren't visual
    .replace(/\b(kids?|child(ren)?|boy|girl|toddler|baby|teen(ager)?)\b/gi, "young cartoon explorer")
    .replace(/\b(shoot|shot|blast|bomb|explod\w*|kill\w*|dies?|dead|blood\w*|gun|weapon|naked|bare)\b/gi, "")
    .replace(/\s+/g, " ").trim().slice(0, maxChars);
  const be = await activeBackend();
  if (be.id === "mock") return basic(text);
  try {
    const out = await be.complete(SYSTEM, `An image/video generator's automated content filter wrongly flagged this harmless educational scene description.
Rewrite it so it passes a strict filter while keeping the same picture: places, objects, colors, camera movement, and characters
(describe characters as stylized cartoon figures; refer to any child as "a young cartoon explorer"; never mention ages, bodies, skin,
faces in close-up, weapons, violence, explosions or danger words). Drop spoken dialogue/voice-over. At most ${maxChars} characters.

TEXT:
${text}

Respond with ONLY the rewritten description.`);
    const r = out.replace(/^["'`\s]+|["'`\s]+$/g, "").trim();
    return r && r.length <= maxChars ? r : basic(r || text);
  } catch {
    return basic(text);
  }
}
