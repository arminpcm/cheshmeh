"use client";
import { useEffect, useRef, useState } from "react";
import { effectiveProps, setProp } from "@/lib/scene/edit";
import { resolveAt } from "@/lib/scene/evaluate";
import { parseScene } from "@/lib/scene/parse";
import { pick, rayPlaneY, renderScene, screenRay, v3, type Camera, type DrawItem } from "@/lib/scene/render";
import type { FrameName, Vec3 } from "@/lib/scene/types";
import { cn } from "../ui";

interface Props {
  code: string;
  t: number;
  editFrame: FrameName | null;
  aspect: "16:9" | "9:16";
  selected: string | null;
  onSelect: (id: string | null) => void;
  onChange: (code: string | null, commit: boolean) => void;
}

type Drag =
  | { mode: "move"; id: string; start: Vec3; planeY: number; hit0: Vec3; code0: string }
  | { mode: "lift" | "rotate"; id: string; start: Vec3; x0: number; y0: number; scale: number; code0: string }
  | { mode: "orbit"; p: Vec3; at: Vec3; x0: number; y0: number; code0: string };

function approxWorld(code: string, id: string, t: number): Vec3 {
  const scene = resolveAt(parseScene(code), t);
  const byId = new Map(scene.objects.map((o) => [o.id, o]));
  const out: Vec3 = [0, 0, 0];
  let cur = byId.get(id);
  while (cur) {
    const p = v3(cur.props.p, [0, 0, 0]);
    out[0] += p[0]; out[1] += p[1]; out[2] += p[2];
    cur = cur.parent ? byId.get(cur.parent) : undefined;
  }
  return out;
}

export default function Viewport({ code, t, editFrame, aspect, selected, onSelect, onChange }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const last = useRef<{ items: DrawItem[]; cam: Camera } | null>(null);
  const drag = useRef<Drag | null>(null);
  const [size, setSize] = useState({ w: 640, h: 360 });
  const [hover, setHover] = useState<string | null>(null);
  const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;

  useEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => {
      const W = el.clientWidth, H = el.clientHeight;
      const ar = aspect === "9:16" ? 9 / 16 : 16 / 9;
      const w = Math.min(W, H * ar);
      setSize({ w: Math.floor(w), h: Math.floor(w / ar) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [aspect]);

  useEffect(() => {
    const c = canvas.current!;
    const W = Math.round(size.w * dpr), H = Math.round(size.h * dpr);
    if (c.width !== W) c.width = W;
    if (c.height !== H) c.height = H;
    const ctx = c.getContext("2d")!;
    try {
      const r = renderScene(ctx, code, t, W, H, { selected: selected ?? hover });
      last.current = { items: r.items, cam: r.cam };
    } catch (e) {
      ctx.fillStyle = "#300"; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#f88"; ctx.fillText(String(e), 10, 20);
    }
  }, [code, t, size, selected, hover, dpr]);

  const pos = (e: React.PointerEvent | React.WheelEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) * dpr, y: (e.clientY - r.top) * dpr };
  };

  function onDown(e: React.PointerEvent) {
    if (!last.current) return;
    const { x, y } = pos(e);
    const id = pick(last.current.items, x, y);
    const hitObj = id && id !== "ground" ? id : null;
    onSelect(hitObj);
    if (!editFrame) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    const cam = last.current.cam;
    if (hitObj) {
      const start = v3(effectiveProps(code, hitObj, editFrame).props.p, [0, 0, 0]);
      const world = approxWorld(code, hitObj, t);
      if (e.shiftKey || e.altKey) {
        const dist = Math.hypot(world[0] - cam.pos[0], world[1] - cam.pos[1], world[2] - cam.pos[2]);
        drag.current = { mode: e.altKey ? "rotate" : "lift", id: hitObj, start: e.altKey ? v3(effectiveProps(code, hitObj, editFrame).props.r, [0, 0, 0]) : start, x0: x, y0: y, scale: dist / cam.fpx, code0: code };
      } else {
        const hit0 = rayPlaneY(screenRay(cam, x, y), world[1]);
        if (hit0) drag.current = { mode: "move", id: hitObj, start, planeY: world[1], hit0, code0: code };
      }
    } else {
      const g = effectiveProps(code, "cam", editFrame).props;
      drag.current = { mode: "orbit", p: v3(g.p, [0, 3, 10]), at: v3(g.at, [0, 1, 0]), x0: x, y0: y, code0: code };
    }
  }

  function onMove(e: React.PointerEvent) {
    if (!last.current) return;
    const { x, y } = pos(e);
    const d = drag.current;
    if (!d) { const h = editFrame ? pick(last.current.items, x, y) : null; setHover(h === "ground" ? null : h); return; }
    if (!editFrame) return;
    const r3 = (n: number) => Math.round(n * 100) / 100;
    if (d.mode === "move") {
      const hit = rayPlaneY(screenRay(last.current.cam, x, y), d.planeY);
      if (!hit) return;
      let p: Vec3 = [d.start[0] + hit[0] - d.hit0[0], d.start[1], d.start[2] + hit[2] - d.hit0[2]];
      if (e.ctrlKey || e.metaKey) p = p.map((v) => Math.round(v * 2) / 2) as Vec3;
      onChange(setProp(d.code0, d.id, editFrame, "p", p.map(r3)), false);
    } else if (d.mode === "lift") {
      onChange(setProp(d.code0, d.id, editFrame, "p", [d.start[0], r3(d.start[1] - (y - d.y0) * d.scale), d.start[2]]), false);
    } else if (d.mode === "rotate") {
      onChange(setProp(d.code0, d.id, editFrame, "r", [d.start[0], Math.round(d.start[1] + (x - d.x0) * 0.6), d.start[2]]), false);
    } else if (d.mode === "orbit") {
      const off = [d.p[0] - d.at[0], d.p[1] - d.at[1], d.p[2] - d.at[2]];
      const rad = Math.hypot(...off);
      let yaw = Math.atan2(off[0], off[2]), pitch = Math.asin(off[1] / rad);
      yaw -= (x - d.x0) * 0.004 / dpr;
      pitch = Math.max(-0.2, Math.min(1.45, pitch + (y - d.y0) * 0.004 / dpr));
      const p: Vec3 = [d.at[0] + rad * Math.cos(pitch) * Math.sin(yaw), d.at[1] + rad * Math.sin(pitch), d.at[2] + rad * Math.cos(pitch) * Math.cos(yaw)];
      onChange(setProp(d.code0, "cam", editFrame, "p", p.map(r3)), false);
    }
  }

  function onUp() {
    if (drag.current) { drag.current = null; onChange(null, true); }
  }

  function onWheel(e: React.WheelEvent) {
    if (!editFrame) return;
    const g = effectiveProps(code, "cam", editFrame).props;
    const p = v3(g.p, [0, 3, 10]), at = v3(g.at, [0, 1, 0]);
    const k = e.deltaY > 0 ? 1.08 : 1 / 1.08;
    const np = p.map((v, i) => Math.round((at[i] + (v - at[i]) * k) * 100) / 100);
    onChange(setProp(code, "cam", editFrame, "p", np), true);
  }

  return (
    <div ref={wrap} className="relative grid h-full w-full place-items-center">
      <canvas
        ref={canvas}
        style={{ width: size.w, height: size.h }}
        className={cn("rounded-md shadow-2xl shadow-black/50 ring-1 ring-white/5", editFrame ? (hover ? "cursor-grab" : "cursor-crosshair") : "cursor-not-allowed")}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={() => setHover(null)} onWheel={onWheel}
      />
    </div>
  );
}
