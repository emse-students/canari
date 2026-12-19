// @vitest-environment happy-dom
/**
 * The personal layer between devices. Each "device" is a (device id, sealed copy) pair swapped into the
 * one module under test; the "network" is the list of snapshots the carrier was asked to send, delivered
 * by hand to the others (in any order, twice, or never) the way the MLS pipeline would.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ userId: 'me' as string | null }));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => session.userId }));

import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { clearLocalDrafts } from '$lib/utils/localDraftErase';
import {
  entriesOf,
  entryKey,
  sessionIdOf,
  valueOf,
  type Layer,
  type NoteValue,
} from './personalLayer';
import {
  dropPersonalLayerCache,
  editPersonalLayer,
  flushPersonalLayer,
  loadPersisted,
  receivePersonalSnapshot,
  resetPersonalLayerSyncForTests,
  setPersonalCarrier,
} from './personalLayerSync';

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const AT = '2026-12-21T08:00:00.000Z';
const NOTE = entryKey('n', sessionIdOf('l1', 'u1', 't1')!);
const HIDE = entryKey('h', sessionIdOf('l1', 'u1', 't1')!);

interface Device {
  id: string;
  storage: Record<string, string>;
  /** The self thread this device holds, or null while it has none yet. */
  self: string | null;
  sent: string[];
  /** The queue refuses the next sends when true. */
  queueDown: boolean;
}

const devices = new Map<string, Device>();

function makeDevice(id: string, self: string | null = 'self-1'): Device {
  const d: Device = { id, storage: {}, self, sent: [], queueDown: false };
  devices.set(id, d);
  return d;
}

/** Runs `job` as device `d`: its sealed copy in localStorage, its carrier registered. */
async function as<T>(d: Device, job: () => Promise<T>): Promise<T> {
  dropPersonalLayerCache();
  localStorage.clear();
  for (const [k, v] of Object.entries(d.storage)) localStorage.setItem(k, v);
  setPersonalCarrier({
    deviceId: d.id,
    deviceKey: () => KEY,
    findSelf: () => d.self,
    ensureSelf: async () => d.self,
    send: async (_selfKey, json) => {
      if (d.queueDown) return false;
      d.sent.push(json);
      return true;
    },
  });
  try {
    return await job();
  } finally {
    await flushPersonalLayer();
    d.storage = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      d.storage[k] = localStorage.getItem(k)!;
    }
  }
}

const layerOf = (d: Device): Promise<Layer> =>
  as(d, async () => (await loadPersisted('me', KEY)).layer);
const stateOf = async (d: Device) => JSON.stringify(entriesOf(await layerOf(d)));
const noteText = async (d: Device) => valueOf<NoteValue>(await layerOf(d), NOTE)?.t ?? null;

/** Hands every unsent snapshot of `from` to each of `to` (the thread reaches every other device). */
async function deliver(from: Device, ...to: Device[]): Promise<void> {
  const batch = from.sent.splice(0);
  for (const json of batch) {
    for (const d of to) {
      await as(d, () => receivePersonalSnapshot('me', KEY, 'self-1', JSON.parse(json)));
    }
  }
}

/** Delivers everything everywhere until nothing is in flight, and counts the rounds. */
async function settle(): Promise<number> {
  let rounds = 0;
  for (;;) {
    const all = [...devices.values()];
    if (all.every((d) => d.sent.length === 0)) return rounds;
    rounds += 1;
    expect(rounds).toBeLessThan(10); // the exchange ENDS: an answer carries something new or is not sent
    for (const from of all) await deliver(from, ...all.filter((d) => d !== from));
  }
}

beforeEach(() => {
  session.userId = 'me';
  devices.clear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  resetPersonalLayerSyncForTests();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('a local edit', () => {
  it('is sealed first and kept even when the account has no self thread yet, then told once it has one', async () => {
    const a = makeDevice('devA', null);
    const edit = await as(a, () =>
      editPersonalLayer(NOTE, { at: AT, t: 'apporter la calculatrice' })
    );
    expect(edit.ok).toBe(true);
    expect(a.sent).toEqual([]);
    expect((await loadPersistedOf(a)).dirty).toBe(true);

    a.self = 'self-1'; // the thread arrives (or is created) later
    await as(a, () => flushPersonalLayer());
    expect(a.sent).toHaveLength(1);
    const persisted = await loadPersistedOf(a);
    expect(persisted.dirty).toBe(false);
    expect(persisted.announcedIn).toBe('self-1');
  });

  it('stays owed when the queue refuses the snapshot, and goes at the next flush', async () => {
    const a = makeDevice('devA');
    a.queueDown = true;
    await as(a, () => editPersonalLayer(HIDE, { at: AT }));
    expect(a.sent).toEqual([]);
    expect((await loadPersistedOf(a)).dirty).toBe(true);
    a.queueDown = false;
    await as(a, () => flushPersonalLayer());
    expect(a.sent).toHaveLength(1);
  });

  it('is never kept in clear on the device', async () => {
    const a = makeDevice('devA');
    await as(a, () => editPersonalLayer(NOTE, { at: AT, t: 'secret reminder' }));
    expect(Object.values(a.storage).join('')).not.toContain('secret reminder');
    expect(
      Object.keys(a.storage).every((k) => k.startsWith(ACCOUNT_KEY.timetablePersonal('me', '')))
    ).toBe(true);
  });

  it('survives an expired session and goes with a sign-out someone chose', async () => {
    const a = makeDevice('devA');
    await as(a, () => editPersonalLayer(HIDE, { at: AT }));
    await as(a, async () => {
      clearLocalDrafts({ keepOwedMail: true });
      expect((await loadPersisted('me', KEY)).layer.size).toBe(1);
      clearLocalDrafts();
      dropPersonalLayerCache();
      expect((await loadPersisted('me', KEY)).layer.size).toBe(0);
    });
  });
});

async function loadPersistedOf(d: Device) {
  return as(d, () => loadPersisted('me', KEY));
}

describe('two and three devices', () => {
  it('carries a change to the other device, which has nothing to add and so says nothing', async () => {
    const a = makeDevice('devA');
    const b = makeDevice('devB');
    await as(a, () => editPersonalLayer(NOTE, { at: AT, t: 'note A' }));
    expect(await settle()).toBe(1);
    expect(await noteText(b)).toBe('note A');
    expect(b.sent).toEqual([]);
  });

  it('brings a NEW device up to date from its bare announcement, with no ask frame', async () => {
    const a = makeDevice('devA');
    await as(a, () => editPersonalLayer(NOTE, { at: AT, t: 'note A' }));
    await as(a, () => editPersonalLayer(HIDE, { at: AT }));
    await settle();
    const c = makeDevice('devC'); // joined later, cannot read the past frames
    expect(await noteText(c)).toBeNull();
    await as(c, () => flushPersonalLayer({ announce: true }));
    expect(c.sent).toHaveLength(1);
    await settle();
    expect(await noteText(c)).toBe('note A');
    expect(await stateOf(c)).toBe(await stateOf(a));
  });

  it('announces nothing for an account that does not use the section, and nothing twice per thread', async () => {
    const a = makeDevice('devA');
    await as(a, () => flushPersonalLayer());
    expect(a.sent).toEqual([]);
    await as(a, () => flushPersonalLayer({ announce: true }));
    await as(a, () => flushPersonalLayer({ announce: true }));
    expect(a.sent).toHaveLength(1);
  });

  it('never creates the self thread to announce, only to tell a change', async () => {
    const a = makeDevice('devA', null);
    const ensure = vi.fn(async () => 'self-1');
    await as(a, async () => {
      setPersonalCarrier({
        deviceId: 'devA',
        deviceKey: () => KEY,
        findSelf: () => null,
        ensureSelf: ensure,
        send: async () => true,
      });
      await flushPersonalLayer({ announce: true });
    });
    expect(ensure).not.toHaveBeenCalled();
  });

  it('converges concurrent edits of the same note on every device, whatever the delivery order', async () => {
    const a = makeDevice('devA');
    const b = makeDevice('devB');
    const c = makeDevice('devC');
    await as(a, () => editPersonalLayer(NOTE, { at: AT, t: 'from A' }));
    await as(b, () => editPersonalLayer(NOTE, { at: AT, t: 'from B' }));
    await as(c, () => editPersonalLayer(HIDE, { at: AT }));
    // Delivered backwards, and A's snapshot delivered twice.
    await deliver(c, b);
    await deliver(b, a);
    await deliver(a, c);
    const again = a.sent.slice();
    await settle();
    for (const json of again)
      await as(b, () => receivePersonalSnapshot('me', KEY, 'self-1', JSON.parse(json)));
    await settle();
    const [sa, sb, sc] = [await stateOf(a), await stateOf(b), await stateOf(c)];
    expect(sa).toBe(sb);
    expect(sb).toBe(sc);
    expect(await noteText(a)).toBe('from B'); // greater device id on an equal counter
    expect(valueOf(await layerOf(a), HIDE)).not.toBeNull();
  });

  it('lets an edit made after seeing another win over it, and a deletion travel', async () => {
    const a = makeDevice('devA');
    const b = makeDevice('devB');
    await as(a, () => editPersonalLayer(NOTE, { at: AT, t: 'first' }));
    await settle();
    await as(b, () => editPersonalLayer(NOTE, { at: AT, t: 'second' })); // B saw A's: r = 2
    await settle();
    expect(await noteText(a)).toBe('second');
    await as(a, () => editPersonalLayer(NOTE, null));
    await settle();
    expect(await noteText(b)).toBeNull();
  });
});

describe('what a device refuses', () => {
  it('reads no snapshot of another format and keeps what it holds', async () => {
    const a = makeDevice('devA');
    await as(a, () => editPersonalLayer(HIDE, { at: AT }));
    const outcome = await as(a, () =>
      receivePersonalSnapshot('me', KEY, 'self-1', { v: 9, e: [] })
    );
    expect(outcome).toEqual({ refused: expect.stringContaining('format') });
    expect((await layerOf(a)).size).toBe(1);
  });

  it('writes nothing over a copy that will not open', async () => {
    const a = makeDevice('devA');
    await as(a, () => editPersonalLayer(HIDE, { at: AT }));
    const key = Object.keys(a.storage)[0];
    const parked = a.storage[key];
    const outcome = await as(a, async () => {
      const wrong = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
      setPersonalCarrier({
        deviceId: 'devA',
        deviceKey: () => wrong,
        findSelf: () => 'self-1',
        ensureSelf: async () => 'self-1',
        send: async () => true,
      });
      return editPersonalLayer(NOTE, { at: AT, t: 'x' });
    });
    expect(outcome).toEqual({ ok: false, reason: 'not_kept' });
    expect(a.storage[key]).toBe(parked);
  });
});
