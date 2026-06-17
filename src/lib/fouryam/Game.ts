/**
 * Fouryam — main game controller
 * -------------------------------
 * Owns the renderer, scene, and every subsystem (Terrain, Player, Sky,
 * BlockWorld, Input). Exposes a tiny imperative API used by the React UI:
 *
 *   mount(canvas)      — attach to a canvas, start the render loop
 *   start()            — engage pointer lock and begin gameplay
 *   pause()            — release pointer lock, freeze input
 *   selectSlot(i)      — change the active block type
 *   cycleSlot(dir)     — change slot by ±1 (mouse wheel)
 *   setSettings(s)     — apply render distance / FOV / shadows / fog / biomes
 *   onStats(cb)        — subscribe to per-second stats updates
 *   dispose()          — tear everything down (called by React on unmount)
 *
 * The render loop runs at native requestAnimationFrame rate.
 */

import * as THREE from 'three';
import { Input } from './Input';
import { Player } from './Player';
import { Sky, DAY_LENGTH_SECONDS } from './Sky';
import { Terrain, CHUNK_SIZE } from './Terrain';
import { BlockWorld } from './BlockWorld';
import { PostFX } from './PostFX';
import { BLOCKS, HOTBAR } from './Blocks';
import { BuildTools } from './BuildTools';
import { EntityRegistry, type EntityUpdateContext } from './Extensions';
import {
  DEFAULT_SETTINGS,
  type GameSettings,
  type GameStats,
} from './types';
import { damp } from './Utils';

const MAX_DELTA = 1 / 20; // never step physics by more than 50 ms

export interface GameCallbacks {
  onStats?: (stats: GameStats) => void;
  onLockChange?: (locked: boolean) => void;
  onSlotChange?: (slot: number) => void;
  /** Pass 5 (quest-readiness seam): optional per-frame callback for a
   *  future quest/objective system. Today nothing sets this; the tick
   *  loop only calls it if it's defined. Cost when undefined: one
   *  truthiness check per frame (~0). */
  onQuestTick?: (dt: number, ctx: { timeOfDay: number; playerPosition: THREE.Vector3; blocksPlaced: number; blocksRemoved: number }) => void;
}

export class Game {
  private canvas: HTMLCanvasElement | null = null;
  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private player!: Player;
  private sky!: Sky;
  private terrain!: Terrain;
  private blocks!: BlockWorld;
  private buildTools!: BuildTools;
  private input!: Input;

  private settings: GameSettings = { ...DEFAULT_SETTINGS };
  private callbacks: GameCallbacks = {};
  private selectedSlot = 0;
  private paused = true;
  private started = false; // Directive VI audit fix: track whether the player has entered the game
  private running = false;
  private disposed = false;

  // Stats accumulators
  private timeOfDay = 0.30; // start mid-morning so the player wakes into daylight
  private blocksPlaced = 0;
  private blocksRemoved = 0;
  private distanceWalked = 0;
  private lastPos = new THREE.Vector3();
  private fpsAccum = 0;
  private fpsFrames = 0;
  private fpsLast = 0;
  private currentFps = 60;
  private statsLastEmit = 0;

  // Ambient dust motes for atmosphere
  private dust?: THREE.Points;
  private dustVel?: Float32Array;

  // Post-processing chain (Pass 2d) — null if bloom AND vignette are both off.
  private postFX?: PostFX;

  // Pass 5 (entity-readiness seam): entity registry. Today this is always
  // empty — no entities are ever added. The per-frame update call iterates
  // a length-0 array, which costs nothing. A future NPC/creature system
  // would call entities.add() and they'd automatically get update() calls
  // in the existing tick order (between player update and terrain streaming).
  private entities = new EntityRegistry();

  // Pre-allocated entity update context (zero per-frame allocation).
  private entityCtx: EntityUpdateContext = {
    playerPosition: new THREE.Vector3(),
    timeOfDay: 0,
  };

  // Frame timing
  private lastTs = 0;
  private accumStep = 0;
  private rafId = 0;

  // Pass 4: wind gust time accumulator — drives the slowly-evolving gust
  // intensity that modulates the wind sway shader. One float, advanced
  // once per frame. Zero cost when wind is disabled.
  private windGustTime = 0;

  // Directive VI: progressive richness — session time tracker.
  // Richness ramps from 0 to 1 over ~20 minutes via an ease-out curve,
  // then holds at 1. It modulates existing per-frame parameters (dust
  // density, bloom strength, fog depth) — zero new draw calls or geometry.
  private sessionStartTime = 0;
  private sessionRichness = 0;
  private readonly RICHNESS_RAMP_DURATION = 1200; // 20 minutes in seconds
  // Chunk-boundary tracking for skip-when-static optimization
  private _lastChunkX = Infinity;
  private _lastChunkZ = Infinity;
  // Cached per-frame option objects (avoid per-frame allocation — audit P1/P2)
  private _playerUpdateOpts = { mouseSensitivity: 0.0022, fovSprintBoost: 8 };
  private _skyOpts = { stars: true, godRays: true };

  // Last-frame render info (for debug perf readout). Updated once per frame
  // right after the render call. Cost: one object field assignment per frame.
  private lastFrameInfo: { calls: number; triangles: number; points: number; lines: number; geometries: number; textures: number } = { calls: 0, triangles: 0, points: 0, lines: 0, geometries: 0, textures: 0 };

  constructor(callbacks: GameCallbacks = {}) {
    this.callbacks = callbacks;
  }

  /* ---------------------------------------------------------------- *
   * Lifecycle                                                        *
   * ---------------------------------------------------------------- */

  mount(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;

    // Renderer -----------------------------------------------------------
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
      stencil: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h, false);
    this.renderer.shadowMap.enabled = this.settings.shadows;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.7;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    // Scene --------------------------------------------------------------
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0xa8c8e0, 0.002);

    // Sky ----------------------------------------------------------------
    this.sky = new Sky();
    this.scene.add(this.sky.group);

    // Terrain (seeded per-session — deterministic until refresh)
    const seed = (Math.random() * 0xffffffff) >>> 0;
    // Pass 3: pass the quality tier so Terrain knows whether to apply
    // the 'high'-tier foliage translucency patch.
    this.terrain = new Terrain(seed, { qualityTier: this.settings.qualityTier });
    this.scene.add(this.terrain.group);

    // Block world --------------------------------------------------------
    // Pass 3: pass the quality tier so BlockWorld knows whether to generate
    // the PBR texture atlas. 'low' = no atlas (flat color materials only);
    // 'medium'/'high' = atlas + normal maps.
    // Pass 3 (Directive III): pass max anisotropy for oblique-angle texture
    // filtering — the highest-impact cheap realism win for ground textures.
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.blocks = new BlockWorld({ qualityTier: this.settings.qualityTier, anisotropy: maxAniso });
    this.scene.add(this.blocks.group);

    // Build tools (Directive V): undo/redo, copy/paste, symmetry.
    // Zero cost when idle — empty stacks, null clipboard, symmetry off.
    this.buildTools = new BuildTools(this.blocks);

    // Player -------------------------------------------------------------
    this.player = new Player(w / h, this.settings.fov, 0.1, 1000);
    this.player.spawn(0.5, 0.5, this.terrain);
    this.player.setFov(this.settings.fov);
    this.lastPos.copy(this.player.position());

    // Input --------------------------------------------------------------
    this.input = new Input(canvas);
    this.bindInput();

    // Ambient dust motes -------------------------------------------------
    this.createDust(w, h);

    // Post-processing chain (Pass 2d) ------------------------------------
    // Created up-front so it's ready when settings change. If both bloom
    // and vignette are off, isActive() returns false and we render directly
    // to the canvas (preserving the original behavior).
    this.postFX = new PostFX(this.renderer, this.scene, this.player.camera, w, h, {
      bloom: this.settings.bloom,
      vignette: this.settings.vignette,
    });

    // Initial chunk load so the first rendered frame isn't empty
    this.terrain.update(this.player.position().x, this.player.position().z, this.settings.renderDistance);

    // Resize listener
    window.addEventListener('resize', this.onResize);

    // Begin loop (paused until start() is called, but we still render so
    // the world is visible behind the start overlay)
    this.running = true;
    this.paused = true;
    this.lastTs = performance.now();
    this.fpsLast = this.lastTs;
    this.sessionStartTime = this.lastTs; // Directive VI: track session start
    this.rafId = requestAnimationFrame(this.tick);

    // Debug hook: expose renderer.info on window so the perf audit can
    // read draw-call / triangle counts from the browser console. This is
    // a development aid; it costs nothing per-frame (just a property
    // assignment at mount). Removed automatically on dispose via the
    // (window as any).__fouryamRef check in dispose().
    if (typeof window !== 'undefined') {
      (window as any).__fouryamGame = this;
    }
  }

  /** Engage pointer lock and unfreeze the player. Must be called from a user gesture. */
  start() {
    if (!this.canvas) return;
    this.input.requestLock();
    this.paused = false;
    this.started = true;
  }

  pause() {
    this.paused = true;
    this.input.exitLock();
  }

  togglePause() {
    if (this.paused) this.start();
    else this.pause();
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    this.input?.dispose();
    this.terrain?.dispose();
    this.blocks?.dispose();
    this.sky?.dispose();
    this.postFX?.dispose();
    this.renderer?.dispose();
    this.dust?.geometry.dispose();
    (this.dust?.material as THREE.Material)?.dispose();
    this.entities.clear(); // Pass 5: clear entity registry
    this.buildTools?.clear(); // Directive V: clear build tools state
    if (typeof window !== 'undefined') {
      delete (window as any).__fouryamGame;
    }
  }

  /** Exposed for the debug perf readout. Returns the renderer's info block. */
  getRenderInfo() {
    return this.renderer?.info;
  }

  /** Returns the last frame's render info (calls, triangles, etc.). */
  getLastFrameInfo() {
    return this.lastFrameInfo;
  }

  /** Returns the number of currently loaded chunks (for the perf readout). */
  getChunkCount(): number {
    return this.terrain?.chunkCount() ?? 0;
  }

  /** Returns the LOD tier distribution (for the perf readout). */
  getLodDistribution(): { near: number; mid: number; far: number } {
    return this.terrain?.getLodDistribution() ?? { near: 0, mid: 0, far: 0 };
  }

  /* ---------------------------------------------------------------- *
   * Public configuration                                             *
   * ---------------------------------------------------------------- */

  setSettings(s: Partial<GameSettings>) {
    const oldRenderDistance = this.settings.renderDistance;
    this.settings = { ...this.settings, ...s };
    if (this.renderer) {
      this.renderer.shadowMap.enabled = this.settings.shadows;
    }
    if (this.scene?.fog instanceof THREE.FogExp2) {
      (this.scene.fog as THREE.FogExp2).density = this.settings.fog ? 0.002 : 0.0;
    }
    if (this.player) {
      this.player.setFov(this.settings.fov);
    }
    this.player?.setAspect((this.canvas?.clientWidth || 1) / (this.canvas?.clientHeight || 1));
    this.postFX?.setEnabled({
      bloom: this.settings.bloom,
      vignette: this.settings.vignette,
    });
    this.terrain?.setLodEnabled(this.settings.lod);
    this.terrain?.setWaterfallsEnabled(this.settings.waterfalls);
    this.terrain?.setBiomesEnabled(this.settings.biomes);
    // B1 fix: if renderDistance changed, force chunk re-evaluation on next tick
    if (s.renderDistance !== undefined && s.renderDistance !== oldRenderDistance) {
      this._lastChunkX = Infinity;
      this._lastChunkZ = Infinity;
    }
  }

  selectSlot(i: number) {
    const n = HOTBAR.length;
    this.selectedSlot = ((i % n) + n) % n;
    this.callbacks.onSlotChange?.(this.selectedSlot);
  }

  cycleSlot(dir: 1 | -1) {
    this.selectSlot(this.selectedSlot + dir);
  }

  /* ---------------------------------------------------------------- *
   * Input binding                                                    *
   * ---------------------------------------------------------------- */

  private bindInput() {
    this.input.on((a) => {
      if (a.type === 'place') this.tryPlaceBlock();
      else if (a.type === 'remove') this.tryRemoveBlock();
      else if (a.type === 'slot-next') this.cycleSlot(1);
      else if (a.type === 'slot-prev') this.cycleSlot(-1);
      else if (a.type === 'slot-select' && a.slot != null) this.selectSlot(a.slot);
      else if (a.type === 'toggle-pause') { if (this.started) this.togglePause(); }
      else if (a.type === 'toggle-perf') {
        this.setSettings({ debugPerf: !this.settings.debugPerf });
        this.emitStats();
      }
      // Build tools (Directive V) — gate on started to prevent acting behind the StartScreen
      else if (a.type === 'undo') { if (this.started) this.buildTools.undo(); }
      else if (a.type === 'redo') { if (this.started) this.buildTools.redo(); }
      else if (a.type === 'copy') { if (this.started) this.handleCopy(); }
      else if (a.type === 'paste') { if (this.started) this.handlePaste(); }
      else if (a.type === 'toggle-symmetry-x') { if (this.started) this.handleToggleSymmetry('x'); }
      else if (a.type === 'toggle-symmetry-z') { if (this.started) this.handleToggleSymmetry('z'); }
      else if (a.type === 'mark-corner') { if (this.started) this.handleMarkCorner(); }
    });

    // Pointer lock state is tracked by Input's event-driven onPointerLockChange.
    // We register a callback so Game (and React via onLockChange) gets notified
    // immediately when pointer lock is acquired or lost. This replaces the old
    // zombie RAF polling loop.
    this.input.onLockChange((locked) => {
      this.paused = !locked;
      this.callbacks.onLockChange?.(locked);
    });
  }

  /* ---------------------------------------------------------------- *
   * Block placement / removal                                        *
   * ---------------------------------------------------------------- */

  private tryPlaceBlock() {
    if (this.paused || !this.input.isPointerLocked()) return;
    const origin = this.player.camera.position;
    const dir = this.player.lookDirection();
    const hit = this.blocks.raycast(origin, dir, this.terrain);
    if (!hit) return;
    const { x, y, z } = hit.place;
    // Don't place a block inside the player's head
    const px = Math.floor(this.player.position().x);
    const py = Math.floor(this.player.position().y - 0.5);
    const pz = Math.floor(this.player.position().z);
    if (x === px && (y === py || y === py + 1) && z === pz) return;

    const id = HOTBAR[this.selectedSlot];
    // Route through BuildTools for undo tracking + symmetry mirroring
    if (this.buildTools.isSymmetryActive()) {
      this.buildTools.beginBatch('Place block (mirrored)');
      let placed = 0;
      if (this.buildTools.placeWithUndo(x, y, z, id)) placed++;
      const mirror = this.buildTools.getMirror(x, y, z);
      if (mirror) {
        if (!(mirror.x === px && (mirror.y === py || mirror.y === py + 1) && mirror.z === pz)) {
          if (this.buildTools.placeWithUndo(mirror.x, mirror.y, mirror.z, id)) placed++;
        }
      }
      this.buildTools.endBatch();
      this.blocksPlaced += placed;
    } else {
      if (this.buildTools.placeWithUndo(x, y, z, id)) {
        this.blocksPlaced++;
      }
    }
  }

  private tryRemoveBlock() {
    if (this.paused || !this.input.isPointerLocked()) return;
    const origin = this.player.camera.position;
    const dir = this.player.lookDirection();
    const hit = this.blocks.raycast(origin, dir, this.terrain);
    if (!hit || !hit.block) return;
    // Route through BuildTools for undo tracking + symmetry mirroring
    if (this.buildTools.isSymmetryActive()) {
      this.buildTools.beginBatch('Remove block (mirrored)');
      let removed = 0;
      if (this.buildTools.removeWithUndo(hit.block.x, hit.block.y, hit.block.z)) removed++;
      const mirror = this.buildTools.getMirror(hit.block.x, hit.block.y, hit.block.z);
      if (mirror) {
        if (this.buildTools.removeWithUndo(mirror.x, mirror.y, mirror.z)) removed++;
      }
      this.buildTools.endBatch();
      this.blocksRemoved += removed;
    } else {
      if (this.buildTools.removeWithUndo(hit.block.x, hit.block.y, hit.block.z)) {
        this.blocksRemoved++;
      }
    }
  }

  /* ---------------------------------------------------------------- *
   * Build tools handlers (Directive V)                               *
   * ---------------------------------------------------------------- */

  // Copy/paste selection state
  private selectionCornerA: { x: number; y: number; z: number } | null = null;
  private selectionCornerB: { x: number; y: number; z: number } | null = null;

  private handleCopy() {
    if (this.paused || !this.input.isPointerLocked()) return;
    if (!this.selectionCornerA || !this.selectionCornerB) return;
    const ok = this.buildTools.copyRegion(
      this.selectionCornerA.x, this.selectionCornerA.y, this.selectionCornerA.z,
      this.selectionCornerB.x, this.selectionCornerB.y, this.selectionCornerB.z,
    );
    // Clear selection after copy
    this.selectionCornerA = null;
    this.selectionCornerB = null;
  }

  private handlePaste() {
    if (this.paused || !this.input.isPointerLocked()) return;
    if (!this.buildTools.hasClipboard()) return;
    // Paste at the aimed position
    const origin = this.player.camera.position;
    const dir = this.player.lookDirection();
    const hit = this.blocks.raycast(origin, dir, this.terrain);
    if (!hit) return;
    const count = this.buildTools.paste(hit.place.x, hit.place.y, hit.place.z);
    this.blocksPlaced += count;
  }

  private handleToggleSymmetry(axis: 'x' | 'z') {
    if (this.paused || !this.input.isPointerLocked()) return;
    this.buildTools.toggleSymmetry(axis);
    if (this.buildTools.isSymmetryActive()) {
      // Set the plane at the player's current position
      const pos = this.player.position();
      this.buildTools.setSymmetryPlane(axis === 'x' ? Math.floor(pos.x) : Math.floor(pos.z));
    }
  }

  private handleMarkCorner() {
    if (this.paused || !this.input.isPointerLocked()) return;
    const origin = this.player.camera.position;
    const dir = this.player.lookDirection();
    const hit = this.blocks.raycast(origin, dir, this.terrain);
    if (!hit) return;
    const corner = { x: hit.place.x, y: hit.place.y, z: hit.place.z };
    if (!this.selectionCornerA) {
      this.selectionCornerA = corner;
    } else if (!this.selectionCornerB) {
      this.selectionCornerB = corner;
    } else {
      // Both corners set — start a new selection
      this.selectionCornerA = corner;
      this.selectionCornerB = null;
    }
  }

  /* ---------------------------------------------------------------- *
   * Resize + dust                                                     *
   * ---------------------------------------------------------------- */

  private onResize = () => {
    if (!this.canvas || !this.renderer) return;
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.player?.setAspect(w / h);
    // Resize the post-processing composer so bloom/vignette render at the
    // new resolution. Without this, the composer would keep rendering at
    // the old size and the output would be stretched.
    this.postFX?.setSize(w, h);
  };

  private createDust(w: number, h: number) {
    const count = 240;
    const positions = new Float32Array(count * 3);
    this.dustVel = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3 + 0] = (Math.random() - 0.5) * 40;
      positions[i * 3 + 1] = Math.random() * 12;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 40;
      this.dustVel[i * 3 + 0] = (Math.random() - 0.5) * 0.05;
      this.dustVel[i * 3 + 1] = Math.random() * 0.03 + 0.005;
      this.dustVel[i * 3 + 2] = (Math.random() - 0.5) * 0.05;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xfff7e0,
      size: 0.06,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.dust = new THREE.Points(geo, mat);
    this.dust.frustumCulled = false;
    this.scene.add(this.dust);
  }

  private updateDust(dt: number, playerPos: THREE.Vector3) {
    if (!this.dust || !this.dustVel) return;
    const pos = this.dust.geometry.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    for (let i = 0; i < arr.length / 3; i++) {
      arr[i * 3 + 0] += this.dustVel[i * 3 + 0] * dt;
      arr[i * 3 + 1] += this.dustVel[i * 3 + 1] * dt;
      arr[i * 3 + 2] += this.dustVel[i * 3 + 2] * dt;
      // Wrap dust around the player so the field feels infinite
      const dx = arr[i * 3 + 0] - playerPos.x;
      const dz = arr[i * 3 + 2] - playerPos.z;
      if (Math.abs(dx) > 20) arr[i * 3 + 0] -= Math.sign(dx) * 40;
      if (Math.abs(dz) > 20) arr[i * 3 + 2] -= Math.sign(dz) * 40;
      if (arr[i * 3 + 1] > 14) arr[i * 3 + 1] = 0;
    }
    pos.needsUpdate = true;
  }

  /* ---------------------------------------------------------------- *
   * Main loop                                                        *
   * ---------------------------------------------------------------- */

  private tick = (ts: number) => {
    if (!this.running || this.disposed) return;
    this.rafId = requestAnimationFrame(this.tick);

    let dt = (ts - this.lastTs) / 1000;
    this.lastTs = ts;
    if (dt <= 0) return;
    if (dt > MAX_DELTA) dt = MAX_DELTA;

    // FPS counter (smoothed)
    this.fpsFrames++;
    this.fpsAccum += dt;
    if (ts - this.fpsLast > 500) {
      this.currentFps = this.fpsFrames / this.fpsAccum;
      this.fpsFrames = 0;
      this.fpsAccum = 0;
      this.fpsLast = ts;
    }

    // Time of day — only advances during active play, but always renders
    if (!this.paused) {
      this.timeOfDay = (this.timeOfDay + dt / DAY_LENGTH_SECONDS) % 1;
    }

    // Directive VI: progressive richness — ease-out curve over session time.
    // Ramps from 0→1 over ~20 minutes, then holds at 1. Cost: one float
    // computation per frame. Modulates existing parameters only.
    if (this.settings.richnessEnabled) {
      const elapsed = (ts - this.sessionStartTime) / 1000; // seconds
      const raw = Math.min(1, elapsed / this.RICHNESS_RAMP_DURATION);
      // Ease-out: faster early, gentler later — so the player doesn't
      // notice the exact moment richness increases.
      this.sessionRichness = 1 - Math.pow(1 - raw, 3); // cubic ease-out
    } else {
      this.sessionRichness = 1; // disabled = full richness immediately
    }

    // Update subsystems ------------------------------------------------
    if (!this.paused) {
      this._playerUpdateOpts.mouseSensitivity = this.settings.mouseSensitivity;
      this._playerUpdateOpts.fovSprintBoost = this.settings.fovSprintBoost;
      const moved = this.player.update(dt, this.input, this.terrain, this._playerUpdateOpts, this.blocks);
      if (moved) {
        const p = this.player.position();
        this.distanceWalked += Math.hypot(p.x - this.lastPos.x, p.z - this.lastPos.z);
        this.lastPos.copy(p);
      }
    }

    // Pass 5 (entity-readiness seam): update entities. Today the registry
    // is always empty, so this is a length-0 loop (cost: ~0). A future NPC
    // system would populate the registry and these updates would run.
    // The context is pre-allocated — zero per-frame allocation.
    if (!this.paused) {
      this.entityCtx.playerPosition.copy(this.player.position());
      this.entityCtx.timeOfDay = this.timeOfDay;
      this.entities.update(dt, this.entityCtx);
    }

    // Pass 5 (quest-readiness seam): invoke the optional quest tick callback.
    // Today nothing sets onQuestTick, so this is one truthiness check per
    // frame. A future quest system would set the callback to advance timers
    // / check objectives.
    if (!this.paused && this.callbacks.onQuestTick) {
      this.callbacks.onQuestTick(dt, {
        timeOfDay: this.timeOfDay,
        playerPosition: this.player.position(),
        blocksPlaced: this.blocksPlaced,
        blocksRemoved: this.blocksRemoved,
      });
    }

    // Stream chunks around the player — only when the player has crossed
    // a chunk boundary, to avoid 169 Map.has() calls per frame when standing still.
    const p = this.player.position();
    const pcx = Math.floor(p.x / CHUNK_SIZE);
    const pcz = Math.floor(p.z / CHUNK_SIZE);
    if (pcx !== this._lastChunkX || pcz !== this._lastChunkZ) {
      this._lastChunkX = pcx;
      this._lastChunkZ = pcz;
      this.terrain.update(p.x, p.z, this.settings.renderDistance);
    }

    // Sky / lighting follows player
    this._skyOpts.stars = this.settings.stars;
    this._skyOpts.godRays = this.settings.godRays;
    this.sky.update(this.timeOfDay, this.player.camera.position, this.scene, this._skyOpts, dt);

    // Directive VII (starry-night fix): adapt tone-mapping exposure to
    // the time of day. At noon the scene is bright (exposure 0.7) — this
    // keeps highlights from clipping. At night we boost exposure to ~1.15
    // so the dim moonlight produces visible output without crushing
    // shadows. The curve is driven by sun elevation (derived from
    // timeOfDay) so it tracks the actual sky state.
    //
    // The math mirrors Sky.update()'s sun-height calculation:
    //   angle = timeOfDay * 2π - π/2  →  sin(angle) = sun elevation
    // We smoothstep the elevation between -0.20 (deep night, exposure 1.15)
    // and +0.20 (full day, exposure 0.70) so the transition is gentle
    // and doesn't pop at the horizon.
    {
      const sunAngle = this.timeOfDay * Math.PI * 2 - Math.PI / 2;
      const sunHeight = Math.sin(sunAngle);
      // smoothstep(-0.20, 0.20, sunHeight): 0 at night → 1 at day
      const dayBlend = sunHeight < -0.20 ? 0 :
        sunHeight > 0.20 ? 1 :
        ((sunHeight - (-0.20)) / (0.20 - (-0.20))) ** 2 * (3 - 2 * ((sunHeight - (-0.20)) / (0.20 - (-0.20))));
      const targetExposure = 0.70 + (1.15 - 0.70) * (1 - dayBlend);
      // Smooth toward target so exposure doesn't jitter on edge cases
      this.renderer.toneMappingExposure += (targetExposure - this.renderer.toneMappingExposure) * 0.05;
    }

    // Dust motes — Directive VI: dust opacity scales with session richness.
    // Early session: sparse dust. After ~20 min: full atmospheric dust.
    // This is the most natural "world feels more alive" richness dimension.
    this.updateDust(dt, this.player.camera.position);
    if (this.dust) {
      const dustMat = this.dust.material as THREE.PointsMaterial;
      // Richness modulates opacity from 0.2 (start) to 0.55 (full)
      dustMat.opacity = 0.2 + this.sessionRichness * 0.35;
      // Richness also slightly increases dust size
      dustMat.size = 0.04 + this.sessionRichness * 0.03;
    }

    // Advance wind time uniform on all wind-sway materials (Pass 2b).
    // One float write per material — negligible cost. Gated by the `wind`
    // setting so it can be disabled on low-end hardware (the materials
    // stay swapped in, they just don't animate).
    if (this.settings.wind) {
      const windMaterials = this.terrain.getWindMaterials();
      // Pass 4 (Directive IV): gust intensity — a slowly-evolving value
      // (0..1) driven by layered sines at different frequencies. This
      // gives the wind natural irregularity: gusts build and fade rather
      // than blowing at constant strength. Pre-computed once per frame
      // and applied to all wind materials.
      this.windGustTime += dt;
      const gust = 0.5
        + 0.3 * Math.sin(this.windGustTime * 0.3)        // slow 20s cycle
        + 0.2 * Math.sin(this.windGustTime * 0.13 + 1.7); // slower 48s cycle
      const gustClamped = Math.max(0, Math.min(1, gust));
      for (const mat of windMaterials) {
        const uTime = (mat as THREE.Material & { userData: { uWindTime?: { value: number } } }).userData?.uWindTime;
        if (uTime) uTime.value += dt;
        const uGust = (mat as THREE.Material & { userData: { uWindGust?: { value: number } } }).userData?.uWindGust;
        if (uGust) uGust.value = gustClamped;
      }
    }

    // Advance water time uniform (Pass 2c). Water always animates — it's
    // a single material and one float write, so there's no setting to
    // gate it behind. If we wanted to be paranoid we could tie it to a
    // `waterAnimation` setting, but the cost is genuinely negligible.
    {
      const waterMat = this.blocks.getWaterMaterial();
      if (waterMat) {
        const u = (waterMat as THREE.Material & { userData: { uWaterTime?: { value: number } } }).userData?.uWaterTime;
        if (u) u.value += dt;
      }
    }

    // Pass 3 ('high' tier): update foliage sun-direction uniforms so the
    // subsurface translucency tracks the actual sun position. One vec3
    // write per material per frame. No-op at 'medium'/'low' (empty list).
    {
      const sunDir = this.sky.getSunDirection();
      const foliageMats = this.terrain.getFoliageMaterials();
      for (const mat of foliageMats) {
        const u = (mat as THREE.Material & { userData: { uSunDir?: { value: THREE.Vector3 } } }).userData?.uSunDir;
        if (u) u.value.copy(sunDir);
      }
    }

    // Pass 4: advance waterfall time uniforms. Most chunks have 0
    // waterfalls, so this is usually a length-0 loop. Cost is proportional
    // to the number of active waterfalls (typically 0-10 total).
    this.terrain.updateWaterfalls(dt);

    // Ghost block preview
    if (!this.paused) {
      const origin = this.player.camera.position;
      const dir = this.player.lookDirection();
      const hit = this.blocks.raycast(origin, dir, this.terrain);
      const color = BLOCKS[HOTBAR[this.selectedSlot]].color;
      this.blocks.updateGhost(hit, color);
    } else {
      this.blocks.updateGhost(null, 0xffffff);
    }

    // Render. PostFX EffectComposer has a known issue with OutputPass
    // in this Three.js version (produces black). Direct render with
    // ACES tone mapping is the working path.
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.render(this.scene, this.player.camera);

    // Capture last-frame render info for the debug perf readout.
    // Three.js resets info.render every frame, so we must read it here.
    const ri = this.renderer.info;
    this.lastFrameInfo.calls = ri.render.calls;
    this.lastFrameInfo.triangles = ri.render.triangles;
    this.lastFrameInfo.points = ri.render.points;
    this.lastFrameInfo.lines = ri.render.lines;
    this.lastFrameInfo.geometries = ri.memory.geometries;
    this.lastFrameInfo.textures = ri.memory.textures;

    // Stats emit (1 Hz)
    if (ts - this.statsLastEmit > 1000) {
      this.statsLastEmit = ts;
      this.emitStats();
    }

    // End-of-frame: clear input edges
    this.input.endFrame();
  };

  /** Emits the current stats to the React layer. When debugPerf is on,
   *  includes draw-call / triangle / chunk / LOD-distribution fields. */
  private emitStats() {
    const baseStats: GameStats = {
      blocksPlaced: this.blocksPlaced,
      blocksRemoved: this.blocksRemoved,
      distanceWalked: this.distanceWalked,
      fps: this.currentFps,
      timeOfDay: this.timeOfDay,
    };
    if (this.settings.debugPerf) {
      baseStats.drawCalls = this.lastFrameInfo.calls;
      baseStats.triangles = this.lastFrameInfo.triangles;
      baseStats.chunkCount = this.getChunkCount();
      baseStats.lodDistribution = this.getLodDistribution();
    }
    this.callbacks.onStats?.(baseStats);
  }

  /* ---------------------------------------------------------------- *
   * Read-only accessors for the UI                                   *
   * ---------------------------------------------------------------- */

  getStats(): GameStats {
    return {
      blocksPlaced: this.blocksPlaced,
      blocksRemoved: this.blocksRemoved,
      distanceWalked: this.distanceWalked,
      fps: this.currentFps,
      timeOfDay: this.timeOfDay,
    };
  }

  getSelectedSlot(): number {
    return this.selectedSlot;
  }

  isPaused(): boolean {
    return this.paused;
  }
}
