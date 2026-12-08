# ShotForge: AI storyboard → video pipeline (runs locally)

You type a prompt and get a board of ~10-second shots. Each shot is written as **SceneScript**, a compact,
editable scene format. You block shots visually (or ask Claude to change them), lock three low-poly keyframes
per shot, then generate a long video (stitched segments) and standalone vertical shorts with the video model
of your choice.

## Quick start

```bash
npm install          # needs Node 20+; ffmpeg on PATH for video output
cp .env.example .env.local   # optional: video API keys
npm run dev          # http://localhost:3000
```

* **AI:** by default ShotForge uses the **Claude Code CLI** you already have logged in. It runs
  `claude -p --output-format json --tools ""`, so no API key is needed. Fallbacks are `ANTHROPIC_API_KEY`
  or offline templates. You can switch in **Settings**.
* **Video:** *Local animatic* (SceneScript → mp4 via ffmpeg) always works. Runway, Google Veo, fal.ai (Kling)
  and Luma are called for real when their keys are set. Without a key they run as a **dry run**: the exact
  request plus keyframe PNGs are saved, so you can inspect them before spending credits.
* **Data:** SQLite + media files live in `./data` (override with `SHOTFORGE_DATA_DIR`).

## Workflow

1. **New concept** (default 9 min with 30s shots: each shot is one continuous Kling 4.0 take, 30s being the most it makes in one generation): enter the prompt, style, length and shot length. Claude plans the arc and a *style bible*
   (palette + recurring cast as SceneScript lines), then writes every shot in the background, a few at a time.
2. **Shot editor:**
   * Viewport: click to select. Drag to move on the ground, shift-drag to lift, alt-drag to turn,
     ctrl to snap. Drag empty space to orbit the camera; scroll to dolly.
   * Start / Mid / End tabs (keys 1/2/3). Edits made on Mid or End become `@mid` / `@end` overrides;
     the scrubber and ▶ (space) preview the interpolated motion live.
   * Scene tab: outliner and inspector with draggable number fields and color pickers. Code tab: the
     SceneScript itself. History tab: every render and AI edit, restorable. Bible tab: shared cast and palette.
   * ✦ **Edit with Claude** for instructions like "make her wave at the end and push the camera in".
     **Write from narrative** rewrites the whole scene.
   * **Regenerate keyframes** renders the start/mid/end PNGs on the server. **Mark shot final** marks the shot
     done; the header shows *X / Y final*.
3. **Generate:** pick a provider and model.
   * **Polish keyframes (default on):** video models use keyframes as the literal frames, so each blocky keyframe is first redrawn as a finished 3D still by an image-edit model on fal (FLUX 3 Edit, ~$0.02/frame). The start frame is the style anchor for the shot's other frames. Use **✦ Preview 3D** on a shot to check the look before generating video.
   * **Long:** one segment per shot. With "start→mid→end" each shot becomes two clips (start→mid,
     mid→end), so all three keyframes guide the motion. Then **Stitch** concatenates the shots in order.
   * **Shorts:** makes one vertical short (30s by default) for the whole video. Claude writes a connected mini-story: 4–6 beats (hook, key steps, payoff) plus a narration script of about 2.3 words per second. In **Continuous story** mode (the default), Kling 4.0 renders it as **one multi-shot generation** with per-beat prompts and a polished opening frame. Shorts longer than 30s chain from the previous clip's real last frame. **Remix** instead cuts beats from finished long clips (free, but choppier). Captions are timed to each beat. The narration is made with TTS on fal (Gemini 3.8 Flash TTS by default, or ElevenLabs v4) and mixed over the model's own sound at low volume.
     beat into hook → idea → payoff, and the keyframes are re-rendered vertically from the same SceneScript.

## Smooth long videos

* **Long shots:** with Kling 4.0 each shot (up to 30s) is a single generation, guided by its start and end keyframes plus an in-between keyframe about every 8 seconds.
* **Shot transitions:** the planner marks how each shot connects to the previous one, and you can change it in the shot editor:
  * **continue:** same place and moment. With **Continuity** on (the default), the shot starts from the previous shot's *real last frame*, so the camera carries straight through. These shots wait for the shot before them to finish.
  * **dissolve:** a 0.6s crossfade of both picture and sound.
  * **cut:** a hard cut.
* **Stitch** applies these per shot (continue → a seamless 0.15s blend), or you can choose all dissolves or all cuts.

## Security (local app)

* The server listens on **127.0.0.1 only** (`npm run dev` / `npm start`), so other devices on your network can't reach it. To expose it on purpose, change `-H` in package.json and add the hostname to `SHOTFORGE_ALLOWED_HOSTS`.
* `proxy.ts` only serves localhost host names, which blocks DNS rebinding. It refuses cross-site or cross-origin API calls and requires JSON request bodies, so a web page you visit can't trigger paid generations or change data.
* Media paths are confined to `data/media/`. Model and voice ids are validated before they are used in CLI arguments or provider URLs. Settings accept only known keys.
* Provider API keys live only in `.env.local` (gitignored). They are never written to job files, and they aren't passed to the Claude Code subprocess.
* Clickjacking and MIME-sniffing headers are set in `next.config.ts`.

## Reliability

* **Parallelism:** remote providers run 8 shots at once by default (Settings → *Parallel video generations*). The local animatic runs 2 at a time because it uses your CPU.
* **Tracking:** every clip of every job is a row in `video_segments` with its status, provider request IDs, output file, attempts and error. `generated_videos` holds the job status and attempt count.
* **Automatic retries:** network errors, HTTP 429 and 5xx responses are retried with backoff, and polling tolerates temporary outages. Jobs that fail for such transient reasons are re-queued up to 2 times. A provider-reported failure (bad request, content filter) is not retried automatically.
* **Manual retry:** use **Retry** on a job or **Retry failed** for all failed and cancelled shots. A retry reuses finished clips and polished keyframes, and keeps polling a provider request that was still running, so nothing is paid for twice.
* **Restart-safe:** `instrumentation.ts` resumes queued and running jobs when the server starts. Accepted provider requests continue to be polled, not resubmitted.
* **Cancel all** stops every job and cancels it on fal and Runway as well.
* `FAL_QUEUE_URL` can point the fal adapters at a local fake server for testing.

## SceneScript (the source of truth)

```
sky c=#8ecae6 c2=#e0fbfc fog=0.01
ground c=#90be6d
cam p=0,2.6,9 at=0,1,0 fov=42
kid char p=-3,0,1 r=0,30,0 c=#ef476f c2=#ffcda8 c3=#3d2b1f
pot cyl p=1,0.3,0.5 s=0.8,0.6,0.8 c=#bc6c25
pot.soil cyl p=0,0.45,0 s=0.9,0.1,0.9 c=#582f0e     # dotted id = child of "pot"
title text "How do plants grow?" p=0,3.4,0 s=0.55 c=#fff

@mid kid p=-1.2,0,1 ra=60
@end kid p=-0.6,0,1.2 la=150 ra=150
@end cam p=0.5,1.9,6.5 at=0.5,1.4,0
```

* One statement per line: `id shape key=value…`. Globals are `cam sun amb sky ground`.
* Primitives: `box sphere cyl cone pyramid plane torus text group`. Presets: `char` (posable arms and legs),
  `tree`, `cloud`.
* Lines without a prefix describe the **start** keyframe. `@mid` / `@end` lines override any property.
  Numbers and colors interpolate.
* A typical shot is 0.5–1 KB, which is much smaller than SVG for the same scene, easy for a model to write,
  and easy to diff. Because the code is the source of truth, the app can render **any** intermediate frame.
  That is how long shots are split for models capped at 5–10s, and how shorts get vertical keyframes.

Full reference: `lib/scene/spec.ts`. It is also shown in the editor's Code tab and sent to Claude.

## Architecture & extension points

| Area | Where | How to extend |
|---|---|---|
| Scene format | `lib/scene/{parse,evaluate,edit}.ts` | Add shapes in `types.ts` and geometry in `meshes.ts` |
| Renderer (browser + server) | `lib/scene/render.ts` builds a depth-sorted draw list, painted via Canvas 2D | |
| Keyframe renderer registry | `lib/render/index.ts` | `registerRenderer({ id, render(code, t, size) })`, e.g. Three.js + headless Chrome |
| AI backends | `lib/ai/backends.ts` (Claude Code CLI, Anthropic API, offline) | Implement `LLMBackend` |
| AI prompts | `lib/ai/tasks.ts` (plan, write shot, revise, condense to short) | |
| Video providers | `lib/video/providers.ts` | Implement `VideoProvider` and append it to `PROVIDERS` |
| Jobs / stitching | `lib/video/jobs.ts`, `lib/video/ffmpeg.ts` | In-process queue, so no Redis is needed locally |
| Storage | `lib/media.ts` (local fs, served at `/api/media/…`) | Swap for S3 |
| DB | `lib/db.ts` (better-sqlite3): concepts, shots, shot_versions, generated_videos, settings | |

Provider notes:
* **Runway:** `gen4_turbo` takes the first frame only. The `veo3.1*` models through Runway take first + last.
* **Veo:** model ids change often. Set `VEO_MODEL` if the default 404s.
* **Luma:** needs public image URLs. Set `PUBLIC_BASE_URL` to a tunnel (e.g. ngrok) pointing at localhost:3000.
* **fal:** any fal image-to-video model id works if it accepts `image_url` / `tail_image_url`.

`npm run test:scene` renders the sample scene to `tmp/` and exercises the edit API.
