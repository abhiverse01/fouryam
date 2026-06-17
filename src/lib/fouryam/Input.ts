/**
 * Fouryam — input manager
 * ------------------------
 * Centralises keyboard, mouse and pointer-lock handling so the rest of the
 * engine can poll input state without subscribing to DOM events directly.
 *
 * Edge cases handled:
 *   - Pointer lock can be exited by the browser (Esc, tab switch). We expose
 *     `isPointerLocked` so the UI can show a "click to resume" overlay.
 *   - Some browsers fire pointerlockchange only on the document, others on
 *     the element. We listen on both to be safe.
 *   - Keydown auto-repeat would cause "hold" to misbehave for actions like
 *     jump; we track just-pressed edges separately from held state.
 *   - Wheel events can be high-frequency on trackpads; we throttle to one
 *     slot change per ~80 ms.
 */

export type InputListener = (action: InputAction) => void;

export interface InputAction {
  type: 'place' | 'remove' | 'jump' | 'sprint-start' | 'sprint-end' | 'slot-next' | 'slot-prev' | 'slot-select' | 'toggle-help' | 'toggle-pause' | 'toggle-fps' | 'toggle-time' | 'toggle-perf' | 'undo' | 'redo' | 'copy' | 'paste' | 'toggle-symmetry-x' | 'toggle-symmetry-z' | 'mark-corner';
  slot?: number;
}

export class Input {
  private el: HTMLElement;
  private keysDown = new Set<string>();
  private keysPressed = new Set<string>(); // edge — cleared each frame
  private mouseDown = new Set<number>();
  private mousePressed = new Set<number>(); // edge — cleared each frame
  private wheelDelta = 0;
  private lastWheelTime = 0;
  private locked = false;
  private listeners: InputListener[] = [];
  /** Callback fired whenever pointer lock state changes. */
  private lockChangeCallback: ((locked: boolean) => void) | null = null;

  // Public, polled by the player controller
  public mouseDX = 0;
  public mouseDY = 0;

  constructor(el: HTMLElement) {
    this.el = el;
    this.bind();
  }

  private bind() {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('wheel', this.onWheel, { passive: true });
    document.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    document.addEventListener('pointerlockerror', this.onPointerLockError);
    // Prevent context menu on right-click — we use it for block removal
    window.addEventListener('contextmenu', this.onContextMenu);
  }

  dispose() {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('wheel', this.onWheel);
    document.removeEventListener('mousemove', this.onMouseMove);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    document.removeEventListener('pointerlockerror', this.onPointerLockError);
    window.removeEventListener('contextmenu', this.onContextMenu);
  }

  private onKeyDown = (e: KeyboardEvent) => {
    // Handle Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z (undo/redo) BEFORE the early
    // return for Ctrl keys, since these are intentional Ctrl shortcuts.
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const isFirstEdge = !this.keysDown.has(e.code);
      if (isFirstEdge) {
        if (e.code === 'KeyZ') {
          if (e.shiftKey) this.emit({ type: 'redo' });
          else this.emit({ type: 'undo' });
          e.preventDefault();
        } else if (e.code === 'KeyY') {
          this.emit({ type: 'redo' });
          e.preventDefault();
        }
      }
      this.keysDown.add(e.code);
      return;
    }

    // Avoid swallowing other browser shortcuts with Ctrl/Meta/Alt
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const code = e.code;

    const isFirstEdge = !this.keysDown.has(code);
    if (isFirstEdge) {
      if (code === 'KeyP') this.emit({ type: 'toggle-pause' });
      if (code === 'F3') this.emit({ type: 'toggle-perf' });

      // Build tools (work whether locked or not for some, locked for others)
      if (code === 'KeyC') this.emit({ type: 'copy' });
      if (code === 'KeyV') this.emit({ type: 'paste' });
      if (code === 'KeyM') this.emit({ type: 'toggle-symmetry-x' });
      if (code === 'KeyN') this.emit({ type: 'toggle-symmetry-z' });
      if (code === 'Enter') this.emit({ type: 'mark-corner' });

      if (this.locked) {
        this.keysPressed.add(code);
        if (code.startsWith('Digit')) {
          const n = parseInt(code.slice(5), 10);
          if (n >= 1 && n <= 9) {
            this.emit({ type: 'slot-select', slot: n - 1 });
          }
        }
        if (code === 'Space') this.emit({ type: 'jump' });
        if (code === 'ShiftLeft' || code === 'ShiftRight') this.emit({ type: 'sprint-start' });
        if (code === 'KeyF') this.emit({ type: 'toggle-fps' });
        if (code === 'KeyT') this.emit({ type: 'toggle-time' });
      }
    }
    this.keysDown.add(code);
    if (this.locked && (code === 'Space' || code === 'ArrowUp' || code === 'ArrowDown')) {
      e.preventDefault();
    }
  };

  private onKeyUp = (e: KeyboardEvent) => {
    const code = e.code;
    this.keysDown.delete(code);
    // A3: sprint-end is still emitted for compatibility, but Player.update()
    // now re-derives sprint state from keysDown every frame, so a missed
    // keyup (e.g. during alt-tab) can't leave the player stuck sprinting.
    if (code === 'ShiftLeft' || code === 'ShiftRight') this.emit({ type: 'sprint-end' });
  };

  private onMouseDown = (e: MouseEvent) => {
    if (!this.mouseDown.has(e.button)) {
      this.mousePressed.add(e.button);
      if (this.locked) {
        if (e.button === 0) this.emit({ type: 'place' });
        if (e.button === 2) this.emit({ type: 'remove' });
      }
    }
    this.mouseDown.add(e.button);
  };

  private onMouseUp = (e: MouseEvent) => {
    this.mouseDown.delete(e.button);
  };

  private onMouseMove = (e: MouseEvent) => {
    if (!this.locked) return;
    // movementX/Y is the standard pointer-lock delta
    this.mouseDX += e.movementX || 0;
    this.mouseDY += e.movementY || 0;
  };

  private onWheel = (e: WheelEvent) => {
    const now = performance.now();
    // A9: 50ms throttle (down from 80ms). Still prevents trackpad flooding
    // (which can fire 30+ events/sec) but allows a deliberate fast
    // double-flick to register as two slot changes instead of one.
    if (now - this.lastWheelTime < 50) return;
    this.lastWheelTime = now;
    if (!this.locked) return;
    if (e.deltaY > 0) this.emit({ type: 'slot-next' });
    else if (e.deltaY < 0) this.emit({ type: 'slot-prev' });
  };

  private onContextMenu = (e: Event) => {
    // Only suppress when locked so the rest of the page works normally
    if (this.locked) e.preventDefault();
  };

  private onPointerLockChange = () => {
    const wasLocked = this.locked;
    this.locked = document.pointerLockElement === this.el || document.pointerLockElement === document.body;
    if (wasLocked && !this.locked) {
      this.onPointerLockLost();
    }
    // Notify the Game layer (which notifies React) of the lock state change.
    // This replaces the old zombie RAF polling loop that was removed in the audit.
    if (this.lockChangeCallback) {
      this.lockChangeCallback(this.locked);
    }
  };

  /**
   * Called whenever pointer lock transitions from locked → unlocked.
   * Clears all held state so it can't leak into the next play session.
   * Edges (keysPressed/mousePressed) are also cleared here so a key that
   * was pressed during the unlocked window doesn't fire as a "just-pressed"
   * event on resume.
   */
  private onPointerLockLost() {
    this.keysDown.clear();
    this.keysPressed.clear();
    this.mouseDown.clear();
    this.mousePressed.clear();
    this.mouseDX = 0;
    this.mouseDY = 0;
  }

  private onPointerLockError = () => {
    // Browsers sometimes refuse pointer lock (e.g. when the document isn't focused).
    // We just log and let the UI prompt the user to click again.
    console.warn('[Fouryam] pointer lock request failed');
  };

  private emit(a: InputAction) {
    for (const l of this.listeners) l(a);
  }

  on(listener: InputListener) {
    this.listeners.push(listener);
  }

  /** Set a callback to be fired whenever pointer lock state changes. */
  onLockChange(callback: (locked: boolean) => void) {
    this.lockChangeCallback = callback;
  }

  /** Request pointer lock on the canvas. Must be called from a user gesture. */
  requestLock() {
    // Some browsers throw if not focused; try/catch keeps us alive
    try {
      this.el.requestPointerLock();
    } catch {
      /* ignore — UI will let user try again */
    }
  }

  exitLock() {
    if (this.locked) document.exitPointerLock();
  }

  isPointerLocked() {
    return this.locked;
  }

  /** True while the key is held down. */
  isDown(code: string): boolean {
    return this.keysDown.has(code);
  }

  /** True only on the frame the key was first pressed. */
  wasPressed(code: string): boolean {
    return this.keysPressed.has(code);
  }

  /** True only on the frame the mouse button was first pressed. */
  wasMousePressed(button: number): boolean {
    return this.mousePressed.has(button);
  }

  /** Consume accumulated mouse delta and reset it to zero. */
  consumeMouseDelta(): [number, number] {
    const dx = this.mouseDX;
    const dy = this.mouseDY;
    this.mouseDX = 0;
    this.mouseDY = 0;
    return [dx, dy];
  }

  /** Called at end of frame to clear edge-triggered state. */
  endFrame() {
    this.keysPressed.clear();
    this.mousePressed.clear();
  }
}
