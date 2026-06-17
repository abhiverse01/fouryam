/**
 * Fouryam — build tools: undo/redo, copy/paste, symmetry
 * -------------------------------------------------------
 * A cohesive, lightweight "build tools" layer that sits on top of the
 * existing BlockWorld placement pipeline. All block mutations route
 * through this layer so undo correctly reverses every action.
 *
 * Design principles:
 *   - Zero cost when idle. An empty undo stack costs nothing. A disabled
 *     symmetry toggle costs nothing. A null clipboard costs nothing.
 *   - Atomic batch operations. Paste and symmetry-mirrored placement
 *     undo as a single action, not one block at a time.
 *   - No per-frame allocation. All data structures are pre-allocated or
 *     grow incrementally.
 *   - Routes through BlockWorld's existing placeBlock/removeBlock so
 *     InstancedMesh updates are handled by the existing pipeline.
 */

import type { BlockId } from './types';
import type { BlockWorld } from './BlockWorld';

/** A single atomic block change: place or remove at one coordinate. */
interface BlockChange {
  x: number; y: number; z: number;
  /** The block type that was placed (for place) or the type that was removed (for remove). */
  blockId: BlockId;
  /** The block type that WAS at this position before the change (for undo). */
  previousId: BlockId | null;
  /** 'place' = a block was put here; 'remove' = a block was taken away. */
  type: 'place' | 'remove';
}

/** A group of one or more BlockChanges that undo/redo as a single action. */
interface UndoEntry {
  changes: BlockChange[];
  label: string; // for potential UI display ("Place block", "Paste 42 blocks", etc.)
}

/** A clipboard entry: sparse set of blocks relative to an origin. */
interface ClipboardEntry {
  /** Sparse list of {dx, dy, dz, blockId} relative to the clipboard origin. */
  blocks: { dx: number; dy: number; dz: number; blockId: BlockId }[];
  /** Bounding box size (for display / limits). */
  sizeX: number; sizeY: number; sizeZ: number;
}

const MAX_UNDO_STACK = 500; // ~500 actions × avg 1 block each = negligible memory
const MAX_PASTE_BLOCKS = 2000; // cap paste size to prevent frame hitches

export class BuildTools {
  private undoStack: UndoEntry[] = [];
  private redoStack: UndoEntry[] = [];
  private blocks: BlockWorld;

  // Clipboard
  private clipboard: ClipboardEntry | null = null;

  // Symmetry
  private symmetryAxis: 'x' | 'z' | null = null; // null = symmetry off
  private symmetryPlane: number = 0; // the coordinate value the mirror plane sits at

  // Reusable accumulator for batching changes into a single undo entry
  private currentBatch: BlockChange[] | null = null;
  private currentLabel: string = '';

  constructor(blocks: BlockWorld) {
    this.blocks = blocks;
  }

  /* ---------------------------------------------------------------- *
   * Action recording + execution                                     *
   * ---------------------------------------------------------------- */

  /**
   * Begin a batch of changes that will undo as a single action.
   * While a batch is open, all placeBlock/removeBlock calls record
   * their changes into the batch instead of creating individual undo
   * entries. Call endBatch() to push the batch onto the undo stack.
   */
  beginBatch(label: string) {
    this.currentBatch = [];
    this.currentLabel = label;
  }

  /** End the current batch and push it onto the undo stack. */
  endBatch() {
    if (!this.currentBatch || this.currentBatch.length === 0) {
      this.currentBatch = null;
      return;
    }
    this.pushUndo({ changes: this.currentBatch, label: this.currentLabel });
    this.currentBatch = null;
  }

  /**
   * Place a block AND record it for undo. This is the primary entry
   * point for all block placement — single clicks, paste, symmetry all
   * route through here. If a batch is open, the change is accumulated
   * into the batch instead of pushed immediately.
   *
   * Returns true if the block was actually placed (false if the position
   * was already occupied).
   */
  placeWithUndo(x: number, y: number, z: number, id: BlockId): boolean {
    const existing = this.blocks.getBlock(x, y, z) ?? null;
    if (!this.blocks.placeBlock(x, y, z, id)) return false;
    this.recordChange({ x, y, z, blockId: id, previousId: existing, type: 'place' });
    return true;
  }

  /**
   * Remove a block AND record it for undo. Returns the removed block
   * type, or null if there was nothing to remove.
   */
  removeWithUndo(x: number, y: number, z: number): BlockId | null {
    const existing = this.blocks.getBlock(x, y, z);
    if (!existing) return null;
    if (!this.blocks.removeBlock(x, y, z)) return null;
    this.recordChange({ x, y, z, blockId: existing, previousId: existing, type: 'remove' });
    return existing;
  }

  /** Record a change — either into the current batch or as a standalone undo entry. */
  private recordChange(change: BlockChange) {
    if (this.currentBatch) {
      this.currentBatch.push(change);
    } else {
      this.pushUndo({ changes: [change], label: change.type === 'place' ? 'Place block' : 'Remove block' });
    }
  }

  /** Push an undo entry and clear the redo stack (can't redo after a new action). */
  private pushUndo(entry: UndoEntry) {
    this.undoStack.push(entry);
    if (this.undoStack.length > MAX_UNDO_STACK) {
      this.undoStack.shift(); // drop oldest
    }
    this.redoStack.length = 0; // clear redo on new action
  }

  /* ---------------------------------------------------------------- *
   * Undo / Redo                                                      *
   * ---------------------------------------------------------------- */

  /** Undo the most recent action. Returns true if something was undone. */
  undo(): boolean {
    const entry = this.undoStack.pop();
    if (!entry) return false;
    // Reverse each change in reverse order
    for (let i = entry.changes.length - 1; i >= 0; i--) {
      const c = entry.changes[i];
      if (c.type === 'place') {
        // Undo a place = remove the block
        this.blocks.removeBlock(c.x, c.y, c.z);
      } else {
        // Undo a remove = put the block back
        this.blocks.placeBlock(c.x, c.y, c.z, c.blockId);
      }
    }
    this.redoStack.push(entry);
    return true;
  }

  /** Redo the most recently undone action. Returns true if something was redone. */
  redo(): boolean {
    const entry = this.redoStack.pop();
    if (!entry) return false;
    // Re-apply each change in forward order
    for (const c of entry.changes) {
      if (c.type === 'place') {
        this.blocks.placeBlock(c.x, c.y, c.z, c.blockId);
      } else {
        this.blocks.removeBlock(c.x, c.y, c.z);
      }
    }
    this.undoStack.push(entry);
    return true;
  }

  /** Can undo? */
  canUndo(): boolean { return this.undoStack.length > 0; }
  /** Can redo? */
  canRedo(): boolean { return this.redoStack.length > 0; }

  /* ---------------------------------------------------------------- *
   * Copy / Paste                                                     *
   * ---------------------------------------------------------------- */

  /**
   * Copy all placed blocks within the rectangular region from (x0,y0,z0)
   * to (x1,y1,z1) inclusive into the clipboard. The clipboard stores
   * blocks as sparse relative offsets from the region's min corner.
   */
  copyRegion(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): boolean {
    const minX = Math.min(x0, x1), maxX = Math.max(x0, x1);
    const minY = Math.min(y0, y1), maxY = Math.max(y0, y1);
    const minZ = Math.min(z0, z1), maxZ = Math.max(z0, z1);
    const blocks: { dx: number; dy: number; dz: number; blockId: BlockId }[] = [];
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        for (let z = minZ; z <= maxZ; z++) {
          const id = this.blocks.getBlock(x, y, z);
          if (id) {
            blocks.push({ dx: x - minX, dy: y - minY, dz: z - minZ, blockId: id });
          }
        }
      }
    }
    if (blocks.length === 0) return false;
    if (blocks.length > MAX_PASTE_BLOCKS) {
      // Cap to prevent frame hitches on very large pastes
      blocks.length = MAX_PASTE_BLOCKS;
    }
    this.clipboard = {
      blocks,
      sizeX: maxX - minX + 1,
      sizeY: maxY - minY + 1,
      sizeZ: maxZ - minZ + 1,
    };
    return true;
  }

  /**
   * Paste the clipboard at a target position. The target is the min corner
   * of the paste region. Pastes as a single atomic undo entry.
   * Returns the number of blocks actually pasted (some may be skipped if
   * the target is occupied).
   */
  paste(originX: number, originY: number, originZ: number): number {
    if (!this.clipboard) return 0;
    this.beginBatch(`Paste ${this.clipboard.blocks.length} blocks`);
    let count = 0;
    for (const b of this.clipboard.blocks) {
      const tx = originX + b.dx;
      const ty = originY + b.dy;
      const tz = originZ + b.dz;
      // Don't overwrite existing blocks
      if (this.blocks.getBlock(tx, ty, tz)) continue;
      if (this.placeWithUndo(tx, ty, tz, b.blockId)) count++;
    }
    this.endBatch();
    return count;
  }

  /** Does the clipboard have content? */
  hasClipboard(): boolean { return this.clipboard !== null; }

  /** Get clipboard size for display. */
  clipboardSize(): { blocks: number; x: number; y: number; z: number } | null {
    if (!this.clipboard) return null;
    return {
      blocks: this.clipboard.blocks.length,
      x: this.clipboard.sizeX,
      y: this.clipboard.sizeY,
      z: this.clipboard.sizeZ,
    };
  }

  /* ---------------------------------------------------------------- *
   * Symmetry                                                         *
   * ---------------------------------------------------------------- */

  /** Toggle symmetry on/off. When on, block placement mirrors across the plane. */
  toggleSymmetry(axis: 'x' | 'z') {
    if (this.symmetryAxis === axis) {
      this.symmetryAxis = null; // toggle off
    } else {
      this.symmetryAxis = axis;
      // Set the plane at the player's current position (rounded)
      // The actual position is set by Game when toggling
    }
  }

  /** Set the symmetry plane position (the coordinate the mirror sits at). */
  setSymmetryPlane(pos: number) {
    this.symmetryPlane = pos;
  }

  /** Is symmetry currently active? */
  isSymmetryActive(): boolean { return this.symmetryAxis !== null; }
  getSymmetryAxis(): 'x' | 'z' | null { return this.symmetryAxis; }
  getSymmetryPlane(): number { return this.symmetryPlane; }

  /**
   * Given a block position, return the mirrored position if symmetry is active.
   * Returns null if symmetry is off or the position is on the plane (no mirror needed).
   */
  getMirror(x: number, y: number, z: number): { x: number; y: number; z: number } | null {
    if (!this.symmetryAxis) return null;
    if (this.symmetryAxis === 'x') {
      const mirrored = 2 * this.symmetryPlane - x;
      if (mirrored === x) return null; // on the plane, no mirror
      return { x: mirrored, y, z };
    } else {
      const mirrored = 2 * this.symmetryPlane - z;
      if (mirrored === z) return null;
      return { x, y, z: mirrored };
    }
  }

  /* ---------------------------------------------------------------- *
   * Disposal                                                         *
   * ---------------------------------------------------------------- */

  clear() {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.clipboard = null;
    this.symmetryAxis = null;
    this.currentBatch = null;
  }
}
