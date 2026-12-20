/**
 * THE PERSONAL LAYER ON THIS DEVICE AND BETWEEN THE MEMBER'S DEVICES (owner, 2026-12-19; decision
 * `docs/wiki/decisions/2026-12-19/calendrier-personal-layer-in-mes-notes.md`).
 *
 * Not reactive and not Svelte: the MLS pipeline (the receiving half) and the screen's store
 * (`personalLayerStore.svelte.ts`) both use it. It owns three things.
 *
 * 1. THE SEALED COPY. The layer, plus a few facts about its sync, is kept sealed under the device key
 *    (`sealedDraftStore`, one slot). Every read-modify-write runs ONE AT A TIME on this document and,
 *    through a Web Lock, across the tabs of the browser; a memory copy is trusted only while the sealed
 *    entry is byte-for-byte the one it came from. A copy that cannot be EXAMINED now (no device key, the
 *    cipher down) is never read as empty and never written over; a copy that will not OPEN is moved
 *    aside and the layer starts empty, then asks its peers ({@link openPersisted}).
 * 2. THE FRAME. `calendar_personal` carries a FULL SNAPSHOT on the account's own "Mes notes" thread. A
 *    receiver merges ({@link mergeEntries}), keeps what it merged, and ANSWERS with its own snapshot
 *    only when it holds something the sender's CLAIMS lack ({@link holdsNewerThan}). A device that has
 *    just joined, or dropped a frame, announces its snapshot and every device holding more answers. No
 *    ask frame, no join detection, no clock.
 * 3. THE CARRIER. The chat host registers how to reach "Mes notes" ({@link setPersonalCarrier}); this
 *    module never imports the chat singleton, and the host confirms from the group's own MLS members that
 *    a thread is the account's alone before it answers with one.
 *
 * THE SELF GROUP MAY NOT EXIST YET. A local edit is ALWAYS written to the sealed copy first and marked
 * `dirty`. {@link flushPersonalLayer} then asks the carrier for the self thread (created silently, or
 * `arriving` while another device's Welcome has not reached this one). Only an ENQUEUED snapshot clears
 * `dirty`; until then the next flush tries again. Nothing waits on a timer.
 */
import { currentUserId } from '$lib/stores/userState.svelte';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import { sealedDraftStore, type SealedWrite } from '$lib/utils/sealedDraftStore';
import { OCC_VERSION } from './icsParser';
import type { TimetableRead } from './api';
import {
  LAYER_FORMAT,
  editLayer,
  emptyLayer,
  encodeSnapshot,
  entriesOf,
  holdsNewerThan,
  mergeEntries,
  orphanKeys,
  parseSnapshot,
  sessionIdsOfRead,
  type EntryValue,
  type Layer,
  type LayerEntry,
} from './personalLayer';
import { CALENDAR_PERSONAL_EVENT } from './personalLayerFrame';
import {
  clearPersonalLayerLost,
  markPersonalLayerLost,
  personalLayerWasLost,
} from './personalLayerLost';

export { CALENDAR_PERSONAL_EVENT };

const SLOT = 'layer';
const PARKED_SLOT = 'parked';
/** The Web Lock the tabs of one browser take around a read-modify-write of the sealed copy. */
const LOCK_NAME = 'canari-calendar-personal-layer';
/** Successful reads after an identity-derivation change during which nothing is purged. */
const GRACE_READS = 2;

const store = sealedDraftStore({
  keyOf: ACCOUNT_KEY.timetablePersonal,
  label: 'calendrier personal layer',
  unopenable: 'park',
});

/** What this device keeps: the layer and what it knows of its own sync. */
export interface Persisted {
  layer: Layer;
  /** A local change is not yet enqueued to the other devices. */
  dirty: boolean;
  /** The self thread this device has already announced its snapshot on (a new thread announces again). */
  announcedIn: string | null;
  /** Keys that looked orphaned in the LAST good read: deleted only if they look so in the next one too. */
  absent: string[];
  /** The `occ` derivation version the identities were last read under ({@link OCC_VERSION}). */
  occV: number | null;
  /** Reads left to skip after a derivation change. */
  grace: number;
  /**
   * `ok`, or `unreadable`: the sealed copy could not be examined now (no device key, the cipher down).
   * Nothing is cached, merged or written while it is: it says nothing about what the copy holds.
   */
  status: 'ok' | 'unreadable';
}

/** How this device reaches "Mes notes". Registered by the chat host once a session is up. */
export interface PersonalCarrier {
  /** This install's device id: the tie-break of the merge. */
  deviceId: string;
  /** The device key the sealed copy is under, or `null` while the session is locked. */
  deviceKey(): string | null;
  /**
   * The self thread's key, created silently when the account has none, and ONLY a thread whose MLS tree
   * holds this account's devices alone. `null` when it is not available now (still arriving from another
   * device, not confirmed, or a failure: logged by the carrier).
   */
  ensureSelf(): Promise<string | null>;
  /** The confirmed self thread's key when this device already holds it, else `null`. Creates nothing. */
  findSelf(): Promise<string | null>;
  /** Enqueues one snapshot on the self thread; false when the queue could not take it. */
  send(selfKey: string, snapshotJson: string): Promise<boolean>;
}

let carrier: PersonalCarrier | null = null;
// A plain Set: a registry of listeners, not state a screen reads.
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a registry
const listeners = new Set<(userId: string) => void>();

/** Registers (or, with `null`, drops) the way to reach "Mes notes", tells the screens, then flushes. */
export function setPersonalCarrier(next: PersonalCarrier | null): void {
  if (next === null) cache = null;
  carrier = next;
  if (next) {
    // A cold start has no device key before the session unlocks: a screen opened by then loads the
    // layer when the carrier arrives with its key.
    const userId = currentUserId();
    if (userId) notify(userId);
    void flushPersonalLayer();
  }
}

/** The device key the sealed copy is under, or `null` while no session carries one. */
export function personalDeviceKey(): string | null {
  return carrier?.deviceKey() ?? null;
}

/** Tells `listener` whenever the layer changed on this device (a frame, another tab, a new carrier). */
export function onPersonalLayerChanged(listener: (userId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(userId: string): void {
  for (const l of listeners) {
    try {
      l(userId);
    } catch (e) {
      Log.w('timetable', `a personal layer listener failed: ${String(e)}`);
    }
  }
}

/** The writes of one device, one after the other, and across its tabs through a Web Lock. */
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(job: () => Promise<T>): Promise<T> {
  const locked = (): Promise<T> => {
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
    return locks ? locks.request(LOCK_NAME, () => job()) : job();
  };
  const run = chain.then(locked, locked);
  chain = run.catch((e: unknown) => {
    // The caller of the job gets the rejection; the chain only has to go on.
    Log.w('timetable', `a personal layer job failed: ${String(e)}`);
  });
  return run;
}

interface Stored {
  v: typeof LAYER_FORMAT;
  e: LayerEntry[];
  dirty: boolean;
  announcedIn: string | null;
  absent?: string[];
  occV?: number | null;
  grace?: number;
}

function isStored(raw: unknown): raw is Stored {
  const s = raw as Partial<Stored> | null;
  return !!s && s.v === LAYER_FORMAT && Array.isArray(s.e) && typeof s.dirty === 'boolean';
}

/**
 * What this device holds in MEMORY of the sealed copy, with the exact sealed text it came from. The
 * store logs every read it makes, so this module reads once per session; and because a tab of the same
 * browser may have written meanwhile, the memory copy is used only while the sealed entry still IS the
 * text it was read from (a plain `getItem`, no decryption).
 */
let cache: { userId: string; deviceKey: string; raw: string | null; held: Persisted } | null = null;

const rawOf = (userId: string): string | null => {
  try {
    return localStorage.getItem(ACCOUNT_KEY.timetablePersonal(userId, SLOT));
  } catch {
    return null;
  }
};

/** Forgets the memory copy: the next read opens the sealed one. */
export function dropPersonalLayerCache(): void {
  cache = null;
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (!event.key?.startsWith(ACCOUNT_KEY.timetablePersonal('', '').slice(0, -1))) return;
    // Another tab of this browser wrote the layer: tell the screens, which reload through the lock.
    const userId = cache?.userId ?? currentUserId();
    if (userId) notify(userId);
  });
}

const EMPTY = (): Persisted => ({
  layer: emptyLayer(),
  dirty: false,
  announcedIn: null,
  absent: [],
  occV: null,
  grace: 0,
  status: 'ok',
});

/** What this device keeps for `userId`; `status: 'unreadable'` when the copy cannot be examined now. */
export async function loadPersisted(userId: string, deviceKey: string): Promise<Persisted> {
  if (
    cache &&
    cache.userId === userId &&
    cache.deviceKey === deviceKey &&
    cache.raw === rawOf(userId)
  ) {
    return cache.held;
  }
  const held = await openPersisted(userId, deviceKey);
  cache = held.status === 'ok' ? { userId, deviceKey, raw: rawOf(userId), held } : null;
  return held;
}

/**
 * THE EXIT FROM A COPY THAT WILL NOT OPEN (a PIN change whose re-seal failed, a damaged entry): the
 * old text is moved aside under its own slot (kept, never read again), the layer starts EMPTY, and
 * `announcedIn` is null so the next opening announces and the other devices restore what they hold. A
 * layer lost this way on a sole device stays in the parked entry.
 */
function parkAside(userId: string, why: string): void {
  try {
    const key = ACCOUNT_KEY.timetablePersonal(userId, SLOT);
    const raw = localStorage.getItem(key);
    if (raw === null) return;
    localStorage.setItem(ACCOUNT_KEY.timetablePersonal(userId, PARKED_SLOT), raw);
    localStorage.removeItem(key);
    Log.w(
      'timetable',
      `the personal layer kept here ${why}: moved aside, starting empty and asking the other devices`
    );
  } catch (e) {
    Log.w('timetable', `the unopenable personal layer could not be moved aside: ${String(e)}`);
  }
}

async function openPersisted(userId: string, deviceKey: string): Promise<Persisted> {
  const found = await store.read(userId, deviceKey, SLOT, SLOT);
  if (found.state === 'unreadable') return { ...EMPTY(), status: 'unreadable' };
  if (found.state === 'absent') return EMPTY();
  if (found.state === 'unopenable' || !isStored(found.value)) {
    parkAside(
      userId,
      found.state === 'unopenable' ? 'will not open' : 'is not a copy this build wrote'
    );
    return EMPTY();
  }
  const parsed = parseSnapshot({ v: found.value.v, e: found.value.e });
  const entries = parsed.ok ? parsed.entries : [];
  return {
    layer: mergeEntries(emptyLayer(), entries).layer,
    dirty: found.value.dirty,
    announcedIn: found.value.announcedIn ?? null,
    absent: Array.isArray(found.value.absent)
      ? found.value.absent.filter((k) => typeof k === 'string')
      : [],
    occV: typeof found.value.occV === 'number' ? found.value.occV : null,
    grace: typeof found.value.grace === 'number' ? found.value.grace : 0,
    status: 'ok',
  };
}

async function persist(userId: string, deviceKey: string, p: Persisted): Promise<SealedWrite> {
  if (p.status !== 'ok') return 'failed';
  const body: Stored = {
    v: LAYER_FORMAT,
    e: entriesOf(p.layer),
    dirty: p.dirty,
    announcedIn: p.announcedIn,
    absent: p.absent,
    occV: p.occV,
    grace: p.grace,
  };
  const outcome = await store.write(userId, deviceKey, SLOT, SLOT, body);
  if (outcome === 'written') {
    cache = { userId, deviceKey, raw: rawOf(userId), held: p };
  } else {
    cache = null;
    Log.w('timetable', `the personal layer was not kept on this device (${outcome})`);
  }
  return outcome;
}

/** What a local edit came to. */
export type LocalEdit =
  | { ok: true; layer: Layer }
  | { ok: false; reason: 'full' | 'too_large' | 'invalid' | 'locked' | 'not_kept' };

/**
 * One local edit: written to the sealed copy FIRST and marked `dirty`, then told to the other devices.
 * The member's change is never refused for want of a self thread.
 */
export function editPersonalLayer(key: string, value: EntryValue | null): Promise<LocalEdit> {
  return serial(async (): Promise<LocalEdit> => {
    const userId = currentUserId();
    const c = carrier;
    const deviceKey = c?.deviceKey() ?? null;
    if (!userId || !c || !deviceKey) return { ok: false, reason: 'locked' };
    const held = await loadPersisted(userId, deviceKey);
    if (held.status !== 'ok') return { ok: false, reason: 'not_kept' };
    const edit = editLayer(held.layer, key, value, c.deviceId);
    if (!edit.ok) return edit;
    // An edit is made with the identities THIS build derives: from the first one, the layer is under it.
    const next: Persisted = {
      ...held,
      layer: edit.layer,
      dirty: true,
      occV: held.occV ?? OCC_VERSION,
    };
    if ((await persist(userId, deviceKey, next)) !== 'written') {
      return { ok: false, reason: 'not_kept' };
    }
    notify(userId);
    void flushPersonalLayer();
    return { ok: true, layer: edit.layer };
  });
}

/**
 * Tells the other devices what is owed, and announces this device's snapshot once per self thread (and
 * again after a snapshot it dropped). `announce` is passed by the section's opening only. Safe to call
 * at any time and any number of times: with nothing owed and the thread already announced, it does
 * nothing.
 */
export function flushPersonalLayer(opts: { announce?: boolean } = {}): Promise<void> {
  return serial(async () => {
    const userId = currentUserId();
    const c = carrier;
    const deviceKey = c?.deviceKey() ?? null;
    if (!userId || !c || !deviceKey) return;
    const held = await loadPersisted(userId, deviceKey);
    if (held.status !== 'ok') return;
    const lost = personalLayerWasLost(userId);
    // Without a change owed, only the Calendrier's own opening (or a dropped snapshot) announces: an
    // account that never uses it sends nothing.
    if (!held.dirty && opts.announce !== true && !lost) return;
    let selfKey: string | null = null;
    try {
      // A change owed may CREATE "Mes notes"; a bare announcement never does.
      selfKey = held.dirty ? await c.ensureSelf() : await c.findSelf();
    } catch (e) {
      Log.w('timetable', `personal layer: no self thread to carry it: ${String(e)}`);
    }
    if (!selfKey) {
      Log.d('timetable', 'personal layer: no self thread yet, the change stays owed');
      return;
    }
    if (!held.dirty && !lost && held.announcedIn === selfKey) return;
    let sent = false;
    try {
      sent = await c.send(selfKey, encodeSnapshot(held.layer, c.deviceId));
    } catch (e) {
      Log.w('timetable', `personal layer: not sent: ${String(e)}`);
    }
    if (!sent) return;
    await persist(userId, deviceKey, { ...held, dirty: false, announcedIn: selfKey });
    clearPersonalLayerLost(userId);
    Log.d(
      'timetable',
      `personal layer: snapshot of ${held.layer.size} entries told on the self thread`
    );
  });
}

/**
 * Applies a snapshot received on the self thread: merged into the sealed copy, listeners told, and
 * ANSWERED when this device holds something the sender's claims lack. The caller (the pipeline) has
 * already checked the frame is the account's own, on a self row; the carrier confirms the thread from
 * its MLS members before an answer is sent on it.
 *
 * A snapshot that cannot be kept (the copy cannot be examined) is DROPPED and marked lost, so this
 * device announces its own at its next flush and the others answer.
 *
 * @returns what was done, for the pipeline's log.
 */
export function receivePersonalSnapshot(
  userId: string,
  deviceKey: string,
  selfKey: string,
  data: unknown
): Promise<{ merged: boolean; answered: boolean; dropped: number } | { refused: string }> {
  return serial(async () => {
    const parsed = parseSnapshot(data);
    if (!parsed.ok) return { refused: 'a snapshot format this build does not read' };
    const held = await loadPersisted(userId, deviceKey);
    if (held.status !== 'ok') {
      markPersonalLayerLost(userId);
      return { refused: 'the layer kept here cannot be examined now; it will be asked for again' };
    }
    const merge = mergeEntries(held.layer, parsed.entries);
    const answer = holdsNewerThan(merge.layer, parsed.claims);
    let announcedIn = held.announcedIn;
    let answered = false;
    const c = carrier;
    if (answer && c) {
      try {
        // Only a thread confirmed from its MLS members is answered on.
        const confirmed = await c.findSelf();
        if (confirmed === selfKey) {
          answered = await c.send(selfKey, encodeSnapshot(merge.layer, c.deviceId));
        } else {
          Log.w(
            'timetable',
            "personal layer: the thread is not confirmed as this account's own, no answer"
          );
        }
      } catch (e) {
        Log.w('timetable', `personal layer: the answer was not sent: ${String(e)}`);
      }
      if (answered) announcedIn = selfKey;
    } else if (answer) {
      Log.w('timetable', 'personal layer: holding newer than a peer but no carrier to answer with');
    }
    if (merge.changed || announcedIn !== held.announcedIn) {
      await persist(userId, deviceKey, { ...held, layer: merge.layer, announcedIn });
    }
    if (merge.changed) notify(userId);
    return { merged: merge.changed, answered, dropped: parsed.dropped };
  });
}

/**
 * Deletes, silently, the hides and notes whose session the school removed, from the layer as it is
 * NOW (merged with whatever peers sent while the screen was open, never the screen's older copy).
 *
 * A key is deleted only when it looks orphaned in TWO SUCCESSIVE successful reads: the first read only
 * records it (`absent`, durable), any read that does not list it as a candidate forgets it, and a
 * change of the identity derivation ({@link OCC_VERSION}) skips {@link GRACE_READS} reads. See
 * {@link orphanKeys} for what makes a single read a candidate at all.
 *
 * @returns how many entries were deleted
 */
export function purgeOrphanedEntries(
  read: TimetableRead,
  knownLinkIds: ReadonlySet<string>
): Promise<number> {
  return serial(async () => {
    const userId = currentUserId();
    const c = carrier;
    const deviceKey = c?.deviceKey() ?? null;
    if (!userId || !c || !deviceKey) return 0;
    const held = await loadPersisted(userId, deviceKey);
    if (held.status !== 'ok') return 0;
    if (held.occV !== OCC_VERSION) {
      Log.w(
        'timetable',
        `personal layer: identities now read under occ v${OCC_VERSION}, nothing is purged for ${GRACE_READS} reads`
      );
      await persist(userId, deviceKey, {
        ...held,
        occV: OCC_VERSION,
        grace: GRACE_READS,
        absent: [],
      });
      return 0;
    }
    if (held.grace > 0) {
      await persist(userId, deviceKey, { ...held, grace: held.grace - 1, absent: [] });
      return 0;
    }
    const candidates = orphanKeys(
      held.layer,
      read.links,
      { from: read.from, to: read.to },
      sessionIdsOfRead(read.links),
      knownLinkIds
    );
    const doomed = candidates.filter((k) => held.absent.includes(k));
    const seenOnce = candidates.filter((k) => !doomed.includes(k));
    let layer = held.layer;
    for (const key of doomed) {
      const edit = editLayer(layer, key, null, c.deviceId);
      if (edit.ok) layer = edit.layer;
    }
    const changed = doomed.length > 0;
    const sameAbsent =
      seenOnce.length === held.absent.length && seenOnce.every((k) => held.absent.includes(k));
    if (!changed && sameAbsent) return 0;
    await persist(userId, deviceKey, {
      ...held,
      layer,
      dirty: held.dirty || changed,
      absent: seenOnce,
    });
    if (changed) {
      Log.d('timetable', `personal layer: ${doomed.length} entries of vanished sessions purged`);
      notify(userId);
      void flushPersonalLayer();
    }
    return doomed.length;
  });
}

/** Re-seals the kept layer under the new device key - a step of every key change. */
export function resealPersonalLayer(
  userId: string,
  oldDeviceKeyB64: string,
  newDeviceKeyB64: string,
  log: (msg: string) => void
): Promise<void> {
  return store.reseal(userId, oldDeviceKeyB64, newDeviceKeyB64, log);
}

/** For tests: forgets what is registered. */
export function resetPersonalLayerSyncForTests(): void {
  cache = null;
  carrier = null;
  listeners.clear();
  chain = Promise.resolve();
}
