import { describe, expect, it, vi } from 'vitest';
import { RosterLoadFlight } from './rosterLoadFlight';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

describe('RosterLoadFlight', () => {
  it('shares one load between concurrent callers of the same group', async () => {
    const flight = new RosterLoadFlight();
    const gate = deferred();
    const load = vi.fn(() => gate.promise);
    const a = flight.run('g1', load);
    const b = flight.run('g1', load);
    const c = flight.run('g1', load);
    gate.resolve();
    await Promise.all([a, b, c]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('keeps groups apart', async () => {
    const flight = new RosterLoadFlight();
    const load = vi.fn(async () => {});
    await Promise.all([flight.run('g1', load), flight.run('g2', load)]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a fresh read never joins a run in flight, and supersedes its write', async () => {
    const flight = new RosterLoadFlight();
    const gate = deferred();
    const applied: string[] = [];
    // A run started BEFORE a write: it answers the roster as it was, late.
    const old = flight.run('g1', async (isCurrent) => {
      await gate.promise;
      if (isCurrent()) applied.push('old');
    });
    const fresh = flight.run(
      'g1',
      async (isCurrent) => {
        if (isCurrent()) applied.push('fresh');
      },
      { fresh: true }
    );
    gate.resolve();
    await Promise.all([old, fresh]);
    expect(applied).toEqual(['fresh']);
  });

  it('a non-fresh caller after a write joins the fresh run, never the pre-write one', async () => {
    const flight = new RosterLoadFlight();
    const gate = deferred();
    const seen: string[] = [];
    const old = flight.run('g1', async () => {
      await gate.promise;
      seen.push('old');
    });
    const fresh = vi.fn(async () => {
      seen.push('fresh');
    });
    const writer = flight.run('g1', fresh, { fresh: true });
    const later = vi.fn(async () => {});
    await flight.run('g1', later);
    expect(later).not.toHaveBeenCalled();
    gate.resolve();
    await Promise.all([old, writer]);
    expect(seen).toContain('fresh');
  });

  it('holds nothing past the answer: the next call loads again', async () => {
    const flight = new RosterLoadFlight();
    const load = vi.fn(async () => {});
    await flight.run('g1', load);
    await flight.run('g1', load);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
