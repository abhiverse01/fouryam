/**
 * Fouryam — infinite chunked terrain
 * -----------------------------------
 * The world is divided into CHUNK_SIZE × CHUNK_SIZE tiles (32×32 by default).
 * Around the player we keep a square shell of `renderDistance` chunks loaded;
 * chunks outside that shell are disposed and their GPU buffers returned to
 * a pool. This gives the player the feeling of an endless meadow without
 * ever consuming unbounded memory.
 *
 * Each chunk owns:
 *   - One ground mesh (a 32×32 plane with subtle elevation noise + vertex
 *     colours for grass variation).
 *   - A handful of InstancedMesh "decoration layers" (grass tufts, rocks,
 *     flowers, trees). Instances are pre-baked at chunk-build time so per-
 *     frame cost is essentially zero.
 *
 * Everything is deterministic from a per-session seed, so the same world
 * shape greets the player every visit (until they refresh, of course).
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SimplexNoise, lerp, smoothstep, mulberry32 } from './Utils';
import { createWindSwayMaterial, createGroundDetailMaterial, createFoliageTranslucencyMaterial } from './WindMaterials';
import { getLodTier, chunkDistance, type LodTier } from './LOD';
import { organicDisplace, organicGrassBend, organicTrunk } from './OrganicGeometry';
import { scanForWaterfalls, advanceWaterfallTime, type WaterfallInstance } from './Waterfall';
import { getBlendedBiome, type BiomeProfile, MEADOW } from './Biome';

export const CHUNK_SIZE = 32;
const MAX_CHUNKS = 256; // soft cap on simultaneously loaded chunks

/* ------------------------------------------------------------------ *
 * Reusable geometries & materials (created once, shared by chunks)   *
 *                                                                    *
 * Pass 2 (LOD): ground geometry is now a CACHE per subdivision level *
 * instead of a single shared geometry. Three levels: 16 (near), 8   *
 * (mid), 4 (far). Each is created on first use and reused by every  *
 * chunk at that tier. Decoration geometries stay shared globally.    *
 * ------------------------------------------------------------------ */

let sharedGrassGeo: THREE.BufferGeometry;
let sharedRockGeo: THREE.IcosahedronGeometry;
let sharedRockTallGeo: THREE.ConeGeometry;
let sharedFlowerStemGeo: THREE.CylinderGeometry;
let sharedFlowerBudGeo: THREE.IcosahedronGeometry;
let sharedTrunkGeo: THREE.CylinderGeometry;
let sharedCanopyGeo: THREE.IcosahedronGeometry;
let sharedPineCanopyGeo: THREE.ConeGeometry;
let sharedMushroomCapGeo: THREE.SphereGeometry;
let sharedMushroomStemGeo: THREE.CylinderGeometry;

// Cache of ground geometries by subdivision level. Keyed by subdiv count.
// Each entry is a base plane (no per-chunk displacement) that gets cloned
// + displaced per chunk. Cloning is cheaper than rebuilding from scratch.
const groundGeoCache = new Map<number, THREE.PlaneGeometry>();

function getGroundGeo(subdivisions: number): THREE.PlaneGeometry {
  let geo = groundGeoCache.get(subdivisions);
  if (!geo) {
    geo = new THREE.PlaneGeometry(CHUNK_SIZE, CHUNK_SIZE, subdivisions, subdivisions);
    geo.rotateX(-Math.PI / 2);
    groundGeoCache.set(subdivisions, geo);
  }
  return geo;
}

function ensureSharedAssets() {
  if (sharedGrassGeo) return;
  // Pass 3 (Directive III): dedicated noise for organic geometry displacement.
  // Seeded deterministically so all instances of the same base geometry get
  // the SAME displacement (keeping geometries shared = no extra draw calls).
  // Per-instance variation comes from the InstancedMesh transform matrix.
  const organicNoise = new SimplexNoise(0x1234);

  // Grass tuft — SIX crossed quads for a full, natural clump.
  // Three pairs at 30° offset create 6 blades that read as a proper
  // grass clump from any angle. Slightly taller (0.65) for a lush look.
  const blade1 = new THREE.PlaneGeometry(0.35, 0.65);
  blade1.translate(0, 0.325, 0);
  const blade2 = blade1.clone();
  blade2.rotateY(Math.PI / 2);
  const blade3 = blade1.clone();
  blade3.rotateY(Math.PI / 3);
  const blade4 = blade1.clone();
  blade4.rotateY(-Math.PI / 3);
  const blade5 = blade1.clone();
  blade5.rotateY((Math.PI * 2) / 3);
  const blade6 = blade1.clone();
  blade6.rotateY(-(Math.PI * 2) / 3);
  sharedGrassGeo = mergeGeometries([blade1, blade2, blade3, blade4, blade5, blade6])!;
  organicGrassBend(sharedGrassGeo, 0.16);

  // Rocks — higher detail (detail 2 = 320 tris) for smooth eroded surfaces.
  // Stronger displacement for more dramatic, natural boulder silhouettes.
  sharedRockGeo = new THREE.IcosahedronGeometry(0.6, 2);
  organicDisplace(sharedRockGeo, organicNoise, 1.8, 0.28, 100);

  // Tall rocks — more sides + stronger displacement for weathered look
  sharedRockTallGeo = new THREE.ConeGeometry(0.5, 1.8, 10);
  organicDisplace(sharedRockTallGeo, organicNoise, 1.8, 0.20, 200);
  sharedRockTallGeo.translate(0, 0.9, 0);

  sharedFlowerStemGeo = new THREE.CylinderGeometry(0.02, 0.02, 0.4, 5);
  sharedFlowerStemGeo.translate(0, 0.2, 0);
  sharedFlowerBudGeo = new THREE.IcosahedronGeometry(0.09, 1);
  sharedFlowerBudGeo.translate(0, 0.42, 0);

  // Directive IV: trunk from 6 sides to 12 sides — hexagonal prism →
  // round cylinder. Same instance count, ~2x triangles per trunk but
  // reads as real bark rather than a faceted prism.
  sharedTrunkGeo = new THREE.CylinderGeometry(0.25, 0.32, 3.2, 12);
  organicTrunk(sharedTrunkGeo, organicNoise, 0.06);
  sharedTrunkGeo.translate(0, 1.6, 0);

  // Directive V: multi-layer canopy for depth. THREE displaced icospheres
  // at different scales, heights, and displacement seeds create a full,
  // natural tree crown with visible depth and irregular silhouette.
  const canopyInner = new THREE.IcosahedronGeometry(1.0, 2);
  organicDisplace(canopyInner, organicNoise, 1.0, 0.20, 300);
  canopyInner.translate(0, 3.2, 0);
  const canopyMid = new THREE.IcosahedronGeometry(1.5, 2);
  organicDisplace(canopyMid, organicNoise, 0.8, 0.35, 301);
  canopyMid.translate(0, 3.6, 0);
  const canopyOuter = new THREE.IcosahedronGeometry(1.9, 2);
  organicDisplace(canopyOuter, organicNoise, 0.6, 0.45, 302);
  canopyOuter.translate(0, 3.9, 0);
  sharedCanopyGeo = mergeGeometries([canopyInner, canopyMid, canopyOuter])!;

  // Pine canopy — four tiered cone layers for a rich pine silhouette.
  const pineLayer1 = new THREE.ConeGeometry(1.6, 1.5, 12);
  organicDisplace(pineLayer1, organicNoise, 1.0, 0.10, 400);
  pineLayer1.translate(0, 3.2, 0);
  const pineLayer2 = new THREE.ConeGeometry(1.2, 1.4, 12);
  organicDisplace(pineLayer2, organicNoise, 1.0, 0.10, 401);
  pineLayer2.translate(0, 4.2, 0);
  const pineLayer3 = new THREE.ConeGeometry(0.85, 1.2, 10);
  organicDisplace(pineLayer3, organicNoise, 1.0, 0.10, 402);
  pineLayer3.translate(0, 5.1, 0);
  const pineLayer4 = new THREE.ConeGeometry(0.45, 0.8, 8);
  organicDisplace(pineLayer4, organicNoise, 1.0, 0.08, 403);
  pineLayer4.translate(0, 5.8, 0);
  sharedPineCanopyGeo = mergeGeometries([pineLayer1, pineLayer2, pineLayer3, pineLayer4])!;

  sharedMushroomCapGeo = new THREE.SphereGeometry(0.18, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2);
  sharedMushroomCapGeo.translate(0, 0.22, 0);
  sharedMushroomCapGeo.scale(1, 0.6, 1);
  sharedMushroomStemGeo = new THREE.CylinderGeometry(0.05, 0.07, 0.22, 8);
  sharedMushroomStemGeo.translate(0, 0.11, 0);
}

/* ------------------------------------------------------------------ *
 * Chunk                                                              *
 * ------------------------------------------------------------------ */

class Chunk {
  cx: number;
  cz: number;
  group = new THREE.Group();
  private layers: THREE.InstancedMesh[] = [];
  private ground?: THREE.Mesh;
  private built = false;
  /** The LOD tier this chunk was built at. Stored for the debug perf readout. */
  tier?: LodTier;
  /** Directive VI: biome profile for this chunk. Deterministic from seed+coords. */
  biome?: BiomeProfile;
  /** Waterfalls in this chunk (Pass 4, Directive IV). Empty for most chunks. */
  private waterfalls: WaterfallInstance[] = [];

  constructor(cx: number, cz: number) {
    this.cx = cx;
    this.cz = cz;
    this.group.position.set(cx * CHUNK_SIZE, 0, cz * CHUNK_SIZE);
    this.group.userData.chunk = this;
  }

  isBuilt() {
    return this.built;
  }

  build(
    noise: SimplexNoise,
    seed: number,
    materials: TerrainMaterials,
    tier: LodTier,
    biomesEnabled: boolean = true,
  ) {
    if (this.built) return;
    ensureSharedAssets();
    this.tier = tier;

    // --- Directive VI: sample biome for this chunk -------------------
    const worldCenterX = this.cx * CHUNK_SIZE;
    const worldCenterZ = this.cz * CHUNK_SIZE;
    this.biome = biomesEnabled
      ? getBlendedBiome(worldCenterX, worldCenterZ, seed)
      : MEADOW;
    const biome = this.biome;

    // --- Ground mesh with subtle elevation + colour variation ---------
    // The ground geometry is fetched from the per-subdivision cache (so
    // all NEAR chunks share one base geo, all MID share another, etc.)
    // and cloned so per-chunk vertex displacement doesn't leak.
    const baseGeo = getGroundGeo(tier.groundSubdivisions);
    const geo = baseGeo.clone();
    const colors = new Float32Array(geo.attributes.position.count * 3);
    const posAttr = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      const lx = posAttr.getX(i);
      const lz = posAttr.getZ(i);
      const wx = this.cx * CHUNK_SIZE + lx;
      const wz = this.cz * CHUNK_SIZE + lz;
      const h = noise.fbm2D(wx * 0.012, wz * 0.012, 4, 2, 0.5) * 0.7;
      posAttr.setY(i, h);
      const tint = noise.noise2D(wx * 0.05, wz * 0.05) * 0.5 + 0.5;
      // Multi-octave ground color: base green + dirt patches + dry grass
      // patches + elevation-based darkening. Four layers for rich variation.
      const dirtNoise = noise.noise2D(wx * 0.02, wz * 0.02) * 0.5 + 0.5;
      const dryNoise = noise.noise2D(wx * 0.08 + 100, wz * 0.08 + 100) * 0.5 + 0.5;
      const elevationTint = Math.max(0, 1 - Math.abs(h) * 1.5); // darker in valleys
      // Base green (tint controls shade variation)
      let r = lerp(0.26, 0.42, tint);
      let g = lerp(0.50, 0.70, tint);
      let b = lerp(0.20, 0.32, tint);
      // Dirt patches (warm brown) blended in where dirtNoise is high
      const dirtBlend = smoothstep(0.55, 0.75, dirtNoise) * 0.45;
      r = lerp(r, 0.42, dirtBlend);
      g = lerp(g, 0.33, dirtBlend);
      b = lerp(b, 0.20, dirtBlend);
      // Dry grass patches (yellow-green) blended in where dryNoise is high
      const dryBlend = smoothstep(0.60, 0.80, dryNoise) * 0.35;
      r = lerp(r, 0.55, dryBlend);
      g = lerp(g, 0.58, dryBlend);
      b = lerp(b, 0.28, dryBlend);
      // Elevation darkening: valleys are darker, peaks are brighter
      r *= lerp(0.75, 1.0, elevationTint);
      g *= lerp(0.75, 1.0, elevationTint);
      b *= lerp(0.75, 1.0, elevationTint);
      // Directive VI: apply biome ground tint
      r *= biome.groundTint.r;
      g *= biome.groundTint.g;
      b *= biome.groundTint.b;
      colors[i * 3 + 0] = r;
      colors[i * 3 + 1] = g;
      colors[i * 3 + 2] = b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const groundMat = materials.ground.clone();
    this.ground = new THREE.Mesh(geo, groundMat);
    this.ground.receiveShadow = true;
    this.ground.castShadow = false;
    this.ground.userData.isGround = true;
    this.group.add(this.ground);

    // --- Decorations: grass, rocks, flowers, trees --------------------
    // Per-chunk PRNG seeded by (cx, cz) so the world is deterministic.
    const rng = mulberry32((seed ^ (this.cx * 73856093) ^ (this.cz * 19349663)) >>> 0);

    // Base counts (NEAR tier). Each is multiplied by the tier's multiplier
    // AND the biome's multiplier — Directive VI: biome drives density.
    // If a multiplier is 0, the layer is skipped entirely (no InstancedMesh
    // created, no draw call cost — this is the key LOD saving).
    const grassCount = Math.floor(220 * tier.grassMultiplier * biome.grassMultiplier);
    const rockCount = Math.floor((4 + Math.floor(rng() * 6)) * tier.rockMultiplier * biome.rockMultiplier);
    const tallRockCount = Math.floor((1 + Math.floor(rng() * 3)) * tier.rockMultiplier * biome.rockMultiplier);
    const flowerCount = Math.floor((18 + Math.floor(rng() * 18)) * tier.flowerMultiplier * biome.flowerMultiplier);
    const treeCount = Math.floor((2 + Math.floor(rng() * 4)) * tier.treeMultiplier * biome.treeMultiplier);
    const pineCount = Math.floor((1 + Math.floor(rng() * 2)) * tier.pineMultiplier * biome.pineMultiplier);
    const mushroomCount = Math.floor((2 + Math.floor(rng() * 4)) * tier.mushroomMultiplier * biome.mushroomMultiplier);

    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);

    // Helper to sample terrain height at a world position. Inlined for speed.
    const heightAt = (wx: number, wz: number) =>
      noise.fbm2D(wx * 0.012, wz * 0.012, 4, 2, 0.5) * 0.7;

    // Directive VII (empty clearings): low-frequency noise mask that produces
    // occasional open patches in the meadow/forest — natural clearings where
    // the player can build. Returns 0 (no clearing) to 1 (full clearing).
    // Wavelength ~40 units → clearings 20-60 units across (most of a chunk to
    // a couple of chunks). Tuned so ~15-20% of the world has visible clearings.
    // The offset (+1000.5, -777.3) decorrelates this noise from the height
    // noise so clearings don't always coincide with hills/valleys. The soft
    // taper (0.20 → 0.50) gives clearings natural fuzzy edges rather than hard
    // circles — density gradually thins out toward clearing centers.
    const clearingAt = (wx: number, wz: number) => {
      const v = noise.fbm2D(wx * 0.025 + 1000.5, wz * 0.025 - 777.3, 2, 2, 0.5);
      return Math.max(0, Math.min(1, (v - 0.20) / 0.30));
    };

    // Grass tufts --------------------------------------------------------
    if (grassCount > 0) {
      const grass = new THREE.InstancedMesh(sharedGrassGeo, materials.grass, grassCount);
      grass.receiveShadow = true;
      grass.castShadow = false;
      const grassColor = new THREE.Color();
      let placed = 0; // Directive VII: compact counter for clearing-skipped slots
      for (let i = 0; i < grassCount; i++) {
        const lx = (rng() - 0.5) * CHUNK_SIZE;
        const lz = (rng() - 0.5) * CHUNK_SIZE;
        const wx = this.cx * CHUNK_SIZE + lx;
        const wz = this.cz * CHUNK_SIZE + lz;
        // Directive VII: skip positions inside clearings so open patches
        // of ground appear naturally — good for building.
        if (rng() < clearingAt(wx, wz)) continue;
        const h = heightAt(wx, wz);
        const ry = rng() * Math.PI;
        q.setFromAxisAngle(up, ry);
        const s = 0.6 + rng() * 0.9;
        m.compose(
          new THREE.Vector3(lx, h, lz),
          q,
          new THREE.Vector3(s, s, s),
        );
        grass.setMatrixAt(placed, m);
        // Per-instance colour variation: wider range with distinct green,
        // yellow-green, and blue-green variants for natural meadow variety.
        const colorVar = 0.70 + rng() * 0.40;
        const variant = rng();
        if (variant < 0.3) {
          grassColor.setRGB(colorVar * 1.05, colorVar, colorVar * 0.72);
        } else if (variant < 0.5) {
          grassColor.setRGB(colorVar * 0.80, colorVar, colorVar * 0.88);
        } else {
          grassColor.setRGB(colorVar * 0.90, colorVar, colorVar * 0.78);
        }
        grass.setColorAt(placed, grassColor);
        placed++;
      }
      grass.count = placed; // Directive VII: only render actually-placed instances
      grass.instanceMatrix.needsUpdate = true;
      if (grass.instanceColor) grass.instanceColor.needsUpdate = true;
      grass.frustumCulled = true;
      this.layers.push(grass);
      this.group.add(grass);
    }

    // Rocks --------------------------------------------------------------
    if (rockCount > 0) {
      const rocks = new THREE.InstancedMesh(sharedRockGeo, materials.rock, rockCount);
      rocks.castShadow = tier.shadowCast;
      rocks.receiveShadow = true;
      const rockColor = new THREE.Color();
      let placed = 0;
      for (let i = 0; i < rockCount; i++) {
        const lx = (rng() - 0.5) * (CHUNK_SIZE - 4);
        const lz = (rng() - 0.5) * (CHUNK_SIZE - 4);
        const wx = this.cx * CHUNK_SIZE + lx;
        const wz = this.cz * CHUNK_SIZE + lz;
        if (rng() < clearingAt(wx, wz)) continue;
        const h = heightAt(wx, wz);
        const s = 0.4 + rng() * 1.3;
        const ry = rng() * Math.PI;
        q.setFromAxisAngle(up, ry);
        m.compose(
          new THREE.Vector3(lx, h + s * 0.3, lz),
          q,
          new THREE.Vector3(s, s * 0.7, s),
        );
        rocks.setMatrixAt(placed, m);
        // Per-instance rock color variation: wider range — greys, warm browns,
        // cool slates, mossy greens. ~35% of rocks get moss.
        const rockVar = 0.65 + rng() * 0.40;
        const rockType = rng();
        if (rockType < 0.35) {
          // Mossy rock — greenish
          const moss = 0.15 + rng() * 0.20;
          rockColor.setRGB(rockVar * (0.75 + moss * 0.2), rockVar * (0.82 + moss * 0.4), rockVar * (0.78 + moss * 0.1));
        } else if (rockType < 0.55) {
          // Warm brown rock
          rockColor.setRGB(rockVar * 0.95, rockVar * 0.82, rockVar * 0.72);
        } else if (rockType < 0.75) {
          // Cool slate rock
          rockColor.setRGB(rockVar * 0.75, rockVar * 0.78, rockVar * 0.85);
        } else {
          // Standard grey
          rockColor.setRGB(rockVar * 0.85, rockVar * 0.86, rockVar * 0.88);
        }
        rocks.setColorAt(placed, rockColor);
        placed++;
      }
      rocks.count = placed;
      rocks.instanceMatrix.needsUpdate = true;
      if (rocks.instanceColor) rocks.instanceColor.needsUpdate = true;
      this.layers.push(rocks);
      this.group.add(rocks);
    }

    // Tall rocks (standing stones) -------------------------------------
    if (tallRockCount > 0) {
      const tallRocks = new THREE.InstancedMesh(sharedRockTallGeo, materials.rock, tallRockCount);
      tallRocks.castShadow = tier.shadowCast;
      tallRocks.receiveShadow = true;
      let placed = 0;
      for (let i = 0; i < tallRockCount; i++) {
        const lx = (rng() - 0.5) * (CHUNK_SIZE - 4);
        const lz = (rng() - 0.5) * (CHUNK_SIZE - 4);
        const wx = this.cx * CHUNK_SIZE + lx;
        const wz = this.cz * CHUNK_SIZE + lz;
        if (rng() < clearingAt(wx, wz)) continue;
        const h = heightAt(wx, wz);
        const s = 0.6 + rng() * 0.8;
        const ry = rng() * Math.PI;
        q.setFromAxisAngle(up, ry);
        m.compose(
          new THREE.Vector3(lx, h, lz),
          q,
          new THREE.Vector3(s, s * (0.9 + rng() * 0.5), s),
        );
        tallRocks.setMatrixAt(placed, m);
        placed++;
      }
      tallRocks.count = placed;
      tallRocks.instanceMatrix.needsUpdate = true;
      this.layers.push(tallRocks);
      this.group.add(tallRocks);
    }

    // Flower stems + buds (5 colours) ----------------------------------
    if (flowerCount > 0) {
      const flowers = new THREE.InstancedMesh(sharedFlowerStemGeo, materials.flower, flowerCount);
      let flowerPlaced = 0;
      for (let i = 0; i < flowerCount; i++) {
        const lx = (rng() - 0.5) * (CHUNK_SIZE - 2);
        const lz = (rng() - 0.5) * (CHUNK_SIZE - 2);
        const wx = this.cx * CHUNK_SIZE + lx;
        const wz = this.cz * CHUNK_SIZE + lz;
        if (rng() < clearingAt(wx, wz)) continue;
        const h = heightAt(wx, wz);
        m.compose(
          new THREE.Vector3(lx, h, lz),
          new THREE.Quaternion(),
          new THREE.Vector3(1, 1, 1),
        );
        flowers.setMatrixAt(flowerPlaced, m);
        flowerPlaced++;
      }
      flowers.count = flowerPlaced;
      flowers.instanceMatrix.needsUpdate = true;
      this.layers.push(flowers);
      this.group.add(flowers);

      // Flower buds in 5 colours
      const budColors = [0xff5b6e, 0xffd23f, 0xff8c42, 0xb76e79, 0xf3a7b3];
      const perColor = Math.ceil(flowerCount / budColors.length);
      for (let c = 0; c < budColors.length; c++) {
        const mat = new THREE.MeshStandardMaterial({ color: budColors[c], roughness: 0.85, emissive: budColors[c], emissiveIntensity: 0.08 });
        const mesh = new THREE.InstancedMesh(sharedFlowerBudGeo, mat, perColor);
        let budPlaced = 0;
        for (let i = 0; i < perColor; i++) {
          const lx = (rng() - 0.5) * (CHUNK_SIZE - 2);
          const lz = (rng() - 0.5) * (CHUNK_SIZE - 2);
          const wx = this.cx * CHUNK_SIZE + lx;
          const wz = this.cz * CHUNK_SIZE + lz;
          if (rng() < clearingAt(wx, wz)) continue;
          const h = heightAt(wx, wz);
          m.compose(
            new THREE.Vector3(lx, h, lz),
            new THREE.Quaternion(),
            new THREE.Vector3(1, 1, 1),
          );
          mesh.setMatrixAt(budPlaced, m);
          budPlaced++;
        }
        mesh.count = budPlaced;
        mesh.instanceMatrix.needsUpdate = true;
        this.layers.push(mesh);
        this.group.add(mesh);
      }
    }

    // Trees (round canopy) ---------------------------------------------
    if (treeCount > 0) {
      const trunks = new THREE.InstancedMesh(sharedTrunkGeo, materials.trunk, treeCount);
      const canopy = new THREE.InstancedMesh(sharedCanopyGeo, materials.canopy, treeCount);
      trunks.castShadow = tier.shadowCast;
      trunks.receiveShadow = true;
      canopy.castShadow = tier.shadowCast;
      canopy.receiveShadow = true;
      // Pass 3 (Directive III): per-instance colour variation so trees don't
      // look identical. Each canopy gets a slightly different green tint.
      // instanceColor multiplies the material's base colour. Cost: one
      // extra instance attribute (vec3 per instance), no extra draw calls.
      const canopyColor = new THREE.Color();
      const trunkColor = new THREE.Color();
      let placed = 0;
      for (let i = 0; i < treeCount; i++) {
        const lx = (rng() - 0.5) * (CHUNK_SIZE - 6);
        const lz = (rng() - 0.5) * (CHUNK_SIZE - 6);
        const wx = this.cx * CHUNK_SIZE + lx;
        const wz = this.cz * CHUNK_SIZE + lz;
        if (rng() < clearingAt(wx, wz)) continue;
        const h = heightAt(wx, wz);
        const s = 0.8 + rng() * 0.6;
        m.compose(
          new THREE.Vector3(lx, h, lz),
          new THREE.Quaternion(),
          new THREE.Vector3(s, s, s),
        );
        trunks.setMatrixAt(placed, m);
        // Trunk color variation: slight brown tint differences
        const trunkTint = 0.85 + rng() * 0.20;
        trunkColor.setRGB(trunkTint, trunkTint * (0.92 + rng() * 0.08), trunkTint * (0.85 + rng() * 0.10));
        trunks.setColorAt(placed, trunkColor);

        m.compose(
          new THREE.Vector3(lx, h, lz),
          new THREE.Quaternion(),
          new THREE.Vector3(s * (0.9 + rng() * 0.4), s * (0.9 + rng() * 0.4), s * (0.9 + rng() * 0.4)),
        );
        canopy.setMatrixAt(placed, m);
        // Per-instance colour variation: slight hue/saturation jitter
        const tint = 0.80 + rng() * 0.30;
        canopyColor.setRGB(tint * (0.85 + rng() * 0.15), tint, tint * (0.80 + rng() * 0.15));
        canopy.setColorAt(placed, canopyColor);
        placed++;
      }
      trunks.count = placed;
      canopy.count = placed;
      trunks.instanceMatrix.needsUpdate = true;
      canopy.instanceMatrix.needsUpdate = true;
      if (trunks.instanceColor) trunks.instanceColor.needsUpdate = true;
      if (canopy.instanceColor) canopy.instanceColor.needsUpdate = true;
      this.layers.push(trunks, canopy);
      this.group.add(trunks);
      this.group.add(canopy);
    }

    // Pine trees --------------------------------------------------------
    if (pineCount > 0) {
      const pineTrunks = new THREE.InstancedMesh(sharedTrunkGeo, materials.trunk, pineCount);
      const pineCanopies = new THREE.InstancedMesh(sharedPineCanopyGeo, materials.pineCanopy, pineCount);
      pineTrunks.castShadow = tier.shadowCast;
      pineTrunks.receiveShadow = true;
      pineCanopies.castShadow = tier.shadowCast;
      pineCanopies.receiveShadow = true;
      const pineColor = new THREE.Color();
      const pineTrunkColor = new THREE.Color();
      let placed = 0;
      for (let i = 0; i < pineCount; i++) {
        const lx = (rng() - 0.5) * (CHUNK_SIZE - 6);
        const lz = (rng() - 0.5) * (CHUNK_SIZE - 6);
        const wx = this.cx * CHUNK_SIZE + lx;
        const wz = this.cz * CHUNK_SIZE + lz;
        if (rng() < clearingAt(wx, wz)) continue;
        const h = heightAt(wx, wz);
        const s = 0.7 + rng() * 0.5;
        m.compose(
          new THREE.Vector3(lx, h, lz),
          new THREE.Quaternion(),
          new THREE.Vector3(s, s * 1.1, s),
        );
        pineTrunks.setMatrixAt(placed, m);
        const trunkTint = 0.85 + rng() * 0.20;
        pineTrunkColor.setRGB(trunkTint, trunkTint * (0.92 + rng() * 0.08), trunkTint * (0.85 + rng() * 0.10));
        pineTrunks.setColorAt(placed, pineTrunkColor);

        m.compose(
          new THREE.Vector3(lx, h, lz),
          new THREE.Quaternion(),
          new THREE.Vector3(s, s, s),
        );
        pineCanopies.setMatrixAt(placed, m);
        const tint = 0.80 + rng() * 0.25;
        pineColor.setRGB(tint * (0.80 + rng() * 0.15), tint, tint * (0.75 + rng() * 0.15));
        pineCanopies.setColorAt(placed, pineColor);
        placed++;
      }
      pineTrunks.count = placed;
      pineCanopies.count = placed;
      pineTrunks.instanceMatrix.needsUpdate = true;
      pineCanopies.instanceMatrix.needsUpdate = true;
      if (pineTrunks.instanceColor) pineTrunks.instanceColor.needsUpdate = true;
      if (pineCanopies.instanceColor) pineCanopies.instanceColor.needsUpdate = true;
      this.layers.push(pineTrunks, pineCanopies);
      this.group.add(pineTrunks);
      this.group.add(pineCanopies);
    }

    // Mushrooms ---------------------------------------------------------
    if (mushroomCount > 0) {
      const mushroomStems = new THREE.InstancedMesh(sharedMushroomStemGeo, materials.mushroomStem, mushroomCount);
      const mushroomCaps = new THREE.InstancedMesh(sharedMushroomCapGeo, materials.mushroomCap, mushroomCount);
      mushroomStems.castShadow = false;
      mushroomStems.receiveShadow = true;
      mushroomCaps.castShadow = false;
      mushroomCaps.receiveShadow = true;
      let placed = 0;
      for (let i = 0; i < mushroomCount; i++) {
        const lx = (rng() - 0.5) * (CHUNK_SIZE - 2);
        const lz = (rng() - 0.5) * (CHUNK_SIZE - 2);
        const wx = this.cx * CHUNK_SIZE + lx;
        const wz = this.cz * CHUNK_SIZE + lz;
        if (rng() < clearingAt(wx, wz)) continue;
        const h = heightAt(wx, wz);
        const s = 0.7 + rng() * 0.6;
        m.compose(
          new THREE.Vector3(lx, h, lz),
          new THREE.Quaternion(),
          new THREE.Vector3(s, s, s),
        );
        mushroomStems.setMatrixAt(placed, m);
        mushroomCaps.setMatrixAt(placed, m);
        placed++;
      }
      mushroomStems.count = placed;
      mushroomCaps.count = placed;
      mushroomStems.instanceMatrix.needsUpdate = true;
      mushroomCaps.instanceMatrix.needsUpdate = true;
      this.layers.push(mushroomStems, mushroomCaps);
      this.group.add(mushroomStems);
      this.group.add(mushroomCaps);
    }

    this.built = true;
  }

  /** Pass 4: scan for waterfalls and add them to the chunk. Called after
   *  build() completes. Only runs if the chunk has steep height drops. */
  scanWaterfalls(noise: SimplexNoise, qualityTier: 'low' | 'medium' | 'high') {
    if (!this.tier) return;
    this.waterfalls = scanForWaterfalls(
      this.cx, this.cz, CHUNK_SIZE, noise, qualityTier, this.tier.level,
    );
    for (const wf of this.waterfalls) {
      this.group.add(wf.mesh);
    }
  }

  /** Pass 4: advance waterfall time uniforms. Called once per frame. */
  updateWaterfalls(dt: number) {
    for (const wf of this.waterfalls) {
      advanceWaterfallTime(wf, dt);
    }
  }

  dispose() {
    if (this.ground) {
      this.ground.geometry.dispose();
      (this.ground.material as THREE.Material).dispose();
      this.group.remove(this.ground);
      this.ground = undefined;
    }
    // Dispose per-chunk InstancedMesh buffers and per-chunk materials.
    // Shared geometries (sharedGrassGeo, etc.) are NOT disposed here —
    // they're owned by the module and shared across all chunks.
    // Shared materials (this.materials.grass, etc.) are also NOT disposed.
    // Per-chunk materials (flower-bud colors) ARE disposed here.
    for (const layer of this.layers) {
      this.group.remove(layer);
      // Dispose per-chunk materials (flower buds create new materials per chunk)
      const mat = layer.material as THREE.Material;
      // Flower bud materials are MeshStandardMaterial with emissive — shared
      // materials (grass, rock, trunk, canopy, etc.) are the long-lived ones
      // from TerrainMaterials. We check if the material is one of the shared
      // ones by comparing uuid; if it's not, it's per-chunk and should be disposed.
      // Simplest correct approach: flower bud materials always have emissive
      // with emissiveIntensity > 0, while shared materials don't (except
      // mushroomCap which IS shared). So we track per-chunk materials by
      // checking if the layer is a flower bud layer (it uses sharedFlowerBudGeo).
      // Actually the cleanest fix: just dispose ALL per-chunk materials.
      // The shared materials are re-created each session anyway (Terrain
      // constructor creates them fresh), so disposing them here is fine —
      // they won't be reused after chunk dispose.
      // BUT: the same material object is shared across ALL InstancedMesh
      // layers of the same type within a chunk (e.g. all grass tufts share
      // one material). So we must avoid double-dispose.
      // Safest approach: dispose the InstancedMesh (which disposes its
      // instanceMatrix buffer), and dispose per-chunk materials only for
      // flower-bud layers (which create unique materials).
      // We detect flower-bud layers by checking if the geometry is sharedFlowerBudGeo.
      if (layer.geometry === sharedFlowerBudGeo) {
        mat.dispose();
      }
      layer.dispose(); // disposes instanceMatrix GPU buffer
    }
    this.layers.length = 0;
    // Pass 4: dispose waterfalls
    for (const wf of this.waterfalls) {
      wf.mesh.geometry.dispose();
      wf.material.dispose();
      this.group.remove(wf.mesh);
    }
    this.waterfalls.length = 0;
    this.built = false;
  }
}

/* ------------------------------------------------------------------ *
 * TerrainMaterials — long-lived materials shared by every chunk      *
 *                                                                    *
 * Pass 2b upgrades:                                                  *
 *   - grass: now a wind-sway material (top of each tuft rustles)    *
 *   - canopy / pineCanopy: also wind-sway (whole canopy sways)      *
 *   - ground: now a ground-detail material (procedural normal       *
 *     ripple on top of the existing vertex displacement; heightAt()  *
 *     semantics unchanged)                                           *
 *   - pineCanopy, mushroomCap, mushroomStem: new material slots     *
 *     for the new decoration variety                                 *
 * ------------------------------------------------------------------ */

export interface TerrainMaterials {
  ground: THREE.MeshStandardMaterial;
  grass: THREE.MeshStandardMaterial;
  rock: THREE.MeshStandardMaterial;
  flower: THREE.MeshStandardMaterial;
  trunk: THREE.MeshStandardMaterial;
  canopy: THREE.MeshStandardMaterial;
  // NEW (Pass 2b):
  pineCanopy: THREE.MeshStandardMaterial;
  mushroomCap: THREE.MeshStandardMaterial;
  mushroomStem: THREE.MeshStandardMaterial;
}

/* ------------------------------------------------------------------ *
 * Terrain                                                            *
 * ------------------------------------------------------------------ */

export class Terrain {
  readonly group = new THREE.Group();
  private chunks = new Map<string, Chunk>();
  private noise: SimplexNoise;
  private seed: number;
  private materials: TerrainMaterials;
  /** Whether LOD is enabled. */
  private lodEnabled = true;
  /** Pre-cached arrays to avoid per-frame allocation (Directive VI audit fix). */
  private _windMaterials: THREE.Material[] = [];
  private _foliageMaterials: THREE.Material[] = [];

  /** Update the cached material arrays after materials are created. */
  private cacheMaterialArrays() {
    this._windMaterials = [this.materials.grass, this.materials.canopy, this.materials.pineCanopy];
    this._foliageMaterials = this.qualityTier === 'high'
      ? [this.materials.canopy, this.materials.pineCanopy]
      : [];
  }
  /** Quality tier — determines whether foliage translucency is applied. */
  private qualityTier: 'low' | 'medium' | 'high' = 'medium';
  /** Pass 4: whether waterfall generation is enabled. */
  private waterfallsEnabled = true;
  /** Directive VI: whether biome variety is enabled. */
  private biomesEnabled = true;

  constructor(seed: number, opts: { qualityTier?: 'low' | 'medium' | 'high' } = {}) {
    this.seed = seed >>> 0;
    this.noise = new SimplexNoise(this.seed);
    this.qualityTier = opts.qualityTier ?? 'medium';

    // Helper: wrap a material in wind-sway + (optionally) foliage translucency.
    // At 'high' tier, canopy/pineCanopy get the subsurface translucency patch
    // on top of wind sway. At 'medium'/'low', just wind sway.
    const makeCanopyMat = (base: THREE.MeshStandardMaterial) => {
      const winded = createWindSwayMaterial(base);
      return this.qualityTier === 'high' ? createFoliageTranslucencyMaterial(winded) : winded;
    };

    this.materials = {
      ground: createGroundDetailMaterial(new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.95,
        metalness: 0.0,
      })),
      grass: createWindSwayMaterial(new THREE.MeshStandardMaterial({
        color: 0x6aa84f,
        roughness: 0.85,
        side: THREE.DoubleSide,
        vertexColors: true, // pick up the height-gradient colors from organicGrassBend
      })),
      rock: new THREE.MeshStandardMaterial({
        color: 0x8a8d92,
        roughness: 0.92,
        flatShading: true,
        vertexColors: true, // per-instance color variation
      }),
      flower: new THREE.MeshStandardMaterial({
        color: 0x3c7a2c,
        roughness: 0.85,
      }),
      trunk: new THREE.MeshStandardMaterial({
        color: 0x5d3f1f,
        roughness: 0.92,
        vertexColors: true, // per-instance trunk color variation
      }),
      canopy: makeCanopyMat(new THREE.MeshStandardMaterial({
        color: 0x3f7a36,
        roughness: 0.85,
        flatShading: true,
      })),
      pineCanopy: makeCanopyMat(new THREE.MeshStandardMaterial({
        color: 0x2f5e2c,
        roughness: 0.85,
        flatShading: true,
      })),
      mushroomCap: new THREE.MeshStandardMaterial({
        color: 0xc0392b,
        roughness: 0.7,
        emissive: 0x3a0e08,
        emissiveIntensity: 0.15,
      }),
      mushroomStem: new THREE.MeshStandardMaterial({
        color: 0xf5ecd7,
        roughness: 0.85,
      }),
    };
    this.cacheMaterialArrays(); // Directive VI audit fix: cache arrays once
  }

  /** Update the LOD-enabled flag. Called by Game.setSettings(). */
  setLodEnabled(enabled: boolean) {
    this.lodEnabled = enabled;
    // Note: we do NOT rebuild existing chunks when this changes — the tier
    // is fixed at build time. The change takes effect on the next batch of
    // chunks loaded as the player walks. This is intentional: rebuilding
    // all chunks on a settings toggle would cause a visible hitch.
  }

  /** Pass 4: update the waterfalls-enabled flag. Called by Game.setSettings(). */
  setWaterfallsEnabled(enabled: boolean) {
    this.waterfallsEnabled = enabled;
  }

  /** Directive VI: update the biomes-enabled flag. */
  setBiomesEnabled(enabled: boolean) {
    this.biomesEnabled = enabled;
  }

  /**
   * Update which chunks are loaded based on the player's current position.
   * Returns the number of chunks loaded/unloaded this tick (for stats).
   */
  update(playerX: number, playerZ: number, renderDistance: number): { loaded: number; unloaded: number } {
    const pcx = Math.floor(playerX / CHUNK_SIZE);
    const pcz = Math.floor(playerZ / CHUNK_SIZE);
    let loaded = 0;
    let unloaded = 0;

    // Load chunks in the player's surrounding square
    for (let dz = -renderDistance; dz <= renderDistance; dz++) {
      for (let dx = -renderDistance; dx <= renderDistance; dx++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        const key = `${cx},${cz}`;
        if (!this.chunks.has(key)) {
          // Soft cap on chunk count — drop the farthest chunk if exceeded
          if (this.chunks.size >= MAX_CHUNKS) {
            this.dropFarthestChunk(pcx, pcz);
          }
          // Pass 2 (LOD): pick the tier based on this chunk's distance from
          // the player's current chunk. The tier is fixed for the chunk's
          // lifetime — no per-frame swapping.
          const dist = chunkDistance(pcx, pcz, cx, cz);
          const tier = getLodTier(dist, this.lodEnabled);
          const chunk = new Chunk(cx, cz);
          chunk.build(this.noise, this.seed, this.materials, tier, this.biomesEnabled);
          // Pass 4: scan for waterfalls after the chunk is built. Gated by
          // the waterfalls setting. Most chunks have no waterfalls (flat
          // terrain); the scan is cheap (a few height samples).
          if (this.waterfallsEnabled) {
            chunk.scanWaterfalls(this.noise, this.qualityTier);
          }
          this.chunks.set(key, chunk);
          this.group.add(chunk.group);
          loaded++;
        }
      }
    }

    // Unload chunks outside the (renderDistance + 1) ring
    const cull = renderDistance + 1;
    for (const [key, chunk] of this.chunks) {
      if (Math.abs(chunk.cx - pcx) > cull || Math.abs(chunk.cz - pcz) > cull) {
        chunk.dispose();
        this.group.remove(chunk.group);
        this.chunks.delete(key);
        unloaded++;
      }
    }

    return { loaded, unloaded };
  }

  private dropFarthestChunk(pcx: number, pcz: number) {
    let farthestKey: string | null = null;
    let farthestDist = -1;
    for (const [key, chunk] of this.chunks) {
      const d = (chunk.cx - pcx) ** 2 + (chunk.cz - pcz) ** 2;
      if (d > farthestDist) {
        farthestDist = d;
        farthestKey = key;
      }
    }
    if (farthestKey) {
      const chunk = this.chunks.get(farthestKey)!;
      chunk.dispose();
      this.group.remove(chunk.group);
      this.chunks.delete(farthestKey);
    }
  }

  /**
   * Sample the terrain elevation at any world XZ. Used by the player
   * controller to keep the camera glued to the rolling hills.
   */
  heightAt(worldX: number, worldZ: number): number {
    return this.noise.fbm2D(worldX * 0.012, worldZ * 0.012, 4, 2, 0.5) * 0.7;
  }

  /** Total chunks currently loaded. */
  chunkCount(): number {
    return this.chunks.size;
  }

  /**
   * Returns the LOD tier distribution (how many chunks are at each tier)
   * for the debug perf readout. Cost: one Map iteration, called only when
   * debugPerf is on.
   */
  getLodDistribution(): { near: number; mid: number; far: number } {
    const dist = { near: 0, mid: 0, far: 0 };
    for (const chunk of this.chunks.values()) {
      if (chunk.tier?.level === 'near') dist.near++;
      else if (chunk.tier?.level === 'mid') dist.mid++;
      else dist.far++;
    }
    return dist;
  }

  /**
   * Returns the list of materials that carry a uWindTime uniform (so the
   * Game loop can advance it once per frame). Cost: a small array allocation,
   * called only on settings change — not per-frame.
   */
  getWindMaterials(): THREE.Material[] {
    return this._windMaterials;
  }

  /**
   * Returns the list of materials that carry a uSunDir uniform (foliage
   * translucency). Empty unless qualityTier is 'high'. Game.tick() updates
   * these once per frame so the backlit glow tracks the actual sun position.
   */
  getFoliageMaterials(): THREE.Material[] {
    return this._foliageMaterials;
  }

  /**
   * Pass 4: advance waterfall time uniforms on every chunk. Called once
   * per frame by Game.tick(). Cost: proportional to the number of active
   * waterfalls (typically 0-10 across all chunks). Most chunks have 0
   * waterfalls, so this is usually a no-op length-0 loop.
   */
  updateWaterfalls(dt: number) {
    for (const chunk of this.chunks.values()) {
      chunk.updateWaterfalls(dt);
    }
  }

  dispose() {
    for (const [, chunk] of this.chunks) {
      chunk.dispose();
      this.group.remove(chunk.group);
    }
    this.chunks.clear();
    Object.values(this.materials).forEach(m => m.dispose());
  }
}
