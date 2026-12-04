// Narration: text-to-speech on fal, so shorts (and later the long video) have a real voice-over track.
import path from "node:path";
import { download, jsonRetry, PermanentError, poll } from "./providers";
import { absPath } from "../media";

export const TTS_MODELS = [
  { id: "google/gemini-3.8-flash-tts", label: "Gemini 3.8 Flash TTS (~$0.05 / 1k chars)", voices: ["Puck", "Kore", "Zephyr", "Aoede", "Charon", "Fenrir", "Leda", "Orus", "Callirrhoe", "Autonoe", "Enceladus", "Iapetus", "Umbriel", "Algieba", "Despina", "Erinome", "Laomedeia", "Achernar", "Rasalgethi", "Sulafat"] },
  { id: "elevenlabs/tts/eleven-v4", label: "ElevenLabs Eleven v4 (~$0.08 / 1k chars)", voices: ["Rachel", "Aria", "Sarah", "Laura", "Charlotte", "Alice", "Matilda", "Lily", "Jessica", "Roger", "Charlie", "George", "Callum", "River", "Liam", "Will", "Eric", "Chris", "Brian", "Daniel", "Bill"] },
];
export const DEFAULT_TTS = process.env.FAL_TTS_MODEL || TTS_MODELS[0].id;
export const DEFAULT_VOICE = "Puck";
export const DEFAULT_VOICE_STYLE =
  "Warm, upbeat, curious narrator for a family science explainer channel. Clear, friendly and energetic, with natural pauses — never rushed, never robotic.";

export function ttsConfigured() { return !!process.env.FAL_KEY; }

/** Synthesize `text`; returns the absolute path of the saved audio file. Cached: an existing file is reused. */
export async function tts(opts: { text: string; outRel: string; model?: string; voice?: string; style?: string; signal?: AbortSignal }): Promise<string> {
  const model = opts.model || DEFAULT_TTS;
  const isEleven = model.startsWith("elevenlabs/");
  const known = TTS_MODELS.find((m) => m.id === model);
  const voice = opts.voice && (!known || known.voices.includes(opts.voice)) ? opts.voice : known?.voices[0];
  const body: Record<string, unknown> = isEleven
    ? { text: opts.text, voice: voice ?? "Rachel", stability: 0.4 }
    : { prompt: opts.text, voice: voice ?? DEFAULT_VOICE, style_instructions: opts.style || DEFAULT_VOICE_STYLE };
  const headers = { Authorization: `Key ${process.env.FAL_KEY}`, "Content-Type": "application/json" };
  const base = process.env.FAL_QUEUE_URL || "https://queue.fal.run";
  const sub = await jsonRetry("fal tts", `${base}/${model}`, { method: "POST", headers, body: JSON.stringify(body), signal: opts.signal });
  await poll(async () => {
    const s = await jsonRetry("fal tts status", sub.status_url, { headers, signal: opts.signal });
    if (s.status === "FAILED" || s.error) throw new PermanentError(`fal tts failed: ${JSON.stringify(s).slice(0, 300)}`);
    return s.status === "COMPLETED" ? s : null;
  }, () => {}, opts.signal, 5);
  const out = await jsonRetry("fal tts result", sub.response_url, { headers, signal: opts.signal });
  const url = out.audio?.url;
  if (!url) throw new PermanentError(`fal tts returned no audio: ${JSON.stringify(out).slice(0, 300)}`);
  const ext = path.extname(new URL(url).pathname) || (isEleven ? ".mp3" : ".wav");
  const file = absPath(opts.outRel.replace(/\.\w+$/, ext));
  await download(url, file);
  return file;
}
