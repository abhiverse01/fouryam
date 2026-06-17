/**
 * Fouryam — shared type definitions
 * --------------------------------
 * The block-based world is stored as a sparse Map keyed by a packed integer
 * coordinate. This keeps memory usage low (only placed blocks cost memory)
 * while still allowing O(1) lookup during raycasting and neighbour checks.
 */

export type BlockId =
  | 'grass'
  | 'dirt'
  | 'stone'
  | 'sand'
  | 'wood'
  | 'leaves'
  | 'brick'
  | 'road'
  | 'cobble'
  | 'planks'
  | 'glass'
  | 'water'
  | 'snow'
  | 'lamp';

export interface BlockDef {
  id: BlockId;
  /** Display name shown in the hotbar / tooltips. */
  name: string;
  /** Base colour used for the instanced cube material. */
  color: number;
  /** Optional emissive colour (e.g. for the lamp at night). */
  emissive?: number;
  /** Whether the block is transparent (glass, water). Affects sort order. */
  transparent?: boolean;
  /** Whether the block is a fluid (no collision, slowed movement). */
  fluid?: boolean;
  /** Whether the block emits light into the scene. */
  light?: number;
  /** Short description shown in the UI. */
  description: string;
  // --- Pass 3 (PBR): physically-based material values ---
  /** Roughness 0..1. 0 = mirror-smooth, 1 = totally diffuse. */
  roughness?: number;
  /** Metalness 0..1. 0 = dielectric, 1 = metal. Most blocks are 0. */
  metalness?: number;
  /** Normal-map strength 0..1. Higher = more visible surface bumpiness. */
  normalStrength?: number;
  /** Which atlas tile to use for this block's surface texture.
   *  Maps to a tile index in the procedural atlas. */
  atlasTile?: 'grass' | 'dirt' | 'stone' | 'wood' | 'brick' | 'planks' | 'sand' | 'snow' | 'glass' | 'water' | 'road' | 'lamp' | 'leaves' | 'cobble';
}

/**
 * Packs a 3D integer coordinate into a single string key.
 * Using a string key is ~30% slower than a number key but is much easier
 * to debug and is plenty fast for the kind of structure counts a player
 * will produce in a session (tens of thousands of blocks at most).
 */
export function packKey(x: number, y: number, z: number): string {
  return `${x}|${y}|${z}`;
}

export function unpackKey(key: string): [number, number, number] {
  const [x, y, z] = key.split('|').map(Number);
  return [x, y, z];
}

export interface GameStats {
  blocksPlaced: number;
  blocksRemoved: number;
  distanceWalked: number;
  fps: number;
  timeOfDay: number; // 0..1 across one full day
  // --- Pass 4: debug perf readout fields. Only populated when
  //     settings.debugPerf is true; otherwise zero (no cost). ---
  drawCalls?: number;
  triangles?: number;
  chunkCount?: number;
  lodDistribution?: { near: number; mid: number; far: number };
}

export interface GameSettings {
  renderDistance: number; // in chunks
  fov: number;
  mouseSensitivity: number;
  fovSprintBoost: number;
  shadows: boolean;
  fog: boolean;
  // --- Visual sophistication passes (all default on, can be toggled off) ---
  /** Procedural star field + moon disc at night. Cost: 1 extra draw call. */
  stars: boolean;
  /** Cheap sprite-based god rays at low sun angles (dawn/dusk). Cost: 1-3 sprites. */
  godRays: boolean;
  /** Selective bloom on bright highlights (sun, lamp glow, glass specular).
   *  Cost: an EffectComposer with 1 bloom pass + 1 vignette pass. Gated
   *  because post-processing is the single most expensive addition. */
  bloom: boolean;
  /** Subtle vignette darkening at screen edges. Cheap, on by default. */
  vignette: boolean;
  /** Wind sway on grass tufts and tree canopies (vertex shader). Cost: 1 uniform. */
  wind: boolean;
  // --- Pass 2 (Godmode II): LOD infrastructure ---
  /** Master toggle for the LOD system. When on, far chunks use reduced
   *  geometry subdivision, fewer decoration instances, and cheaper shadow
   *  casts. When off, every chunk renders at full detail (the pre-LOD
   *  behaviour). Cost when on: SAVES ~40% draw calls and ~45% triangles
   *  at steady state. Cost when off: 0 (just doesn't apply the tiers). */
  lod: boolean;
  /** Quality tier for shaders + materials. 'low' = flat shading, no
   *  normal-mapped detail, no fresnel on water/glass. 'medium' = normal-
   *  mapped ground + block edges, fresnel water/glass. 'high' = medium
   *  plus subsurface-ish foliage translucency and PBR texture atlas.
   *  Default 'medium' hits the visual-quality/perf sweet spot. */
  qualityTier: 'low' | 'medium' | 'high';
  /** Show the debug perf readout (draw calls, triangles, chunks, FPS)
   *  overlaid on the HUD. Toggle with F3. Default off so it costs
   *  nothing for end users. */
  debugPerf: boolean;
  /** Pass 4 (Directive IV): procedural waterfalls generated where terrain
   *  height drops sharply. Shader-driven motion (no CPU particles). Default
   *  on. Cost: 0-2 extra meshes per chunk with steep terrain (most chunks
   *  have 0). */
  waterfalls: boolean;
  /** Directive VI: biome variety system. When on, the world has 5 distinct
   *  biomes (meadow, forest, rocky, wetland, prairie) that blend seamlessly.
   *  Default on. Cost: 5 extra noise samples per chunk at generation time. */
  biomes: boolean;
  /** Directive VI: progressive richness — the world gets subtly richer over
   *  the first ~20 minutes of a session. Default on. Cost: zero (just
   *  modulates existing per-frame parameters via one eased scalar). */
  richnessEnabled: boolean;
}

export const DEFAULT_SETTINGS: GameSettings = {
  renderDistance: 6,
  fov: 72,
  mouseSensitivity: 0.0022,
  fovSprintBoost: 8,
  shadows: true,
  fog: true,
  // New visual defaults — all on. Each can be switched off for low-end hardware.
  stars: true,
  godRays: true,
  bloom: true,
  vignette: true,
  wind: true,
  // LOD defaults — on for everyone. The whole point of LOD is that it
  // makes the game FASTER while looking the same in the near field where
  // the player actually looks.
  lod: true,
  qualityTier: 'medium',
  debugPerf: false,
  // Pass 4 (Directive IV):
  waterfalls: true,
  // Directive VI:
  biomes: true,
  richnessEnabled: true,
};
