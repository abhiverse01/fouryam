/**
 * Fouryam — future-proofing extension seams (Pass 5)
 * --------------------------------------------------
 * This module defines three extension points that are NOT used today
 * but exist so future features can hook in without restructuring:
 *
 *   1. Entity: a minimal interface for "things in the world other than
 *      the player and blocks" (future NPCs, creatures, pick-ups).
 *   2. EntityRegistry: a collection that Game.tick() iterates. Today
 *      it's always empty; the iteration costs nothing (length-0 loop).
 *   3. PlayerState: a serializable snapshot of player progress. Today
 *      nothing reads or writes it; it exists so a future persistence
 *      layer can serialize/deserialize without fighting ad-hoc state.
 *
 * Cost today: ZERO. The types are defined but unused. The EntityRegistry
 * class is instantiated but holds zero entries. The Game.tick() entity
 * loop is `for (const e of this.entities) { ... }` which is a no-op
 * when the array is empty. No draw calls, no allocations, no idle work.
 *
 * When the future features arrive:
 *   - NPCs: implement the Entity interface, push instances into the
 *     registry, and they'll automatically get update(dt) calls in the
 *     existing tick order.
 *   - Persistence: serialize PlayerState to localStorage / a server.
 *     The shape is already defined; no restructuring needed.
 *   - Quests: the Game class has an optional onQuestTick callback that
 *     is invoked every frame if set. Today it's never set. A future
 *     quest system would set it to advance quest timers / check
 *     objectives.
 */

import * as THREE from 'three';

/**
 * A thing in the world. Today there are no implementations. The interface
 * is minimal on purpose — future NPC/creature systems implement this and
 * get slotted into the existing game loop.
 */
export interface Entity {
  /** Unique ID for this entity. */
  id: string;
  /** World position. The game loop doesn't read this today, but future
   *  systems (frustum culling, AI) will. */
  position: THREE.Vector3;
  /** Per-frame update. Called in Game.tick() between player update and
   *  terrain streaming. dt is clamped to MAX_DELTA. */
  update(dt: number, ctx: EntityUpdateContext): void;
  /** Whether this entity should be removed. The registry checks this
   *  after update() and removes entities that return true. */
  isExpired?(): boolean;
}

/**
 * Context passed to Entity.update(). Today it only exposes the player
 * position and time of day — the minimum a future NPC would need. More
 * fields can be added later without breaking existing implementations
 * (they'd just ignore the new fields until updated).
 */
export interface EntityUpdateContext {
  playerPosition: THREE.Vector3;
  timeOfDay: number;
  /** Future: biome at the entity's position, weather, etc. */
}

/**
 * A collection of entities. Game owns one instance. Today it's always
 * empty — the array has length 0, so the per-frame iteration is a no-op.
 *
 * The registry does NOT own any Three.js objects; entities are expected
 * to manage their own scene-graph membership (add/remove themselves from
 * a group the Game exposes). This keeps the registry pure data.
 */
export class EntityRegistry {
  private entities: Entity[] = [];

  add(e: Entity) {
    this.entities.push(e);
  }

  remove(id: string) {
    this.entities = this.entities.filter((e) => e.id !== id);
  }

  /** Per-frame update. Iterates all entities, calls update(), removes
   *  expired ones. Cost when empty: one length-0 array iteration (~0). */
  update(dt: number, ctx: EntityUpdateContext) {
    for (let i = this.entities.length - 1; i >= 0; i--) {
      const e = this.entities[i];
      e.update(dt, ctx);
      if (e.isExpired?.()) {
        this.entities.splice(i, 1);
      }
    }
  }

  count(): number {
    return this.entities.length;
  }

  clear() {
    this.entities.length = 0;
  }
}

/**
 * Serializable player state. Today nothing reads or writes this; it exists
 * so a future persistence layer (localStorage save, server sync) can
 * serialize/deserialize the player's progress without restructuring.
 *
 * The fields are a superset of what the player currently tracks — only
 * the position/rotation are "live" today; the rest (health, inventory,
 * progress) are zero-valued placeholders that a future progression
 * system would populate.
 */
export interface PlayerState {
  /** Player world position. */
  position: { x: number; y: number; z: number };
  /** Camera yaw (radians). */
  yaw: number;
  /** Camera pitch (radians). */
  pitch: number;
  /** Time of day when the save happened (0..1). */
  timeOfDay: number;
  /** Blocks placed this session (for future stats/achievements). */
  blocksPlaced: number;
  /** Blocks removed this session. */
  blocksRemoved: number;
  /** Distance walked (metres). */
  distanceWalked: number;
  // --- Future progression fields (zero today) ---
  /** Future: player health. 0 today (no health system). */
  health?: number;
  /** Future: player inventory. Empty today (no inventory system). */
  inventory?: { blockId: string; count: number }[];
  /** Future: completed quests / achievements. Empty today. */
  completedObjectives?: string[];
}

/**
 * Serializes the current player state. Today this is not called by
 * anything — it's a utility a future "save game" feature would use.
 * Defining it here means the serialization shape is stable and documented.
 */
export function serializePlayerState(
  pos: THREE.Vector3,
  yaw: number,
  pitch: number,
  timeOfDay: number,
  blocksPlaced: number,
  blocksRemoved: number,
  distanceWalked: number,
): PlayerState {
  return {
    position: { x: pos.x, y: pos.y, z: pos.z },
    yaw,
    pitch,
    timeOfDay,
    blocksPlaced,
    blocksRemoved,
    distanceWalked,
  };
}
