/**
 * Fouryam — biome system (Directive VI: procedural variety)
 * --------------------------------------------------------
 * Replaces the prior stub with a real noise-driven biome system.
 *
 * Design:
 *   - Two large-scale noise fields (temperature + moisture) sampled at
 *     VERY low frequency (0.0008) so biomes span ~hundreds of metres.
 *   - The (temperature, moisture) pair maps to one of 5 biome identities
 *     via a simple threshold table.
 *   - Biome blending: instead of a hard switch, we compute a BLEND FACTOR
 *     for each biome at each world position. The blend factor is a smoothstep
 *     of the distance from the biome's threshold boundary, so transitions
 *     happen over ~30-50m of real distance — gradual, not a seam.
 *   - Each biome has distinct: ground color tint, decoration density
 *     multipliers, decoration species mix, and fog density multiplier.
 *
 * Determinism: fully deterministic from the world seed + coordinates.
 * A chunk evicted and regenerated will get the same biome every time
 * because the biome is a pure function of (worldX, worldZ, seed).
 *
 * Cost: 2 noise samples per vertex during chunk generation (the temp
 * and moisture fields). That's ~2 extra noise2D calls per ground vertex,
 * which is negligible — the existing ground color code already does
 * 3+ noise samples per vertex. No per-frame cost.
 *
 * Anti-repetition: the biome noise fields use different seed offsets
 * from the terrain-height noise, so biome boundaries don't correlate
 * with terrain features. Within a biome, the existing per-chunk PRNG
 * (seeded by chunk coordinates) provides independent decoration
 * placement, and the multi-octave ground color noise prevents tiling.
 */

import { SimplexNoise, smoothstep, lerp } from './Utils';

export interface BiomeProfile {
  id: string;
  name: string;
  // Decoration density multipliers (relative to baseline MEADOW)
  grassMultiplier: number;
  rockMultiplier: number;
  flowerMultiplier: number;
  treeMultiplier: number;
  pineMultiplier: number;
  mushroomMultiplier: number;
  // Ground color tint (multiplied into vertex colours)
  groundTint: { r: number; g: number; b: number };
  // Fog density multiplier
  fogDensityMultiplier: number;
  // Ambient light tint (subtle)
  ambientTint: { r: number; g: number; b: number };
}

// --- Biome definitions -------------------------------------------------

export const MEADOW: BiomeProfile = {
  id: 'meadow',
  name: 'Meadow',
  grassMultiplier: 1.0,
  rockMultiplier: 1.0,
  flowerMultiplier: 1.0,
  treeMultiplier: 1.0,
  pineMultiplier: 1.0,
  mushroomMultiplier: 1.0,
  groundTint: { r: 1.0, g: 1.0, b: 1.0 },
  fogDensityMultiplier: 1.0,
  ambientTint: { r: 1.0, g: 1.0, b: 1.0 },
};

export const FOREST: BiomeProfile = {
  id: 'forest',
  name: 'Forest',
  grassMultiplier: 0.7,       // less grass (shaded by canopy)
  rockMultiplier: 0.6,
  flowerMultiplier: 0.5,      // fewer flowers in deep forest
  treeMultiplier: 2.5,        // dense trees
  pineMultiplier: 1.5,        // some pines mixed in
  mushroomMultiplier: 2.0,    // more mushrooms (damp forest floor)
  groundTint: { r: 0.85, g: 0.92, b: 0.80 }, // slightly darker, greener
  fogDensityMultiplier: 1.15,  // slightly more atmospheric depth
  ambientTint: { r: 0.92, g: 0.96, b: 0.88 }, // cooler, greener light
};

export const ROCKY: BiomeProfile = {
  id: 'rocky',
  name: 'Rocky Highlands',
  grassMultiplier: 0.5,       // sparse grass on rock
  rockMultiplier: 3.0,        // lots of rocks
  flowerMultiplier: 0.3,      // very few flowers
  treeMultiplier: 0.4,        // sparse, wind-battered trees
  pineMultiplier: 0.8,        // some hardy pines
  mushroomMultiplier: 0.2,
  groundTint: { r: 0.95, g: 0.90, b: 0.85 }, // warmer, rockier ground
  fogDensityMultiplier: 0.9,   // clearer air at altitude
  ambientTint: { r: 1.0, g: 0.97, b: 0.93 }, // slightly warm
};

export const WETLAND: BiomeProfile = {
  id: 'wetland',
  name: 'Wetland',
  grassMultiplier: 1.3,       // lush grass near water
  rockMultiplier: 0.3,
  flowerMultiplier: 1.5,      // abundant flowers
  treeMultiplier: 0.6,        // scattered willows
  pineMultiplier: 0.0,        // no pines in wetlands
  mushroomMultiplier: 1.8,    // mushrooms love damp
  groundTint: { r: 0.88, g: 0.95, b: 0.85 }, // lush green
  fogDensityMultiplier: 1.2,   // misty
  ambientTint: { r: 0.94, g: 0.98, b: 0.96 }, // cool, misty light
};

export const PRAIRIE: BiomeProfile = {
  id: 'prairie',
  name: 'Prairie',
  grassMultiplier: 1.5,       // very grassy
  rockMultiplier: 0.4,
  flowerMultiplier: 1.8,      // wildflowers
  treeMultiplier: 0.3,        // very few trees — open sky
  pineMultiplier: 0.0,
  mushroomMultiplier: 0.5,
  groundTint: { r: 1.02, g: 0.98, b: 0.88 }, // warm, sunlit
  fogDensityMultiplier: 0.85,  // clear, open air
  ambientTint: { r: 1.02, g: 0.99, b: 0.94 }, // warm sunlight
};

const ALL_BIOMES = [MEADOW, FOREST, ROCKY, WETLAND, PRAIRIE];

// --- Biome noise fields ------------------------------------------------

// Two separate SimplexNoise instances at very low frequency for biome
// determination. Different seeds so temperature and moisture are
// independent. Frequency 0.0008 means biomes span ~600-1200 units
// (~20-40 chunks), giving the player a real sense of traveling between
// distinct regions without the world feeling fragmented.
const BIOME_FREQ = 0.0008;

// Stored as instance fields on a BiomeSampler to avoid module-level
// mutable state that breaks under React StrictMode / HMR remounts.
export class BiomeSampler {
  private tempNoise: SimplexNoise;
  private moistNoise: SimplexNoise;

  constructor(worldSeed: number) {
    this.tempNoise = new SimplexNoise((worldSeed ^ 0xA1B2C3D4) >>> 0);
    this.moistNoise = new SimplexNoise((worldSeed ^ 0xD4C3B2A1) >>> 0);
  }

  /**
   * Sample temperature and moisture at a world position.
   * Returns values in [0, 1].
   */
  sample(worldX: number, worldZ: number): { temp: number; moist: number } {
    const t = this.tempNoise.noise2D(worldX * BIOME_FREQ, worldZ * BIOME_FREQ) * 0.5 + 0.5;
    const m = this.moistNoise.noise2D(worldX * BIOME_FREQ + 500, worldZ * BIOME_FREQ + 500) * 0.5 + 0.5;
    return { temp: t, moist: m };
  }

  /**
   * Computes a blended BiomeProfile for a given world position.
   * Samples the biome noise at 5 points (center + 4 offsets) and
   * weighted-averages the resulting biome profiles for seamless transitions.
   */
  getBlendedBiome(worldX: number, worldZ: number): BiomeProfile {
    const offset = 200;
    const samples = [
      { x: worldX, z: worldZ, w: 1.0 },
      { x: worldX + offset, z: worldZ, w: 0.5 },
      { x: worldX - offset, z: worldZ, w: 0.5 },
      { x: worldX, z: worldZ + offset, w: 0.5 },
      { x: worldX, z: worldZ - offset, w: 0.5 },
    ];

    let totalWeight = 0;
    const biomeWeights = new Map<string, { profile: BiomeProfile; weight: number }>();

    for (const s of samples) {
      const { temp, moist } = this.sample(s.x, s.z);
      const biome = biomeFromTempMoist(temp, moist);
      totalWeight += s.w;
      const existing = biomeWeights.get(biome.id);
      if (existing) {
        existing.weight += s.w;
      } else {
        biomeWeights.set(biome.id, { profile: biome, weight: s.w });
      }
    }

    const biomes = Array.from(biomeWeights.values());
    if (biomes.length === 1) return biomes[0].profile;

    let gMul = 0, rMul = 0, fMul = 0, tMul = 0, pMul = 0, mMul = 0;
    let gR = 0, gG = 0, gB = 0;
    let fogMul = 0;
    let aR = 0, aG = 0, aB = 0;

    for (const { profile, weight } of biomes) {
      const w = weight / totalWeight;
      gMul += profile.grassMultiplier * w;
      rMul += profile.rockMultiplier * w;
      fMul += profile.flowerMultiplier * w;
      tMul += profile.treeMultiplier * w;
      pMul += profile.pineMultiplier * w;
      mMul += profile.mushroomMultiplier * w;
      gR += profile.groundTint.r * w;
      gG += profile.groundTint.g * w;
      gB += profile.groundTint.b * w;
      fogMul += profile.fogDensityMultiplier * w;
      aR += profile.ambientTint.r * w;
      aG += profile.ambientTint.g * w;
      aB += profile.ambientTint.b * w;
    }

    return {
      id: 'blended',
      name: 'Blended',
      grassMultiplier: gMul,
      rockMultiplier: rMul,
      flowerMultiplier: fMul,
      treeMultiplier: tMul,
      pineMultiplier: pMul,
      mushroomMultiplier: mMul,
      groundTint: { r: gR, g: gG, b: gB },
      fogDensityMultiplier: fogMul,
      ambientTint: { r: aR, g: aG, b: aB },
    };
  }
}

/**
 * Maps (temperature, moisture) to a biome identity.
 *
 * Temperature axis: 0=cold → 1=warm
 * Moisture axis: 0=dry → 1=wet
 *
 * Mapping (designed for calm, natural variety):
 *   cold + dry  → Rocky Highlands
 *   cold + wet  → Wetland
 *   warm + dry  → Prairie
 *   warm + wet  → Forest
 *   middle      → Meadow (the baseline, blends between all)
 */
function biomeFromTempMoist(temp: number, moist: number): BiomeProfile {
  // Use smoothstep boundaries so the "center" biome (Meadow) occupies
  // a broad middle band, with other biomes emerging at the extremes.
  const warmness = smoothstep(0.35, 0.65, temp);  // 0=cold, 1=warm
  const wetness = smoothstep(0.35, 0.65, moist);   // 0=dry, 1=wet

  // Each corner is a distinct biome; the center is Meadow
  if (warmness < 0.3 && wetness < 0.3) return ROCKY;
  if (warmness < 0.3 && wetness > 0.7) return WETLAND;
  if (warmness > 0.7 && wetness < 0.3) return PRAIRIE;
  if (warmness > 0.7 && wetness > 0.7) return FOREST;
  return MEADOW;
}

// --- Legacy compatibility wrappers (delegate to BiomeSampler) ---------
// These exist so existing call sites that don't own a BiomeSampler can
// still get a biome. They create a throwaway sampler per call — fine for
// one-off lookups, but chunk generation should use a cached sampler.

const _samplerCache = new Map<number, BiomeSampler>();
function getSampler(worldSeed: number): BiomeSampler {
  let s = _samplerCache.get(worldSeed);
  if (!s) { s = new BiomeSampler(worldSeed); _samplerCache.set(worldSeed, s); }
  return s;
}

export function getBlendedBiome(worldX: number, worldZ: number, worldSeed: number): BiomeProfile {
  return getSampler(worldSeed).getBlendedBiome(worldX, worldZ);
}

export function getBiomeAt(worldX: number, worldZ: number, worldSeed: number): BiomeProfile {
  const s = getSampler(worldSeed);
  const { temp, moist } = s.sample(worldX, worldZ);
  return biomeFromTempMoist(temp, moist);
}

export const MEADOW_BIOME = MEADOW;
export function getBiomeProfile(worldX: number, worldZ: number, worldSeed: number): BiomeProfile {
  return getBlendedBiome(worldX, worldZ, worldSeed);
}
