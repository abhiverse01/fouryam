/**
 * Fouryam — placed-block world
 * -----------------------------
 * All blocks the player places live in a sparse Map keyed by packed integer
 * coordinates. Each block type owns a single InstancedMesh that we rebuild
 * whenever that type's set of blocks changes. Because the player places or
 * removes at most one block per click, the rebuild cost (a few hundred
 * microseconds for typical session sizes) is negligible.
 *
 * For aiming we use a manual voxel-DDA raycaster (Amanatides & Woo) against
 * the block grid, plus a fallback ray-ground intersection so the player can
 * place blocks directly on the meadow — not only on existing cubes. This
 * gives pixel-perfect placement on both walls and the open field.
 *
 * Convention: block at integer (x, y, z) occupies [x, x+1] × [y, y+1] × [z, z+1].
 * The instanced cube geometry is centred on origin, so each instance matrix
 * translates by (x+0.5, y+0.5, z+0.5).
 */

import * as THREE from 'three';
import { BLOCKS, isSolid } from './Blocks';
import { Terrain } from './Terrain';
import { packKey, unpackKey, type BlockId } from './types';
import { createWaterMaterial, createGlassMaterial, bakeEdgeAOIntoGeometry } from './BlockMaterials';
import { generateAtlas, getTileUV, type AtlasTextures } from './TextureAtlas';

// Directive VII (build height): raised from 6.0 to 16.0 so players can
// stack blocks up to ~10 tall (house-level structures) without losing
// raycast reach. The prior 6.0 limit meant a player standing on flat
// ground could only reach ~5-6 blocks above their feet before the ray
// fell short — making anything taller than a waist-high wall impossible
// without first building stairs. At 16.0 a player can stand 5m away
// from a wall and still reach 15m up — enough for two-story builds.
// The cost is negligible: the DDA loop iterates one extra cell per
// metre of reach, and the ground-ray march uses a fixed 0.15m step
// (so ~107 iterations max vs ~40 before — still well under 1ms/frame).
const MAX_REACH = 16.0;
const INITIAL_CAPACITY = 256; // per-type InstancedMesh capacity
const CAPACITY_GROWTH = 1.5;

interface BlockLayer {
  mesh: THREE.InstancedMesh;
  count: number;          // current number of live instances
  capacity: number;       // current allocated capacity
  /** instanceId → block key, so we can resolve raycast hits. */
  idToKey: string[];
  /** block key → instanceId, so we can remove a block by key. */
  keyToId: Map<string, number>;
}

export interface RayHit {
  /** Coords of the block the player is aiming at (or null if none). */
  block?: { x: number; y: number; z: number; id: BlockId };
  /** Coords where the next block should be placed. */
  place: { x: number; y: number; z: number };
  /** Distance from camera to hit point — used to clamp the ghost preview. */
  distance: number;
  /** Did the ray hit the ground rather than a placed block? */
  hitGround: boolean;
}

export class BlockWorld {
  readonly group = new THREE.Group();
  private blocks = new Map<string, BlockId>();
  private layers = new Map<BlockId, BlockLayer>();
  private cubeGeo: THREE.BoxGeometry;
  private edgeGeo: THREE.EdgesGeometry;

  // Ghost preview — a semi-transparent cube that shows the actual block
  // color, plus the wireframe outline for precise placement indication.
  ghost: THREE.LineSegments;
  private ghostMat: THREE.LineBasicMaterial;
  private ghostMesh: THREE.Mesh;
  private ghostMeshMat: THREE.MeshBasicMaterial;

  // Reusable temporaries
  private m = new THREE.Matrix4();
  private v = new THREE.Vector3();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3(1, 1, 1);
  private tmpColor = new THREE.Color();

  // Pass 3 (PBR): procedural texture atlas, generated once at construction.
  // Null when qualityTier is 'low' (no textures — flat color materials only).
  private atlas?: AtlasTextures;
  private qualityTier: 'low' | 'medium' | 'high' = 'medium';

  constructor(opts: { qualityTier?: 'low' | 'medium' | 'high'; anisotropy?: number } = {}) {
    this.qualityTier = opts.qualityTier ?? 'medium';
    this.cubeGeo = new THREE.BoxGeometry(1, 1, 1);
    // Pass 2c: bake subtle edge darkening into the cube's vertex colours.
    bakeEdgeAOIntoGeometry(this.cubeGeo, 0.28);
    this.edgeGeo = new THREE.EdgesGeometry(this.cubeGeo);
    this.ghostMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.55,
      depthTest: true,
    });
    this.ghost = new THREE.LineSegments(this.edgeGeo, this.ghostMat);
    this.ghost.visible = false;
    this.ghost.renderOrder = 999;

    // Semi-transparent colored cube for the ghost preview — shows the
    // actual block color so the player knows what they're about to place.
    this.ghostMeshMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.25,
      depthWrite: false,
      toneMapped: false,
    });
    this.ghostMesh = new THREE.Mesh(this.cubeGeo, this.ghostMeshMat);
    this.ghostMesh.visible = false;
    this.ghostMesh.renderOrder = 998;

    this.group.add(this.ghost);
    this.group.add(this.ghostMesh);

    // Pass 3: generate the procedural texture atlas. Only generated for
    // medium+ quality tiers; 'low' skips this entirely (saves the canvas
    // + texture upload). The atlas is one 256×256 diffuse + one 256×256
    // normal map = ~512KB of GPU memory, shared by ALL block materials.
    // Pass 3 (Directive III): pass anisotropy for oblique-angle filtering.
    if (this.qualityTier !== 'low') {
      this.atlas = generateAtlas(opts.anisotropy ?? 0);
    }

    // Pre-create one layer per solid block type.
    for (const id of Object.keys(BLOCKS) as BlockId[]) {
      this.createLayer(id);
    }
  }

  /** Update the quality tier. Called by Game.setSettings() when the user
   *  changes quality. Note: existing materials keep their current tier;
   *  the change takes effect on next BlockWorld construction (i.e. on
   *  page refresh). This is a known limitation — quality tier is a
   *  startup-time decision. For now we accept this rather than rebuild
   *  every material on the fly, which would cause a visible hitch. */
  setQualityTier(tier: 'low' | 'medium' | 'high') {
    this.qualityTier = tier;
    // No rebuild — see comment above. Stored for future use.
  }

  private createLayer(id: BlockId): BlockLayer {
    const def = BLOCKS[id];
    const useTextures = this.qualityTier !== 'low' && this.atlas != null;

    // Base material — same as before, but now with vertexColors:true so the
    // baked edge-AO darkening is picked up by every placed block.
    const baseMat = new THREE.MeshStandardMaterial({
      color: def.color,
      roughness: def.roughness ?? 0.85,
      metalness: def.metalness ?? 0.0,
      transparent: !!def.transparent,
      opacity: def.transparent ? (id === 'water' ? 0.75 : 0.6) : 1.0,
      emissive: def.emissive ?? 0x000000,
      emissiveIntensity: def.emissive ? 1.0 : 0.0,
      flatShading: id === 'cobble' || id === 'stone' || id === 'leaves',
      vertexColors: true, // baked edge-AO vertex colours
    });

    // Pass 3: apply the procedural atlas textures + per-block normal map.
    // This is the PBR upgrade — real surface response with proper
    // roughness/metalness + a normal map derived from the diffuse.
    //
    // Per-block UV transform: each material gets its own clone of the atlas
    // texture (just the JS wrapper — the underlying GPU texture is shared via
    // Three.js's .source property, so this costs ~14 extra JS objects, NOT
    // extra GPU memory). Each clone has its own offset/repeat pointing at
    // the right tile of the shared atlas.
    if (useTextures && this.atlas) {
      const { offset, repeat } = getTileUV(this.atlas, def.atlasTile);
      const diffuseClone = this.atlas.diffuse.clone();
      diffuseClone.offset.copy(offset);
      diffuseClone.repeat.copy(repeat);
      diffuseClone.needsUpdate = true;
      baseMat.map = diffuseClone;
      if (this.atlas.normal) {
        const normalClone = this.atlas.normal.clone();
        normalClone.offset.copy(offset);
        normalClone.repeat.copy(repeat);
        normalClone.needsUpdate = true;
        baseMat.normalMap = normalClone;
        baseMat.normalScale = new THREE.Vector2(
          def.normalStrength ?? 0.5,
          def.normalStrength ?? 0.5,
        );
      }
    }

    // Pass 2c: upgrade water and glass materials with specialised shaders.
    let mat: THREE.MeshStandardMaterial = baseMat;
    if (id === 'water') {
      mat = createWaterMaterial(baseMat);
    } else if (id === 'glass') {
      mat = createGlassMaterial(baseMat);
    }

    const mesh = new THREE.InstancedMesh(this.cubeGeo, mat, INITIAL_CAPACITY);
    mesh.count = 0;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(mesh);
    const layer: BlockLayer = {
      mesh,
      count: 0,
      capacity: INITIAL_CAPACITY,
      idToKey: [],
      keyToId: new Map(),
    };
    this.layers.set(id, layer);
    return layer;
  }

  /** Grow an InstancedMesh's capacity when it fills up. */
  private growLayer(layer: BlockLayer) {
    const newCap = Math.floor(layer.capacity * CAPACITY_GROWTH);
    const oldMesh = layer.mesh;
    const newMesh = new THREE.InstancedMesh(this.cubeGeo, oldMesh.material as THREE.Material, newCap);
    newMesh.count = layer.count;
    newMesh.castShadow = oldMesh.castShadow;
    newMesh.receiveShadow = oldMesh.receiveShadow;
    newMesh.frustumCulled = oldMesh.frustumCulled;
    newMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Copy existing matrices
    for (let i = 0; i < layer.count; i++) {
      oldMesh.getMatrixAt(i, this.m);
      newMesh.setMatrixAt(i, this.m);
    }
    // Copy instance colors if they exist (per-instance color variation)
    if (oldMesh.instanceColor) {
      const colorAttr = new THREE.InstancedBufferAttribute(
        new Float32Array(newCap * 3), 3,
      );
      for (let i = 0; i < layer.count; i++) {
        const c = oldMesh.getColorAt(i, this.tmpColor) as THREE.Color;
        colorAttr.setXYZ(i, c.r, c.g, c.b);
      }
      newMesh.instanceColor = colorAttr;
      newMesh.instanceColor.needsUpdate = true;
    }
    newMesh.instanceMatrix.needsUpdate = true;
    this.group.remove(oldMesh);
    oldMesh.dispose();
    this.group.add(newMesh);
    layer.mesh = newMesh;
    layer.capacity = newCap;
  }

  /** Place a block at integer coordinates. */
  placeBlock(x: number, y: number, z: number, id: BlockId): boolean {
    const key = packKey(x, y, z);
    if (this.blocks.has(key)) return false;
    this.blocks.set(key, id);
    const layer = this.layers.get(id)!;
    if (layer.count >= layer.capacity) this.growLayer(layer);
    const idx = layer.count;
    this.v.set(x + 0.5, y + 0.5, z + 0.5);
    this.m.compose(this.v, this.q, this.s);
    layer.mesh.setMatrixAt(idx, this.m);
    layer.mesh.count = idx + 1;
    layer.mesh.instanceMatrix.needsUpdate = true;
    layer.idToKey[idx] = key;
    layer.keyToId.set(key, idx);
    layer.count = idx + 1; // CRITICAL: increment the layer's count tracker
    return true;
  }

  /** Remove whatever block occupies integer coordinates. */
  removeBlock(x: number, y: number, z: number): BlockId | null {
    const key = packKey(x, y, z);
    const id = this.blocks.get(key);
    if (!id) return null;
    this.blocks.delete(key);
    const layer = this.layers.get(id)!;
    const idx = layer.keyToId.get(key)!;
    const lastIdx = layer.count - 1;
    if (idx !== lastIdx) {
      // Swap-remove: move the last instance into the freed slot
      layer.mesh.getMatrixAt(lastIdx, this.m);
      layer.mesh.setMatrixAt(idx, this.m);
      const lastKey = layer.idToKey[lastIdx];
      layer.idToKey[idx] = lastKey;
      layer.keyToId.set(lastKey, idx);
    }
    layer.idToKey.length = Math.max(0, lastIdx); // truncate (guard against -1 when removing last block)
    layer.keyToId.delete(key);
    layer.mesh.count = lastIdx;
    layer.mesh.instanceMatrix.needsUpdate = true;
    layer.count = Math.max(0, lastIdx); // CRITICAL: decrement the layer's count tracker
    return id;
  }

  /** Get the block at integer coords (or undefined). */
  getBlock(x: number, y: number, z: number): BlockId | undefined {
    return this.blocks.get(packKey(x, y, z));
  }

  /** Total placed-block count. */
  count(): number {
    return this.blocks.size;
  }

  /**
   * Voxel DDA raycast through the block grid, with a fallback to the
   * terrain heightmap so the player can also place blocks on open ground.
   *
   * Returns the integer coords of the hit block (if any), the integer coords
   * where the next block should be placed, and the distance from the camera
   * to the hit point.
   */
  raycast(origin: THREE.Vector3, dir: THREE.Vector3, terrain: Terrain): RayHit | null {
    // --- 1. Try voxel DDA against placed blocks -------------------------
    const dda = this.ddaVoxel(origin, dir, MAX_REACH);
    // --- 2. Always try ground intersection too -------------------------
    const ground = this.rayGround(origin, dir, terrain, MAX_REACH);

    // Pick the closer valid hit
    if (dda && (!ground || dda.distance <= ground.distance)) {
      return {
        block: { x: dda.x, y: dda.y, z: dda.z, id: dda.id! },
        place: { x: dda.x + dda.nx, y: dda.y + dda.ny, z: dda.z + dda.nz },
        distance: dda.distance,
        hitGround: false,
      };
    }
    if (ground) {
      return {
        place: { x: ground.x, y: ground.y, z: ground.z },
        distance: ground.distance,
        hitGround: true,
      };
    }
    return null;
  }

  /** Amanatides & Woo voxel traversal. */
  private ddaVoxel(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
  ): { x: number; y: number; z: number; nx: number; ny: number; nz: number; id: BlockId; distance: number } | null {
    // Normalise direction
    const dx = dir.x, dy = dir.y, dz = dir.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    const idx = dx / len, idy = dy / len, idz = dz / len;

    let x = Math.floor(origin.x);
    let y = Math.floor(origin.y);
    let z = Math.floor(origin.z);

    const stepX = idx > 0 ? 1 : -1;
    const stepY = idy > 0 ? 1 : -1;
    const stepZ = idz > 0 ? 1 : -1;

    // tDelta = distance along ray to cross one voxel
    const tDeltaX = idx !== 0 ? Math.abs(1 / idx) : Infinity;
    const tDeltaY = idy !== 0 ? Math.abs(1 / idy) : Infinity;
    const tDeltaZ = idz !== 0 ? Math.abs(1 / idz) : Infinity;

    // tMax = distance along ray to first voxel boundary
    const cellBoundaryX = x + (stepX > 0 ? 1 : 0);
    const cellBoundaryY = y + (stepY > 0 ? 1 : 0);
    const cellBoundaryZ = z + (stepZ > 0 ? 1 : 0);
    let tMaxX = idx !== 0 ? (cellBoundaryX - origin.x) / idx : Infinity;
    let tMaxY = idy !== 0 ? (cellBoundaryY - origin.y) / idy : Infinity;
    let tMaxZ = idz !== 0 ? (cellBoundaryZ - origin.z) / idz : Infinity;
    if (tMaxX < 0) tMaxX += tDeltaX;
    if (tMaxY < 0) tMaxY += tDeltaY;
    if (tMaxZ < 0) tMaxZ += tDeltaZ;

    // Face normal of the last boundary we crossed
    let nx = 0, ny = 0, nz = 0;
    let t = 0;
    while (t <= maxDist) {
      // Check current voxel for a block
      const id = this.blocks.get(packKey(x, y, z));
      if (id) {
        return { x, y, z, nx, ny, nz, id, distance: t };
      }
      // Step to the next voxel
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        x += stepX;
        t = tMaxX;
        tMaxX += tDeltaX;
        nx = -stepX; ny = 0; nz = 0;
      } else if (tMaxY < tMaxZ) {
        y += stepY;
        t = tMaxY;
        tMaxY += tDeltaY;
        nx = 0; ny = -stepY; nz = 0;
      } else {
        z += stepZ;
        t = tMaxZ;
        tMaxZ += tDeltaZ;
        nx = 0; ny = 0; nz = -stepZ;
      }
    }
    return null;
  }

  /**
   * Ray-ground intersection. If the ray hits the terrain within maxDist,
   * returns the integer coords of the block that should be placed on top
   * of the ground at that point.
   */
  private rayGround(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    terrain: Terrain,
    maxDist: number,
  ): { x: number; y: number; z: number; distance: number } | null {
    // We approximate ground as the heightmap under the ray's landing point.
    // March the ray in small steps; at each sample, check if y <= terrain height.
    // This is robust to the rolling hills.
    const stepLen = 0.15;
    const dx = dir.x, dy = dir.y, dz = dir.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    const sx = dx / len, sy = dy / len, sz = dz / len;
    let t = 0;
    let prevAbove = origin.y > terrain.heightAt(origin.x, origin.z);
    while (t <= maxDist) {
      t += stepLen;
      const px = origin.x + sx * t;
      const py = origin.y + sy * t;
      const pz = origin.z + sz * t;
      const groundY = terrain.heightAt(px, pz);
      const above = py > groundY;
      if (prevAbove && !above) {
        // Crossed the ground from above — interpolate the exact hit
        // (binary search would be more accurate; linear is good enough here)
        const tHit = t - stepLen * 0.5;
        const hx = origin.x + sx * tHit;
        const hy = origin.y + sy * tHit;
        const hz = origin.z + sz * tHit;
        const groundH = terrain.heightAt(hx, hz);
        return {
          x: Math.floor(hx),
          y: Math.floor(groundH + 0.05),
          z: Math.floor(hz),
          distance: tHit,
        };
      }
      prevAbove = above;
    }
    return null;
  }

  /** Update ghost preview position. */
  updateGhost(hit: RayHit | null, selectedColor: number) {
    if (!hit) {
      this.ghost.visible = false;
      this.ghostMesh.visible = false;
      return;
    }
    this.ghost.visible = true;
    this.ghostMesh.visible = true;
    const px = hit.place.x + 0.5;
    const py = hit.place.y + 0.5;
    const pz = hit.place.z + 0.5;
    this.ghost.position.set(px, py, pz);
    this.ghostMesh.position.set(px, py, pz);
    this.ghostMat.color.setHex(selectedColor);
    this.ghostMeshMat.color.setHex(selectedColor);
  }

  /** True if a block at coords would be solid (for player collision later). */
  isSolidAt(x: number, y: number, z: number): boolean {
    return isSolid(this.blocks.get(packKey(x, y, z)));
  }

  /**
   * Returns the water layer's material (so the Game loop can advance its
   * uWaterTime uniform once per frame). Returns undefined if no water
   * layer exists (it always does — createLayer runs for every block type
   * in the constructor — but we keep the type honest).
   */
  getWaterMaterial(): THREE.Material | undefined {
    return this.layers.get('water')?.mesh.material as THREE.Material | undefined;
  }

  dispose() {
    this.cubeGeo.dispose();
    this.edgeGeo.dispose();
    this.ghostMat.dispose();
    this.ghostMeshMat.dispose();
    for (const layer of this.layers.values()) {
      (layer.mesh.material as THREE.Material).dispose();
      layer.mesh.dispose();
    }
    this.layers.clear();
    this.blocks.clear();
    // Pass 3: dispose the atlas textures. The cloned per-material textures
    // share the same .source so disposing the originals releases the GPU
    // memory; the clones become dangling JS objects that GC will collect.
    this.atlas?.diffuse.dispose();
    this.atlas?.normal.dispose();
  }
}

/* ------------------------------------------------------------------ *
 * Tiny helpers re-exported for the UI                                *
 * ------------------------------------------------------------------ */

export function blockKey(x: number, y: number, z: number): string {
  return packKey(x, y, z);
}

export function parseBlockKey(key: string): [number, number, number] {
  return unpackKey(key);
}
