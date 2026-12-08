// LLM backends. "claude-code" shells out to the local Claude Code CLI in headless print mode, so it uses
// whatever login/subscription your terminal already has. Add new backends by implementing LLMBackend.
import { spawn, execFile } from "node:child_process";
import { settings } from "../db";
import { safeModelId } from "../validate";

export interface LLMBackend {
  id: string;
  name: string;
  available(): Promise<{ ok: boolean; detail: string }>;
  complete(system: string, prompt: string, opts?: { model?: string; signal?: AbortSignal }): Promise<string>;
}

const CLAUDE_BIN = () => process.env.CLAUDE_BIN || "claude";

export const claudeCode: LLMBackend = {
  id: "claude-code",
  name: "Claude Code (local CLI)",
  available: () =>
    new Promise((res) => {
      execFile(CLAUDE_BIN(), ["--version"], { timeout: 10000 }, (err, out) =>
        res(err ? { ok: false, detail: `'${CLAUDE_BIN()}' not found on PATH` } : { ok: true, detail: out.trim() }));
    }),
  complete(system, prompt, opts = {}) {
    return new Promise((resolve, reject) => {
      const args = ["-p", "--output-format", "json", "--tools", "", "--no-session-persistence", "--system-prompt", system];
      // validated so a stored setting can never become an extra CLI flag (e.g. "--dangerously-…")
      const model = safeModelId(opts.model || settings.get("ai.model.claude-code") || process.env.CLAUDE_CODE_MODEL);
      if (model) args.push("--model", model);
      // the CLI doesn't need the video/image provider keys
      const env = { ...process.env };
      for (const k of ["FAL_KEY", "RUNWAYML_API_SECRET", "GEMINI_API_KEY", "LUMAAI_API_KEY"]) delete env[k];
      const child = spawn(CLAUDE_BIN(), args, { stdio: ["pipe", "pipe", "pipe"], env });
      let out = "", err = "";
      const timer = setTimeout(() => { child.kill("SIGTERM"); reject(new Error("Claude Code timed out after 5 minutes")); }, 5 * 60_000);
      opts.signal?.addEventListener("abort", () => child.kill("SIGTERM"));
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("error", (e) => { clearTimeout(timer); reject(new Error(`Could not start Claude Code: ${e.message}`)); });
      child.on("close", (code) => {
        clearTimeout(timer);
        try {
          const j = JSON.parse(out);
          if (j.is_error) return reject(new Error(`Claude Code error: ${j.result ?? j.subtype ?? "unknown"}`));
          resolve(String(j.result ?? ""));
        } catch {
          reject(new Error(`Claude Code exited ${code}: ${(err || out).slice(0, 600)}`));
        }
      });
      child.stdin.end(prompt);
    });
  },
};

export const anthropicApi: LLMBackend = {
  id: "anthropic-api",
  name: "Anthropic API (ANTHROPIC_API_KEY)",
  async available() {
    return process.env.ANTHROPIC_API_KEY ? { ok: true, detail: "API key set" } : { ok: false, detail: "ANTHROPIC_API_KEY not set" };
  },
  async complete(system, prompt, opts = {}) {
    const model = safeModelId(opts.model || settings.get("ai.model.anthropic-api") || process.env.ANTHROPIC_MODEL) ?? "claude-sonnet-5-5";
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: opts.signal,
      headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY!, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model, max_tokens: 16000, system, messages: [{ role: "user", content: prompt }] }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(`Anthropic API ${r.status}: ${JSON.stringify(j).slice(0, 400)}`);
    return (j.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("");
  },
};

/** Offline fallback — rule-based, so the whole pipeline works with no AI at all. */
export const mockBackend: LLMBackend = {
  id: "mock",
  name: "Offline templates (no AI)",
  async available() { return { ok: true, detail: "always available" }; },
  async complete() { throw new Error("mock backend is handled by the rule-based planner"); },
};

export const BACKENDS: LLMBackend[] = [claudeCode, anthropicApi, mockBackend];

export async function activeBackend(): Promise<LLMBackend> {
  const chosen = settings.get("ai.backend") || process.env.AI_BACKEND || "auto";
  if (chosen !== "auto") return BACKENDS.find((b) => b.id === chosen) ?? mockBackend;
  for (const b of [claudeCode, anthropicApi]) if ((await b.available()).ok) return b;
  return mockBackend;
}
