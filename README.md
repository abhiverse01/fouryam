# Fouryam

> A quiet, first-person building game set on an endless meadow under a slow sun. Lay roads, raise walls, plant lanterns. No goals, no enemies, no score — just you, the sky, and the next block.

Fouryam is a meditative sandbox built with **Three.js** inside **Next.js 16**. Every refresh generates a brand-new world; there is no save file, no account, no progression. The world is procedurally streamed around the player as an infinite field of grass, flowers, rocks and trees, and the player can place or remove 1×1×1 blocks anywhere they can reach.

---

## Table of contents

1. [What it is](#what-it-is)
2. [Design philosophy](#design-philosophy)
3. [Features](#features)
4. [Tech stack](#tech-stack)
5. [Getting started](#getting-started)
6. [Project structure](#project-structure)
7. [How the engine works](#how-the-engine-works)
8. [Controls](#controls)
9. [Block library](#block-library)
10. [Performance & optimization](#performance--optimization)
11. [Edge cases handled](#edge-cases-handled)
12. [Deploying to Vercel](#deploying-to-vercel)
13. [Configuration](#configuration)
14. [Roadmap](#roadmap)
15. [License](#license)

---

## What it is

Fouryam is the video-game equivalent of an adult colouring book. You spawn into a sunlit meadow and immediately start placing blocks — a stone path here, a brick wall there, a cluster of glass cubes that catches the morning light. The world keeps streaming as you walk; you can travel for kilometres and never hit an invisible wall. When the sun sets, lamps you've placed softly glow against the dusk. When you refresh the page, the world is gone — a new one takes its place.

It is not Minecraft. It has no crafting, no survival, no inventory, no mobs. The single verb is *place*. The single reward is the calm of watching something you made appear in the world.

---

## Design philosophy

- **Calm first.** Everything — the slow 10-minute day/night cycle, the floaty jump, the subtle head-bob, the rolling fog at the horizon — is tuned to keep the experience relaxing rather than thrilling.
- **Lightweight.** Vanilla Three.js inside React, with React only managing the HUD overlay. No react-three-fiber reconciler overhead, no physics engine, no asset pipeline. The whole bundle is small and the frame loop is cheap.
- **Edge-case-driven.** Every place where a naive implementation would crash — tab-out dt spikes, lost pointer lock, chunk overflow, block placement inside the player's head, ray-grass intersection — is explicitly handled.
- **Ephemeral by design.** No persistence layer. The world lives only as long as the session. This is a feature, not a limitation: every refresh is a fresh start, free of yesterday's unfinished projects.

---

## Features

### World
- **Infinite procedural terrain** using a custom simplex-noise heightmap, streamed in 32×32 chunks around the player.
- **Organic, non-blocky geometry** (Directive III): rocks are vertex-displaced eroded boulders, tree canopies are lumpy organic crowns, trunks taper and lean, grass blades curve naturally, ground uses 24×24 smooth subdivisions in the near field. The placed-block building system remains crisp geometric cubes — the contrast between organic ground and geometric construction is intentional.
- **Per-chunk decorations**: grass tufts (bent), round rocks (eroded), tall standing stones (twisted), flowers in five colours, round-canopy trees (lumpy), pine trees, and mushrooms — all instanced for negligible per-frame cost.
- **Per-instance colour variation** — each tree canopy gets a slightly different green tint so trees don't look identical.
- **Ground micro-detail**: procedural normal-map ripple layered on top of the rolling-hill vertex displacement, so close-up ground never looks flat. `heightAt()` semantics are unchanged (visual-only shader detail).
- **Wind sway with gusts**: grass tufts and tree canopies rustle in a procedural wind with slowly-evolving gust intensity (layered sines at different frequencies), so the whole field doesn't move in lockstep. Driven by shader uniforms, zero CPU cost per frame.
- **Procedural sky** with atmospheric scattering, sun position driving directional light + shadows, and a hemisphere/ambient fill that shifts colour through five bands: deep night, blue twilight, green-gold horizon flash, golden hour, and full day.
- **Visible sun disc** — a warm, opaque sprite that gives the sky shader's mie-scattering glow an identifiable source (fixes the "stray light" bug from Directive III). Tracks the sun direction and colour through the day/night cycle.
- **Procedural star field** — 800 instanced points with per-instance twinkle phase, visible from dusk to dawn. Zero per-frame allocation.
- **Moon disc** that mirrors the sun's azimuth/elevation at the opposite phase, with a procedurally generated texture (disc + halo + mare patches).
- **God rays** at low sun angles (dawn/dusk) — a cheap sprite-based volumetric approximation, fanned around the sun direction. ~5 extra draw calls at dawn/dusk only.
- **Waterfalls** (Directive IV): procedural waterfalls generated where terrain height drops sharply. Custom shader with vertical-scrolling two-layer motion (slow large + fast fine) for visual rhythm, plus foam at the base and crest. LOD-integrated (FAR chunks skip waterfalls). Shader-driven, no CPU particles.
- **10-minute day/night cycle** with smooth colour transitions through golden hour, blue night, and morning fog.
- **Floating dust motes** that wrap around the player for an always-alive atmosphere.
- **Exponential fog** that matches the horizon colour so the world fades softly into the sky (aerial perspective).
- **Anisotropic texture filtering** (Directive III) — the PBR texture atlas uses the GPU's max anisotropy so textures stay sharp at oblique viewing angles, especially the ground stretching into the distance.

### Player
- **First-person controls** with pointer lock and `YXZ` Euler order (no gimbal flip).
- **Smooth acceleration / deceleration** using frame-rate-independent exponential damping.
- **Subtle head-bob** synced to walk speed, with a slight horizontal sway — the single most important detail for making the world feel "walked in".
- **Sprint with FOV boost** — a small 8° widening that gives a sense of speed without becoming nauseating. Sprint state is re-derived from held keys every frame so a missed Shift-up (e.g. during alt-tab) can't leave the player stuck sprinting.
- **Floaty jump** with gravity and ground snapping.
- **Terrain-following camera** — the player's Y is always glued to the rolling hills.

### Building
- **14 block types** across categories: natural (grass, dirt, stone, sand, snow, wood, leaves, water), structural (brick, cobble, planks, glass), infrastructure (road), and light (lamp).
- **PBR materials** — each block type has proper roughness/metalness values (glass is smooth, lamp is metallic, stone is rough) and a procedural normal map. Real physically-based surface response at zero extra draw-call cost.
- **Procedural texture atlas** — one 256×256 diffuse + one 256×256 normal map, generated at startup, shared by all block materials via per-block UV transforms. No external assets, no loading delay, ~512KB GPU memory.
- **Quality tiers** — `'low'`/`'medium'`/`'high'` settings gate texture detail, normal maps, and foliage translucency so the same scene degrades gracefully on weak hardware.
- **Voxel-DDA raycasting** (Amanatides & Woo) against placed blocks for pixel-perfect block placement and removal.
- **Ground raycasting fallback** so the player can place blocks directly on the meadow, not only on existing cubes.
- **Ghost preview** — a wireframe outline shows where the next block will land before you click.
- **Self-collision guard** — blocks can't be placed inside the player's head, checked on every placement path (both voxel-DDA and ground-ray).
- **Instanced meshes per block type** with dynamic capacity growth, so 10,000+ placed blocks render in a single draw call per type.
- **Water shader** — scrolling two-octave procedural ripple normal + fresnel edge brightening, driven by a single time uniform. Reads as a gently rippling pool.
- **Glass shader** — fresnel-based edge brightening so glass blocks read as glass from every angle, not just head-on.
- **Foliage translucency** (`'high'` tier) — tree canopies glow when backlit by the sun, simulating subsurface light scattering through leaves. Driven by a sun-direction uniform updated once per frame.
- **Block-edge AO** — subtle vertex darkening baked into the cube geometry's vertex colours at startup. Gives every placed block cheap ambient-occlusion-like depth at edges and corners without an SSAO pass. Zero per-frame cost.

### UI
- **Start screen** with a calm, editorial layout and the click that engages pointer lock.
- **In-game HUD** showing live stats (blocks placed/removed, distance walked, FPS, in-game clock) and the time-of-day label (Dawn, Morning, Noon, Afternoon, Dusk, Night).
- **Debug perf readout** (F3) — overlays draw-call count, triangle count, chunk count, and LOD distribution. Zero cost when off.
- **Hotbar** of 9 block slots, each with a CSS-rendered cube preview, keyboard number, and tooltip.
- **Crosshair** using `mix-blend-mode: difference` so it's visible against any background.
- **Pause overlay** with a "Resume building" button.
- **Help panel** (`H` key) listing every control and every block in the game.

### Engineering
- **3-tier LOD system** — chunks are assigned NEAR/MID/FAR tiers at build time based on Chebyshev distance. Near chunks get full detail; mid chunks get half grass + reduced subdivisions; far chunks get quarter grass + no shadows + only silhouette trees. Cuts draw calls ~45% and triangles ~62% vs flat-detail rendering, with no visible difference in the near field where the player actually looks.
- **Shadow LOD** — far-tier decorations don't cast shadows, freeing shadow-map resolution for near geometry.
- **Skip-empty-layers** — decoration layers with 0 instances (e.g. a chunk with no mushrooms) aren't created, saving their draw calls entirely.
- **Zero allocations in the hot loop** — all temporaries (matrix, vector, quaternion, entity context) are pre-allocated and reused.
- **Capped delta time** (50 ms max) so a tab-out never flings the player across the world.
- **Soft chunk cap** (256 simultaneous chunks) with farthest-first eviction — unbounded walking never causes memory blow-up.
- **Per-type InstancedMesh** with `DynamicDrawUsage` and swap-remove deletion.
- **PCFShadowMap** with a tightly-fitted shadow frustum that follows the player.
- **ACES Filmic tone mapping** for natural colour rolloff in bright highlights.
- **Optional EffectComposer** with UnrealBloomPass + custom vignette pass, gated behind `bloom` and `vignette` settings. When both are off, the renderer renders directly to the canvas (preserving the no-post-processing render path).
- **onBeforeCompile shader patches** for wind sway, ground detail, water ripple, glass fresnel, and foliage translucency — preserves the full PBR pipeline (fog, shadows, tone mapping) without re-implementing it.
- **Pointer-lock-loss state clearing** — held keys, mouse buttons, and accumulated mouse delta are all cleared when pointer lock is lost, so input can't leak across pause/resume cycles.
- **Future-proof architecture seams** — biome profiles, entity registry, serializable player state, and quest callback hook all exist as documented extension points. All are zero-cost today (empty registry, undefined callbacks, unused types) but structured so future biomes/NPCs/persistence/quests can slot in without restructuring.

---

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Framework | Next.js 16 (App Router) | Vercel-native, fast refresh, zero-config deployment |
| Language | TypeScript 5 (strict) | Type safety for a complex engine |
| 3D engine | three@0.184 | Industry standard, full WebGL feature set, tiny core |
| Styling | Tailwind CSS 4 | Already part of the scaffold; ideal for HUD work |
| UI primitives | shadcn/ui (available but mostly unused) | The game UI is custom for a more bespoke feel |
| State | React hooks + an imperative `Game` class | React owns the DOM overlay; the engine owns the canvas |

No react-three-fiber, no zustand, no physics engine, no asset loader — all of those would add weight without buying much for this kind of game.

---

## Getting started

### Prerequisites

- Node.js 18+ (or Bun, which the scaffold uses)
- A modern browser with WebGL 2.0

### Install & run locally

```bash
# install dependencies
bun install

# start the dev server
bun run dev
```

The app starts on http://localhost:3000. Open it in your browser, click **Enter the meadow**, and you're in.

### Production build

```bash
bun run build
bun run start
```

---

## Project structure

```
.
├── src/
│   ├── app/
│   │   ├── layout.tsx          # root layout, fonts, metadata, viewport
│   │   ├── page.tsx            # entry route — dynamically imports the game
│   │   └── globals.css         # global styles (full-screen, no-scroll)
│   │
│   ├── components/
│   │   └── fouryam/
│   │       ├── FouryamGame.tsx # top-level React wrapper; mounts canvas + UI
│   │       ├── StartScreen.tsx # pre-game overlay
│   │       ├── HUD.tsx         # in-game stats + clock
│   │       ├── Hotbar.tsx      # 9-slot block picker
│   │       ├── Crosshair.tsx   # center-screen reticle
│   │       └── HelpPanel.tsx   # in-game help overlay (H key)
│   │
│   └── lib/
│       └── fouryam/
│           ├── Game.ts         # main controller: scene, renderer, loop
│           ├── Terrain.ts      # infinite chunked terrain + decorations
│           ├── Player.ts       # first-person controller, head-bob, sprint
│           ├── Sky.ts          # procedural sky, sun, day/night lighting
│           ├── BlockWorld.ts   # placed-block storage + voxel DDA raycast
│           ├── Input.ts        # keyboard/mouse/pointer-lock manager
│           ├── Blocks.ts       # block-type catalogue
│           ├── Utils.ts        # simplex noise, math helpers, PRNG
│           └── types.ts        # shared types & settings
│
├── public/                     # static assets
├── prisma/                     # (unused — game has no DB)
├── next.config.ts
├── tailwind.config.ts
├── tsconfig.json
└── package.json
```

---

## How the engine works

### Game loop

`Game.tick()` is driven by `requestAnimationFrame`. Each frame:

1. **Compute `dt`** in seconds, clamped to 50 ms max so a tab-out never produces a 5-second physics step.
2. **Advance the day/night clock** by `dt / 600` (one full day = 10 minutes).
3. **Update the player** (input → velocity → integration → ground collision → head-bob → camera transform).
4. **Stream chunks** around the player's current XZ. Load any missing chunks within `renderDistance`; unload any chunks outside `renderDistance + 1`.
5. **Update the sky** — sun position derived from time-of-day, all light intensities and colours lerped through smoothstep bands.
6. **Update dust motes** — wrapped around the player to feel infinite.
7. **Raycast for the ghost preview** so the wireframe outline tracks where the next block would land.
8. **Render.**
9. **Emit stats** at 1 Hz to the React HUD via a callback.
10. **Clear input edges** (key-pressed / mouse-pressed flags) ready for the next frame.

### Terrain streaming

The world is divided into 32×32 chunks. Each chunk owns:

- One ground mesh: a 32×32 plane with per-vertex elevation (subtle rolling hills, ±0.7 m amplitude) and per-vertex colour (two greens blended by noise).
- ~220 grass-tuft instances (two crossed quads each, instanced).
- 4–10 rock instances (low-poly icosahedrons, randomly scaled and rotated).
- 18–36 flower instances, split across 5 bud colours.
- 2–6 trees, each a trunk + canopy instanced pair.

All geometries and most materials are shared across chunks; only the per-chunk ground material is cloned (so vertex displacement doesn't leak). Chunks are built lazily when the player walks into range, and disposed (geometry + material + GPU buffer) when the player walks out of range. A soft cap of 256 simultaneous chunks prevents unbounded memory growth — when the cap is reached, the farthest chunk is evicted before a new one is built.

The terrain's `heightAt(x, z)` function is queried by both the chunk builder (to place decorations on the ground) and the player controller (to follow the rolling hills).

### Block placement & raycasting

The `BlockWorld` class stores placed blocks in a `Map<string, BlockId>` keyed by packed integer coordinates `"x|y|z"`. This is sparse — empty cells cost zero memory — and gives O(1) lookup.

For aiming, we run a **voxel DDA** (Amanatides & Woo algorithm) through the block grid starting from the camera position along the camera forward vector. Each voxel the ray crosses is checked against the block map; the first hit wins. We also track the **face normal** of the last voxel boundary we crossed, so the new block can be placed on the correct side of the hit block.

If the DDA doesn't hit a placed block within the 6-metre reach, we fall back to a **ray-ground intersection**: march the ray in small steps and detect when it crosses the terrain heightmap from above. This lets the player place blocks directly on the meadow even when there are no walls to click on.

For rendering, each block type owns a single `InstancedMesh` with dynamic capacity. When the mesh fills up, we allocate a new mesh 1.5× larger, copy all existing matrices, and swap. Removal uses the standard swap-remove trick: the last instance moves into the freed slot, keeping the instance buffer contiguous.

### Day/night cycle

A single `timeOfDay` value in `[0, 1)` drives the entire sky. From it we compute the sun's elevation and azimuth, position the directional light, drive the sky shader's `sunPosition` uniform, and lerp all light intensities and colours through smoothstep bands:

- **Night** (`sunHeight < -0.15`): dim hemispheric light, deep blue fog, no shadows.
- **Dawn/Dusk** (`sunHeight ≈ 0`): warm orange sun, golden-hour tint on the fog.
- **Day** (`sunHeight > 0.3`): bright white-yellow sun, full shadows, blue sky.

The sky dome itself follows the camera so it never feels like there's an edge to the world. The fog colour tracks the horizon colour so the world fades seamlessly into the sky.

### Input

`Input` is a thin manager that:

- Tracks held key state (`keysDown`) and just-pressed edges (`keysPressed`).
- Tracks mouse button state and edges.
- Accumulates pointer-lock mouse delta (`movementX` / `movementY`) and exposes a `consumeMouseDelta()` method that zeros it.
- Throttles wheel events to one slot change per 80 ms (trackpads can fire dozens of wheel events per second).
- Listens for `pointerlockchange` on both the document and the element (browser-quirk defence).
- Maps digit keys `1`–`9` to slot selection and emits high-level actions (`place`, `remove`, `jump`, `sprint-start`, `sprint-end`, `slot-next`, `slot-prev`, `slot-select`, `toggle-help`, `toggle-pause`).

---

## Controls

| Key | Action |
|---|---|
| `W` `A` `S` `D` or Arrow keys | Walk |
| `Shift` | Sprint (small FOV boost) |
| `Space` | Jump (floaty) |
| Mouse | Look around (when pointer-locked) |
| `Left click` | Place the selected block |
| `Right click` | Remove the aimed block |
| `1` – `9` | Select hotbar slot |
| Mouse wheel | Cycle hotbar forward / back |
| `Esc` or `P` | Pause — release mouse, freeze the world |
| `H` | Toggle the in-game help panel |
| Refresh | A brand-new world |

---

## Block library

| Slot | Block | Colour | Notes |
|---|---|---|---|
| 1 | Grass | green | The default skin of the world |
| 2 | Dirt | brown | Rich soil for foundations |
| 3 | Stone | grey | Strong, weather-proof |
| 4 | Cobblestone | darker grey | Old-world paths and walls |
| 5 | Planks | warm tan | Floors and fences |
| 6 | Brick | terracotta | Classic wall material |
| 7 | Wood Log | dark brown | Stack for cabins |
| 8 | Glass | light blue | Transparent — lets sunshine in |
| 9 | Lamp | warm yellow | Glows at night |

The full catalogue lives in `src/lib/fouryam/Blocks.ts`. Add a new entry there and it automatically appears in the instanced-mesh pipeline — no other code needs to change. To put it in the hotbar, add its id to the `HOTBAR` array in the same file.

---

## Performance & optimization

Fouryam is engineered to hold 60 FPS on a mid-range laptop with integrated graphics. Key techniques:

- **Vanilla Three.js, not react-three-fiber.** React only reconciles the HUD overlay. The 60 FPS render loop never triggers a React re-render.
- **InstancedMesh per block type.** 10,000 placed blocks render in at most 14 draw calls (one per type).
- **Shared geometries & materials across chunks.** Only the per-chunk ground material is cloned (because vertex displacement is per-chunk).
- **Per-chunk instanced decorations.** Grass, rocks, flowers, trees — all instanced, all pre-baked at chunk build time, never updated per frame.
- **Frustum culling** is left on for chunk groups; the chunk's group bounding sphere is computed automatically by Three.js.
- **DynamicDrawUsage** on every InstancedMesh so the GPU buffer is mapped for frequent updates.
- **Zero per-frame allocations.** All temporaries (Matrix4, Vector3, Quaternion) are pre-allocated as class fields.
- **Capped delta time** (50 ms). A momentary stutter never cascades.
- **Pixel ratio capped at 2.** Retina screens render at 2× not 3× — a 2.25× fill-rate saving on high-DPI laptops.
- **PCFSoftShadowMap with 2048² shadow texture.** Soft shadows without the cost of VSM.
- **Shadow frustum is 80 m wide and follows the player**, so shadows stay crisp without needing a giant shadow camera.
- **Fog hides the chunk-load pop-in.** New chunks fade in at the fog distance rather than popping in at the edge of the visible region.

---

## Edge cases handled

The code is filled with defences against the kinds of crashes and glitches that turn a relaxing game into a frustrating one:

- **Tab-out / long frames**: `dt` clamped to 50 ms; physics never explodes.
- **Lost pointer lock**: the player freezes; UI shows a "Resume" button.
- **Pointer lock refused** (e.g. document not focused): caught silently; user can retry.
- **Chunk overflow**: when the 256-chunk soft cap is hit, the farthest chunk is evicted before loading a new one.
- **InstancedMesh overflow**: when a block-type's instance buffer fills, a new 1.5× larger mesh is allocated and existing matrices are copied across.
- **Block placement inside the player's head**: detected and rejected.
- **Raycasting into the sky**: returns null, ghost preview hides, no block placed.
- **Raycasting on the open meadow**: ground-ray fallback returns the correct integer coords above the terrain height.
- **Pitch clamp**: ±89°, never flips upside-down.
- **Wheel-event flooding** (trackpads): throttled to one slot change per 80 ms.
- **Right-click context menu**: suppressed only while pointer is locked, so the rest of the page works normally.
- **Browser refresh**: by design, no persistence — the world is reborn.
- **Hot reload during development**: the `dispose()` method tears down every GPU resource so HMR doesn't leak.
- **Empty chunk build**: if `build()` is somehow called twice, the second call is a no-op.
- **Unicode in keys**: handled by `KeyboardEvent.code` rather than `key`, so non-QWERTY layouts work.

---

## Deploying to Vercel

Fouryam is a standard Next.js 16 app — Vercel handles it with zero configuration.

### Option A: one-click deploy

1. Push this repository to GitHub / GitLab / Bitbucket.
2. Go to [vercel.com/new](https://vercel.com/new) and import the repository.
3. Accept the auto-detected framework preset (Next.js).
4. Click **Deploy**. The first build takes ~60 seconds.

### Option B: Vercel CLI

```bash
npm i -g vercel
vercel        # preview deployment
vercel --prod # production deployment
```

### Build settings (auto-detected, listed for reference)

| Setting | Value |
|---|---|
| Framework preset | Next.js |
| Build command | `next build` |
| Output directory | `.next` |
| Install command | `npm install` (or `bun install`) |
| Node version | 18+ |

### Environment variables

None. Fouryam has no backend, no database, no API keys. The entire game runs in the browser.

### Notes on Vercel specifics

- **No SSR concerns.** The game is loaded via `dynamic(() => import('@/components/fouryam/FouryamGame'), { ssr: false })` because Three.js needs `window`. Vercel's edge cache will serve the static chunks aggressively.
- **WebGL on Vercel preview deployments.** Works identically to production — there's nothing special about the hosting.
- **Custom domain.** Add one in the Vercel dashboard; no code changes needed.

---

## Configuration

All tuneable knobs live in `src/lib/fouryam/types.ts` as `DEFAULT_SETTINGS`:

```ts
export const DEFAULT_SETTINGS: GameSettings = {
  renderDistance: 6,       // chunks loaded around the player (radius)
  fov: 72,                 // base field of view in degrees
  mouseSensitivity: 0.0022,
  fovSprintBoost: 8,       // extra FOV degrees while sprinting
  targetFps: 60,           // informational; RAF handles actual cadence
  shadows: true,
  fog: true,
  // Visual sophistication passes (all default on, all can be toggled off):
  stars: true,             // procedural star field + moon disc at night
  godRays: true,           // sprite-based god rays at dawn/dusk
  bloom: true,             // selective bloom on sun disc, lamp glow, bright highlights
  vignette: true,          // subtle screen-edge darkening
  wind: true,              // grass tuft + tree canopy sway via vertex shader
  // Godmode II (LOD + PBR + debug):
  lod: true,               // 3-tier LOD: near (full), mid (half), far (quarter). Cuts draw calls ~45%.
  qualityTier: 'medium',   // 'low' = flat colors, no textures. 'medium' = PBR atlas + normal maps. 'high' = + foliage translucency.
  debugPerf: false,        // F3 toggles an in-game draw-call / triangle / LOD readout.
  // Godmode III (organic world + photorealism + waterfalls + cinematic motion):
  waterfalls: true,        // procedural waterfalls where terrain drops sharply. Shader-driven motion.
  // Godmode IV (near-photoreal push — light, shadow, surface, motion):
  // (No new settings — this pass tuned existing systems: sun orbit fix,
  // fog halved, shadow map 2048→4096, textures 64px→128px, geometry
  // higher-poly, color grading pass added, landing-impact camera dip.)
};
```

Each visual setting is gated behind its own flag so players on low-end hardware can switch off the expensive ones (bloom is the heaviest — it adds several fullscreen-quad draws per frame via EffectComposer). When both `bloom` and `vignette` are off, the renderer renders directly to the canvas (preserving the original, no-post-processing render path).

**LOD system** (`lod` setting, default on): chunks are assigned to one of three tiers at build time based on their Chebyshev distance from the player's chunk:
- **NEAR** (0–2 chunks): full 24×24 ground subdivisions (smooth organic hills), all decorations at full count with organic displacement, full shadows. Indistinguishable from hand-crafted terrain.
- **MID** (3–4 chunks): 8×8 ground, half grass, no mushrooms, half flowers. Shadows still on for trees.
- **FAR** (5+ chunks): 4×4 ground, quarter grass, no rocks/flowers/pines/mushrooms, no shadows. Only silhouette trees remain as landmarks.

LOD bands are defined in `src/lib/fouryam/LOD.ts` and are tunable (`LOD_NEAR_MAX_DIST`, `LOD_MID_MAX_DIST`).

**Quality tiers** (`qualityTier` setting):
- `'low'`: flat-color MeshStandardMaterials, no textures, no normal maps, no fresnel on water/glass. Fastest.
- `'medium'` (default): procedural texture atlas (one 256×256 diffuse + one 256×256 normal map, ~512KB GPU memory) with per-block roughness/metalness values, fresnel water/glass. Real PBR surface response at zero extra draw-call cost.
- `'high'`: `'medium'` plus subsurface-ish foliage translucency (tree canopies glow when backlit by the sun).

**Debug perf readout** (`debugPerf` setting, toggle with F3): overlays draw-call count, triangle count, chunk count, and LOD distribution (near/mid/far) on the HUD. Zero cost when off (the fields aren't even populated in the stats object).

Other tuneables scattered through the codebase:

- `DAY_LENGTH_SECONDS` (Sky.ts) — length of one full day/night cycle, default 600 s.
- `CHUNK_SIZE` (Terrain.ts) — chunk side length in metres, default 32.
- `MAX_CHUNKS` (Terrain.ts) — soft cap on simultaneously loaded chunks, default 256.
- `MAX_REACH` (BlockWorld.ts) — how far the player can place / remove blocks, default 6 m.
- `WALK_SPEED`, `SPRINT_SPEED`, `JUMP_VELOCITY`, `GRAVITY`, `HEAD_BOB_AMPLITUDE` (Player.ts) — movement feel.
- `STAR_COUNT` (Sky.ts) — number of instanced stars, default 800.
- `LOD_NEAR_MAX_DIST`, `LOD_MID_MAX_DIST` (LOD.ts) — LOD distance bands, default 2 and 4 chunks.
- Bloom `strength`/`radius`/`threshold` (PostFX.ts) — tuned for meditative rather than flashy bloom.
- `TILE_SIZE`, `ATLAS_COLS` (TextureAtlas.ts) — procedural atlas tile size and grid layout.

To add a new block type:

1. Add an entry to `BLOCKS` in `src/lib/fouryam/Blocks.ts` (including PBR values: `roughness`, `metalness`, `normalStrength`, `atlasTile`).
2. Add its `BlockId` to the `HOTBAR` array (in the slot you want it to appear).
3. Add a tile renderer to `TextureAtlas.ts` if the atlas doesn't already have a matching tile.
4. Done. The instanced-mesh pipeline, PBR material, and hotbar UI pick it up automatically.

To add a specialised material for a block type (e.g. the water ripple shader or the glass fresnel):

1. Add a `createXxxMaterial()` function in `src/lib/fouryam/BlockMaterials.ts`.
2. Add a branch for the block id in `BlockWorld.createLayer()`.
3. If the material has a time-driven uniform, expose it via an accessor on `BlockWorld` and advance it in `Game.tick()`.

**Performance target**: maintain 60 FPS on integrated graphics at the default render distance (6) with PBR materials and 3-tier LOD active. Measured steady-state: ~580 draw calls, ~86k triangles, 169 chunks (25 near / 56 mid / 88 far). Toggle F3 in-game to see live numbers.

---

## Roadmap

Fouryam is intentionally small, but a few directions are natural extensions:

- **Sound design**: ambient meadow wind, soft footstep thuds, a gentle chime on block placement.
- **Save & share**: optional localStorage persistence with a "new world" button.
- **More block types**: water that flows, slabs & stairs, fences, signs.
- **Multiplayer**: a websocket mini-service relaying block placements between players in the same world seed.
- **Photo mode**: a key that hides the HUD and lets the player fly the camera around their build.
- **Mobile touch controls**: on-screen joystick + look pad, with a reorganised hotbar.
- **Plugin API**: user-authored block types loaded via URL parameter.

None of these are planned — they're just the directions the architecture cleanly supports.

---

## Credits

**Built by Abhishek Shah**

- Portfolio: [abhishekshah.vercel.app](https://abhishekshah.vercel.app)
- Email: [abhishek.aimarine@gmail.com](mailto:abhishek.aimarine@gmail.com)

Fouryam was crafted as a meditative exercise — a small, calm world you can step into and out of without commitment. If you find yourself relaxing while paving a road through a meadow at dusk, the project has done its job.

---

## License

MIT. Use it, fork it, ship your own meditative builder. attribution appreciated but not required.

---

*Fouryam — an endless meadow under a slow sun.*
