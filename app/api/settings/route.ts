import { NextResponse } from "next/server";
import { settings } from "@/lib/db";
import { BACKENDS, activeBackend } from "@/lib/ai/backends";
import { PROVIDERS } from "@/lib/video/providers";
import { DEFAULT_LOOK } from "@/lib/video/jobs";
import { TTS_MODELS, DEFAULT_TTS, DEFAULT_VOICE, DEFAULT_VOICE_STYLE, ttsConfigured } from "@/lib/video/narrate";
import { DEFAULT_POLISH_PROMPT, IMAGE_MODELS, DEFAULT_IMAGE_MODEL, polishConfigured } from "@/lib/video/stylize";

export async function GET() {
  const backends = await Promise.all(BACKENDS.map(async (b) => ({ id: b.id, name: b.name, ...(await b.available()) })));
  return NextResponse.json({
    settings: settings.all(),
    backends,
    active: (await activeBackend()).id,
    defaultLook: DEFAULT_LOOK,
    tts: { configured: ttsConfigured(), models: TTS_MODELS, defaultModel: DEFAULT_TTS, defaultVoice: DEFAULT_VOICE, defaultStyle: DEFAULT_VOICE_STYLE },
    polish: { configured: polishConfigured(), defaultPrompt: DEFAULT_POLISH_PROMPT, models: IMAGE_MODELS, defaultModel: DEFAULT_IMAGE_MODEL },
    providers: PROVIDERS.map((p) => ({ id: p.id, name: p.name, blurb: p.blurb, env: p.env, configured: p.configured(), models: p.models })),
  });
}

export async function POST(req: Request) {
  const b = (await req.json()) as Record<string, unknown>;
  // only the app's own setting keys; values are length-capped (model ids are validated again where they are used)
  const KEY = /^(ai\.(backend|model\.[a-z-]+)|video\.[A-Za-z]+|short\.[A-Za-z]+|render\.[A-Za-z]+)$/;
  for (const [k, v] of Object.entries(b)) if (KEY.test(k)) settings.set(k, String(v).slice(0, 4000));
  return NextResponse.json(settings.all());
}
