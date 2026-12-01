"use client";
import CodeMirror from "@uiw/react-codemirror";
import { StreamLanguage, type StreamParser } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { useMemo } from "react";
import { GLOBAL_IDS, SHAPES } from "@/lib/scene/types";

const sceneParser: StreamParser<{ start: boolean }> = {
  startState: () => ({ start: true }),
  token(stream, state) {
    if (stream.sol()) state.start = true;
    if (stream.eatSpace()) return null;
    if (stream.match(/^#(?![0-9a-fA-F]{3,8}\b)/)) { stream.skipToEnd(); return "comment"; }
    if (stream.match(/^@(mid|end)\b/)) { state.start = true; return "keyword"; }
    if (stream.match(/^"[^"]*"?/)) return "string";
    if (stream.match(/^#[0-9a-fA-F]{3,8}\b/)) return "atom";
    if (stream.match(/^[A-Za-z_][\w]*(?==)/)) return "propertyName";
    if (stream.eat("=")) return "operator";
    if (stream.match(/^-?[\d.]+(,-?[\d.]+)*/)) return "number";
    const w = stream.match(/^[A-Za-z_][\w.]*/) as RegExpMatchArray | null;
    if (w) {
      const word = w[0];
      if ((GLOBAL_IDS as readonly string[]).includes(word) && state.start) { state.start = false; return "keyword"; }
      if ((SHAPES as readonly string[]).includes(word)) return "typeName";
      if (state.start) { state.start = false; return "variableName.definition"; }
      return "variableName";
    }
    stream.next();
    return null;
  },
};

export default function CodeEditor({ value, onChange, errors }: { value: string; onChange: (v: string) => void; errors: { line: number; message: string }[] }) {
  const ext = useMemo(() => [StreamLanguage.define(sceneParser), EditorView.lineWrapping], []);
  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-hidden rounded-md border border-ink-700">
        <CodeMirror value={value} onChange={onChange} extensions={ext} theme="dark" height="100%" style={{ height: "100%" }}
          basicSetup={{ foldGutter: false, highlightActiveLineGutter: true, autocompletion: false }} />
      </div>
      <div className="mt-2 flex items-center justify-between text-[11px]">
        {errors.length ? (
          <span className="text-red-300">{errors.slice(0, 2).map((e) => `L${e.line}: ${e.message}`).join(" · ")}{errors.length > 2 ? ` · +${errors.length - 2}` : ""}</span>
        ) : <span className="text-emerald-300/80">✓ parses</span>}
        <span className="text-ink-400">{new Blob([value]).size} bytes</span>
      </div>
    </div>
  );
}
