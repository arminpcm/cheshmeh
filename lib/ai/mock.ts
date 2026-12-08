// Rule-based planner/scene writer used when no LLM is available. Deterministic, good enough to exercise
// every part of the pipeline and to give the user an editable starting point.
import type { PlanResult, PlannedShot } from "./tasks";

const PALETTES = [
  ["#8ecae6", "#e0fbfc", "#90be6d", "#ef476f", "#ffd166", "#118ab2"],
  ["#cdb4db", "#fff1f2", "#a7c957", "#f28482", "#f6bd60", "#84a59d"],
  ["#264653", "#e9c46a", "#2a9d8f", "#e76f51", "#f4a261", "#ffffff"],
];
const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

export function mockPlan(prompt: string, style: string, count: number, seconds: number): PlanResult {
  const topic = prompt.split(/[.!?\n]/)[0].trim().slice(0, 60) || "Our Story";
  const pal = PALETTES[hash(prompt) % PALETTES.length];
  const beats = [
    "Hook: a big question appears over the scene", "Meet our guide character", "Show the everyday example",
    "Zoom in on the key idea", "First step of the process", "Second step builds on the first", "A surprising twist",
    "Try it out: the guide experiments", "What went wrong and why", "Fixing it together", "The big reveal",
    "Recap the three key points", "How it connects to real life", "Fun fact moment", "Goodbye and a question to think about",
  ];
  const shots: PlannedShot[] = Array.from({ length: count }, (_, i) => ({
    narrative: `${beats[i % beats.length]} — ${topic}.`,
    camera_notes: ["static wide", "slow push-in", "pan left to right", "low angle tilt-up", "orbit 20°"][i % 5],
    duration_seconds: seconds,
    transition: i === 0 ? "cut" : i % 3 === 0 ? "dissolve" : "continue",
  }));
  return {
    title: topic.replace(/^\w/, (c) => c.toUpperCase()),
    style_bible: `# palette & recurring cast (${style || "bright, friendly, flat-shaded"})\nsky c=${pal[0]} c2=${pal[1]}\nground c=${pal[2]}\nguide char c=${pal[3]} c2=#ffcda8 c3=#3d2b1f`,
    shots,
  };
}

export function mockSceneCode(bible: string, shot: { narrative: string; camera_notes: string }, index: number): string {
  const h = hash(shot.narrative + index);
  const lines = bible.split("\n").filter((l) => /^(sky|ground)\b/.test(l));
  const guide = bible.split("\n").find((l) => /\bchar\b/.test(l)) ?? "guide char c=#ef476f c2=#ffcda8 c3=#3d2b1f";
  const gid = guide.split(" ")[0];
  const cam = shot.camera_notes.toLowerCase();
  const props = [
    `prop1 box p=2,0.5,0 s=1 c=#ffd166 r=0,${h % 45},0`,
    `prop2 sphere p=3.2,0.6,-1 s=1.2 c=#118ab2`,
    `prop3 pyramid p=-3.5,0.6,-2 s=1.2 c=#f4a261`,
  ].slice(0, 1 + (h % 3));
  const title = shot.narrative.split("—")[0].split(":")[0].trim().split(" ").slice(0, 5).join(" ");
  const camEnd = cam.includes("push") ? "@end cam p=0,2,6" : cam.includes("pan") ? "@end cam p=3,2.6,9 at=2,1,0" : cam.includes("low") ? "@end cam p=0,0.8,8 at=0,2,0" : cam.includes("orbit") ? "@end cam p=-4,2.6,8" : "";
  return [
    `# ${shot.narrative}`,
    ...lines,
    `sun d=-0.5,-1,-0.4 i=1`,
    `cam p=0,2.6,9 at=0,1,0 fov=45`,
    "",
    `${guide.replace(/\bp=[^ ]+/, "").trim()} p=-2.5,0,1 r=0,25,0`,
    ...props,
    `tree1 tree p=-6,0,-5 s=1.3`,
    `cloud1 cloud p=4,4.5,-6 s=1.2`,
    `title text "${title.replace(/"/g, "'")}" p=0,3.5,0 s=0.5 c=#ffffff`,
    "",
    `@mid ${gid} p=-1,0,1 ra=70`,
    `@end ${gid} p=0,0,1.2 r=0,0,0 la=150 ra=150`,
    `@end prop1 p=2,1.2,0 r=0,180,0`,
    camEnd,
  ].filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n").trim() + "\n";
}
