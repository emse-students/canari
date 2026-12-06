/**
 * A budget of bytes held in memory at once, granted in arrival order. A holder asks for what it is
 * about to buffer and gives it back when the buffer is dropped; a request that does not fit waits
 * for a release, so the total never passes the capacity. No timer: a waiter is woken by a release,
 * and a holder always releases (the callers use `finally`).
 *
 * Used for the staged parts of an upload session, which the S3 client holds whole to sign
 * ({@link UploadSessionService.putPart}). A request larger than the capacity is clamped to it: it
 * runs alone rather than waiting for ever.
 */
export class ByteBudget {
  private free: number;
  private readonly waiters: Array<{ bytes: number; wake: () => void }> = [];

  constructor(readonly capacity: number) {
    this.free = capacity;
  }

  /** Bytes currently granted. */
  get inUse(): number {
    return this.capacity - this.free;
  }

  /** How many requests are waiting for room. */
  get waiting(): number {
    return this.waiters.length;
  }

  /**
   * Waits until `bytes` fit, then grants them.
   * @returns the release, idempotent
   */
  async acquire(bytes: number): Promise<() => void> {
    const granted = Math.min(Math.max(1, Math.ceil(bytes)), this.capacity);
    if (this.waiters.length === 0 && this.free >= granted) {
      this.free -= granted;
    } else {
      // The grant is taken by `drain`, in order, when enough has been released.
      await new Promise<void>((wake) => this.waiters.push({ bytes: granted, wake }));
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.free += granted;
      this.drain();
    };
  }

  private drain(): void {
    while (this.waiters.length > 0 && this.free >= this.waiters[0].bytes) {
      const next = this.waiters.shift()!;
      this.free -= next.bytes;
      next.wake();
    }
  }
}
