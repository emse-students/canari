/**
 * THE LONG PRESS, ONE IMPLEMENTATION for the game board and the lesson grid (owner, 2026-12-08: a long
 * left-click with the mouse did nothing). A primary-button press (finger, pen or mouse) held on a cell for
 * the player's delay runs the SECONDARY action once; the click that ends the hold must then be swallowed
 * by the caller through `consumeFired()`, or the primary action would run on top of it.
 */

/** Arms and fires one long press at a time. */
export class LongPress {
  #timer: ReturnType<typeof setTimeout> | null = null;
  #cell: number | null = null;
  /** True from the moment a hold fired until the trailing click (or the next press) consumed it. */
  fired = false;

  constructor(
    private readonly options: {
      delayMs: () => number;
      /** Runs once when the hold completes on `cell`. */
      onFire: (cell: number) => void;
    }
  ) {}

  /** True while a hold is counting down. */
  get pending(): boolean {
    return this.#timer !== null;
  }

  /** The cell being held, or null. */
  get cell(): number | null {
    return this.#cell;
  }

  /** True when a primary-button press may start a hold: a finger, a pen or the mouse's left button. */
  static arms(e: Pick<PointerEvent, 'button' | 'altKey'>): boolean {
    // Alt + left drag is the viewport's pan; middle and right buttons have their own meaning.
    return e.button === 0 && !e.altKey;
  }

  /** Starts counting down on `cell`; a new press forgets a previous hold's fired flag. */
  arm(cell: number): void {
    this.fired = false;
    this.cancel();
    this.#cell = cell;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      const held = this.#cell;
      this.#cell = null;
      if (held === null) return;
      this.fired = true;
      console.debug('[minesweeper] long press fired', { cell: held });
      this.options.onFire(held);
    }, this.options.delayMs());
  }

  /** Stops a pending hold (release, drag, leave); a hold that already fired keeps its flag for the click. */
  cancel(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#cell = null;
  }

  /**
   * THE ONE LEAVE RULE: a pointer that leaves the grid ends the hold, because its release may never reach
   * us (a mouse released outside the window sends no pointerup) and a flag must not land with the button up.
   * Both grids bind this to `pointerleave`.
   */
  leave(): void {
    if (this.#timer) console.debug('[minesweeper] long press dropped: the pointer left the grid');
    this.cancel();
  }

  /** True once, right after a hold fired: the trailing click is the hold's, not a press of its own. */
  consumeFired(): boolean {
    const was = this.fired;
    this.fired = false;
    return was;
  }
}
