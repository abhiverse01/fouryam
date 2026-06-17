/**
 * Fouryam — organic geometry helpers (Pass 3, Directive III)
 * ----------------------------------------------------------
 * Functions that take a base Three.js geometry and displace its vertices
 * using noise to produce organic, natural-looking shapes. The key insight:
 * we don't add triangles — we move existing ones. Same triangle count,
 * same draw-call cost, just more natural silhouettes.
 *
 * Used for:
 *   - Rocks: icosahedron → eroded, asymmetric boulder
 *   - Tree canopies: icosphere → lumpy, organic canopy
 *   - Tall rocks: cone → twisted, weathered standing stone
 *
 * The noise is deterministic per-vertex (seeded by vertex position) so
 * every instance of the same base geometry gets the SAME displacement.
 * Per-instance variation comes from the InstancedMesh's transform matrix
 * (rotation/scale), which is already varied per-instance. This keeps the
 * geometry shared across all instances — no draw-call cost.
 */

import * as THREE from 'three';
import type { SimplexNoise } from './Utils';

/**
 * Displaces vertices of a geometry along their normals using 3D simplex
 * noise. This makes a smooth primitive look eroded/organic without adding
 * triangles.
 *
 * @param geo The geometry to modify (in place)
 * @param noise A SimplexNoise instance
 * @param frequency Noise frequency (higher = more wiggly)
 * @param amplitude Displacement amplitude (in world units)
 * @param seed Seed offset so different geometries get different patterns
 */
export function organicDisplace(
  geo: THREE.BufferGeometry,
  noise: SimplexNoise,
  frequency: number,
  amplitude: number,
  seed: number = 0,
) {
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const normalAttr = geo.attributes.normal as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();

  for (let i = 0; i < posAttr.count; i++) {
    v.fromBufferAttribute(posAttr, i);
    n.fromBufferAttribute(normalAttr, i);

    // Sample 3D noise at the vertex position (scaled by frequency, offset by seed)
    const nx = (v.x + seed) * frequency;
    const ny = (v.y + seed * 1.7) * frequency;
    const nz = (v.z + seed * 2.3) * frequency;
    const displacement = noise.noise3D(nx, ny, nz) * amplitude;

    // Displace along the normal so the silhouette changes but the
    // overall shape is preserved
    v.addScaledVector(n, displacement);
    posAttr.setXYZ(i, v.x, v.y, v.z);
  }

  posAttr.needsUpdate = true;
  // Recompute normals after displacement so lighting follows the new shape
  geo.computeVertexNormals();
}

/**
 * Adds a natural bend to grass blade vertices AND applies vertex colors
 * that gradient from dark green at the base to lighter yellow-green at
 * the tip — the single biggest improvement to grass visual quality.
 *
 * The vertex colors are picked up by the material if vertexColors:true.
 *
 * @param geo The grass blade geometry
 * @param bendAmount How much to bend (0 = straight, 0.15 = noticeable curve)
 */
export function organicGrassBend(geo: THREE.BufferGeometry, bendAmount: number = 0.12) {
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  const count = posAttr.count;

  // Create vertex colors: dark green at base → lighter at tip
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    v.fromBufferAttribute(posAttr, i);
    // Height-based color gradient: y=0 → dark green, y=0.55 → bright green
    const heightFactor = Math.min(1, v.y / 0.55);
    // Base: deep forest green (0.25, 0.50, 0.20)
    // Tip:  lighter yellow-green (0.55, 0.75, 0.30)
    colors[i * 3 + 0] = 0.25 + heightFactor * 0.30;
    colors[i * 3 + 1] = 0.50 + heightFactor * 0.25;
    colors[i * 3 + 2] = 0.20 + heightFactor * 0.10;

    // Bend: only the top of the blade
    if (v.y > 0.1) {
      const bendFactor = (v.y - 0.1) / 0.45;
      // Random-ish bend direction using vertex index as pseudo-random
      const bendDir = (i % 4) * 0.5; // varies per blade in the tuft
      v.x += bendAmount * bendFactor * Math.cos(bendDir);
      v.z += bendAmount * bendFactor * Math.sin(bendDir);
      posAttr.setXYZ(i, v.x, v.y, v.z);
    }
  }

  posAttr.needsUpdate = true;
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
}

/**
 * Makes a tree trunk look more natural by adding slight taper variation
 * and a lean. The trunk is a cylinder; we displace vertices to give it
 * a subtle organic twist and uneven taper.
 *
 * @param geo The trunk cylinder geometry
 * @param noise A SimplexNoise instance
 * @param amplitude How much to twist/lean (small values, e.g. 0.05)
 */
export function organicTrunk(
  geo: THREE.BufferGeometry,
  noise: SimplexNoise,
  amplitude: number = 0.05,
) {
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();

  for (let i = 0; i < posAttr.count; i++) {
    v.fromBufferAttribute(posAttr, i);
    // Lean: top of trunk shifts slightly based on noise
    const leanFactor = Math.max(0, v.y / 3.2); // 0 at base, 1 at top
    const leanX = noise.noise2D(v.y * 0.5, 0) * amplitude * leanFactor;
    const leanZ = noise.noise2D(0, v.y * 0.5) * amplitude * leanFactor;
    v.x += leanX;
    v.z += leanZ;
    // Taper variation: slight radius noise
    const taperNoise = noise.noise3D(v.x * 2, v.y * 0.3, v.z * 2) * amplitude * 0.3;
    const radial = Math.hypot(v.x, v.z);
    if (radial > 0.01) {
      const scale = 1 + taperNoise;
      v.x *= scale;
      v.z *= scale;
    }
    posAttr.setXYZ(i, v.x, v.y, v.z);
  }

  posAttr.needsUpdate = true;
  geo.computeVertexNormals();
}
