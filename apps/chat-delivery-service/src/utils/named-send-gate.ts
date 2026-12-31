import { Logger } from '@nestjs/common';

const logger = new Logger('NamedSendGate');

/** A named send could not get a place in time: the caller answers 503 and the sender sends again. */
export class NamedSendBusyError extends Error {
  constructor(readonly waitedMs: number) {
    super(`no place for a named send after ${waitedMs} ms`);
    this.name = 'NamedSendBusyError';
  }
}

/**
 * A counting gate bounding the named sends running at once (see `NAMED_SEND_MAX_CONCURRENT`): the
 * lock a named send holds is a connection, so an unbounded burst holds the pool whole while every one
 * of them waits for a second connection nobody can free (a deadlock that never ends). A place is
 * handed out in arrival order; a caller that waits longer than `queueTimeoutMs` is refused.
 */
export class NamedSendGate {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    private readonly max: number,
    private readonly queueTimeoutMs: number
  ) {}

  /** How many places are taken right now (a test, and a log, read it). */
  get inUse(): number {
    return this.running;
  }

  /** Takes a place; resolves with the function giving it back (call it exactly once, in a `finally`). */
  async enter(): Promise<() => void> {
    if (this.running < this.max) {
      this.running += 1;
      return this.releaseOnce();
    }
    const startedAt = Date.now();
    logger.debug(
      `[GATE] ${this.running}/${this.max} named sends running, ${this.waiting.length} waiting`
    );
    await new Promise<void>((resolve, reject) => {
      const grant = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        const at = this.waiting.indexOf(grant);
        if (at >= 0) this.waiting.splice(at, 1);
        reject(new NamedSendBusyError(Date.now() - startedAt));
      }, this.queueTimeoutMs);
      this.waiting.push(grant);
    });
    return this.releaseOnce();
  }

  /** A place handed over by {@link release} is already counted in `running`. */
  private releaseOnce(): () => void {
    let given = false;
    return () => {
      if (given) {
        logger.error('[GATE] a place was given back twice');
        return;
      }
      given = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.running -= 1;
    };
  }
}
