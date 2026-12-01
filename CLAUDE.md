# ShotForge: notes for Claude Code

@AGENTS.md

- Read README.md first. SceneScript (`lib/scene/`) is the source of truth for every shot. Keep it compact and line-based,
  and keep `parse → serialize` stable so the visual editor only rewrites lines it touches.
- `lib/scene/render.ts` must stay environment-agnostic (Canvas 2D API only). It runs in the browser and in @napi-rs/canvas.
- Next.js 16: route `params` are Promises. Native modules (better-sqlite3, @napi-rs/canvas) are in `serverExternalPackages`.
- New video model → `lib/video/providers.ts`. New LLM backend → `lib/ai/backends.ts`. New keyframe renderer → `lib/render/index.ts`.
- Check with `npx tsc --noEmit` and `npm run test:scene`.
