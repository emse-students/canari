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

  it('never joins nor is joined by a fresh read', async () => {
    const flight = new RosterLoadFlight();
    const gate = deferred();
    const slow = vi.fn(() => gate.promise);
    const fresh = vi.fn(async () => {});
    const first = flight.run('g1', slow);
    await flight.run('g1', fresh, { fresh: true });
    const later = flight.run('g1', slow);
    gate.resolve();
    await Promise.all([first, later]);
    expect(fresh).toHaveBeenCalledTimes(1);
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it('holds nothing past the answer: the next call loads again', async () => {
    const flight = new RosterLoadFlight();
    const load = vi.fn(async () => {});
    await flight.run('g1', load);
    await flight.run('g1', load);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
