/**
 * Fouryam — LOD (Level of Detail) configuration
 * ---------------------------------------------
 * Centralises all LOD distance bands and per-tier decoration counts so they
 * are tunable in one place rather than scattered through Terrain.ts.
 *
 * Design:
 *   - Three tiers: NEAR, MID, FAR. Each is defined by a chunk-distance
 *     band (in units of chunks from the player's current chunk).
 *   - The chunk builder queries `getLodTier(chunkDist)` once at build time
 *     to get a `LodTier` object, which carries:
 *       - groundSubdivisions: the ground plane's XZ subdivision count
 *       - decoration multipliers: per-decoration-type instance count factors
 *       - shadowCast: whether decorations in this tier cast shadows
 *       - skipDecorations: which decoration categories to skip entirely
 *   - The tier is fixed for the chunk's lifetime (no per-frame swapping).
 *     This is the key insight that makes LOD cheap: the decision is made
 *     once at chunk build time, and the resulting InstancedMesh counts are
 *     baked. When the player walks and a chunk is unloaded + a new one
 *     loaded, the new chunk gets the right tier for its distance at that
 *     moment.
 *
 * Cost accounting:
 *   - NEAR (0-2 chunks): full detail, all decorations, full shadows.
 *     Same as the pre-LOD behaviour. ~250 instances per chunk.
 *   - MID (3-4 chunks): half grass, full trees, no mushrooms, half flowers.
 *     Shadows still on for trees. ~120 instances per chunk.
 *   - FAR (5+ chunks): quarter grass, simple trees only (no pine), no
 *     flowers/mushrooms/rocks, no shadows. ~40 instances per chunk.
 *
 * Expected savings at renderDistance 6 (13×13 = 169 chunks):
 *   - NEAR: 5×5 = 25 chunks at full detail
 *   - MID:  9×9 - 5×5 = 56 chunks at half detail
 *   - FAR:  13×13 - 9×9 = 88 chunks at quarter detail
 *   - Total instances: ~25*250 + 56*120 + 88*40 = 6,250 + 6,720 + 3,520 = 16,490
 *   - Pre-LOD: 169 * 250 = 42,250
 *   - That's a ~61% reduction in instance count, and a proportional
 *     reduction in triangles. Draw calls drop too because we skip empty
 *     layers entirely (a FAR chunk has no mushroom/flower/pine layers at all).
 */

export type LodLevel = 'near' | 'mid' | 'far';

export interface LodTier {
  level: LodLevel;
  /** Ground plane XZ subdivision count. Higher = more verts = smoother hills. */
  groundSubdivisions: number;
  /** Multiplier applied to the base decoration count for each category.
   *  0 means the category is skipped entirely (no InstancedMesh created). */
  grassMultiplier: number;
  rockMultiplier: number;
  flowerMultiplier: number;
  treeMultiplier: number;
  pineMultiplier: number;
  mushroomMultiplier: number;
  /** Whether decorations in this tier cast shadows. Far tiers drop this
   *  because shadows are low-frequency and the shadow map resolution is
   *  better spent on near geometry. */
  shadowCast: boolean;
}

// Distance bands (in chunk units from the player's current chunk).
// Tunable: widen NEAR for more detail at the cost of perf; narrow it for
// the opposite. These are the values that hit the 60-FPS-on-integrated-
// graphics target while keeping the near field (where the player actually
// looks) indistinguishable from full detail.
export const LOD_NEAR_MAX_DIST = 2; // chunks 0,1,2 → NEAR
export const LOD_MID_MAX_DIST = 4;  // chunks 3,4 → MID
// Anything beyond LOD_MID_MAX_DIST → FAR

const NEAR_TIER: LodTier = {
  level: 'near',
  // Pass 3 (Directive III): bumped from 16 to 24 subdivisions for smoother
  // near-field hills. Cost: 625 verts vs 289 (per NEAR chunk), but only
  // 25 chunks are NEAR at any time = ~15.6k verts total for near ground.
  // The LOD system keeps MID (8) and FAR (4) cheap, so total ground vert
  // count stays well within budget.
  groundSubdivisions: 24,
  grassMultiplier: 1.0,
  rockMultiplier: 1.0,
  flowerMultiplier: 1.0,
  treeMultiplier: 1.0,
  pineMultiplier: 1.0,
  mushroomMultiplier: 1.0,
  shadowCast: true,
};

const MID_TIER: LodTier = {
  level: 'mid',
  groundSubdivisions: 8,   // 81 verts — half resolution
  grassMultiplier: 0.5,    // 110 tufts instead of 220
  rockMultiplier: 0.5,
  flowerMultiplier: 0.4,
  treeMultiplier: 1.0,     // keep trees — they're the visual landmark
  pineMultiplier: 0.5,
  mushroomMultiplier: 0.0, // skip mushrooms in mid tier
  shadowCast: true,
};

const FAR_TIER: LodTier = {
  level: 'far',
  groundSubdivisions: 4,   // 25 verts — quarter resolution
  grassMultiplier: 0.25,   // 55 tufts
  rockMultiplier: 0.0,     // skip rocks in far tier
  flowerMultiplier: 0.0,   // skip flowers
  treeMultiplier: 0.5,     // keep some trees as silhouette landmarks
  pineMultiplier: 0.0,     // skip pines
  mushroomMultiplier: 0.0,
  shadowCast: false,       // far decorations don't cast shadows
};

/**
 * Returns the LOD tier for a chunk at the given Chebyshev distance from
 * the player's current chunk. Chebyshev distance = max(|dx|, |dz|), which
 * matches the square chunk-load pattern in Terrain.update().
 *
 * If LOD is disabled (lod=false in settings), always returns NEAR —
 * preserving the pre-LOD behaviour exactly.
 */
export function getLodTier(chunkDist: number, lodEnabled: boolean): LodTier {
  if (!lodEnabled) return NEAR_TIER;
  if (chunkDist <= LOD_NEAR_MAX_DIST) return NEAR_TIER;
  if (chunkDist <= LOD_MID_MAX_DIST) return MID_TIER;
  return FAR_TIER;
}

/**
 * Helper: compute the Chebyshev distance from the player's chunk to a
 * given chunk. Used by the chunk builder to pick the right tier.
 */
export function chunkDistance(
  playerChunkX: number,
  playerChunkZ: number,
  chunkX: number,
  chunkZ: number,
): number {
  return Math.max(Math.abs(chunkX - playerChunkX), Math.abs(chunkZ - playerChunkZ));
}
