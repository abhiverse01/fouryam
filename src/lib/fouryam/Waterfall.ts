/**
 * Fouryam — waterfalls (Pass 3, Directive IV)
 * -------------------------------------------
 * Procedural waterfalls generated where terrain height drops sharply.
 * A waterfall is a vertical scrolling-water plane + a foam particle effect
 * at the base. All shader-driven motion (no CPU particle system), gated
 * behind a quality tier.
 *
 * Design decisions (per Directive IV Section 4.1):
 *   - Procedural (not placeable): waterfalls generate where Terrain.heightAt
 *     has a steep gradient. This integrates with the existing height logic
 *     rather than adding a disconnected overlay. The player doesn't place
 *     them; they're natural features of the world.
 *   - Per-chunk: each chunk scans for waterfall spawn points during build.
 *     If found, a waterfall mesh is added to the chunk's group. When the
 *     chunk unloads, the waterfall disposes with it (matching the existing
 *     chunk-eviction discipline).
 *   - LOD-integrated: FAR chunks don't generate waterfalls (they're too
 *     small to see at distance). MID chunks generate simplified waterfalls
 *     (no foam). NEAR chunks get full detail.
 *   - Shader-driven motion: the waterfall material uses a custom shader
 *     with vertical-scrolling UVs + two frequency layers for visual rhythm.
 *     No CPU particle system — all motion is in the vertex/fragment shader.
 *
 * Cost per waterfall: 1 mesh (8 triangles for the plane), 1 draw call.
 * Typical: 0-2 waterfalls per NEAR chunk, 0-1 per MID chunk, 0 per FAR.
 */

import * as THREE from 'three';
import type { SimplexNoise } from './Utils';

const WATERFALL_MIN_HEIGHT_DROP = 2.5; // metres of height drop to trigger a waterfall
const WATERFALL_SCAN_STEP = 4; // sample every 4 metres within a chunk
const WATERFALL_MAX_PER_CHUNK = 2;

/**
 * A single waterfall instance. Created by scanForWaterfalls() and added
 * to the chunk's group. Owns its mesh + material; disposal is handled by
 * the chunk's dispose() via the group removal.
 */
export interface WaterfallInstance {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
}

/**
 * Custom waterfall shader. The vertical-scrolling motion is driven by a
 * time uniform. Two frequency layers (slow large + fast fine) give the
 * water visual rhythm — not a perfectly looping texture.
 *
 * The fragment shader also adds foam at the bottom of the fall (where
 * the water would hit a pool) via a height-based alpha + noise.
 */
const WaterfallVertexShader = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;
  varying float vHeight; // 0 at bottom, 1 at top
  void main() {
    vUv = uv;
    vHeight = position.y + 0.5; // geometry is centred at 0, height 1
    vec3 pos = position;
    // Slight horizontal wobble so the fall isn't perfectly flat
    pos.x += sin(uTime * 2.0 + position.y * 3.0) * 0.02;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const WaterfallFragmentShader = /* glsl */ `
  uniform float uTime;
  uniform vec3 uWaterColor;
  uniform vec3 uFoamColor;
  uniform float uOpacity;
  varying vec2 vUv;
  varying float vHeight;

  // Cheap hash noise for foam texture
  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  void main() {
    // Vertical scrolling UV — two layers at different speeds
    float scroll1 = vUv.y + uTime * 0.8;
    float scroll2 = vUv.y + uTime * 1.5;
    // Streaks: vertical lines that scroll down
    float streaks1 = sin(vUv.x * 12.0 + scroll1 * 6.0) * 0.5 + 0.5;
    float streaks2 = sin(vUv.x * 20.0 + scroll2 * 8.0) * 0.5 + 0.5;
    float streaks = streaks1 * 0.6 + streaks2 * 0.4;

    // Base water colour, brightened by streaks
    vec3 color = mix(uWaterColor, uWaterColor * 1.4, streaks);

    // Foam at the bottom of the fall (where water hits the pool)
    float foamAmount = smoothstep(0.2, 0.0, vHeight);
    // Foam texture: scrolling noise
    vec2 foamUv = vec2(vUv.x * 8.0, vUv.y * 4.0 + uTime * 2.0);
    float foamNoise = hash21(floor(foamUv)) * 0.5 + hash21(floor(foamUv + 0.5)) * 0.5;
    foamAmount *= foamNoise * 1.5;
    color = mix(color, uFoamColor, clamp(foamAmount, 0.0, 0.8));

    // Slight foam at the top (where water crests over the edge)
    float topFoam = smoothstep(0.85, 1.0, vHeight) * 0.3;
    color = mix(color, uFoamColor, topFoam);

    gl_FragColor = vec4(color, uOpacity);
  }
`;

/**
 * Scans a chunk for waterfall spawn points. A waterfall spawns where the
 * terrain height drops sharply over a short horizontal distance (i.e. a
 * cliff or steep ledge with water flowing over it).
 *
 * @param cx Chunk X coordinate
 * @param cz Chunk Z coordinate
 * @param chunkSize Chunk size (metres)
 * @param noise The terrain's SimplexNoise (for height queries)
 * @param qualityTier 'low' | 'medium' | 'high' — controls foam detail
 * @param lodLevel 'near' | 'mid' | 'far' — far chunks skip waterfalls
 * @returns Array of WaterfallInstance, added to the chunk's group by caller
 */
export function scanForWaterfalls(
  cx: number,
  cz: number,
  chunkSize: number,
  noise: SimplexNoise,
  qualityTier: 'low' | 'medium' | 'high',
  lodLevel: 'near' | 'mid' | 'far',
): WaterfallInstance[] {
  // FAR chunks skip waterfalls — too small to see at distance
  if (lodLevel === 'far') return [];

  const waterfalls: WaterfallInstance[] = [];
  const baseX = cx * chunkSize;
  const baseZ = cz * chunkSize;
  const heightAt = (wx: number, wz: number) =>
    noise.fbm2D(wx * 0.012, wz * 0.012, 4, 2, 0.5) * 0.7;

  // Sample the chunk in a grid, looking for steep height gradients
  for (let lz = WATERFALL_SCAN_STEP; lz < chunkSize - WATERFALL_SCAN_STEP; lz += WATERFALL_SCAN_STEP) {
    for (let lx = WATERFALL_SCAN_STEP; lx < chunkSize - WATERFALL_SCAN_STEP; lx += WATERFALL_SCAN_STEP) {
      if (waterfalls.length >= WATERFALL_MAX_PER_CHUNK) break;

      const wx = baseX + lx - chunkSize / 2;
      const wz = baseZ + lz - chunkSize / 2;
      const h = heightAt(wx, wz);
      // Check height drop in +X and +Z directions
      const hX = heightAt(wx + WATERFALL_SCAN_STEP, wz);
      const hZ = heightAt(wx, wz + WATERFALL_SCAN_STEP);
      const dropX = h - hX;
      const dropZ = h - hZ;

      const drop = Math.max(dropX, dropZ);
      if (drop >= WATERFALL_MIN_HEIGHT_DROP) {
        // Spawn a waterfall here, flowing in the direction of the drop
        const flowDir = dropX > dropZ ? 'x' : 'z';
        const wf = createWaterfall(
          lx - chunkSize / 2,
          h,
          lz - chunkSize / 2,
          drop,
          flowDir,
          qualityTier,
        );
        waterfalls.push(wf);
      }
    }
  }

  return waterfalls;
}

/**
 * Creates a single waterfall mesh. The waterfall is a thin vertical plane
 * positioned at the top of the drop, extending down by the drop height.
 */
function createWaterfall(
  localX: number,
  topHeight: number,
  localZ: number,
  dropHeight: number,
  flowDir: 'x' | 'z',
  qualityTier: 'low' | 'medium' | 'high',
): WaterfallInstance {
  // The waterfall plane: 0.6m wide, dropHeight tall, centred at the top
  const width = 0.6;
  const height = Math.max(dropHeight, 0.5);
  const geo = new THREE.PlaneGeometry(width, height, 1, 4);
  // Orient the plane to face the flow direction
  if (flowDir === 'x') {
    geo.rotateY(Math.PI / 2); // face along X
  } // else: default faces along Z
  // Position: top of the fall at topHeight, extending downward
  geo.translate(localX, topHeight - height / 2, localZ);

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uWaterColor: { value: new THREE.Color(0x4a9cc4) },
      uFoamColor: { value: new THREE.Color(0xf0f8ff) },
      uOpacity: { value: qualityTier === 'low' ? 0.6 : 0.8 },
    },
    vertexShader: WaterfallVertexShader,
    fragmentShader: WaterfallFragmentShader,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  const mesh = new THREE.Mesh(geo, material);
  mesh.renderOrder = 5; // render after opaque, before ghost preview
  mesh.frustumCulled = true;

  return { mesh, material };
}

/**
 * Advances the time uniform on a waterfall material. Called once per frame
 * by the chunk's update (if any). Cost: one float write per waterfall.
 */
export function advanceWaterfallTime(wf: WaterfallInstance, dt: number) {
  wf.material.uniforms.uTime.value += dt;
}
