// @vitest-environment happy-dom
/**
 * The personal layer across TWO TABS of one browser (two module instances sharing one localStorage, one
 * set of Web Locks and one outbox) and across a session that ends mid-flush. Each case fails without the
 * fix it names: see the comments.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ userId: 'me' as string | null }));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => session.userId }));

import { entriesOf, entryKey, sessionIdOf, valueOf, type NoteValue } from './personalLayer';
import { personalLayerWasLost } from './personalLayerLost';

type Doc = typeof import('./personalLayerSync');

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const AT = '2026-12-21T08:00:00.000Z';
const NOTE = entryKey('n', sessionIdOf('l1', 'u1', 't1')!);
const HIDE = entryKey('h', sessionIdOf('l1', 'u1', 't1')!);
const lockNames: string[] = [];

/** A Web Lock manager with real mutual exclusion per name (happy-dom has none). */
function installLocks(): void {
  const tails = new Map<string, Promise<unknown>>();
  const fake = {
    request: (name: string, a: unknown, b?: unknown) => {
      const cb = (typeof a === 'function' ? a : b) as () => Promise<unknown>;
      // The device-key gate's own locks are not under test: granted at once.
      if (!name.startsWith('canari-calendar-')) return Promise.resolve().then(() => cb());
      lockNames.push(name);
      const prev = tails.get(name) ?? Promise.resolve();
      const run = prev.then(
        () => cb(),
        () => cb()
      );
      tails.set(
        name,
        run.catch(() => {})
      );
      return run;
    },
  };
  Object.defineProperty(navigator, 'locks', { value: fake, configurable: true });
}

/** A fresh copy of the module: one TAB (its own chain, cache and carrier), the same storage. */
async function openTab(): Promise<Doc> {
  vi.resetModules();
  return (await import('./personalLayerSync')) as Doc;
}

const turns = async (n = 10): Promise<void> => {
  for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0));
};

function gate(): { wait: Promise<void>; open: () => void } {
  let open: () => void = () => {};
  const wait = new Promise<void>((r) => {
    open = r;
  });
  return { wait, open };
}

beforeEach(() => {
  session.userId = 'me';
  localStorage.clear();
  lockNames.length = 0;
  installLocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
  localStorage.clear();
  vi.restoreAllMocks();
});

const carrierOf = (
  id: string,
  over: Partial<import('./personalLayerSync').PersonalCarrier> = {}
): import('./personalLayerSync').PersonalCarrier => ({
  deviceId: id,
  deviceKey: () => KEY,
  findSelf: async () => 'self-1',
  ensureSelf: async () => 'self-1',
  send: async () => true,
  ...over,
});

describe('a read that another tab overtakes (blocker: stale cache)', () => {
  it('never lets a later job persist the older copy it opened', async () => {
    const a = await openTab();
    a.setPersonalCarrier(carrierOf('dev'));
    expect((await a.editPersonalLayer(HIDE, { at: AT })).ok).toBe(true);
    await a.flushPersonalLayer();
    a.dropPersonalLayerCache();

    // Tab A opens the sealed copy (v1); while its decrypt is pending, tab B writes a newer one.
    const decrypting = gate();
    const entered = gate();
    const real = crypto.subtle.decrypt.bind(crypto.subtle);
    let first = true;
    vi.spyOn(crypto.subtle, 'decrypt').mockImplementation(async (...args) => {
      if (first) {
        first = false;
        entered.open();
        await decrypting.wait;
      }
      return (real as (...x: unknown[]) => Promise<ArrayBuffer>)(...args);
    });
    const reading = a.loadPersisted('me', KEY);
    await entered.wait;
    const b = await openTab();
    // No self thread yet: tab B's edit stays sealed and owed, its flush writes nothing more.
    b.setPersonalCarrier(
      carrierOf('dev', { findSelf: async () => null, ensureSelf: async () => null })
    );
    expect((await b.editPersonalLayer(NOTE, { at: AT, t: 'from tab B' })).ok).toBe(true);
    decrypting.open();
    await reading;

    // A later locked job of tab A: with a cache stamped by the text read AFTER the open, it hits the stale
    // copy, persists it and the note of tab B is gone.
    a.setPersonalCarrier(carrierOf('dev'));
    expect((await a.editPersonalLayer(HIDE, null)).ok).toBe(true);
    await a.flushPersonalLayer();
    a.dropPersonalLayerCache();
    const final = await a.loadPersisted('me', KEY);
    expect(valueOf<NoteValue>(final.layer, NOTE)?.t).toBe('from tab B');
  });

  it('is read through the same Web Lock as a write when a screen reloads', async () => {
    const a = await openTab();
    a.setPersonalCarrier(carrierOf('dev'));
    await a.flushPersonalLayer(); // the registration's own flush is over
    lockNames.length = 0;
    await a.readPersistedLocked('me', KEY);
    expect(lockNames).toEqual(['canari-calendar-personal-layer']);
  });
});

describe('an answer that could not be sent (blocker: nothing owed)', () => {
  const peerLacksEverything = { v: 1, d: 'devB', e: [] };

  it.each([
    ['the thread is not confirmed', { findSelf: async () => null }],
    ['the queue refuses it', { send: async () => false }],
    [
      'the send throws',
      {
        send: async () => {
          throw new Error('boom');
        },
      },
    ],
  ])('marks the layer lost when %s, and the next flush announces it all', async (_why, over) => {
    const a = await openTab();
    let sent: string[] = [];
    a.setPersonalCarrier(carrierOf('devA', { send: async (_k, j) => (sent.push(j), true) }));
    await a.editPersonalLayer(NOTE, { at: AT, t: 'mine' });
    await a.flushPersonalLayer();
    sent = [];

    a.setPersonalCarrier(carrierOf('devA', over));
    const out = await a.receivePersonalSnapshot('me', KEY, 'self-1', peerLacksEverything, 'devB');
    expect(out).toMatchObject({ answered: false });
    expect(personalLayerWasLost('me')).toBe(true);

    // The next flush, on a working carrier, announces the whole snapshot and ends the mark.
    a.setPersonalCarrier(carrierOf('devA', { send: async (_k, j) => (sent.push(j), true) }));
    await a.flushPersonalLayer();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('mine');
    expect(personalLayerWasLost('me')).toBe(false);
  });

  it('owes nothing when the answer went out', async () => {
    const a = await openTab();
    a.setPersonalCarrier(carrierOf('devA'));
    await a.editPersonalLayer(NOTE, { at: AT, t: 'mine' });
    await a.flushPersonalLayer();
    const out = await a.receivePersonalSnapshot('me', KEY, 'self-1', peerLacksEverything, 'devB');
    expect(out).toMatchObject({ answered: true });
    expect(personalLayerWasLost('me')).toBe(false);
  });
});

describe('two tabs enqueue on one outbox (blocker: an older snapshot supersedes a newer)', () => {
  it('encodes and enqueues under one lock, so the last enqueue is the newest state', async () => {
    // The outbox is shared: a snapshot enqueued replaces the one before (latest-wins, `always`).
    let outbox = '';
    const slow = gate();
    const slowEntered = gate();
    const a = await openTab();
    a.setPersonalCarrier(
      carrierOf('dev', {
        send: async (_k, json) => {
          slowEntered.open();
          await slow.wait; // tab A's enqueue is slow: it encoded S1 and has not enqueued it yet
          outbox = json;
          return true;
        },
      })
    );
    await a.editPersonalLayer(HIDE, { at: AT }); // S1: the hide only
    await slowEntered.wait;

    const b = await openTab();
    b.setPersonalCarrier(
      carrierOf('dev', {
        send: async (_k, json) => {
          outbox = json;
          return true;
        },
      })
    );
    await b.editPersonalLayer(NOTE, { at: AT, t: 'newest' }); // S2: the hide and the note
    await turns(); // tab B's flush runs as far as it can while tab A's enqueue is pending
    slow.open();
    await a.flushPersonalLayer();
    await b.flushPersonalLayer();

    expect(outbox).toContain('newest');
    expect(lockNames).toContain('canari-calendar-personal-send');
  });
});

describe('a flush that outlives its session (nit: the carrier moved)', () => {
  it('does not send with the old carrier once it was dropped, and keeps the change owed', async () => {
    const a = await openTab();
    const lookup = gate();
    const reached = gate();
    const send = vi.fn(async () => true);
    a.setPersonalCarrier(
      carrierOf('devA', {
        send,
        ensureSelf: async () => {
          reached.open();
          await lookup.wait;
          return 'self-1';
        },
      })
    );
    await a.editPersonalLayer(HIDE, { at: AT });
    await reached.wait; // the flush is awaiting the self thread, holding the old carrier
    a.setPersonalCarrier(null); // sign-out
    lookup.open();
    await a.flushPersonalLayer();
    expect(send).not.toHaveBeenCalled();
    // The change is still owed: the next session's carrier sends it.
    const sent: string[] = [];
    a.setPersonalCarrier(carrierOf('devA', { send: async (_k, j) => (sent.push(j), true) }));
    await a.flushPersonalLayer();
    expect(sent).toHaveLength(1);
  });

  it('survives a notice listener that throws', async () => {
    const a = await openTab();
    a.setPersonalCarrier(carrierOf('devA'));
    const heard = vi.fn();
    a.onPersonalNotesLostToDeletion(() => {
      throw new Error('listener');
    });
    a.onPersonalNotesLostToDeletion(heard);
    await a.editPersonalLayer(NOTE, { at: AT, t: 'mine' });
    // A peer whose floor equals this note's counter deletes it unseen: the delete wins a tie.
    const { hashKey } = await import('./personalFloors');
    const entry = entriesOf((await a.loadPersisted('me', KEY)).layer)[0]!;
    const out = await a.receivePersonalSnapshot(
      'me',
      KEY,
      'self-1',
      { v: 1, d: 'devB', e: [], f: { [hashKey(NOTE)]: entry.r } },
      'devB'
    );
    expect('refused' in out).toBe(false);
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe('the screen store reloads through the lock (nit: it must not read around a write)', () => {
  it('waits for a job holding the layer lock before it shows the layer', async () => {
    const sync = await openTab();
    sync.setPersonalCarrier(carrierOf('dev'));
    await sync.editPersonalLayer(HIDE, { at: AT });
    await sync.flushPersonalLayer();
    sync.dropPersonalLayerCache();
    const store = await import('./personalLayerStore.svelte');

    // Another tab is in the middle of a read-modify-write: it holds the layer lock.
    const hold = gate();
    const holding = gate();
    void navigator.locks.request('canari-calendar-personal-layer', async () => {
      holding.open();
      await hold.wait;
    });
    await holding.wait;
    const attaching = store.attachPersonalLayer();
    await turns();
    // A reload that read around the lock (plain loadPersisted) would already show the hide.
    expect(store.isHidden(sessionIdOf('l1', 'u1', 't1')!)).toBe(false);
    hold.open();
    await attaching;
    expect(store.isHidden(sessionIdOf('l1', 'u1', 't1')!)).toBe(true);
  });
});

describe('a mark set after the snapshot was encoded (nit: the clear names the mark it saw)', () => {
  it('stays owed when the mark is raised during the send', async () => {
    const a = await openTab();
    const { markPersonalLayerLost } = await import('./personalLayerLost');
    markPersonalLayerLost('me');
    const sending = gate();
    const entered = gate();
    let sends = 0;
    a.setPersonalCarrier(
      carrierOf('dev', {
        send: async () => {
          if (sends++ > 0) return false; // the queue is down for any later send
          entered.open();
          await sending.wait;
          return true;
        },
      })
    );
    const flushing = a.flushPersonalLayer();
    await entered.wait;
    markPersonalLayerLost('me'); // a dropped snapshot, after this flush planned and encoded
    sending.open();
    await flushing;
    // The flush cleared only the mark it saw; the later one made it send again (it failed) and is still owed.
    expect(personalLayerWasLost('me')).toBe(true);
  });
});

describe('the answer of a received snapshot (nits)', () => {
  const NOTE_ENTRY = { k: NOTE, r: 1, d: 'devB', v: { at: AT, t: 'from peer' } };

  it('announces by itself after a failed answer, without waiting for an edit', async () => {
    const a = await openTab();
    const sent: string[] = [];
    let lookups = 0;
    a.setPersonalCarrier(
      carrierOf('devA', {
        findSelf: async () => (lookups++ === 0 ? null : 'self-1'),
        send: async (_k, j) => (sent.push(j), true),
      })
    );
    await a.editPersonalLayer(HIDE, { at: AT });
    await a.flushPersonalLayer();
    sent.length = 0;
    lookups = 0;
    await a.receivePersonalSnapshot('me', KEY, 'self-1', { v: 1, d: 'devB', e: [] }, 'devB');
    await turns();
    expect(sent).toHaveLength(1);
  });

  it('never answers through the carrier of another account when the session changed during the merge', async () => {
    const a = await openTab();
    const send = vi.fn(async () => true);
    const findSelf = vi.fn(async () => 'self-1');
    a.setPersonalCarrier(carrierOf('devA', { send, findSelf }));
    await a.editPersonalLayer(HIDE, { at: AT });
    await a.flushPersonalLayer();
    send.mockClear();
    findSelf.mockClear();
    // The merge changes the layer, which tells the listeners: one of them is the account switch.
    a.onPersonalLayerChanged(() => {
      session.userId = 'other';
    });
    const out = await a.receivePersonalSnapshot(
      'me',
      KEY,
      'self-1',
      { v: 1, d: 'devB', e: [NOTE_ENTRY] },
      'devB'
    );
    expect(out).toMatchObject({ answered: false });
    expect(send).not.toHaveBeenCalled();
    expect(findSelf).not.toHaveBeenCalled();
    expect(personalLayerWasLost('me')).toBe(true);
  });

  it('does not record the announcement under a session that ended after the answer', async () => {
    const a = await openTab();
    let arm = false;
    a.setPersonalCarrier(
      carrierOf('devA', {
        findSelf: async () => 'self-2',
        ensureSelf: async () => 'self-1', // the flush announces on ANOTHER thread than the answer below
        send: async () => {
          if (arm) a.setPersonalCarrier(null); // sign-out right after the answer went out
          return true;
        },
      })
    );
    await a.editPersonalLayer(HIDE, { at: AT });
    await a.flushPersonalLayer();
    arm = true;
    const out = await a.receivePersonalSnapshot(
      'me',
      KEY,
      'self-2',
      { v: 1, d: 'devB', e: [] },
      'devB'
    );
    expect(out).toMatchObject({ answered: true });
    expect((await a.loadPersisted('me', KEY)).announcedIn).toBe('self-1');
  });
});

describe('no Web Locks here (nit: a fallback is a signal)', () => {
  it('says so once, however many jobs run', async () => {
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
    const warn = vi.spyOn(console, 'warn');
    const a = await openTab();
    a.setPersonalCarrier(carrierOf('devA'));
    await a.editPersonalLayer(HIDE, { at: AT });
    await a.editPersonalLayer(NOTE, { at: AT, t: 'x' });
    await a.flushPersonalLayer();
    const said = warn.mock.calls.filter((c) => String(c.join(' ')).includes('no Web Locks'));
    expect(said).toHaveLength(1);
  });
});
