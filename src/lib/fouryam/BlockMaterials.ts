/**
 * Fouryam — block material polish (water, glass, block-edge AO)
 * ------------------------------------------------------------
 * Three material upgrades for placed blocks:
 *
 *   1. Water:  a MeshStandardMaterial patched with a scrolling procedural
 *              normal + fresnel edge brightening. The base colour and
 *              transparency are preserved. Driven by a single uWaterTime
 *              uniform advanced once per frame.
 *
 *   2. Glass:  a MeshStandardMaterial patched with fresnel-based edge
 *              brightening so glass reads as glass from glancing angles.
 *              Still transparent, still PBR-lit.
 *
 *   3. Edge AO: a one-time bake of vertex darkening into the cube geometry's
 *              vertex colours. Vertices at the cube's corners/edges get a
 *              subtle darkening factor that, combined with the existing
 *              flat normals, gives placed structures a sense of depth
 *              without an SSAO pass. This is geometry-level, so it costs
 *              nothing per frame — the darkening is baked once at startup.
 *
 * All three are additive on top of the existing BlockWorld material
 * creation. The existing material creation path is preserved; we just
 * swap in specialised materials for the water and glass block types
 * and run the edge-AO bake on the shared cube geometry.
 */

import * as THREE from 'three';

/**
 * Patches a MeshStandardMaterial to be a water-like material:
 *   - scrolling procedural ripple normal (two octaves, animated)
 *   - fresnel edge brightening (cheap — uses view-space normal . view dir)
 *   - preserves base colour, transparency, roughness, metalness
 */
export function createWaterMaterial(base: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  const mat = base.clone();
  mat.userData.uWaterTime = { value: 0 };

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWaterTime = mat.userData.uWaterTime;

    // --- Fragment shader patches ---
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <common>',
      /* glsl */ `
        #include <common>
        uniform float uWaterTime;

        // Cheap hash-based 2D noise — same as the ground-detail material.
        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        float valueNoise2D(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          float a = hash21(i);
          float b = hash21(i + vec2(1.0, 0.0));
          float c = hash21(i + vec2(0.0, 1.0));
          float d = hash21(i + vec2(1.0, 1.0));
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 2.0 - 1.0;
        }
      `,
    );

    // Perturb the normal with a scrolling ripple. Directive VII: increased
    // amplitude from 0.35 to 0.6 for visible motion at play distance.
    // Two layers: slow large-scale wave + faster fine ripple.
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      /* glsl */ `
        #include <normal_fragment_begin>
        // Layer 1: slow large-scale wave (scrolls diagonally)
        vec2 wpos = vViewPosition.xz * 0.5 + vec2(uWaterTime * 0.4, uWaterTime * 0.2);
        float eps = 0.4;
        float n0 = valueNoise2D(wpos);
        float nx = valueNoise2D(wpos + vec2(eps, 0.0));
        float nz = valueNoise2D(wpos + vec2(0.0, eps));
        // Layer 2: faster fine ripple (scrolls in different direction)
        vec2 wpos2 = vViewPosition.xz * 1.5 + vec2(-uWaterTime * 0.3, uWaterTime * 0.4);
        float m0 = valueNoise2D(wpos2);
        float mx = valueNoise2D(wpos2 + vec2(eps, 0.0));
        float mz = valueNoise2D(wpos2 + vec2(0.0, eps));
        // Combined gradient — both layers contribute, layer 2 at higher weight
        vec2 grad = vec2(nx - n0, nz - n0) / eps * 0.6
                   + vec2(mx - m0, mz - m0) / eps * 0.4;
        normal.xz += grad * 0.6;
        normal = normalize(normal);
      `,
    );

    // Fresnel edge brightening: brighten the diffuse where the surface
    // normal is perpendicular to the view direction (i.e. at glancing
    // angles, like the edge of a pool). We add a small emissive term
    // that depends on fresnel, patched into the emissive fragment block.
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      /* glsl */ `
        #include <emissivemap_fragment>
        // Fresnel: 1 - abs(dot(normal, viewDir)). The view direction is
        // -vViewPosition normalized (Three.js convention).
        vec3 viewDir = normalize(-vViewPosition);
        float fresnel = 1.0 - abs(dot(normal, viewDir));
        fresnel = pow(fresnel, 2.0);
        // Add a soft blue-white glow at glancing angles — reads as water
        // reflecting the sky at the edges.
        totalEmissiveRadiance += vec3(0.6, 0.75, 0.9) * fresnel * 0.5;
      `,
    );
  };

  return mat;
}

/**
 * Patches a MeshStandardMaterial to add fresnel edge brightening for glass.
 * Same fresnel technique as water but with a cooler tint and no scrolling
 * normal (glass is still, just reflective at edges).
 */
export function createGlassMaterial(base: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  const mat = base.clone();

  mat.onBeforeCompile = (shader) => {
    // Fresnel edge brightening — same approach as water, minus the ripple.
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      /* glsl */ `
        #include <emissivemap_fragment>
        vec3 viewDir = normalize(-vViewPosition);
        float fresnel = 1.0 - abs(dot(normal, viewDir));
        fresnel = pow(fresnel, 3.0);
        // Glass catches light at glancing angles — add a cool white-blue
        // rim so glass blocks read as glass from every angle.
        totalEmissiveRadiance += vec3(0.8, 0.9, 1.0) * fresnel * 0.6;
      `,
    );
  };

  return mat;
}

/**
 * Bakes subtle edge darkening into a cube geometry vertex colours.
 * Vertices at the cube 8 corners get the most darkening; vertices on
 * edges (but not corners) get a medium amount; face-centre vertices get
 * none. Combined with the geometry flat normals, this produces a cheap
 * ambient-occlusion-like effect at every block edge.
 *
 * The geometry is modified in place. Cost: one-time at startup, then
 * zero per frame.
 *
 * The darkening factor ranges from 1.0 (no darkening, face interior) to
 * ~0.75 (corner). This is subtle — the goal is "placed structures feel
 * like they have depth", not "every block has a black outline".
 */
export function bakeEdgeAOIntoGeometry(geo: THREE.BufferGeometry, strength = 0.25) {
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const count = posAttr.count;

  // Cube vertices range from -0.5 to +0.5 on each axis. A vertex is on
  // an edge if at +/-0.5 on at least two axes. A vertex is on a corner
  // if at +/-0.5 on all three axes.
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const onEdgeX = Math.abs(Math.abs(x) - 0.5) < 0.01;
    const onEdgeY = Math.abs(Math.abs(y) - 0.5) < 0.01;
    const onEdgeZ = Math.abs(Math.abs(z) - 0.5) < 0.01;
    const edgeCount = (onEdgeX ? 1 : 0) + (onEdgeY ? 1 : 0) + (onEdgeZ ? 1 : 0);
    // edgeCount: 1 = face interior vertex (no darkening)
    //            2 = edge vertex (mild darkening)
    //            3 = corner vertex (strongest darkening)
    const factor = 1.0 - strength * ((edgeCount - 1) / 2);
    colors[i * 3 + 0] = factor;
    colors[i * 3 + 1] = factor;
    colors[i * 3 + 2] = factor;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

/**
 * Advance the water time uniform on a material that has one.
 * Called once per frame by Game.tick(). Cost: one float write.
 */
export function advanceWaterTime(materials: THREE.Material[], dt: number, enabled: boolean) {
  if (!enabled) return;
  for (const mat of materials) {
    const u = (mat as THREE.Material & { userData: { uWaterTime?: { value: number } } }).userData?.uWaterTime;
    if (u) u.value += dt;
  }
}
