/**
 * THE RE-SEAL-OWED MARKER LIVES EXACTLY AS LONG AS THE LOCK THAT CARRIES IT (review of #4381): held
 * while a tab holds an interrupted re-seal's old key, released when it lets go, and read by the
 * other tabs' gate. The browser releasing a dead tab's locks is what keeps it from going stale.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { holdResealOwed, releaseResealOwed, resealOwedElsewhere } from './resealOwedLock';

/** A LockManager whose held set is visible, as `navigator.locks.query()` shows other realms' locks. */
function fakeLocks() {
  const held = new Set<string>();
  return {
    held,
    request: vi.fn(async (name: string, _opts: unknown, body: () => Promise<void>) => {
      held.add(name);
      await body();
      held.delete(name);
    }),
    query: vi.fn(async () => ({ held: [...held].map((name) => ({ name })) })),
  };
}

afterEach(() => {
  releaseResealOwed('user-1', () => {});
  vi.unstubAllGlobals();
});

describe('resealOwedLock', () => {
  it('holds the lock until released, and carries the account id only', async () => {
    const locks = fakeLocks();
    vi.stubGlobal('navigator', { locks });
    holdResealOwed('user-1', () => {});
    await Promise.resolve();
    expect([...locks.held]).toEqual(['canari-reseal-owed:user-1']);
    releaseResealOwed('user-1', () => {});
    await new Promise((r) => setTimeout(r, 0));
    expect(locks.held.size).toBe(0);
  });

  it('is read as owed ELSEWHERE only when another realm holds it', async () => {
    const locks = fakeLocks();
    vi.stubGlobal('navigator', { locks });
    expect(await resealOwedElsewhere('user-1', () => {})).toBe(false);
    // Another realm's lock, as `query()` reports it:
    locks.held.add('canari-reseal-owed:user-1');
    expect(await resealOwedElsewhere('user-1', () => {})).toBe(true);
    expect(await resealOwedElsewhere('user-2', () => {})).toBe(false);
  });

  it('says it cannot publish without Web Locks, and the gate then decides as before', async () => {
    vi.stubGlobal('navigator', {});
    const log = vi.fn();
    holdResealOwed('user-1', log);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('ERROR'));
    expect(await resealOwedElsewhere('user-1', () => {})).toBe(false);
  });
});
