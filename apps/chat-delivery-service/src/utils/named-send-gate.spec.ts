/// <reference types="jest" />

import { NamedSendBusyError, NamedSendGate } from './named-send-gate';

/**
 * THE BURST THAT HUNG THE SERVICE: a named send holds a connection for its message's lock and needs a
 * second one for its work. Over a small fake pool, an unbounded burst takes every connection as a
 * lock and nobody can get the second one; the gate keeps lock-holders to a third of the pool, so
 * every send settles (or is refused), never hangs.
 */
class FakePool {
  private free: number;
  private readonly waiters: Array<() => void> = [];
  constructor(readonly size: number) {
    this.free = size;
  }
  /** Takes a connection, or fails after `timeoutMs` like the pool's acquire timeout. */
  take(timeoutMs: number): Promise<() => void> {
    if (this.free > 0) {
      this.free -= 1;
      return Promise.resolve(() => this.give());
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const at = this.waiters.indexOf(grant);
        if (at >= 0) this.waiters.splice(at, 1);
        reject(new Error('timeout exceeded when trying to connect'));
      }, timeoutMs);
      const grant = () => {
        clearTimeout(timer);
        resolve(() => this.give());
      };
      this.waiters.push(grant);
    });
  }
  private give() {
    const next = this.waiters.shift();
    if (next) next();
    else this.free += 1;
  }
}

/** One named send: the lock connection, then a connection for the work, held a moment. */
async function namedSend(
  pool: FakePool,
  gate: NamedSendGate | null
): Promise<'done' | 'busy' | 'timeout'> {
  let leave: (() => void) | null = null;
  if (gate) {
    try {
      leave = await gate.enter();
    } catch (e) {
      if (e instanceof NamedSendBusyError) return 'busy';
      throw e;
    }
  }
  try {
    const lock = await pool.take(150);
    try {
      const work = await pool.take(150);
      await new Promise((r) => setTimeout(r, 5));
      work();
      return 'done';
    } catch {
      return 'timeout';
    } finally {
      lock();
    }
  } catch {
    return 'timeout';
  } finally {
    leave?.();
  }
}

describe('NamedSendGate', () => {
  const POOL = 6;
  const BURST = 30;

  it('WITHOUT the gate a burst above the pool takes every connection as a lock and hangs (the defect)', async () => {
    const pool = new FakePool(POOL);
    const outcomes = await Promise.all(Array.from({ length: BURST }, () => namedSend(pool, null)));
    expect(outcomes.filter((o) => o === 'timeout').length).toBeGreaterThan(0);
  });

  it('WITH the gate at a third of the pool every send of the burst settles or is refused, none hangs', async () => {
    const pool = new FakePool(POOL);
    const gate = new NamedSendGate(Math.floor(POOL / 3), 5_000);
    const outcomes = await Promise.all(Array.from({ length: BURST }, () => namedSend(pool, gate)));
    expect(outcomes.every((o) => o === 'done' || o === 'busy')).toBe(true);
    expect(outcomes.filter((o) => o === 'done').length).toBe(BURST);
  });

  it('a send that waits past the queue timeout is refused with the busy error', async () => {
    const gate = new NamedSendGate(1, 20);
    const first = await gate.enter();
    await expect(gate.enter()).rejects.toBeInstanceOf(NamedSendBusyError);
    first();
    // The place is free again: nothing leaked by the refused waiter.
    const again = await gate.enter();
    again();
  });

  it('a place given back is handed to the next waiter in arrival order', async () => {
    const gate = new NamedSendGate(1, 1_000);
    const order: number[] = [];
    const first = await gate.enter();
    const second = gate.enter().then((leave) => {
      order.push(2);
      return leave;
    });
    const third = gate.enter().then((leave) => {
      order.push(3);
      return leave;
    });
    first();
    (await second)();
    (await third)();
    expect(order).toEqual([2, 3]);
  });
});
