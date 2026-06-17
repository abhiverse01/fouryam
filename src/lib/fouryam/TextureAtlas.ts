/**
 * Fouryam — procedural texture atlas
 * -----------------------------------
 * Generates a single canvas-based texture atlas at startup, with one tile
 * per block type. Each tile is a procedurally generated diffuse texture
 * tuned to the block's character:
 *
 *   - grass: green noise with subtle blade hints
 *   - dirt: brown clumpy noise
 *   - stone: grey crackled noise
 *   - wood: brown with vertical grain lines
 *   - brick: red with mortar grid lines
 *   - planks: tan with horizontal plank seams
 *   - sand: warm fine grain
 *   - snow: near-white with subtle blue noise
 *   - glass: faint blue tint, near-transparent
 *   - water: deep blue with caustic hints
 *   - road: dark grey with subtle tar noise
 *   - lamp: warm yellow with glow
 *   - leaves: green with vein hints
 *   - cobble: grey with stone outlines
 *
 * Why procedural instead of loading image files:
 *   - No asset pipeline, no external files, no loading delay.
 *   - The whole atlas is one CanvasTexture uploaded once at startup.
 *   - Total memory: one 4×4 grid of 64×64 tiles = 256×256 texture = 256KB.
 *   - All block materials share this atlas, so InstancedMesh draw calls
 *     stay batched per block type (no texture-swap overhead).
 *
 * The atlas also generates a matching normal-map atlas (same layout) so
 * each block gets a proper normal map derived from the diffuse's luminance
 * gradient. This is the "PBR for cheap" move: real surface response
 * without an asset pipeline.
 */

import * as THREE from 'three';
import type { BlockId, BlockDef } from './types';

const TILE_SIZE = 128;
const ATLAS_COLS = 4; // 4×4 grid = 16 tiles (we use 14)
const ATLAS_ROWS = 4;
const ATLAS_W = TILE_SIZE * ATLAS_COLS;
const ATLAS_H = TILE_SIZE * ATLAS_ROWS;

/** Tile layout: maps each block's atlasTile name to a grid position. */
const TILE_LAYOUT: Record<string, [number, number]> = {
  grass:   [0, 0], dirt:   [1, 0], stone:  [2, 0], wood:   [3, 0],
  brick:   [0, 1], planks: [1, 1], sand:   [2, 1], snow:   [3, 1],
  glass:   [0, 2], water:  [1, 2], road:   [2, 2], lamp:   [3, 2],
  leaves:  [0, 3], cobble: [1, 3],
};

export interface AtlasTextures {
  diffuse: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
  /** UV rect for each block tile: [u0, v0, u1, v1] in atlas space. */
  tiles: Record<string, [number, number, number, number]>;
}

/**
 * Generate the procedural atlas. Returns diffuse + normal CanvasTextures
 * plus the UV rect map. Call once at startup; cache forever.
 *
 * @param anisotropy The renderer's max anisotropy level (for oblique-angle
 *   texture filtering). Pass `renderer.capabilities.getMaxAnisotropy()`.
 *   0 = no anisotropic filtering (cheapest, blurriest at oblique angles).
 */
export function generateAtlas(anisotropy: number = 0): AtlasTextures {
  // --- Diffuse atlas -------------------------------------------------
  const diffuseCanvas = document.createElement('canvas');
  diffuseCanvas.width = ATLAS_W;
  diffuseCanvas.height = ATLAS_H;
  const dctx = diffuseCanvas.getContext('2d')!;

  // --- Normal atlas --------------------------------------------------
  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = ATLAS_W;
  normalCanvas.height = ATLAS_H;
  const nctx = normalCanvas.getContext('2d')!;

  const tiles: Record<string, [number, number, number, number]> = {};

  // Render each tile
  for (const [tileName, [col, row]] of Object.entries(TILE_LAYOUT)) {
    const x0 = col * TILE_SIZE;
    const y0 = row * TILE_SIZE;
    renderTileDiffuse(dctx, x0, y0, tileName);
    renderTileNormal(nctx, x0, y0, tileName);
    // UV rect: note V is flipped in Three.js (0 at bottom)
    const u0 = x0 / ATLAS_W;
    const u1 = (x0 + TILE_SIZE) / ATLAS_W;
    const v1 = 1.0 - y0 / ATLAS_H;
    const v0 = 1.0 - (y0 + TILE_SIZE) / ATLAS_H;
    tiles[tileName] = [u0, v0, u1, v1];
  }

  const diffuse = new THREE.CanvasTexture(diffuseCanvas);
  diffuse.colorSpace = THREE.SRGBColorSpace;
  diffuse.magFilter = THREE.LinearFilter;
  diffuse.minFilter = THREE.LinearMipmapLinearFilter;
  diffuse.generateMipmaps = true;
  diffuse.wrapS = THREE.RepeatWrapping;
  diffuse.wrapT = THREE.RepeatWrapping;
  // Pass 3 (Directive III): anisotropic filtering so textures stay sharp
  // at oblique viewing angles (e.g. the ground stretching into the
  // distance). This is one of the highest-impact cheap realism wins —
  // without it, ground textures blur into mush at grazing angles.
  if (anisotropy > 0) diffuse.anisotropy = anisotropy;

  const normal = new THREE.CanvasTexture(normalCanvas);
  normal.colorSpace = THREE.NoColorSpace; // normal maps are linear data
  normal.magFilter = THREE.LinearFilter;
  normal.minFilter = THREE.LinearMipmapLinearFilter;
  normal.generateMipmaps = true;
  normal.wrapS = THREE.RepeatWrapping;
  normal.wrapT = THREE.RepeatWrapping;
  if (anisotropy > 0) normal.anisotropy = anisotropy;

  return { diffuse, normal, tiles };
}

/* ------------------------------------------------------------------ *
 * Per-tile diffuse renderers                                          *
 * ------------------------------------------------------------------ */

// Seeded PRNG for deterministic textures (same as Utils.mulberry32, inlined
// to avoid a cross-module import for a one-time-use function).
function makeRng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function renderTileDiffuse(ctx: CanvasRenderingContext2D, x0: number, y0: number, tile: string) {
  const rng = makeRng(hashString(tile));
  const img = ctx.createImageData(TILE_SIZE, TILE_SIZE);
  const data = img.data;

  // Directive IV: pre-generate a multi-octave noise field for this tile
  // so we get richer detail at 128px. The noise is sampled per-pixel with
  // 3 octaves at increasing frequency, giving fine grain + medium structure
  // + broad variation — the layered detail that makes textures read as
  // real surfaces rather than flat color.
  const noiseField = generateNoiseField(TILE_SIZE, TILE_SIZE, rng, 3);

  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const i = (y * TILE_SIZE + x) * 4;
      const n = noiseField[y * TILE_SIZE + x];
      const [r, g, b, a] = sampleDiffuse(tile, x, y, n, rng);
      data[i + 0] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  ctx.putImageData(img, x0, y0);
}

/**
 * Generates a multi-octave value-noise field. Returns a Float32Array of
 * size w*h, values in [0, 1]. 3 octaves gives fine + medium + broad detail.
 */
function generateNoiseField(w: number, h: number, rng: () => number, octaves: number): Float32Array {
  const field = new Float32Array(w * h);
  let maxAmp = 0;
  let amp = 1;
  let freq = 1;
  // Generate one low-res noise grid per octave and bilinear-upsample
  const octaveGrids: { grid: Float32Array; gw: number; gh: number; amp: number }[] = [];
  for (let o = 0; o < octaves; o++) {
    const gw = Math.max(2, Math.ceil(w / Math.pow(2, octaves - o - 1)));
    const gh = Math.max(2, Math.ceil(h / Math.pow(2, octaves - o - 1)));
    const grid = new Float32Array(gw * gh);
    for (let i = 0; i < grid.length; i++) grid[i] = rng();
    octaveGrids.push({ grid, gw, gh, amp });
    maxAmp += amp;
    amp *= 0.5;
    freq *= 2;
  }
  // Sample each octave with bilinear interpolation and sum
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      let norm = 0;
      for (const { grid, gw, gh, amp } of octaveGrids) {
        const fx = (x / w) * (gw - 1);
        const fy = (y / h) * (gh - 1);
        const ix = Math.floor(fx), iy = Math.floor(fy);
        const tx = fx - ix, ty = fy - iy;
        const a = grid[iy * gw + ix];
        const b = grid[iy * gw + Math.min(ix + 1, gw - 1)];
        const c = grid[Math.min(iy + 1, gh - 1) * gw + ix];
        const d = grid[Math.min(iy + 1, gh - 1) * gw + Math.min(ix + 1, gw - 1)];
        const v = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
        sum += v * amp;
        norm += amp;
      }
      field[y * w + x] = sum / norm;
    }
  }
  return field;
}

/** Returns [r, g, b, a] 0..255 for a single pixel of the given tile.
 *  Directive IV: now takes a pre-computed noise value (0..1) from the
 *  multi-octave noise field, giving richer detail than single-sample rng. */
function sampleDiffuse(tile: string, x: number, y: number, n: number, rng: () => number): [number, number, number, number] {
  switch (tile) {
    case 'grass': {
      // Green with multi-octave blade variation + darker speckles
      const speckle = rng() > 0.97 ? 0.6 : 1.0; // occasional dark speckle
      const v = (0.65 + n * 0.35) * speckle;
      return [Math.floor(106 * v), Math.floor(168 * v), Math.floor(79 * v), 255];
    }
    case 'dirt': {
      // Brown with clumpy variation
      const v = 0.65 + n * 0.35;
      return [Math.floor(139 * v), Math.floor(111 * v), Math.floor(71 * v), 255];
    }
    case 'stone': {
      // Grey with crackled multi-octave variation + occasional dark cracks
      const crack = (Math.sin(x * 0.15) * Math.sin(y * 0.12) > 0.85) ? 0.5 : 1.0;
      const v = (0.7 + n * 0.3) * crack;
      const c = Math.floor(138 * v);
      return [c, Math.floor(141 * v), Math.floor(146 * v), 255];
    }
    case 'wood': {
      // Bark with vertical grain + ring patterns
      const grain = Math.sin(x * 0.25) * 0.15 + Math.sin(x * 0.08 + y * 0.03) * 0.12;
      const rings = Math.sin(Math.hypot(x - 64, y - 64) * 0.15) * 0.1;
      const v = 0.7 + n * 0.25 + grain + rings;
      return [Math.floor(107 * v), Math.floor(79 * v), Math.floor(42 * v), 255];
    }
    case 'brick': {
      // Red with mortar grid (brick pattern: offset rows)
      const rowH = 32;
      const brickW = 64;
      const offsetRow = Math.floor(y / rowH) % 2 === 1;
      const bx = offsetRow ? x + brickW / 2 : x;
      const inMortarY = (y % rowH) < 3 || (y % rowH) > rowH - 3;
      const inMortarX = (bx % brickW) < 3;
      if (inMortarY || inMortarX) {
        return [110, 100, 92, 255]; // mortar
      }
      const v = 0.75 + n * 0.25;
      return [Math.floor(168 * v), Math.floor(71 * v), Math.floor(43 * v), 255];
    }
    case 'planks': {
      // Tan with horizontal plank seams every 32px + wood grain
      const inSeam = (y % 32) < 2;
      if (inSeam) return [85, 62, 33, 255];
      const grain = Math.sin(y * 0.2 + x * 0.04) * 0.12 + Math.sin(y * 0.6) * 0.05;
      const v = 0.75 + n * 0.25 + grain;
      return [Math.floor(184 * v), Math.floor(138 * v), Math.floor(77 * v), 255];
    }
    case 'sand': {
      // Fine grain with subtle dune ripples
      const ripple = Math.sin(x * 0.08 + y * 0.05) * 0.08;
      const v = 0.88 + n * 0.12 + ripple;
      return [Math.floor(230 * v), Math.floor(214 * v), Math.floor(168 * v), 255];
    }
    case 'snow': {
      // Near-white with subtle blue noise + sparkle
      const sparkle = rng() > 0.98 ? 1.1 : 1.0;
      const v = Math.min(1, (0.9 + n * 0.1) * sparkle);
      return [Math.floor(244 * v), Math.floor(248 * v), 255, 255];
    }
    case 'glass': {
      return [169, 216, 240, 40];
    }
    case 'water': {
      // Deep blue with caustic-like patterns
      const caustic = Math.sin(x * 0.15) * Math.sin(y * 0.15) * 0.15 + Math.sin(x * 0.08 + y * 0.06) * 0.1;
      const v = 0.8 + n * 0.12 + caustic;
      return [Math.floor(42 * v), Math.floor(111 * v), Math.floor(151 * v), 255];
    }
    case 'road': {
      const v = 0.82 + n * 0.18;
      return [Math.floor(43 * v), Math.floor(43 * v), Math.floor(48 * v), 255];
    }
    case 'lamp': {
      const cx = TILE_SIZE / 2, cy = TILE_SIZE / 2;
      const dist = Math.hypot(x - cx, y - cy) / (TILE_SIZE / 2);
      const glow = Math.max(0, 1 - dist) * 0.35;
      const v = 0.8 + n * 0.2 + glow;
      return [Math.floor(247 * v), Math.floor(215 * v), Math.floor(116 * v), 255];
    }
    case 'leaves': {
      // Green with vein-like darker patterns
      const vein = Math.sin(x * 0.2) * Math.sin(y * 0.15) > 0.7 ? 0.7 : 1.0;
      const v = (0.55 + n * 0.45) * vein;
      return [Math.floor(74 * v), Math.floor(122 * v), Math.floor(58 * v), 255];
    }
    case 'cobble': {
      // Grey with stone outlines (Voronoi-ish at higher res)
      const cellX = Math.floor(x / 32), cellY = Math.floor(y / 32);
      const edge = (x % 32 < 3) || (y % 32 < 3);
      if (edge) return [55, 55, 60, 255];
      const v = 0.65 + ((cellX * 7 + cellY * 13) % 5) / 5 * 0.3 + n * 0.15;
      const c = Math.floor(111 * v);
      return [c, c, Math.floor(120 * v), 255];
    }
    default:
      return [128, 128, 128, 255];
  }
}

/* ------------------------------------------------------------------ *
 * Per-tile normal map renderers                                       *
 *                                                                    *
 * We derive a normal map from the diffuse tile's luminance gradient. *
 * For each pixel, sample the diffuse to the left/right and up/down,   *
 * compute the height difference, and pack it as a tangent-space      *
 * normal (RGB = XY offset + Z). This is the standard "generate normal *
 * from height" technique.                                            *
 * ------------------------------------------------------------------ */

function renderTileNormal(ctx: CanvasRenderingContext2D, x0: number, y0: number, tile: string) {
  const rng = makeRng(hashString(tile) + 1);
  const img = ctx.createImageData(TILE_SIZE, TILE_SIZE);
  const data = img.data;

  // First, generate a height map for this tile
  const heights = new Float32Array(TILE_SIZE * TILE_SIZE);
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      heights[y * TILE_SIZE + x] = sampleHeight(tile, x, y, rng);
    }
  }

  // Then compute normals from the height gradient
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const i = (y * TILE_SIZE + x) * 4;
      const xl = heights[y * TILE_SIZE + Math.max(0, x - 1)];
      const xr = heights[y * TILE_SIZE + Math.min(TILE_SIZE - 1, x + 1)];
      const yu = heights[Math.max(0, y - 1) * TILE_SIZE + x];
      const yd = heights[Math.min(TILE_SIZE - 1, y + 1) * TILE_SIZE + x];
      const dx = (xr - xl) * 2.0;
      const dy = (yd - yu) * 2.0;
      const len = Math.hypot(dx, dy, 1.0);
      data[i + 0] = Math.floor(((dx / len) * 0.5 + 0.5) * 255);
      data[i + 1] = Math.floor(((dy / len) * 0.5 + 0.5) * 255);
      data[i + 2] = Math.floor(((1.0 / len) * 0.5 + 0.5) * 255);
      data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, x0, y0);
}

/** Returns a height 0..1 for a single pixel of the given tile. */
function sampleHeight(tile: string, x: number, y: number, rng: () => number): number {
  const n = rng();
  switch (tile) {
    case 'grass': return 0.5 + n * 0.3 + Math.sin(x * 0.5) * 0.1;
    case 'dirt': return 0.4 + n * 0.5;
    case 'stone': return 0.5 + n * 0.4 + Math.sin(x * 0.2 + y * 0.15) * 0.15;
    case 'wood': return 0.5 + Math.abs(Math.sin(x * 0.4)) * 0.3 + n * 0.1;
    case 'brick': {
      const rowH = 16, brickW = 32;
      const offsetRow = Math.floor(y / rowH) % 2 === 1;
      const bx = offsetRow ? x + brickW / 2 : x;
      const inMortar = (y % rowH) < 2 || (y % rowH) > rowH - 2 || (bx % brickW) < 2;
      return inMortar ? 0.2 : 0.6 + n * 0.2;
    }
    case 'planks': {
      const inSeam = (y % 16) < 1;
      return inSeam ? 0.2 : 0.6 + n * 0.2;
    }
    case 'sand': return 0.5 + n * 0.2;
    case 'snow': return 0.7 + n * 0.15;
    case 'glass': return 0.5;
    case 'water': return 0.5 + Math.sin(x * 0.3) * Math.sin(y * 0.3) * 0.2;
    case 'road': return 0.5 + n * 0.15;
    case 'lamp': return 0.6 + n * 0.1;
    case 'leaves': return 0.4 + n * 0.5;
    case 'cobble': {
      const edge = (x % 16 < 2) || (y % 16 < 2);
      return edge ? 0.2 : 0.6 + n * 0.2;
    }
    default: return 0.5;
  }
}

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  }
  return h >>> 0;
}

/**
 * Compute the UV transform for a block type: the offset and repeat that
 * maps a cube's faces into the right tile of the atlas. Used by
 * BlockWorld.createLayer() when setting up the material.
 */
export function getTileUV(atlas: AtlasTextures, tileName: string | undefined): { offset: THREE.Vector2; repeat: THREE.Vector2 } {
  if (!tileName || !atlas.tiles[tileName]) {
    return { offset: new THREE.Vector2(0, 0), repeat: new THREE.Vector2(1, 1) };
  }
  const [u0, v0, u1, v1] = atlas.tiles[tileName];
  const offset = new THREE.Vector2(u0, v0);
  const repeat = new THREE.Vector2(u1 - u0, v1 - v0);
  return { offset, repeat };
}
