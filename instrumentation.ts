// Runs once when the Next.js server starts: resume video jobs interrupted by a restart.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { resumeInterrupted } = await import("./lib/video/jobs");
  setTimeout(() => { try { resumeInterrupted(); } catch (e) { console.error("[shotforge] resume failed", e); } }, 1000);
}
