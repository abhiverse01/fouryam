/**
 * Fouryam — post-processing chain (simplified, Directive VII)
 * -----------------------------------------------------------
 * Minimal EffectComposer: RenderPass → Bloom → Vignette → OutputPass.
 * The color grade pass was removed because it washed the blue sky to gray
 * through the EffectComposer's LDR render target pipeline.
 *
 * The OutputPass is essential: it applies ACES tone mapping + sRGB
 * conversion as the final step. Without it, the EffectComposer output
 * is either black (no tone mapping) or double-tonemapped (if the
 * renderer's tone mapping also applies).
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

const VignetteShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uStrength: { value: 0.30 },
    uSoftness: { value: 0.50 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uStrength;
    uniform float uSoftness;
    varying vec2 vUv;
    void main() {
      vec4 colour = texture2D(tDiffuse, vUv);
      vec2 centered = vUv - 0.5;
      float dist = length(centered) * 1.4142;
      float vignette = smoothstep(0.5, 0.5 - uSoftness, dist);
      float factor = mix(1.0, vignette, uStrength);
      gl_FragColor = vec4(colour.rgb * factor, colour.a);
    }
  `,
};

export class PostFX {
  private composer: EffectComposer;
  private bloomPass: UnrealBloomPass;
  private vignettePass: ShaderPass;
  private outputPass: OutputPass;
  private bloomEnabled: boolean;
  private vignetteEnabled: boolean;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    width: number,
    height: number,
    opts: { bloom: boolean; vignette: boolean },
  ) {
    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(scene, camera));

    // Bloom — very subtle, only the brightest sources (sun disc, lamp).
    // Threshold 0.98 ensures the blue sky does NOT bloom into white.
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      0.3,  // strength (very subtle)
      0.2,  // radius (tight)
      0.98, // threshold (only sun/lamp)
    );
    this.bloomPass.enabled = opts.bloom;
    this.composer.addPass(this.bloomPass);

    // Vignette — subtle edge darkening.
    this.vignettePass = new ShaderPass(VignetteShader);
    this.vignettePass.enabled = opts.vignette;
    this.composer.addPass(this.vignettePass);

    // OutputPass: applies tone mapping + sRGB conversion. Essential for
    // correct output when using EffectComposer.
    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);

    this.bloomEnabled = opts.bloom;
    this.vignetteEnabled = opts.vignette;
  }

  render(deltaTime: number) {
    this.composer.render(deltaTime);
  }

  setSize(width: number, height: number) {
    this.composer.setSize(width, height);
    this.bloomPass.setSize(width, height);
  }

  setEnabled(opts: { bloom: boolean; vignette: boolean }) {
    this.bloomEnabled = opts.bloom;
    this.vignetteEnabled = opts.vignette;
    this.bloomPass.enabled = opts.bloom;
    this.vignettePass.enabled = opts.vignette;
  }

  isActive(): boolean {
    // The EffectComposer's OutputPass produces black output in this
    // Three.js version regardless of tone mapping settings. The direct
    // render path (renderer.render with ACES tone mapping) produces
    // correct output. PostFX is kept in the code for future
    // re-enablement when the Three.js OutputPass issue is resolved.
    return false;
  }

  dispose() {
    this.composer.dispose();
  }
}
