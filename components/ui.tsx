"use client";
// Minimal shadcn-style primitives (kept local so the app installs with no registry access).
import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";

export const cn = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

type Variant = "primary" | "secondary" | "ghost" | "danger" | "outline";
const variants: Record<Variant, string> = {
  primary: "bg-reel text-ink-950 hover:brightness-110 font-semibold",
  secondary: "bg-ink-700 text-ink-100 hover:bg-ink-600",
  ghost: "text-ink-300 hover:text-ink-100 hover:bg-ink-800",
  danger: "text-red-300 hover:bg-red-500/15",
  outline: "border border-ink-600 text-ink-100 hover:bg-ink-800",
};
export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md" | "lg" }>(
  ({ className, variant = "secondary", size = "md", ...p }, ref) => (
    <button
      ref={ref}
      className={cn(
        "inline-flex items-center justify-center gap-1.5 rounded-md transition disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap",
        size === "sm" ? "h-7 px-2.5 text-xs" : size === "lg" ? "h-11 px-5 text-sm" : "h-9 px-3.5 text-sm",
        variants[variant], className,
      )}
      {...p}
    />
  ),
);
Button.displayName = "Button";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(({ className, ...p }, ref) => (
  <input ref={ref} className={cn("h-9 w-full rounded-md border border-ink-700 bg-ink-900 px-3 text-sm outline-none focus:border-cue/60 placeholder:text-ink-400", className)} {...p} />
));
Input.displayName = "Input";

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...p }, ref) => (
  <textarea ref={ref} className={cn("w-full rounded-md border border-ink-700 bg-ink-900 px-3 py-2 text-sm outline-none focus:border-cue/60 placeholder:text-ink-400 resize-none", className)} {...p} />
));
Textarea.displayName = "Textarea";

export function Select({ className, children, ...p }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn("h-9 rounded-md border border-ink-700 bg-ink-900 px-2 text-sm outline-none focus:border-cue/60", className)} {...p}>{children}</select>;
}

export function Label({ children, hint, className }: { children: ReactNode; hint?: ReactNode; className?: string }) {
  return (
    <div className={cn("mb-1.5 flex items-baseline justify-between", className)}>
      <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-400">{children}</span>
      {hint && <span className="text-[11px] text-ink-400">{hint}</span>}
    </div>
  );
}

const badgeTones = {
  neutral: "bg-ink-700 text-ink-300",
  final: "bg-emerald-500/15 text-emerald-300",
  draft: "bg-ink-700 text-ink-300",
  working: "bg-cue/15 text-cue",
  error: "bg-red-500/15 text-red-300",
  warn: "bg-reel/15 text-reel",
};
export function Badge({ tone = "neutral", children, className }: { tone?: keyof typeof badgeTones; children: ReactNode; className?: string }) {
  return <span className={cn("inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide", badgeTones[tone], className)}>{children}</span>;
}

export function Spinner({ className }: { className?: string }) {
  return <span className={cn("inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent", className)} />;
}

export function Tabs<T extends string>({ value, onChange, items, className }: { value: T; onChange: (v: T) => void; items: { id: T; label: ReactNode }[]; className?: string }) {
  return (
    <div className={cn("flex gap-0.5 rounded-md bg-ink-900 p-0.5", className)}>
      {items.map((it) => (
        <button key={it.id} onClick={() => onChange(it.id)}
          className={cn("flex-1 rounded px-2.5 py-1 text-xs font-medium transition", value === it.id ? "bg-ink-700 text-ink-100" : "text-ink-400 hover:text-ink-100")}>
          {it.label}
        </button>
      ))}
    </div>
  );
}

export async function api<T = unknown>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const r = await fetch(url, {
    ...init,
    headers: init?.json !== undefined ? { "content-type": "application/json" } : init?.headers,
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `${r.status}`);
  return j as T;
}
