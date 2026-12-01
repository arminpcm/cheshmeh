import { createCanvas } from "@napi-rs/canvas";
import { writeFileSync, mkdirSync } from "node:fs";
import { parseScene, serialize } from "../lib/scene/parse";
import { renderScene } from "../lib/scene/render";
import { setProp, addObject } from "../lib/scene/edit";
import { SAMPLE_SCENE } from "../lib/scene/spec";

const doc = parseScene(SAMPLE_SCENE);
console.log("errors:", doc.errors);
console.log("roundtrip identical:", serialize(doc).trim() === SAMPLE_SCENE.trim());
mkdirSync("tmp", { recursive: true });
for (const [name, t, w, h] of [["start", 0, 640, 360], ["mid", 0.5, 640, 360], ["end", 1, 640, 360], ["vertical", 0.5, 360, 640]] as const) {
  const c = createCanvas(w, h);
  const t0 = Date.now();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  renderScene(c.getContext("2d") as any, SAMPLE_SCENE, t, w, h);
  writeFileSync(`tmp/${name}.png`, c.toBuffer("image/png"));
  console.log(name, Date.now() - t0, "ms");
}
let s = setProp(SAMPLE_SCENE, "kid", "mid", "p", [0, 0, 0]);
s = setProp(s, "pot", "start", "c", "#123456");
s = setProp(s, "sunball", "end", "c", "#ffb703"); // equals inherited → removes override
s = addObject(s, "box", { id: "crate" }).code;
console.log(s);
console.log("bytes:", SAMPLE_SCENE.length);
