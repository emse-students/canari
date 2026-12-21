// @vitest-environment happy-dom
/**
 * The personal layer between devices. Each "device" is a (device id, sealed copy) pair swapped into the
 * one module under test; the "network" is the list of snapshots the carrier was asked to send, delivered
 * by hand to the others (in any order, twice, or never) the way the MLS pipeline would.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ userId: 'me' as string | null }));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => session.userId }));
const occ = vi.hoisted(() => ({ v: 1 }));
vi.mock('./icsParser', async (orig) => ({
  ...(await orig<typeof import('./icsParser')>()),
  get OCC_VERSION() {
    return occ.v;
  },
}));

import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { markPersonalLayerLost, personalLayerWasLost } from './personalLayerLost';
import { clearLocalDrafts } from '$lib/utils/localDraftErase';
import {
  entriesOf,
  entryKey,
  sessionIdOf,
  valueOf,
  type Layer,
  type NoteValue,
} from './personalLayer';
import { hashKey, linkFloorKey } from './personalFloors';
import {
  onPersonalNotesLostToDeletion,
  dropPersonalLayerCache,
  editPersonalLayer,
  flushPersonalLayer,
  loadPersisted,
  onPersonalLayerChanged,
  purgeOrphanedEntries,
  setPersonalClockForTests,
  receivePersonalSnapshot,
  forgetLinkEntries,
  linkEntryKeys,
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
/** How many snapshots the devices have sent, to assert an exchange costs what it should. */
const world = { sends: 0 };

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
    findSelf: async () => d.self,
    ensureSelf: async () => d.self,
    send: async (_selfKey, json) => {
      if (d.queueDown) return false;
      d.sent.push(json);
      world.sends += 1;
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
      await as(d, () => receivePersonalSnapshot('me', KEY, 'self-1', JSON.parse(json), from.id));
    }
  }
}

/** Delivers everything everywhere until nothing is in flight, and counts the rounds. */
async function settle(only?: Device[]): Promise<number> {
  let rounds = 0;
  for (;;) {
    const all = only ?? [...devices.values()];
    if (all.every((d) => d.sent.length === 0)) return rounds;
    rounds += 1;
    expect(rounds).toBeLessThan(10); // the exchange ENDS: an answer carries something new or is not sent
    for (const from of all) await deliver(from, ...all.filter((d) => d !== from));
  }
}

beforeEach(() => {
  session.userId = 'me';
  devices.clear();
  world.sends = 0;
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
        findSelf: async () => null,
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

  it("answers nobody on a thread the carrier does not confirm as the account's own", async () => {
    const a = makeDevice('devA');
    await as(a, () => editPersonalLayer(HIDE, { at: AT }));
    a.sent.length = 0;
    const during = { sent: -1, lost: false };
    const out = await as(a, async () => {
      const r = await receivePersonalSnapshot('me', KEY, 'forged-thread', {
        v: 1,
        d: 'devZ',
        e: [],
      });
      during.sent = a.sent.length;
      during.lost = personalLayerWasLost('me');
      return r;
    });
    expect(out).toMatchObject({ answered: false });
    // Nothing went out on the forged thread, and the unsent answer is owed: the flush that follows
    // announces on the confirmed thread instead.
    expect(during).toEqual({ sent: 0, lost: true });
  });
});

describe('a send-back storm', () => {
  it('ends when a peer claims a counter this build cannot read (huge, or an unknown value)', async () => {
    const a = makeDevice('devA');
    await as(a, () => editPersonalLayer(HIDE, { at: AT }));
    a.sent.length = 0;
    const storm = {
      v: 1,
      d: 'devZ',
      e: [
        { k: HIDE, r: Number.MAX_SAFE_INTEGER + 5, d: 'devZ', v: { at: AT } },
        { k: NOTE, r: 4, d: 'devZ', v: { weird: true } },
      ],
    };
    const out = await as(a, () => receivePersonalSnapshot('me', KEY, 'self-1', storm));
    expect(out).toMatchObject({ answered: false });
    expect(a.sent).toEqual([]);
  });

  it('terminates with two devices holding entries each other cannot read', async () => {
    const a = makeDevice('devA');
    const b = makeDevice('devB');
    await as(a, () => editPersonalLayer(HIDE, { at: AT }));
    await as(b, () => editPersonalLayer(NOTE, { at: AT, t: 'b' }));
    // B's build wrote a value A cannot parse: it arrives as a bare claim.
    const odd = JSON.stringify({
      v: 1,
      d: 'devB',
      e: [{ k: HIDE, r: 7, d: 'devB', v: { future: 1 } }],
    });
    await as(a, () => receivePersonalSnapshot('me', KEY, 'self-1', JSON.parse(odd)));
    await settle();
    await as(b, () => receivePersonalSnapshot('me', KEY, 'self-1', JSON.parse(odd)));
    await settle();
    expect(await noteText(a)).toBe('b');
  });
});

describe('a copy that cannot be read or opened now', () => {
  it('is never read as empty nor written over while the key cannot be held (unreadable)', async () => {
    const a = makeDevice('devA');
    await as(a, () => editPersonalLayer(HIDE, { at: AT }));
    const key = Object.keys(a.storage)[0];
    const before = a.storage[key];
    // A device key that is not valid base64 cannot be held: the cipher refuses it outright.
    const out = await as(a, async () => {
      setPersonalCarrier({
        deviceId: 'devA',
        deviceKey: () => '!not-a-key!',
        findSelf: async () => 'self-1',
        ensureSelf: async () => 'self-1',
        send: async () => true,
      });
      const edit = await editPersonalLayer(NOTE, { at: AT, t: 'x' });
      const got = await receivePersonalSnapshot('me', '!not-a-key!', 'self-1', {
        v: 1,
        d: 'devZ',
        e: [],
      });
      return { edit, got, lost: personalLayerWasLost('me') };
    });
    expect(out.edit).toEqual({ ok: false, reason: 'not_kept' });
    expect(out.got).toHaveProperty('refused');
    expect(out.lost).toBe(true); // the dropped snapshot is asked for again
    expect(a.storage[key]).toBe(before);
    // With the key back, the layer is intact.
    expect((await layerOf(a)).size).toBe(1);
  });

  it('has a way out when it will not open: aside, empty, and the peers are asked', async () => {
    const a = makeDevice('devA');
    const b = makeDevice('devB');
    await as(a, () => editPersonalLayer(HIDE, { at: AT }));
    await settle();
    await as(b, () => editPersonalLayer(NOTE, { at: AT, t: 'kept by B' }));
    await settle();
    // A's copy is sealed under another key (a PIN change whose re-seal failed).
    const key = Object.keys(a.storage).find((k) => k.endsWith(':layer'))!;
    const sealedBefore = a.storage[key];
    const wrong = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
    await as(a, async () => {
      setPersonalCarrier({
        deviceId: 'devA',
        deviceKey: () => wrong,
        findSelf: async () => 'self-1',
        ensureSelf: async () => 'self-1',
        send: async (_k, json) => (a.sent.push(json), true),
      });
      // The layer starts empty and the device is usable again at once.
      expect((await editPersonalLayer(NOTE, { at: AT, t: 'new on A' })).ok).toBe(true);
    });
    expect(a.storage[key]).not.toBe(sealedBefore);
    const parked = Object.entries(a.storage).find(([k]) => k.endsWith(':parked-1'));
    expect(parked?.[1]).toBe(sealedBefore);
  });

  it('announces after a restart with an empty layer, so a peer restores what it holds', async () => {
    const a = makeDevice('devA');
    const b = makeDevice('devB');
    await as(b, () => editPersonalLayer(HIDE, { at: AT }));
    await settle();
    // A lost its copy entirely (nothing there): it announces on the section's opening, B answers.
    await as(a, () => flushPersonalLayer({ announce: true }));
    await settle();
    expect(await stateOf(a)).toBe(await stateOf(b));
  });
});

describe('a dropped snapshot is asked for again', () => {
  it('announces at the next flush once marked lost, and clears the mark when sent', async () => {
    const a = makeDevice('devA');
    await as(a, () => flushPersonalLayer({ announce: true }));
    a.sent.length = 0;
    await as(a, async () => {
      markPersonalLayerLost('me');
      await flushPersonalLayer();
    });
    expect(a.sent).toHaveLength(1);
    expect(personalLayerWasLost('me')).toBe(false);
  });

  it('announces nothing when nothing was lost and the thread is already announced', async () => {
    const a = makeDevice('devA');
    await as(a, () => flushPersonalLayer({ announce: true }));
    a.sent.length = 0;
    await as(a, () => flushPersonalLayer());
    expect(a.sent).toEqual([]);
  });
});

describe('the carrier arriving after the screen (cold start)', () => {
  it('tells the screens so they load the layer once the device key is there', async () => {
    const a = makeDevice('devA');
    await as(a, () => editPersonalLayer(HIDE, { at: AT }));
    resetPersonalLayerSyncForTests();
    const heard: string[] = [];
    const off = onPersonalLayerChanged((u) => heard.push(u));
    setPersonalCarrier({
      deviceId: 'devA',
      deviceKey: () => KEY,
      findSelf: async () => 'self-1',
      ensureSelf: async () => 'self-1',
      send: async () => true,
    });
    off();
    expect(heard).toEqual(['me']);
  });
});

describe('the purge of an entry the school removed', () => {
  const read = (events: unknown[]) =>
    ({
      from: '2026-10-01T00:00:00.000Z',
      to: '2027-06-01T00:00:00.000Z',
      links: [{ linkId: 'l1', status: 'ok', truncated: false, skipped: 0, unsupported: 0, events }],
    }) as any;
  const E = (uid: string) => ({
    uid,
    occ: 't1',
    title: 't',
    start: AT,
    end: AT,
    allDay: false,
    room: null,
    description: null,
    teacher: null,
  });
  const known = new Set(['l1']);
  /** A read that lacks the session; `state` names what ELSE the export says that day (a lesson that changed). */
  const gone = (state: string) => read([E('other'), E(`lesson-${state}`)]);
  let now = Date.parse('2026-12-01T10:00:00Z');
  beforeEach(() => {
    now = Date.parse('2026-12-01T10:00:00Z');
    setPersonalClockForTests(() => now);
  });
  afterEach(() => setPersonalClockForTests());

  it('needs two reads of DIFFERENT states of the file', async () => {
    const a = makeDevice('devA');
    await as(a, () => editPersonalLayer(NOTE, { at: AT, t: 'n', o: 1 }));
    expect(await as(a, () => purgeOrphanedEntries(gone('F1'), known))).toBe(0);
    expect(await as(a, () => purgeOrphanedEntries(gone('F2'), known))).toBe(1);
  });

  it('purges nothing when the same lessons are read twice, across midnight and across days (stamps never count)', async () => {
    const a = makeDevice('devA');
    await as(a, () => editPersonalLayer(NOTE, { at: AT, t: 'n', o: 1 }));
    expect(await as(a, () => purgeOrphanedEntries(gone('F1'), known))).toBe(0);
    now = Date.parse('2026-12-01T23:59:00Z');
    expect(await as(a, () => purgeOrphanedEntries(gone('F1'), known))).toBe(0);
    now = Date.parse('2026-12-02T00:01:00Z'); // past 00:00 UTC, the file unchanged
    expect(await as(a, () => purgeOrphanedEntries(gone('F1'), known))).toBe(0);
    now = Date.parse('2026-12-09T09:00:00Z');
    expect(await as(a, () => purgeOrphanedEntries(gone('F1'), known))).toBe(0);
    expect(await noteText(a)).toBe('n');
  });

  it('never purges an entry stamped under another derivation version', async () => {
    const a = makeDevice('devA');
    await as(a, () => editPersonalLayer(NOTE, { at: AT, t: 'n', o: 0 }));
    for (const id of ['F1', 'F2', 'F3']) {
      expect(await as(a, () => purgeOrphanedEntries(gone(id), known))).toBe(0);
    }
    expect(await noteText(a)).toBe('n');
  });
});

describe('a copy that will not open is parked, never over an earlier parked copy', () => {
  const wrongKey = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
  const underWrongKey = async (a: Device) =>
    as(a, async () => {
      setPersonalCarrier({
        deviceId: 'devA',
        deviceKey: () => wrongKey,
        findSelf: async () => 'self-1',
        ensureSelf: async () => 'self-1',
        send: async () => true,
      });
      return editPersonalLayer(NOTE, { at: AT, t: 'later' });
    });

  it('uses the next free slot and leaves the earlier one as it was', async () => {
    const a = makeDevice('devA');
    await as(a, () => editPersonalLayer(HIDE, { at: AT }));
    const key = Object.keys(a.storage).find((k) => k.endsWith(':layer'))!;
    const sealed = a.storage[key];
    a.storage[key.replace(':layer', ':parked-1')] = 'EARLIER';
    expect((await underWrongKey(a)).ok).toBe(true);
    expect(a.storage[key.replace(':layer', ':parked-1')]).toBe('EARLIER');
    expect(a.storage[key.replace(':layer', ':parked-2')]).toBe(sealed);
  });

  it('writes nothing over the copy once every slot is taken (unreadable)', async () => {
    const a = makeDevice('devA');
    await as(a, () => editPersonalLayer(HIDE, { at: AT }));
    const key = Object.keys(a.storage).find((k) => k.endsWith(':layer'))!;
    const sealed = a.storage[key];
    for (const n of [1, 2, 3]) a.storage[key.replace(':layer', ':parked-' + n)] = 'P' + n;
    expect(await underWrongKey(a)).toEqual({ ok: false, reason: 'not_kept' });
    expect(a.storage[key]).toBe(sealed);
  });
});

describe('the layer is bounded by age, notes excepted', () => {
  it('drops a hide past the window at the next pass, and keeps a note for ever', async () => {
    const a = makeDevice('devA');
    setPersonalClockForTests(() => Date.parse('2026-12-21T10:00:00Z'));
    try {
      await as(a, () => editPersonalLayer(HIDE, { at: AT }));
      await as(a, () => editPersonalLayer(NOTE, { at: AT, t: 'kept' }));
      setPersonalClockForTests(() => Date.parse('2027-06-21T10:00:00Z'));
      const later = entryKey('h', sessionIdOf('l1', 'u1', 't2')!);
      await as(a, () => editPersonalLayer(later, { at: '2027-06-22T08:00:00.000Z' }));
      const layer = await layerOf(a);
      expect(layer.has(HIDE)).toBe(false); // the hide aged out
      expect(valueOf<NoteValue>(layer, NOTE)?.t).toBe('kept'); // the note did not
      expect(layer.has(later)).toBe(true);
    } finally {
      setPersonalClockForTests();
    }
  });

  it('refuses, visibly, a hide on a lesson before the edge', async () => {
    const a = makeDevice('devA');
    setPersonalClockForTests(() => Date.parse('2027-06-21T10:00:00Z'));
    try {
      expect(await as(a, () => editPersonalLayer(HIDE, { at: AT }))).toEqual({
        ok: false,
        reason: 'past',
      });
      expect((await as(a, () => editPersonalLayer(NOTE, { at: AT, t: 'ok' }))).ok).toBe(true);
    } finally {
      setPersonalClockForTests();
    }
  });
});

describe('the lock is held only around the sealed copy, never across the network', () => {
  it('lets an edit complete while a send is pending, and sends it next', async () => {
    const a = makeDevice('devA');
    await as(a, async () => {
      const sent: string[] = [];
      let release: (ok: boolean) => void = () => {};
      const pending = new Promise<boolean>((r) => {
        release = r;
      });
      let sendStarted: () => void = () => {};
      const started = new Promise<void>((r) => {
        sendStarted = r;
      });
      let first = true;
      setPersonalCarrier({
        deviceId: 'devA',
        deviceKey: () => KEY,
        findSelf: async () => 'self-1',
        ensureSelf: async () => 'self-1',
        send: (_k, json) => {
          sent.push(json);
          if (!first) return Promise.resolve(true);
          first = false;
          sendStarted();
          return pending;
        },
      });
      await editPersonalLayer(HIDE, { at: AT }); // starts a flush whose send stays pending
      await started; // the send is now awaiting `pending`
      // If the lock were held across the send this would never settle: the race below would hang
      // (a failing test), where a free lock lets the edit win at once. `pending` only resolves on release.
      const winner = await Promise.race([
        editPersonalLayer(NOTE, { at: AT, t: 'while sending' }).then(() => 'edit'),
        pending.then(() => 'send'),
      ]);
      expect(winner).toBe('edit');
      release(true);
      await flushPersonalLayer();
      // The first snapshot did not cover the note: the layer stays owed and goes out again.
      expect(sent.length).toBeGreaterThanOrEqual(2);
      expect(sent[sent.length - 1]).toContain('while sending');
      expect((await loadPersisted('me', KEY)).dirty).toBe(false);
    });
  });

  it('serialises the sends: an answer waits for a pending flush and encodes the layer as it is then', async () => {
    const a = makeDevice('devA');
    await as(a, async () => {
      const sent: string[] = [];
      let release: (ok: boolean) => void = () => {};
      const pending = new Promise<boolean>((r) => {
        release = r;
      });
      let sendStarted: () => void = () => {};
      const started = new Promise<void>((r) => {
        sendStarted = r;
      });
      let first = true;
      setPersonalCarrier({
        deviceId: 'devA',
        deviceKey: () => KEY,
        findSelf: async () => 'self-1',
        ensureSelf: async () => 'self-1',
        send: (_k, json) => {
          sent.push(json);
          if (!first) return Promise.resolve(true);
          first = false;
          sendStarted();
          return pending;
        },
      });
      await editPersonalLayer(HIDE, { at: AT }); // flush 1: encodes L1, its enqueue stays pending
      await started;
      await editPersonalLayer(NOTE, { at: AT, t: 'newer' }); // L2
      // A peer that lacks everything: this device owes an ANSWER, encoded from L2.
      const answering = receivePersonalSnapshot(
        'me',
        KEY,
        'self-1',
        { v: 1, d: 'devB', e: [] },
        'devB'
      );
      // Several turns of the event loop (zero-delay), enough for any send that was going to start.
      for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
      // The answer has NOT reached the carrier before the pending one: an older snapshot can never
      // be enqueued after (and so supersede) a newer one.
      expect(sent).toHaveLength(1);
      release(true);
      await answering;
      await flushPersonalLayer();
      expect(sent.length).toBeGreaterThanOrEqual(2);
      expect(sent[1]).toContain('newer');
      expect(sent[sent.length - 1]).toContain('newer');
    });
  });
});

describe('a deleted note is a floor, and floors are never released', () => {
  const H = hashKey(NOTE);
  const floorsOf = async (d: Device) =>
    as(d, async () => Object.keys((await loadPersisted('me', KEY)).floors));
  const note = (d: Device, t: string) => as(d, () => editPersonalLayer(NOTE, { at: AT, t }));
  const remove = (d: Device) => as(d, () => editPersonalLayer(NOTE, null));
  const sendsDuring = async (job: () => Promise<unknown>): Promise<number> => {
    const before = world.sends;
    await job();
    return world.sends - before;
  };
  const allEqual = async (...ds: Device[]) => {
    const states = await Promise.all(ds.map(stateOf));
    const floors = await Promise.all(ds.map(floorsOf));
    for (const x of states) expect(x).toBe(states[0]);
    for (const x of floors) expect(x).toEqual(floors[0]);
  };

  it('two devices: the deletion is ONE send, answered by nobody, and the states are equal', async () => {
    const a = makeDevice('devA');
    const b = makeDevice('devB');
    await note(a, 'hello');
    await settle();
    expect(await noteText(b)).toBe('hello');
    const sends = await sendsDuring(async () => {
      await remove(a);
      await settle();
    });
    expect(sends).toBe(1);
    expect(await noteText(a)).toBeNull();
    expect(await noteText(b)).toBeNull();
    expect(await floorsOf(b)).toEqual([H]);
    await allEqual(a, b);
    expect(await sendsDuring(settle)).toBe(0);
  });

  it('three devices: still one send, and a duplicated or reversed delivery ends with equal states', async () => {
    const a = makeDevice('devA');
    const b = makeDevice('devB');
    const c = makeDevice('devC');
    await note(a, 'hello');
    await settle();
    const sends = await sendsDuring(async () => {
      await remove(a);
      await settle();
    });
    expect(sends).toBe(1);
    await allEqual(a, b, c);
    // Again, with every snapshot delivered twice and the last device first.
    await note(a, 'again');
    await settle();
    const before = world.sends;
    await remove(a);
    let rounds = 0;
    for (;;) {
      const all = [a, b, c];
      if (all.every((d) => d.sent.length === 0)) break;
      rounds += 1;
      expect(rounds).toBeLessThan(10);
      for (const from of [c, b, a]) {
        for (const json of from.sent.splice(0)) {
          for (const to of all.filter((d) => d !== from)) {
            for (let i = 0; i < 2; i += 1) {
              await as(to, () =>
                receivePersonalSnapshot('me', KEY, 'self-1', JSON.parse(json), from.id)
              );
            }
          }
        }
      }
    }
    expect(world.sends - before).toBe(1);
    await allEqual(a, b, c);
    expect(await noteText(c)).toBeNull();
  });

  it('a device that comes back with the note live, or arrives fresh and writes on the key, cannot resurrect it', async () => {
    const a = makeDevice('devA');
    const b = makeDevice('devB');
    const c = makeDevice('devC');
    await note(a, 'hello');
    await settle();
    await remove(a);
    await settle([a, b]); // C was offline and holds it live
    const M = entryKey('n', sessionIdOf('l1', 'u2', 't2')!);
    c.queueDown = true;
    await as(c, () => editPersonalLayer(M, { at: AT, t: 'offline note' }));
    c.queueDown = false;
    // C is back and announces its snapshot: the deleted note live, and a note of its own unrelated to it.
    const before = world.sends;
    await as(c, () => flushPersonalLayer({ announce: true }));
    // D arrives FRESH (a new enrolment) and writes r=1 on the deleted key before it has heard anything.
    const d = makeDevice('devD');
    await note(d, 'written by a device that never saw the deletion');
    await as(d, () => flushPersonalLayer({ announce: true }));
    await settle();
    for (const x of [a, b, c, d]) {
      expect((await layerOf(x)).has(NOTE)).toBe(false); // never resurrected
      expect(valueOf<NoteValue>(await layerOf(x), M)?.t).toBe('offline note'); // never dropped
    }
    await allEqual(a, b, c, d);
    // C's and D's announcements and D's own write, each answered once by every device that held more:
    // it ENDS, and costs exactly this many sends.
    expect(world.sends - before).toBe(13);
    expect(await sendsDuring(settle)).toBe(0);
  });

  it('a deliberate delete of a note the deleter had seen tells the writer nothing', async () => {
    const a = makeDevice('devA');
    const b = makeDevice('devB');
    await note(a, 'mine');
    await settle();
    await remove(b);
    const told: number[] = [];
    const off = onPersonalNotesLostToDeletion((n) => told.push(n));
    await deliver(b, a);
    off();
    expect(told).toEqual([]);
    expect(await noteText(a)).toBeNull();
  });

  it('tells the writer once when the delete won a tie against an edit it never saw', async () => {
    const a = makeDevice('devA');
    const b = makeDevice('devB');
    await note(a, 'mine');
    await settle();
    await remove(b); // B saw the counter k: its floor is k+1
    await note(a, 'edited meanwhile'); // A's edit is at k+1, equal to the floor
    const told: number[] = [];
    const off = onPersonalNotesLostToDeletion((n) => told.push(n));
    await deliver(b, a);
    off();
    expect(told).toEqual([1]);
    expect(await noteText(a)).toBeNull();
  });

  it('two devices past the floor cap hold equal floors and send nothing more than the one edit', async () => {
    const a = makeDevice('devA');
    const b = makeDevice('devB');
    const wire: Record<string, number> = {};
    for (let i = 0; i < 5003; i++) wire[i.toString(16).padStart(16, '0')] = 1 + (i % 7);
    for (const d of [a, b]) {
      await as(d, () =>
        receivePersonalSnapshot('me', KEY, 'self-1', { v: 1, d: 'devZ', e: [], f: wire }, 'devZ')
      );
    }
    const before = world.sends;
    await note(a, 'after the cap');
    await settle();
    expect(world.sends - before).toBe(1);
    expect(await floorsOf(a)).toEqual(await floorsOf(b));
    expect(await noteText(b)).toBe('after the cap');
  });

  it('a join past the cap keeps the highest floors and ACCUSES it, never silently', async () => {
    const a = makeDevice('devA');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const wire: Record<string, number> = {};
    for (let i = 0; i < 5003; i++) wire[i.toString(16).padStart(16, '0')] = 1;
    await as(a, () =>
      receivePersonalSnapshot('me', KEY, 'self-1', { v: 1, d: 'devZ', e: [], f: wire }, 'devZ')
    );
    expect(Object.keys((await as(a, () => loadPersisted('me', KEY))).floors)).toHaveLength(5000);
    expect(err.mock.calls.some((c) => String(c[0]).includes('3 floors past the cap'))).toBe(true);
  });

  it('refuses a snapshot that names no device or another than the one that sent the frame', async () => {
    const a = makeDevice('devA');
    const none = await as(a, () => receivePersonalSnapshot('me', KEY, 'self-1', { v: 1, e: [] }));
    expect(none).toEqual({ refused: 'a snapshot that names no device' });
    const forged = await as(a, () =>
      receivePersonalSnapshot('me', KEY, 'self-1', { v: 1, d: 'devB', e: [] }, 'devX')
    );
    expect(forged).toHaveProperty('refused');
  });
});

describe('removing a link deletes its notes and hides, as the one explicit way', () => {
  it('deletes the entries of that link only, and they reach the other devices as deletions', async () => {
    const a = makeDevice('devA');
    const other = entryKey('n', sessionIdOf('l2', 'u9', 't9')!);
    await as(a, async () => {
      await editPersonalLayer(NOTE, { at: AT, t: 'on l1' });
      await editPersonalLayer(HIDE, { at: AT });
      await editPersonalLayer(other, { at: AT, t: 'on l2' });
      const announced = await linkEntryKeys('l1');
      expect(announced?.sort()).toEqual([HIDE, NOTE].sort());
      expect(await forgetLinkEntries('l1', announced)).toEqual({ ok: true, n: 2 });
    });
    const layer = await layerOf(a);
    expect(layer.has(NOTE)).toBe(false);
    expect(layer.has(HIDE)).toBe(false);
    expect(valueOf<NoteValue>(layer, other)?.t).toBe('on l2');
  });

  it('a note another device wrote on the removed link and syncs late is dropped on arrival', async () => {
    const a = makeDevice('devA');
    await as(a, async () => {
      await editPersonalLayer(NOTE, { at: AT, t: 'on l1' });
      await forgetLinkEntries('l1', await linkEntryKeys('l1'));
    });
    const late = { v: 1, d: 'devB', e: [{ k: NOTE, r: 9, d: 'devB', v: { at: AT, t: 'late' } }] };
    await as(a, () => receivePersonalSnapshot('me', KEY, 'self-1', late, 'devB'));
    expect((await layerOf(a)).has(NOTE)).toBe(false);
    const floors = (await as(a, () => loadPersisted('me', KEY))).floors;
    expect(Object.keys(floors)).toContain(hashKey(linkFloorKey('l1')));
  });

  it('refuses the removal at the floors cap, and a locked session, writing nothing', async () => {
    const a = makeDevice('devA');
    const wire: Record<string, number> = {};
    for (let i = 0; i < 5000; i++) wire[i.toString(16).padStart(16, '0')] = 1;
    await as(a, async () => {
      await editPersonalLayer(NOTE, { at: AT, t: 'on l1' });
      await receivePersonalSnapshot(
        'me',
        KEY,
        'self-1',
        { v: 1, d: 'devZ', e: [], f: wire },
        'devZ'
      );
      expect(await forgetLinkEntries('l1', await linkEntryKeys('l1'))).toEqual({
        ok: false,
        reason: 'floors_full',
      });
    });
    expect((await layerOf(a)).has(NOTE)).toBe(true);
    resetPersonalLayerSyncForTests();
    expect(await forgetLinkEntries('l1', [])).toEqual({ ok: false, reason: 'locked' });
  });

  it('deletes nothing when nothing was announced (the layer could not be read at the confirmation)', async () => {
    const a = makeDevice('devA');
    await as(a, async () => {
      await editPersonalLayer(NOTE, { at: AT, t: 'on l1' });
      expect(await forgetLinkEntries('l1', null)).toEqual({ ok: false, reason: 'unreadable' });
    });
    expect(valueOf<NoteValue>(await layerOf(a), NOTE)?.t).toBe('on l1');
  });
});

describe('a copy written in a format this build does not read', () => {
  it('is left untouched: not parked, not written over, the layer unreadable here', async () => {
    const a = makeDevice('devA');
    await as(a, () => editPersonalLayer(HIDE, { at: AT }));
    const key = Object.keys(a.storage).find((k) => k.endsWith(':layer'))!;
    const { sealedDraftStore } = await import('$lib/utils/sealedDraftStore');
    const { ACCOUNT_KEY: AK } = await import('$lib/utils/accountLocalKeys');
    const other = sealedDraftStore({
      keyOf: AK.timetablePersonal,
      label: 'calendrier personal layer',
      unopenable: 'park',
    });
    let after = '';
    const out = await as(a, async () => {
      expect(await other.write('me', KEY, 'layer', 'layer', { v: 2, e: [], dirty: false })).toBe(
        'written'
      );
      after = localStorage.getItem(key)!;
      dropPersonalLayerCache();
      const dbg = await loadPersisted('me', KEY);
      expect(dbg.status).toBe('unreadable');
      const edit = await editPersonalLayer(NOTE, { at: AT, t: 'x' });
      return { edit, parked: Object.keys(localStorage).filter((k) => k.includes('parked')) };
    });
    expect(out.edit).toEqual({ ok: false, reason: 'not_kept' });
    expect(out.parked).toEqual([]);
    expect(a.storage[key]).toBe(after);
  });
});
