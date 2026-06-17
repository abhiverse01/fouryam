/**
 * Fouryam — procedural sky + lighting
 * -----------------------------------
 * A single Sky object owns:
 *   - The Three.js Sky shader sphere (atmosphere scattering)
 *   - A DirectionalLight that doubles as the sun (with shadows)
 *   - A HemisphereLight for sky/ground bounce
 *   - An AmbientLight for subtle fill
 *   - A fog colour that tracks the sky so the horizon always blends smoothly
 *   - A procedural star field (instanced Points, per-instance twinkle phase)
 *   - A moon disc (sprite) that mirrors the sun's azimuth at the opposite phase
 *   - God-ray sprites at low sun angles (dawn/dusk) — cheap volumetric approx
 *
 * The day/night cycle is parameterised by a 0..1 "timeOfDay" value:
 *   0.00 → midnight
 *   0.25 → sunrise (east horizon)
 *   0.50 → noon (overhead)
 *   0.75 → sunset (west horizon)
 *   1.00 → back to midnight
 *
 * Cycle length is intentionally long (10 minutes) so the world feels
 * meditative rather than rushed.
 *
 * Visual upgrade notes (Pass 2a):
 *   - computeColors() now uses 5 colour stops instead of 3: deep night,
 *     blue twilight, green-gold horizon band right at sunrise/sunset,
 *     golden hour, full day. The existing smoothstep architecture is
 *     unchanged — we just feed it richer keyframes.
 *   - Stars: 800 instanced points with per-instance twinkle phase, only
 *     visible when sun is below horizon. 1 extra draw call, zero per-frame
 *     allocation (twinkle is driven by a single time uniform modulated by
 *     a per-instance phase attribute).
 *   - Moon: a single sprite that orbits opposite the sun. Cheap.
 *   - God rays: 3 additive sprites fanned around the sun direction,
 *     faded in/out based on sun elevation. ~3 extra draw calls at dawn/dusk
 *     only.
 */

import * as THREE from 'three';
import { Sky as SkyImpl } from 'three/examples/jsm/objects/Sky.js';
import { lerp, smoothstep } from './Utils';

export const DAY_LENGTH_SECONDS = 600; // 10 minutes per full cycle

interface SkyColors {
  sunIntensity: number;
  moonIntensity: number;
  ambient: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  fog: THREE.Color;
  background: THREE.Color;
}

const STAR_COUNT = 800;
const GOD_RAY_COUNT = 5;

export class Sky {
  readonly group = new THREE.Group();
  readonly sun: THREE.DirectionalLight;
  // Directive VII (starry-night fix): moonLight is the DirectionalLight
  // that illuminates the scene at night. The visual moon sprite is the
  // separate `moonSprite` field below — they're decoupled so the light
  // can be active even when the sprite is occluded by terrain.
  readonly moonLight: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  readonly ambient: THREE.AmbientLight;
  readonly skyMesh: SkyImpl;

  /** The current sun direction (unit vector), updated every frame. */
  private sunDir = new THREE.Vector3(0, 1, 0);
  private moonDir = new THREE.Vector3(0, -1, 0);
  private sunSphere: THREE.Vector3 = new THREE.Vector3();

  // --- Stars -------------------------------------------------------------
  private stars?: THREE.Points;
  private starMat?: THREE.ShaderMaterial;
  private starPhaseAttr?: THREE.BufferAttribute;

  // --- Moon (visual sprite) --------------------------------------------
  private moonSprite?: THREE.Sprite;
  private moonMat?: THREE.SpriteMaterial;

  // --- Sun disc (Pass 3, Directive III: fix the "stray light" bug) -------
  // The Sky shader produces atmospheric mie-scattering glow around sunPosition
  // but renders no visible sun DISC. Without a disc, the glow reads as an
  // unexplained bright spot ("stray light in the middle of the map").
  // This sprite gives the glow an identifiable source — the player sees a
  // sun, not an artifact. Gated by sun elevation (only visible when the sun
  // is above the horizon), and colour/intensity track the day/night cycle.
  private sunDisc?: THREE.Sprite;
  private sunDiscMat?: THREE.SpriteMaterial;

  // --- God rays ----------------------------------------------------------
  private godRays?: THREE.Group;
  private godRaySprites: THREE.Sprite[] = [];
  private godRayMat?: THREE.SpriteMaterial;

  // Reusable temporaries (zero per-frame allocation)
  private _hemiSkyColor = new THREE.Color();
  private _hemiGroundColor = new THREE.Color();
  private _fogColor = new THREE.Color();
  private _bgColor = new THREE.Color();

  constructor() {
    // Sky dome -------------------------------------------------------------
    this.skyMesh = new SkyImpl();
    this.skyMesh.scale.setScalar(8000);
    const skyU = this.skyMesh.material.uniforms;
    skyU.turbidity.value = 0.5;
    // Rayleigh: LOW (0.3) so the Sky shader's HDR output at the horizon
    // doesn't clip to white after tone mapping. Higher values produce a
    // white "light strip" at the horizon. 0.3 gives a deep blue sky that
    // transitions smoothly to a lighter blue at the horizon without clipping.
    skyU.rayleigh.value = 0.3;
    // Mie scattering: ZERO. Mie creates a bright glow around the sun that
    // reads as a "white light strip on the horizon." With mie=0, the sky
    // is a clean blue gradient — the sun disc sprite provides the visual sun.
    skyU.mieCoefficient.value = 0.0;
    skyU.mieDirectionalG.value = 0.0;
    this.group.add(this.skyMesh);

    // CRITICAL: the Sky dome must NOT be affected by fog. The Sky dome IS
    // the sky — if fog applies to it, the entire sky becomes a flat fog
    // colour instead of a blue gradient. This was the root cause of the
    // "horizon is just a whitish light like a fog" complaint.
    (this.skyMesh.material as THREE.ShaderMaterial).fog = false;

    // Sun (directional) ----------------------------------------------------
    this.sun = new THREE.DirectionalLight(0xfff3d6, 2.0);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 200;
    const s = 80;
    this.sun.shadow.camera.left = -s;
    this.sun.shadow.camera.right = s;
    this.sun.shadow.camera.top = s;
    this.sun.shadow.camera.bottom = -s;
    // Directive VII: shadow stability fix. The flicker/pop was caused by
    // two compounding issues:
    // 1. Normal bias too low for organic displaced terrain — shadow acne
    //    on curved surfaces. Increased from 0.015 to 0.03.
    // 2. No texel snapping — the shadow camera frustum follows the player
    //    every frame, causing sub-texel shifts that produce shimmering at
    //    shadow edges. Fixed by snapping the light position to the shadow
    //    map's texel grid in update().
    this.sun.shadow.bias = -0.0003;
    this.sun.shadow.normalBias = 0.03;
    this.group.add(this.sun);
    this.group.add(this.sun.target);

    // Moonlight (Directive VII: starry-night fix) -------------------------
    // The prior code computed a `moonIntensity` value in computeColors()
    // but NEVER wired it to an actual light source — the moon was just a
    // decorative sprite. The result: at night, the only lights were a
    // 0.01-intensity sun and a 0.05-intensity ambient. Everything went
    // pitch black. Real moonlit nights are NOT black — they're dim
    // blue-silver, lit by reflected sunlight scattered through the
    // atmosphere. We add a dedicated moonlight DirectionalLight that
    // activates when the sun is below the horizon.
    //
    // Color: cool blue-white (~4100K) — real moonlight is reflected
    // sunlight, but the atmosphere scatters out most warm wavelengths,
    // leaving a cool silver light. Intensity: ~0.8 at full night —
    // enough to navigate by, not enough to read fine detail (matches
    // the perceptual feel of a real full moon).
    //
    // No shadow casting: the sun already owns the single shadow map.
    // Adding a second shadow-casting directional would double shadow
    // render cost and produce noisy shadows at the very low light
    // levels involved. The moon is purely fill light.
    this.moonLight = new THREE.DirectionalLight(0xc8d8ff, 0.0);
    this.moonLight.castShadow = false;
    this.group.add(this.moonLight);
    this.group.add(this.moonLight.target);

    // Hemisphere fill ------------------------------------------------------
    this.hemi = new THREE.HemisphereLight(0xbfd4ff, 0x4a6238, 0.55);
    this.group.add(this.hemi);

    // Subtle ambient so shadows are never pure black ----------------------
    // Directive VII: ambient light should be sky-bounce (cool blue), not
    // flat white. Real ambient is scattered sky light — always cooler
    // and more desaturated than the direct sun.
    // Directive VII (starry-night fix): the night-time floor is raised
    // from 0.18 to 0.30 so starry nights have visible ambient sky-bounce.
    // At night the moon is the dominant light but ambient still needs to
    // lift the shadowed sides of objects so they're not pure black.
    this.ambient = new THREE.AmbientLight(0x8090b0, 0.30);
    this.group.add(this.ambient);

    // --- Visual sophistication layers (Pass 2a) ---------------------------
    // All of these are created up-front but their visibility is gated by
    // sun elevation each frame, so they cost nothing during full day.
    this.createSunDisc();
    this.createStars();
    this.createMoon();
    this.createGodRays();
  }

  /* ------------------------------------------------------------------ *
   * Sun disc (Pass 3, Directive III: the "stray light" fix)            *
   *                                                                    *
   * The Sky shader's mie scattering produces a bright glow around the  *
   * sun position, but no actual visible disc. Without a disc, the glow *
   * reads as an unexplained bright spot. This sprite renders a soft    *
   * radial-gradient sun disc at the sun's position so the glow has an  *
   * identifiable source. The disc is slightly larger than the glow's   *
   * clipped core, with a warm colour that tracks the day/night cycle.  *
   * Cost: 1 sprite, 1 draw call, only visible when sun is above        *
   * horizon. Additive blending so it merges with the sky shader's glow.*
   * ------------------------------------------------------------------ */

  private createSunDisc() {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    // The sun disc must render as a SOLID, OPAQUE, WARM object on top of
    // the sky glow. The sky shader's mie scattering produces a near-white
    // glow at the sun position; we need to REPLACE those white pixels with
    // a warm sun disc, not add to them. So: opaque warm core, soft halo.
    // Outer halo (semi-transparent warm)
    const halo = ctx.createRadialGradient(128, 128, 20, 128, 128, 128);
    halo.addColorStop(0, 'rgba(255, 220, 150, 1.0)');
    halo.addColorStop(0.3, 'rgba(255, 205, 120, 0.7)');
    halo.addColorStop(0.6, 'rgba(255, 190, 100, 0.25)');
    halo.addColorStop(1, 'rgba(255, 180, 90, 0.0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, 256, 256);
    // Opaque warm core — this REPLACES the sky glow with a visible sun
    const core = ctx.createRadialGradient(128, 128, 5, 128, 128, 50);
    core.addColorStop(0, 'rgba(255, 252, 235, 1.0)');
    core.addColorStop(0.3, 'rgba(255, 245, 200, 1.0)');
    core.addColorStop(0.6, 'rgba(255, 230, 160, 1.0)');
    core.addColorStop(0.85, 'rgba(255, 215, 130, 0.95)');
    core.addColorStop(1, 'rgba(255, 200, 110, 0.0)');
    ctx.fillStyle = core;
    ctx.fillRect(0, 0, 256, 256);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;

    this.sunDiscMat = new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      // NormalBlending: the disc's opaque core REPLACES the sky pixels
      // with warm sun color. This is the only blending mode that works
      // against a clipped-white sky glow.
      blending: THREE.NormalBlending,
      opacity: 0,
      toneMapped: false,
    });
    this.sunDisc = new THREE.Sprite(this.sunDiscMat);
    this.sunDisc.scale.setScalar(14);
    this.sunDisc.renderOrder = 10;
    this.sunDisc.visible = false;
    this.group.add(this.sunDisc);
  }

  /* ------------------------------------------------------------------ *
   * Star field                                                          *
   * ------------------------------------------------------------------ */

  private createStars() {
    // Deterministic star positions so the sky doesn't shimmer between frames.
    // We use a simple LCG (no need for the full SimplexNoise here).
    let seed = 0x9e3779b9;
    const rng = () => {
      seed = (Math.imul(seed ^ (seed >>> 15), 0x85ebca6b)) >>> 0;
      return seed / 4294967296;
    };

    const positions = new Float32Array(STAR_COUNT * 3);
    const phases = new Float32Array(STAR_COUNT);
    const sizes = new Float32Array(STAR_COUNT);
    for (let i = 0; i < STAR_COUNT; i++) {
      // Distribute stars on the upper hemisphere of a sphere
      // (so they're never below the horizon where the ground would hide them anyway)
      const theta = rng() * Math.PI * 2;
      const phi = Math.acos(rng()); // 0..π/2 → upper hemisphere
      const r = 4000;
      positions[i * 3 + 0] = Math.sin(phi) * Math.cos(theta) * r;
      positions[i * 3 + 1] = Math.cos(phi) * r;
      positions[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * r;
      phases[i] = rng() * Math.PI * 2;
      sizes[i] = 0.5 + rng() * 1.8;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.starPhaseAttr = new THREE.BufferAttribute(phases, 1);
    geo.setAttribute('phase', this.starPhaseAttr);
    geo.setAttribute('size', new THREE.BufferAttribute(sizes, 1));

    // Custom shader so we get per-instance twinkle + per-instance size,
    // both driven by attributes (no per-frame CPU update of the points).
    this.starMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0 },
        uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) },
      },
      vertexShader: /* glsl */ `
        attribute float phase;
        attribute float size;
        uniform float uTime;
        uniform float uPixelRatio;
        varying float vTwinkle;
        void main() {
          // Twinkle: sine of (time + per-instance phase). Range ~0.4..1.0
          // so stars never fully blink out — just shimmer.
          vTwinkle = 0.7 + 0.3 * sin(uTime * 2.0 + phase);
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * uPixelRatio * (300.0 / -mvPosition.z);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vTwinkle;
        uniform float uOpacity;
        void main() {
          // Soft circular point — distance from center
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c);
          if (d > 0.5) discard;
          float alpha = smoothstep(0.5, 0.1, d) * vTwinkle * uOpacity;
          // Warm white with a hint of blue — feels like real starlight
          gl_FragColor = vec4(vec3(1.0, 0.98, 0.92), alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: false, // stars are at 4000 units, sky dome at 8000 — always behind everything
      blending: THREE.AdditiveBlending,
    });

    this.stars = new THREE.Points(geo, this.starMat);
    this.stars.frustumCulled = false;
    this.stars.visible = false; // gated by sun elevation in update()
    this.group.add(this.stars);
  }

  /* ------------------------------------------------------------------ *
   * Moon disc                                                           *
   * ------------------------------------------------------------------ */

  private createMoon() {
    // Procedural moon texture: a soft white disc with a faint halo and
    // a few darker "mare" patches. Drawn to a 128x128 canvas, uploaded
    // once, reused forever.
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    // Halo
    const halo = ctx.createRadialGradient(64, 64, 30, 64, 64, 64);
    halo.addColorStop(0, 'rgba(255, 250, 235, 0.0)');
    halo.addColorStop(0.6, 'rgba(255, 250, 235, 0.15)');
    halo.addColorStop(1, 'rgba(255, 250, 235, 0.0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, 128, 128);
    // Disc
    const disc = ctx.createRadialGradient(58, 58, 8, 64, 64, 32);
    disc.addColorStop(0, 'rgba(255, 252, 240, 1.0)');
    disc.addColorStop(0.7, 'rgba(245, 240, 225, 0.95)');
    disc.addColorStop(1, 'rgba(220, 215, 200, 0.85)');
    ctx.fillStyle = disc;
    ctx.beginPath();
    ctx.arc(64, 64, 32, 0, Math.PI * 2);
    ctx.fill();
    // Mare (dark patches) — seeded so the moon looks the same every night
    let s = 12345;
    const rng = () => { s = (Math.imul(s ^ (s >>> 15), 0x85ebca6b)) >>> 0; return s / 4294967296; };
    ctx.fillStyle = 'rgba(180, 175, 165, 0.35)';
    for (let i = 0; i < 5; i++) {
      const px = 64 + (rng() - 0.5) * 40;
      const py = 64 + (rng() - 0.5) * 40;
      const pr = 4 + rng() * 8;
      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.fill();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;

    this.moonMat = new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      opacity: 0,
    });
    this.moonSprite = new THREE.Sprite(this.moonMat);
    this.moonSprite.scale.setScalar(60);
    this.moonSprite.visible = false;
    this.group.add(this.moonSprite);
  }

  /* ------------------------------------------------------------------ *
   * God rays (sprite-based volumetric approximation)                    *
   * ------------------------------------------------------------------ */

  private createGodRays() {
    // Procedural god-ray texture: a soft vertical streak, brighter at the
    // base, fading to transparent at the tip. We'll fan several of these
    // around the sun direction at dawn/dusk.
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createLinearGradient(0, 256, 0, 0);
    grad.addColorStop(0, 'rgba(255, 230, 170, 0.55)');
    grad.addColorStop(0.4, 'rgba(255, 220, 150, 0.25)');
    grad.addColorStop(1, 'rgba(255, 210, 140, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 256);
    // Soften horizontally
    const hgrad = ctx.createLinearGradient(0, 0, 64, 0);
    hgrad.addColorStop(0, 'rgba(0,0,0,1)');
    hgrad.addColorStop(0.5, 'rgba(0,0,0,0)');
    hgrad.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = hgrad;
    ctx.fillRect(0, 0, 64, 256);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;

    this.godRayMat = new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      opacity: 0,
      rotation: 0,
    });

    this.godRays = new THREE.Group();
    for (let i = 0; i < GOD_RAY_COUNT; i++) {
      const mat = this.godRayMat.clone();
      const sprite = new THREE.Sprite(mat);
      sprite.scale.set(40, 160, 1);
      sprite.visible = false;
      this.godRaySprites.push(sprite);
      this.godRays.add(sprite);
    }
    this.group.add(this.godRays);
  }

  /* ------------------------------------------------------------------ *
   * Per-frame update                                                    *
   * ------------------------------------------------------------------ */

  /**
   * Advance the day/night cycle.
   * @param timeOfDay 0..1 (one full day)
   * @param cameraPos current camera position (sky dome + sun follow player)
   * @param scene the scene (for fog colour)
   * @param opts optional feature toggles (default all true)
   */
  update(
    timeOfDay: number,
    cameraPos: THREE.Vector3,
    scene: THREE.Scene,
    opts: { stars: boolean; godRays: boolean } = { stars: true, godRays: true },
    dt: number = 0.016,
  ) {
    // Sun orbit: the sun travels in a full circle around the sky.
    // The sun rises in the east, arcs overhead at noon, sets in the west,
    // and goes below the horizon at night. The orbit is a TRUE circle —
    // both X and Z vary sinusoidally so the sun actually circles the
    // player, rather than oscillating on an arc to one side.
    //
    // timeOfDay mapping:
    //   0.00 → midnight (sun directly below, -Y)
    //   0.25 → sunrise (sun at east horizon, +X, y≈0)
    //   0.50 → noon (sun overhead, +Y)
    //   0.75 → sunset (sun at west horizon, -X, y≈0)
    const angle = timeOfDay * Math.PI * 2 - Math.PI / 2;
    const sunHeight = Math.sin(angle); // -1..1 (elevation)
    // True circular orbit: X and Z both vary. The sun circles around the
    // Y axis. Z uses a cosine at a different phase so the orbit isn't
    // aligned with a single cardinal axis — this means shadows sweep in
    // a natural arc across the ground rather than only along one direction.
    const sunAzimuthX = Math.cos(angle);           // east-west
    const sunAzimuthZ = Math.cos(angle + 1.1) * 0.7; // north-south tilt

    // Position the sun far away along its direction (full 3D orbit)
    this.sunDir.set(sunAzimuthX, sunHeight, sunAzimuthZ).normalize();

    // Moon direction is opposite the sun (so it's overhead at midnight)
    this.moonDir.set(-sunAzimuthX, -sunHeight, -sunAzimuthZ).normalize();

    const dist = 100;
    this.sunSphere.copy(this.sunDir).multiplyScalar(dist).add(cameraPos);

    // Drive sky shader
    const skyU = this.skyMesh.material.uniforms;
    skyU.sunPosition.value.copy(this.sunDir);
    skyU.up.value.set(0, 1, 0);

    // Move the sun light to follow the player so shadows stay crisp.
    // Directive VII: TEXEL SNAPPING — snap the light position to the
    // shadow map's texel grid so the shadow doesn't re-sample at
    // sub-texel offsets every frame (the root cause of shadow shimmer).
    const shadowMapSize = this.sun.shadow.mapSize.width;
    const shadowFrustumSize = 160; // left=-80, right=80 → width=160
    const texelSize = shadowFrustumSize / shadowMapSize;
    this.sun.position.set(
      Math.round(this.sunSphere.x / texelSize) * texelSize,
      this.sunSphere.y,
      Math.round(this.sunSphere.z / texelSize) * texelSize,
    );
    this.sun.target.position.set(
      Math.round(cameraPos.x / texelSize) * texelSize,
      cameraPos.y,
      Math.round(cameraPos.z / texelSize) * texelSize,
    );

    // Move sky dome to follow player so it never feels "ending"
    this.skyMesh.position.copy(cameraPos);

    // Compute blended lighting parameters based on sun height
    const colors = this.computeColors(sunHeight);
    this.sun.intensity = colors.sunIntensity;
    // Reduce ambient and hemi so the directional SUN is the dominant light
    // source, not a flat all-around fill. The prior values (ambient 0.30,
    // hemi 0.65) washed out the directional light, making the scene look
    // like it had "light all around instead of one single sun source."
    this.ambient.intensity = colors.ambient;
    // Directive VII: ambient color tracks the sky color (sky-bounce),
    // not a static white. At day: cool blue. At golden hour: warmed.
    // At night: deep blue.
    // Directive VII (starry-night fix): at night we want the ambient to
    // read as moonlit sky-bounce — slightly brighter than the prior
    // 0.5× multiplier so shadowed sides of objects remain visible.
    // During day we keep the 0.5× multiplier so the directional SUN
    // remains the dominant light source.
    const nightAmbientBoost = smoothstep(0.05, -0.10, sunHeight); // 1 at night, 0 at day
    this.ambient.color.copy(colors.hemiSky).multiplyScalar(0.5 + 0.4 * nightAmbientBoost);
    // Directive VII (starry-night fix): raise the hemi floor at night
    // from 0.25 to 0.45 so the sky-bounce light is visible after sunset.
    // During day the curve reaches ~0.55 (unchanged). The smoothstep
    // shape is preserved — only the floor is raised.
    this.hemi.intensity = (0.45 + 0.20 * smoothstep(-0.1, 0.3, sunHeight)); // visible at night, brighter at day
    this.hemi.color.copy(colors.hemiSky);
    this.hemi.groundColor.copy(colors.hemiGround);

    // Directive VII: sun color temperature fix. The prior color curve used
    // a linear lerp that produced artificial-looking hues. Real sunlight
    // follows a blackbody-like curve: neutral white (~5500K) at noon,
    // warming non-linearly as it approaches the horizon (~2500K at
    // golden hour, ~1800K at sunrise/sunset). The R channel stays at 1.0
    // (saturated), G drops faster than B, and the curve steepens near
    // the horizon (non-linear, not a straight lerp).
    //
    // Color temperature → RGB approximation (Tanner Helland's method,
    // simplified for the 1800K–6500K range):
    //   6500K (noon):  R=1.00 G=0.96 B=0.92  (neutral white)
    //   4000K:         R=1.00 G=0.86 B=0.65  (warm white)
    //   3000K:         R=1.00 G=0.72 B=0.45  (golden hour)
    //   2000K:         R=1.00 G=0.52 B=0.25  (deep orange)
    //
    // We map sunHeight (0=horizon, 1=zenith) to a temperature curve
    // that steepens near the horizon (real atmospheric scattering
    // accelerates color shift at low angles).
    const sunAngle = Math.max(0, sunHeight); // clamp negative (night)
    const tempFactor = Math.pow(sunAngle, 0.5); // sqrt curve = steeper near horizon
    const golden = (1 - smoothstep(0.05, 0.45, sunHeight)) * smoothstep(-0.25, -0.02, sunHeight);
    this.sun.color.setRGB(
      1.0,
      lerp(0.52, 0.96, tempFactor) + golden * 0.08,
      lerp(0.25, 0.92, tempFactor) + golden * 0.03,
    );

    // --- Moonlight (Directive VII: starry-night fix) --------------------
    // The moon light is positioned opposite the sun (along moonDir).
    // Intensity ramps up as the sun drops below the horizon. The curve
    // is smoothstep(-0.20, -0.02, sunHeight) inverted — 0 at day,
    // ~0.85 at deep night. This makes the moon visible but soft.
    //
    // Position: along moonDir at 100 units from the camera, so the
    // direction stays consistent as the player moves. We DON'T snap
    // to the shadow texel grid because the moon doesn't cast shadows —
    // no shimmer risk.
    //
    // Color: cool blue-white. Real moonlight color temperature is
    // ~4100K (warmer than daylight but cooler than tungsten). However,
    // the perceptual feel of moonlight is COOLER than daylight because
    // of the Purkinje effect (rod cells in the eye shift peak
    // sensitivity toward blue at low light levels). We push the blue
    // slightly beyond physically-accurate to match the perceived feel.
    const moonStrength = (1 - smoothstep(-0.20, -0.02, sunHeight)) * 0.85;
    this.moonLight.intensity = moonStrength;
    this.moonLight.color.setRGB(0.78, 0.85, 1.0);
    const moonDist = 100;
    this.moonLight.position.set(
      cameraPos.x + this.moonDir.x * moonDist,
      cameraPos.y + this.moonDir.y * moonDist,
      cameraPos.z + this.moonDir.z * moonDist,
    );
    this.moonLight.target.position.copy(cameraPos);

    // Fog tracks the sky horizon colour so distant terrain fades naturally.
    // BUT the scene background should NOT be a flat colour — the Sky dome
    // mesh provides the actual sky gradient (blue zenith → lighter horizon).
    // Setting scene.background to a flat colour was making the entire sky
    // read as a flat white/blue wall instead of a gradient. Now we leave
    // the background null and let the Sky dome be the visible sky.
    if (scene.fog instanceof THREE.FogExp2) {
      scene.fog.color.copy(colors.fog);
    }
    // Don't override the background — the Sky dome mesh IS the background.
    // scene.background = colors.background;  // <-- removed

    // --- Sun disc (Pass 3, Directive III: the "stray light" fix) --------
    // Visible whenever the sun is above the horizon. Fades in/out around
    // the horizon line so it doesn't pop. Positioned far along the sun
    // direction so it sits "in" the sky dome. Colour tracks the sun
    // light's warm-at-low-angles behaviour. Size scales slightly with
    // sun height — smaller at noon (overhead, harsh), larger at horizon
    // (atmospheric scattering spread).
    if (this.sunDisc && this.sunDiscMat) {
      const sunDiscOpacity = smoothstep(-0.02, 0.06, sunHeight);
      this.sunDisc.visible = sunDiscOpacity > 0.001;
      this.sunDiscMat.opacity = sunDiscOpacity;
      if (this.sunDisc.visible) {
        // Position the disc at the sun's direction, far enough to be
        // "in" the sky but closer than the sky dome (8000) so it renders
        // in front of the sky shader's glow.
        const discDist = 2000;
        this.sunDisc.position.copy(this.sunDir).multiplyScalar(discDist).add(cameraPos);
        // Size: REALISTIC. The real sun is ~0.5° across. At 2000 units
        // distance, that's about 17 units diameter. We use a small scale
        // so the sun reads as a distant celestial object, not a huge
        // glowing blob that mashes with the horizon. Slightly larger at
        // the horizon (atmospheric spread) but always clearly "the sun."
        const sizeFactor = lerp(1.3, 0.8, smoothstep(0.05, 0.5, sunHeight));
        this.sunDisc.scale.setScalar(14 * sizeFactor);
        // Tint the disc to match the sun light's warm-at-horizon colour.
        this.sunDiscMat.color.copy(this.sun.color);
      }
    }

    // --- Stars ----------------------------------------------------------
    if (this.stars && this.starMat) {
      // Visible from dusk through dawn: fade in as sun drops below ~-0.05,
      // fade out as it rises above ~-0.02.
      const starOpacity = smoothstep(-0.15, -0.25, sunHeight) * 0.9;
      // Actually we want stars visible when sunHeight is LOW (negative).
      // smoothstep(-0.15, -0.25, x) returns 0 when x >= -0.15, 1 when x <= -0.25.
      // So starOpacity = 1 at deep night, 0 at day. Good.
      const finalOpacity = opts.stars ? starOpacity : 0;
      this.stars.visible = finalOpacity > 0.001;
      this.starMat.uniforms.uOpacity.value = finalOpacity;
      // Twinkle time — only advances when stars are visible (saves a uniform write)
      if (this.stars.visible) {
        this.starMat.uniforms.uTime.value += dt; // frame-rate-independent twinkle
      }
      // Sky dome follows player, stars follow sky dome
      this.stars.position.copy(cameraPos);
    }

    // --- Moon (visual sprite) -------------------------------------------
    if (this.moonSprite && this.moonMat) {
      const moonOpacity = opts.stars ? smoothstep(-0.05, -0.20, sunHeight) : 0;
      this.moonSprite.visible = moonOpacity > 0.001;
      this.moonMat.opacity = moonOpacity;
      if (this.moonSprite.visible) {
        // Position moon far away along moon direction, but only as far as
        // the sky dome so it sits "in" the sky rather than in front of it.
        const moonDist = 500;
        this.moonSprite.position.copy(this.moonDir).multiplyScalar(moonDist).add(cameraPos);
      }
    }

    // --- God rays (dawn/dusk only) -------------------------------------
    if (this.godRays) {
      // God rays appear when the sun is near the horizon: |sunHeight| < 0.25
      // and sun is above horizon (so they emanate from the visible sun).
      const godRayStrength = opts.godRays
        ? smoothstep(0.25, 0.05, Math.abs(sunHeight)) * smoothstep(-0.05, 0.05, sunHeight)
        : 0;
      const visible = godRayStrength > 0.005;
      this.godRays.visible = visible;
      if (visible) {
        // Position the god-ray group at the sun's position, then fan the
        // sprites around the sun direction.
        this.godRays.position.copy(this.sunSphere);
        // Each sprite is rotated to radiate outward from the sun.
        // We use the sprite's material.rotation to orient each streak.
        const baseAngle = Math.atan2(this.sunDir.z, this.sunDir.x);
        for (let i = 0; i < this.godRaySprites.length; i++) {
          const sprite = this.godRaySprites[i];
          const spread = (i / (this.godRaySprites.length - 1) - 0.5) * 0.6; // fan ±0.3 rad
          const rot = baseAngle + spread - Math.PI / 2;
          (sprite.material as THREE.SpriteMaterial).rotation = rot;
          (sprite.material as THREE.SpriteMaterial).opacity = godRayStrength * (0.6 + 0.4 * Math.sin(i * 1.7));
          // Vary scale slightly per sprite for organic feel
          const scale = 0.8 + 0.4 * Math.sin(i * 2.3);
          sprite.scale.set(40 * scale, 160 * scale, 1);
          sprite.visible = true;
        }
      } else {
        for (const sprite of this.godRaySprites) sprite.visible = false;
      }
    }
  }

  /**
   * Compute blended lighting parameters based on sun height.
   *
   * Visual upgrade (Pass 2a): the original 3-stop lerp (night → day → golden)
   * has been expanded to 5 stops for richer transitions:
   *   - Deep night (sunHeight ≤ -0.25): near-black with a hint of blue
   *   - Twilight (-0.25 → -0.05): deep blue band, like the "blue hour"
   *   - Horizon band (-0.05 → 0.05): green-gold flash right at sunrise/sunset
   *   - Golden hour (0.05 → 0.45): warm saturated orange
   *   - Full day (> 0.45): clear blue sky
   *
   * The architecture (smoothstep bands) is unchanged; we just feed it
   * richer keyframes and add a new `twilight` band that was missing.
   */
  private computeColors(sunHeight: number): SkyColors {
    // smoothstep bands give us gentle transitions between phases
    const day = smoothstep(-0.05, 0.25, sunHeight);       // 0 → 1 around sunrise
    const night = 1 - smoothstep(-0.15, 0.05, sunHeight);  // 1 → 0 around sunrise
    const golden = (1 - smoothstep(0.1, 0.5, sunHeight)) * smoothstep(-0.2, 0.0, sunHeight);
    const twilight = smoothstep(-0.25, -0.15, sunHeight) * (1 - smoothstep(-0.15, -0.02, sunHeight));
    const horizonFlash = smoothstep(-0.04, 0.0, sunHeight) * (1 - smoothstep(0.0, 0.08, sunHeight));

    const hemiSky = this._hemiSkyColor;
    // Directive VII (starry-night fix): raise the night-time floor of
    // the sky color so the sky reads as a deep moonlit blue rather than
    // pitch black. Real night sky is ~RGB(0.03, 0.04, 0.10) under a new
    // moon, brighter (~0.05, 0.06, 0.12) under a full moon. We use the
    // brighter value because we always have a visible moon sprite.
    hemiSky.setRGB(
      lerp(0.05, 0.45, day) + golden * 0.30 + twilight * 0.05 + horizonFlash * 0.10,
      lerp(0.06, 0.65, day) + golden * 0.20 + twilight * 0.08 + horizonFlash * 0.25,
      lerp(0.14, 0.90, day) + twilight * 0.20,
    );
    const hemiGround = this._hemiGroundColor;
    hemiGround.setRGB(
      lerp(0.04, 0.30, day) + twilight * 0.02,
      lerp(0.05, 0.38, day) + twilight * 0.03,
      lerp(0.10, 0.20, day) + twilight * 0.08,
    );

    const fog = this._fogColor;
    // Directive VII (starry-night fix): raise the fog night floor so
    // distant terrain at night fades to a dim blue rather than vanishing
    // into pure black. This keeps the world readable at night without
    // breaking the dark-and-moody feel.
    fog.setRGB(
      lerp(0.04, 0.35, day) + golden * 0.20 + twilight * 0.05 + horizonFlash * 0.08,
      lerp(0.05, 0.52, day) + golden * 0.15 + twilight * 0.06 + horizonFlash * 0.18,
      lerp(0.12, 0.72, day) + twilight * 0.15,
    );

    const background = this._bgColor.copy(fog);

    return {
      // Directive VII (starry-night fix): the sun intensity floor is
      // raised from 0.01 to 0.0 (zero — sun is fully below horizon)
      // because the MOON light now carries night illumination. Keeping
      // a 0.01 sun at night would tint the scene warm even when the sun
      // is below the horizon — physically wrong.
      sunIntensity: lerp(0.0, 5.0, day) + golden * 0.4,
      // moonIntensity is now actually USED — wired to this.moon in
      // update(). The value here is informational; the actual intensity
      // curve is computed in update() for cleaner coupling to sunHeight.
      moonIntensity: lerp(0.85, 0.0, day),
      // Directive VII (starry-night fix): raise the ambient floor at
      // night from 0.05 to 0.22 so shadows are never pure black. Real
      // moonlit nights have visible ambient sky-bounce — the moon
      // illuminates the sky, which scatters light down into shadows.
      // The 0.22 floor matches the day value, giving a flat ambient
      // curve across the whole cycle so the moonlight can do the work
      // of shaping light/dark, not the ambient.
      ambient: lerp(0.22, 0.22, day) + twilight * 0.04,
      hemiSky,
      hemiGround,
      fog,
      background,
    };
  }

  /** Returns the current sun direction (unit vector). Callers must not mutate. */
  getSunDirection(): THREE.Vector3 {
    return this.sunDir;
  }

  /** Returns the current moon direction (unit vector). Callers must not mutate. */
  getMoonDirection(): THREE.Vector3 {
    return this.moonDir;
  }

  /** True when the sun is below the horizon. */
  isNight(timeOfDay: number): boolean {
    const angle = timeOfDay * Math.PI * 2 - Math.PI / 2;
    return Math.sin(angle) < -0.05;
  }

  /** Dispose GPU resources. */
  dispose() {
    this.skyMesh.geometry.dispose();
    (this.skyMesh.material as THREE.Material).dispose();
    this.stars?.geometry.dispose();
    this.starMat?.dispose();
    this.sunDiscMat?.map?.dispose();
    this.sunDiscMat?.dispose();
    this.moonMat?.map?.dispose();
    this.moonMat?.dispose();
    this.godRayMat?.map?.dispose();
    this.godRayMat?.dispose();
    for (const sprite of this.godRaySprites) {
      (sprite.material as THREE.SpriteMaterial).dispose();
    }
  }
}
