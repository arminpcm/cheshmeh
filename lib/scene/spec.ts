// Human- and LLM-facing reference for SceneScript. Shown in the editor's help panel and sent to Claude.

export const SCENESCRIPT_SPEC = `SceneScript — one statement per line, "#" starts a comment.

GLOBALS (optional, one line each)
  cam    p=x,y,z at=x,y,z fov=deg         camera position, look-at target, vertical FOV (default p=0,3,10 at=0,1,0 fov=45)
  sun    d=x,y,z c=#hex i=n               directional light (direction it travels), color, intensity
  amb    c=#hex i=n                       ambient light
  sky    c=#top c2=#horizon fog=n         background gradient + distance fog (0 = none, ~0.03 = hazy)
  ground c=#hex c2=#hex s=n               ground plane at y=0 of size s (c2 = optional checker color)

OBJECTS
  <id> <shape> ["text"] key=value ...
  ids are unique; a dotted id is a child of its prefix: "kid.hat" is parented to "kid".
  shapes   box sphere cyl cone pyramid plane torus text group   (unit-size primitives centered at origin:
           box 1×1×1, sphere/cyl/cone diameter 1, height 1, plane 1×1 lying flat on XZ)
  presets  char   low-poly person ~1.8 tall, feet at y=0, faces +z. c=shirt c2=skin c3=hair+pants,
                  la=/ra= left/right arm raise in degrees (0 down, 90 sideways, 170 up), lg= leg swing degrees
           tree   c=leaves c2=trunk (≈2.3 tall)     cloud  c=color
  keys     p=x,y,z  position (relative to parent)      r=x,y,z  rotation in degrees (yaw = y)
           s=n or s=x,y,z  scale                        c= c2= c3=  colors (#hex)
           o=0..1 opacity    hide=true    seg=n  polygon detail for round shapes (6–16)
  text     <id> text "Hello" p=... s=0.6 c=#fff   (billboard label; s = letter height)

KEYFRAMES
  Every shot has three keyframes: start (t=0), mid (t=0.5), end (t=1).
  Lines above describe START. Override any property at mid/end with:
    @mid <id> key=value ...
    @end <id> key=value ...
  Overrides accumulate (end inherits mid). Values are linearly interpolated (positions, rotations,
  scales, colors, camera); text/hide switch at the keyframe. Globals can be keyed too: "@end cam p=0,2,5".

CONVENTIONS
  y is up, ground at y=0, units ≈ meters. Default camera sees roughly x∈[-6,6] at z=0.
  Keep shots readable: 3–15 objects, bold flat colors, one clear action from start → mid → end.
`;

export const SAMPLE_SCENE = `# A curious kid discovers a seedling growing under the sun
sky c=#8ecae6 c2=#e0fbfc fog=0.01
ground c=#90be6d s=40
sun d=-0.6,-1,-0.5 c=#fff8e7 i=1
amb c=#ffffff i=0.45
cam p=0,2.6,9 at=0,1,0 fov=42

kid char p=-3,0,1 r=0,30,0 c=#ef476f c2=#ffcda8 c3=#3d2b1f
pot cyl p=1,0.3,0.5 s=0.8,0.6,0.8 c=#bc6c25
pot.soil cyl p=0,0.45,0 s=0.9,0.1,0.9 c=#582f0e
sprout cone p=1,0.75,0.5 s=0.15,0.3,0.15 c=#52b788
sunball sphere p=4.5,4.2,-4 s=1.4 c=#ffb703 seg=12
cloud1 cloud p=-3.5,4.2,-6 s=1.3
tree1 tree p=-6,0,-5 s=1.4
title text "How do plants grow?" p=0,3.4,0 s=0.55 c=#ffffff

@mid kid p=-1.2,0,1 r=0,20,0 ra=60
@mid sprout p=1,0.95,0.5 s=0.35,0.7,0.35
@mid cam p=0,2.2,7.5

@end kid p=-0.6,0,1.2 r=0,15,0 la=150 ra=150
@end sprout p=1,1.3,0.5 s=0.7,1.4,0.7 c=#2d6a4f
@end sunball c=#ffd166
@end cam p=0.5,1.9,6.5 at=0.5,1.4,0
@end title "Sunlight + water = growth!"
`;
