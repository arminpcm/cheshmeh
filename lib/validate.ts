// Input validation for values that end up in command-line arguments or provider URLs.

/** Model / endpoint ids like "kling/v4/image-to-video", "sonnet", "claude-sonnet-5-5". Never starts with "-". */
export function safeModelId(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(s) && !s.includes("..") && !s.includes("//") ? s : undefined;
}
/** Short display names such as TTS voice names. */
export function safeName(v: unknown): string | undefined {
  return typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/.test(v.trim()) ? v.trim() : undefined;
}
/** Free text with a length cap (prompts, styles). */
export function capText(v: unknown, max: number): string | undefined {
  return typeof v === "string" ? v.slice(0, max) : undefined;
}
