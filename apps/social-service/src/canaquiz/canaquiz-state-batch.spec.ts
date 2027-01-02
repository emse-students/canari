/**
 * `NextBatch` is what makes a room's simultaneous state reads cost one load: a caller never gets a
 * load that began before its own call, at most one load per key runs at a time, and nothing is kept.
 */
import { NextBatch } from './canaquiz-state-batch';

/** A load the test ends by hand, so what is in flight is a fact and not a matter of timing. */
function gate() {
  const loads: { key: string; end: (v: number) => void; fail: (e: Error) => void }[] = [];
  const batch = new NextBatch<number>(
    (key) =>
      new Promise<number>((end, fail) => {
        loads.push({ key, end, fail });
      })
  );
  return { batch, loads };
}

const tick = () => new Promise((r) => setImmediate(r));

describe('NextBatch', () => {
  it('starts a lone caller at once', async () => {
    const { batch, loads } = gate();
    const first = batch.join('g');
    expect(loads).toHaveLength(1);
    loads[0].end(1);
    await expect(first).resolves.toBe(1);
  });

  it('gives everyone who arrives during a load ONE following load, never the running one', async () => {
    const { batch, loads } = gate();
    const first = batch.join('g');
    const late = Array.from({ length: 99 }, () => batch.join('g'));
    expect(loads).toHaveLength(1);
    loads[0].end(1);
    await expect(first).resolves.toBe(1);
    await tick();
    expect(loads).toHaveLength(2);
    loads[1].end(2);
    // The running load began before these calls, so they must read the second one.
    await expect(Promise.all(late)).resolves.toEqual(Array(99).fill(2));
    expect(loads).toHaveLength(2);
  });

  it('a caller arriving during the following load waits for a third', async () => {
    const { batch, loads } = gate();
    void batch.join('g');
    const second = batch.join('g');
    loads[0].end(1);
    await tick();
    const third = batch.join('g');
    loads[1].end(2);
    await expect(second).resolves.toBe(2);
    await tick();
    loads[2].end(3);
    await expect(third).resolves.toBe(3);
  });

  it('keeps nothing: a call after the loads ended loads again', async () => {
    const { batch, loads } = gate();
    const first = batch.join('g');
    loads[0].end(1);
    await first;
    await tick();
    void batch.join('g');
    expect(loads).toHaveLength(2);
  });

  it('batches each key apart', () => {
    const { batch, loads } = gate();
    void batch.join('a');
    void batch.join('b');
    expect(loads.map((l) => l.key)).toEqual(['a', 'b']);
  });

  it('a failed load fails its own batch only, and the next one still runs', async () => {
    const { batch, loads } = gate();
    const first = batch.join('g');
    const second = batch.join('g');
    loads[0].fail(new Error('down'));
    await expect(first).rejects.toThrow('down');
    await tick();
    loads[1].end(2);
    await expect(second).resolves.toBe(2);
  });

  it('rejects every waiter of a queued batch, once each, from one load', async () => {
    const { batch, loads } = gate();
    void batch.join('g');
    const rejected = jest.fn();
    const waiters = Array.from({ length: 3 }, () => batch.join('g').catch(rejected));
    loads[0].end(1);
    await tick();
    loads[1].fail(new Error('down'));
    await Promise.all(waiters);
    expect(rejected).toHaveBeenCalledTimes(3);
    expect(loads).toHaveLength(2);
  });

  it('loads afresh after a lone failure with nothing queued', async () => {
    const { batch, loads } = gate();
    const first = batch.join('g');
    loads[0].fail(new Error('down'));
    await expect(first).rejects.toThrow('down');
    await tick();
    const again = batch.join('g');
    expect(loads).toHaveLength(2);
    loads[1].end(2);
    await expect(again).resolves.toBe(2);
  });
});
