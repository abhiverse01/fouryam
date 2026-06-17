/**
 * Fouryam — wind-sway + ground-detail shader materials
 * ----------------------------------------------------
 * Two specialised materials built on top of MeshStandardMaterial via
 * Three.js's onBeforeCompile hook. This lets us inject wind-sway vertex
 * displacement and ground micro-detail normals WITHOUT giving up the
 * PBR lighting pipeline that MeshStandardMaterial gives us for free.
 *
 * Why onBeforeCompile instead of a raw ShaderMaterial:
 *   - A raw ShaderMaterial would force us to re-implement all of PBR
 *     (fog, shadows, tone mapping, ambient/hemisphere/directional lights).
 *   - onBeforeCompile patches the generated shader in-place, preserving
 *     every feature the engine already relies on (ACES tone mapping,
 *     shadow maps, exponential fog).
 *   - The patches are tiny: a uniform + a few lines of GLSL.
 *
 * All materials here share a single `uWindTime` uniform that the Game
 * loop advances once per frame. Zero per-frame allocation; the uniform
 * write is one float.
 */

import * as THREE from 'three';

/**
 * Creates a wind-sway version of a MeshStandardMaterial. The top of the
 * geometry (vertices with y > 0 in object space) sways side-to-side
 * based on world position + time. The bottom stays anchored.
 *
 * Used for grass tufts and tree canopies. NOT for trunks or rocks —
 * those should stay rigid.
 */
export function createWindSwayMaterial(base: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  const mat = base.clone();
  // Uniforms we'll inject. Stored on the material's userData so the
  // Game loop can find and advance them.
  mat.userData.uWindTime = { value: 0 };
  mat.userData.uWindStrength = { value: 1 };
  // Pass 4 (Directive IV): gust intensity — a slowly-evolving value that
  // modulates the wind strength over time so the whole field of grass
  // doesn't move in obvious lockstep. Driven by the Game loop via a
  // noise-based gust curve (see Game.tick).
  mat.userData.uWindGust = { value: 0.5 };

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = mat.userData.uWindTime;
    shader.uniforms.uWindStrength = mat.userData.uWindStrength;
    shader.uniforms.uWindGust = mat.userData.uWindGust;

    // --- Vertex shader patch -------------------------------------------
    // Inject a uniform block and replace `begin_vertex` (the line that
    // computes `vec3 transformed = position;`) with a wind-displaced version.
    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      /* glsl */ `
        #include <common>
        uniform float uWindTime;
        uniform float uWindStrength;
        uniform float uWindGust;
      `,
    );

    // The wind displacement: sway the top of the geometry (y > 0) by a
    // sine of (worldPos.x + worldPos.z + time). Amplitude scales with y
    // so the base stays anchored. We use the instance matrix's translation
    // (for InstancedMesh) so each tuft sways with a different phase.
    // Pass 4: the gust uniform modulates the overall amplitude so the
    // wind has natural irregularity — varying gust strength over time
    // rather than a constant-frequency sine wave.
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      /* glsl */ `
        vec3 transformed = vec3(position);
        #ifdef USE_INSTANCING
          // instanceMatrix[3].xyz is the translation column — the tuft's
          // world position. Using it gives each instance a unique phase.
          vec3 instanceWorld = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        #else
          vec3 instanceWorld = vec3(0.0);
        #endif
        float swayPhase = (instanceWorld.x + instanceWorld.z) * 0.5 + uWindTime * 1.8;
        // Layered motion: slow large-scale sway + faster fine-scale shimmer
        float swayAmt = sin(swayPhase) * 0.5 + sin(swayPhase * 2.3) * 0.3;
        // Gust modulation: the gust value (0..1) scales the sway amplitude
        // so the wind feels like it has gusts and lulls, not constant motion.
        float gustFactor = 0.4 + uWindGust * 0.6;
        // Only sway the top of the geometry (transformed.y > 0 in object space).
        // The 0.5 factor dampens the effect so it's a gentle rustle, not a gale.
        float heightFactor = max(transformed.y, 0.0) * 0.5;
        transformed.x += swayAmt * heightFactor * uWindStrength * 0.15 * gustFactor;
        transformed.z += cos(swayPhase * 0.7) * heightFactor * uWindStrength * 0.10 * gustFactor;
      `,
    );
  };

  return mat;
}

/**
 * Creates a ground material with procedural micro-detail normals. The
 * actual vertex positions are unchanged (so heightAt() semantics are
 * preserved) — we only perturb the normal in the fragment shader to
 * add the illusion of fine surface ripple.
 *
 * The technique: sample a cheap hash-based noise at two frequencies
 * in the fragment shader, build a small tangent-space perturbation,
 * and add it to the geometry normal before lighting.
 */
export function createGroundDetailMaterial(base: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  const mat = base.clone();
  mat.userData.uDetailScale = { value: 4.0 };

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uDetailScale = mat.userData.uDetailScale;

    // --- Fragment shader patch -----------------------------------------
    // Inject the uniform + a hash noise function, then perturb the normal
    // in the `normal_fragment_begin` block (which sets `normal`).
    // We also need vWorldPosition in the fragment shader, which we declare
    // and populate from the vertex shader's worldspace output.
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <common>',
      /* glsl */ `
        #include <common>
        uniform float uDetailScale;
        varying vec3 vGroundWorldPos;

        // Cheap hash-based 2D noise — no texture lookup, ~5 ALU ops.
        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        // Smoothed value noise via bilinear interpolation of 4 hashes.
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

    // Declare the varying in the vertex shader and populate it from
    // the worldspace position (which the standard vertex pipeline already
    // computes in `worldPosition` inside the <worldpos_vertex> block).
    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      /* glsl */ `
        #include <common>
        varying vec3 vGroundWorldPos;
      `,
    );
    shader.vertexShader = shader.vertexShader.replace(
      '#include <worldpos_vertex>',
      /* glsl */ `
        #include <worldpos_vertex>
        vGroundWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
      `,
    );

    // Perturb the normal after it's been computed by the standard pipeline.
    // We sample noise at the world XZ and use its gradient to nudge the normal.
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      /* glsl */ `
        #include <normal_fragment_begin>
        // World XZ for noise sampling
        vec2 wpos = vGroundWorldPos.xz * uDetailScale;
        // Sample noise at offset positions to build a gradient
        float eps = 0.5;
        float n0 = valueNoise2D(wpos);
        float nx = valueNoise2D(wpos + vec2(eps, 0.0));
        float nz = valueNoise2D(wpos + vec2(0.0, eps));
        vec2 grad = vec2(nx - n0, nz - n0) / eps;
        // Perturb normal in tangent space — small amplitude so it reads
        // as gentle ripple, not a bumpy surface.
        normal.xz += grad * 0.25;
        normal = normalize(normal);
      `,
    );
  };

  return mat;
}

/**
 * Advance the wind time uniform on every material that has one.
 * Called once per frame by Game.tick(). Cost: one float write per material.
 */
export function advanceWindTime(materials: THREE.Material[], dt: number, enabled: boolean) {
  if (!enabled) return;
  for (const mat of materials) {
    const u = (mat as THREE.Material & { userData: { uWindTime?: { value: number } } }).userData?.uWindTime;
    if (u) u.value += dt;
  }
}

/**
 * Pass 3 ('high' tier): patches a MeshStandardMaterial to add subsurface-
 * ish translucency for foliage. When the sun is behind the leaf, light
 * scatters through and the leaf glows from behind. This is a cheap
 * approximation: we add an emissive contribution proportional to the
 * negative dot product of the surface normal and the sun direction.
 *
 * The sun direction is passed as a uniform updated once per frame by
 * Game.tick(). Cost: one vec3 uniform write per frame + ~5 ALU ops per
 * fragment in the foliage shader. Only applied to canopy/pineCanopy/
 * leaves materials at 'high' quality tier.
 */
export function createFoliageTranslucencyMaterial(base: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  const mat = base.clone();
  mat.userData.uSunDir = { value: new THREE.Vector3(0, 1, 0) };
  mat.userData.uSunIntensity = { value: 1.0 };

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSunDir = mat.userData.uSunDir;
    shader.uniforms.uSunIntensity = mat.userData.uSunIntensity;

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <common>',
      /* glsl */ `
        #include <common>
        uniform vec3 uSunDir;
        uniform float uSunIntensity;
      `,
    );

    // Add a backlit glow: when the surface normal points AWAY from the sun
    // (i.e. we're looking at the sun through the leaf), add a warm green
    // emissive contribution. This simulates light scattering through the leaf.
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      /* glsl */ `
        #include <emissivemap_fragment>
        // Subsurface translucency: light passes through the leaf when the
        // sun is behind it. We use the negative dot product of the surface
        // normal and the sun direction as the "through-light" factor.
        float throughLight = max(0.0, -dot(normal, uSunDir));
        throughLight = pow(throughLight, 2.0);
        // Warm green glow — reads as sunlight scattering through chlorophyll.
        totalEmissiveRadiance += vec3(0.4, 0.6, 0.2) * throughLight * uSunIntensity * 0.5;
      `,
    );
  };

  return mat;
}
