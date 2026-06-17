/**
 * Fouryam — first-person player controller
 * -----------------------------------------
 * A lightweight, framerate-independent FPS controller. Responsibilities:
 *
 *   - Read input deltas and apply yaw/pitch to the camera (clamped to avoid
 *     flipping past straight up/down).
 *   - Move the player along the ground plane using WASD, with smooth
 *     acceleration / deceleration so movement never feels twitchy.
 *   - Walk on the rolling terrain (the camera Y follows Terrain.heightAt).
 *   - Optional sprint with a small FOV boost for sense of speed.
 *   - Subtle head-bob that modulates camera Y by a few centimetres — the
 *     single most important detail for making the world feel alive.
 *   - Optional jump with gravity + ground snapping. Jump is intentionally
 *     floaty so the experience stays calm.
 *
 * Edge cases:
 *   - When pointer lock is lost, the player keeps their velocity but the
 *     camera rotation is frozen until the user re-engages.
 *   - dt is clamped to 100 ms so a brief tab-out doesn't fling the player
 *     across the world.
 *   - Sprint stops as soon as Shift is released.
 */

import * as THREE from 'three';
import type { Input } from './Input';
import { Terrain } from './Terrain';
import type { BlockWorld } from './BlockWorld';
import { clamp, damp } from './Utils';

const EYE_HEIGHT = 1.7;
const WALK_SPEED = 5.5;        // m/s
const SPRINT_SPEED = 9.0;
const ACCEL = 14;              // how fast we reach target speed
const JUMP_VELOCITY = 6.0;
const GRAVITY = 14.0;
const HEAD_BOB_AMPLITUDE = 0.06;
const HEAD_BOB_FREQUENCY = 9.0;
// Swimming: calm, pleasant alternate traversal — no drowning, no oxygen
const SWIM_SPEED = 3.5;
const SWIM_GRAVITY = 2.0;       // reduced gravity in water (buoyancy)
const SWIM_RISE_SPEED = 3.0;    // Space = swim up
const SWIM_DAMP = 3.0;          // water resistance

export class Player {
  readonly camera: THREE.PerspectiveCamera;
  private pos = new THREE.Vector3(0, 0, 0);
  private vel = new THREE.Vector3(0, 0, 0);
  private yaw = 0;
  private pitch = 0;
  private grounded = true;
  private sprinting = false;
  private bobPhase = 0;
  private currentSpeed = 0;
  private currentFov: number;
  private targetFov: number;
  // Directive IV: landing impact — a brief camera dip when the player
  // lands after a jump. Decays via damp() so it eases out naturally.
  private landingImpact = 0;
  private wasGrounded = true;
  // Directive V: swimming state — true when the player's feet are in a water block
  private swimming = false;

  // Reusable temporaries — never allocate in update()
  private forward = new THREE.Vector3();
  private right = new THREE.Vector3();
  private wishDir = new THREE.Vector3();
  private flatVel = new THREE.Vector3();
  private _lookDir = new THREE.Vector3(); // cached, avoids per-frame allocation

  constructor(aspect: number, fov: number, near: number, far: number) {
    this.camera = new THREE.PerspectiveCamera(fov, aspect, near, far);
    this.camera.position.set(0, EYE_HEIGHT, 0);
    this.currentFov = fov;
    this.targetFov = fov;
  }

  /** Place the player at a specific world position (used on spawn). */
  spawn(x: number, z: number, terrain: Terrain) {
    this.pos.set(x, terrain.heightAt(x, z) + EYE_HEIGHT, z);
    this.vel.set(0, 0, 0);
    // Directive IV: face the player toward the morning sun. At the default
    // timeOfDay=0.30, the sun is in the +X direction (east). Yaw=-π/2 makes
    // forward=(1,0,0)=+X, so the player wakes up looking at the sun rising
    // over the meadow — the intended meditative opening shot.
    this.yaw = -Math.PI / 2;
    this.pitch = 0;
    this.camera.position.copy(this.pos);
    this.applyCameraRotation();
  }

  /** World position of the camera (used by terrain streaming). */
  position(): THREE.Vector3 {
    return this.pos;
  }

  setAspect(aspect: number) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  setFov(fov: number) {
    this.targetFov = fov;
  }

  /** The camera's forward direction in world space (unit). Cached — does not allocate. */
  lookDirection(): THREE.Vector3 {
    this.camera.getWorldDirection(this._lookDir);
    return this._lookDir;
  }

  beginSprint() { this.sprinting = true; }
  endSprint() { this.sprinting = false; }

  /**
   * Per-frame update.
   * @returns true if the player moved this frame (used for stats + audio)
   */
  update(dt: number, input: Input, terrain: Terrain, settings: { mouseSensitivity: number; fovSprintBoost: number; }, blockWorld?: BlockWorld): boolean {
    // Clamp dt — a single long frame should never teleport the player
    dt = Math.min(dt, 0.1);

    // A3: re-derive sprint state from held keys every frame
    this.sprinting = input.isDown('ShiftLeft') || input.isDown('ShiftRight');

    // --- Check if swimming (Directive V) ------------------------------
    // The player is "swimming" if there's a water block at their feet level.
    // This is a cheap O(1) sparse-map lookup — zero per-frame cost when not
    // in water (no water block = immediate return from getBlock).
    if (blockWorld) {
      const feetX = Math.floor(this.pos.x);
      const feetY = Math.floor(this.pos.y - EYE_HEIGHT + 0.1);
      const feetZ = Math.floor(this.pos.z);
      const eyeY = Math.floor(this.pos.y);
      // Check both feet and eye level — handles 1-deep water pools
      const feetBlock = blockWorld.getBlock(feetX, feetY, feetZ);
      const eyeBlock = blockWorld.getBlock(feetX, eyeY, feetZ);
      this.swimming = feetBlock === 'water' || eyeBlock === 'water';
    } else {
      this.swimming = false;
    }

    // --- Mouse look (only when pointer is locked) ---------------------
    if (input.isPointerLocked()) {
      // Read and reset mouse delta directly from public fields (avoids per-frame tuple allocation)
      const dx = input.mouseDX;
      const dy = input.mouseDY;
      input.mouseDX = 0;
      input.mouseDY = 0;
      this.yaw -= dx * settings.mouseSensitivity;
      this.pitch -= dy * settings.mouseSensitivity;
      this.pitch = clamp(this.pitch, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);
    }

    // --- Movement ------------------------------------------------------
    this.forward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this.right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    this.wishDir.set(0, 0, 0);
    if (input.isDown('KeyW') || input.isDown('ArrowUp')) this.wishDir.add(this.forward);
    if (input.isDown('KeyS') || input.isDown('ArrowDown')) this.wishDir.sub(this.forward);
    if (input.isDown('KeyD') || input.isDown('ArrowRight')) this.wishDir.add(this.right);
    if (input.isDown('KeyA') || input.isDown('ArrowLeft')) this.wishDir.sub(this.right);
    const moving = this.wishDir.lengthSq() > 0.0001;
    if (moving) this.wishDir.normalize();

    if (this.swimming) {
      // --- Swimming movement (Directive V) -----------------------------
      // Calm, buoyant, no drowning. Space = swim up (instead of jump).
      const targetSpeed = SWIM_SPEED;
      this.flatVel.set(this.wishDir.x * targetSpeed, 0, this.wishDir.z * targetSpeed);
      // Water resistance: slower acceleration, faster deceleration
      const lambda = SWIM_DAMP + (moving ? 2 : 4);
      this.vel.x = damp(this.vel.x, this.flatVel.x, lambda, dt);
      this.vel.z = damp(this.vel.z, this.flatVel.z, lambda, dt);
      // Buoyancy: reduced gravity in water
      this.vel.y -= SWIM_GRAVITY * dt;
      // Space = swim up (gentle, not a burst like jump)
      if (input.isDown('Space')) {
        this.vel.y = damp(this.vel.y, SWIM_RISE_SPEED, 5, dt);
      }
      // Water damping on vertical velocity
      this.vel.y = damp(this.vel.y, 0, 1.5, dt);
    } else {
      // --- Normal movement (existing) ----------------------------------
      const targetSpeed = this.sprinting ? SPRINT_SPEED : WALK_SPEED;
      this.flatVel.set(this.wishDir.x * targetSpeed, 0, this.wishDir.z * targetSpeed);
      const lambda = ACCEL + (moving ? 6 : 4);
      this.vel.x = damp(this.vel.x, this.flatVel.x, lambda, dt);
      this.vel.z = damp(this.vel.z, this.flatVel.z, lambda, dt);

      // Gravity & jump
      if (this.grounded && input.wasPressed('Space')) {
        this.vel.y = JUMP_VELOCITY;
        this.grounded = false;
      }
      this.vel.y -= GRAVITY * dt;
    }

    // --- Integrate ----------------------------------------------------
    this.pos.x += this.vel.x * dt;
    this.pos.y += this.vel.y * dt;
    this.pos.z += this.vel.z * dt;

    // --- Ground collision (follow terrain) ---------------------------
    // When swimming, the ground collision still applies (player sinks to
    // the terrain floor if water is shallow), but the reduced gravity
    // makes it gentle.
    const groundY = terrain.heightAt(this.pos.x, this.pos.z) + EYE_HEIGHT;
    if (this.pos.y <= groundY) {
      if (!this.wasGrounded && this.vel.y < -2 && !this.swimming) {
        this.landingImpact = Math.min(0.15, Math.abs(this.vel.y) * 0.02);
      }
      this.pos.y = groundY;
      this.vel.y = 0;
      this.grounded = true;
    } else {
      this.grounded = false;
    }
    this.wasGrounded = this.grounded;

    // Directive IV: decay landing impact via damp() (exponential ease-out)
    this.landingImpact = damp(this.landingImpact, 0, 8, dt);

    // --- Head bob -----------------------------------------------------
    const horizSpeed = Math.hypot(this.vel.x, this.vel.z);
    this.currentSpeed = damp(this.currentSpeed, horizSpeed, 10, dt);
    if (this.grounded && horizSpeed > 0.2) {
      this.bobPhase += dt * HEAD_BOB_FREQUENCY * (this.sprinting ? 1.25 : 1);
    } else {
      // Settle the bob back to neutral when standing still
      this.bobPhase += dt * 1;
    }
    const bob = Math.sin(this.bobPhase) * HEAD_BOB_AMPLITUDE * Math.min(this.currentSpeed / WALK_SPEED, 1);
    const bobSide = Math.cos(this.bobPhase * 0.5) * HEAD_BOB_AMPLITUDE * 0.5 * Math.min(this.currentSpeed / WALK_SPEED, 1);

    // --- Camera transform ---------------------------------------------
    // Directive IV: apply landing impact as a downward camera dip that
    // eases out via damp(). Combined with head bob for natural feel.
    this.camera.position.set(this.pos.x, this.pos.y + bob - this.landingImpact, this.pos.z);
    // Slight horizontal sway synced with head bob
    this.camera.position.x += this.right.x * bobSide;
    this.camera.position.z += this.right.z * bobSide;

    this.applyCameraRotation();

    // --- FOV smoothing for sprint ------------------------------------
    const targetFov = this.targetFov + (this.sprinting && horizSpeed > 0.5 ? settings.fovSprintBoost : 0);
    this.currentFov = damp(this.currentFov, targetFov, 6, dt);
    if (Math.abs(this.currentFov - this.camera.fov) > 0.05) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    return horizSpeed > 0.05;
  }

  private applyCameraRotation() {
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.y = this.yaw;
    this.camera.rotation.x = this.pitch;
    this.camera.rotation.z = 0;
  }

  /** The yaw the camera is currently facing — used by HUD compass. */
  getYaw(): number {
    return this.yaw;
  }
}
