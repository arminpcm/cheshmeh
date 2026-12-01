import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = { title: "ShotForge — AI storyboard to video", description: "Plan, block and generate videos shot by shot" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <header className="sticky top-0 z-30 flex h-12 items-center gap-6 border-b border-ink-800 bg-ink-950/90 px-4 backdrop-blur">
          <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
            <span className="grid h-6 w-6 place-items-center rounded bg-reel text-[11px] font-black text-ink-950">SF</span>
            ShotForge
          </Link>
          <nav className="flex gap-1 text-sm text-ink-300">
            <Link href="/" className="rounded px-2.5 py-1 hover:bg-ink-800 hover:text-ink-100">Library</Link>
            <Link href="/new" className="rounded px-2.5 py-1 hover:bg-ink-800 hover:text-ink-100">New concept</Link>
            <Link href="/settings" className="rounded px-2.5 py-1 hover:bg-ink-800 hover:text-ink-100">Settings</Link>
          </nav>
        </header>
        {children}
      </body>
    </html>
  );
}
