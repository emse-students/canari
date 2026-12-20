/**
 * THE PERSONAL LAYER ON THIS DEVICE AND BETWEEN THE MEMBER'S DEVICES (owner, 2026-12-19; decision
 * `docs/wiki/decisions/2026-12-19/calendrier-personal-layer-in-mes-notes.md`).
 *
 * Not reactive and not Svelte: the MLS pipeline (the receiving half) and the screen's store
 * (`personalLayerStore.svelte.ts`) both use it. It owns three things.
 *
 * 1. THE SEALED COPY. The layer, plus a few facts about its sync, is kept sealed under the device key
 *    (`sealedDraftStore`, one slot). Every read-modify-write of it runs ONE AT A TIME on this document
 *    and, through a Web Lock, across the tabs of the browser - and ONLY that: the lock is never held
 *    across a network step (`ensureSelf`, `send`), which runs between two short locked sections. A memory
 *    copy is trusted only while the sealed entry is byte-for-byte the one it came from. A copy that
 *    cannot be EXAMINED now (no device key, the cipher down, a format this build does not write) is
 *    never read as empty and never written over; a copy that will not OPEN is moved aside and the layer
 *    starts empty, then asks its peers ({@link openPersisted}).
 * 2. THE FRAME. `calendar_personal` carries a FULL SNAPSHOT on the account's own "Mes notes" thread. A
 *    receiver merges ({@link mergeEntries}), ages out what is past ({@link ageOut}), keeps the result,
 *    and ANSWERS with its own snapshot only when it holds something the sender's CLAIMS lack
 *    ({@link holdsNewerThan}). A device that has just joined, or dropped a frame, announces its snapshot
 *    and every device holding more answers. No ask frame, no join detection, no clock.
 * 3. THE CARRIER. The chat host registers how to reach "Mes notes" ({@link setPersonalCarrier}); this
 *    module never imports the chat singleton, and the host confirms from the group's own MLS members
 *    that a thread is the account's alone before it answers with one.
 *
 * THE SELF GROUP MAY NOT EXIST YET. A local edit is ALWAYS written to the sealed copy first and marked
 * `dirty`. {@link flushPersonalLayer} then asks the carrier for the self thread (created silently, or
 * `arriving` while another device's Welcome has not reached this one). Only an ENQUEUED snapshot clears
 * `dirty`, and only when the layer is still the one that was sent; until then the next flush tries
 * again. Nothing waits on a timer.
 */
import { currentUserId } from '$lib/stores/userState.svelte';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import { sealedDraftStore, type SealedWrite } from '$lib/utils/sealedDraftStore';
import { OCC_VERSION } from './icsParser';
import { readIdentity } from './fetchIdentity';
import type { TimetableRead } from './api';
import {
  LAYER_FORMAT,
  ageCutoff,
  ageOut,
  editLayer,
  emptyLayer,
  encodeSnapshot,
  entriesOf,
  holdsNewerThan,
  kindOf,
  layersEqual,
  compactNoteTombstones,
  keysOfLink,
  recordAcks,
  type Acked,
  mergeEntries,
  orphanKeys,
  PURGE_MARGIN_MS,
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
/** Where an unopenable copy goes, one slot per copy: an earlier one is never overwritten. */
const PARKED_SLOTS = ['parked-1', 'parked-2', 'parked-3'] as const;
/** The Web Lock the tabs of one browser take around a read-modify-write of the sealed copy. */
const LOCK_NAME = 'canari-calendar-personal-layer';

const store = sealedDraftStore({
  keyOf: ACCOUNT_KEY.timetablePersonal,
  label: 'calendrier personal layer',
  unopenable: 'park',
});

/** The clock the age-out and the refusal of a past edit read; a test replaces it (nothing asserts a wall clock). */
let clock: () => number = () => Date.now();
/** For tests: the clock the layer reads, or the real one with no argument. */
export function setPersonalClockForTests(next?: () => number): void {
  clock = next ?? (() => Date.now());
}

/** What this device keeps: the layer and what it knows of its own sync. */
export interface Persisted {
  layer: Layer;
  /** A local change is not yet enqueued to the other devices. */
  dirty: boolean;
  /** The self thread this device has already announced its snapshot on (a new thread announces again). */
  announcedIn: string | null;
  /**
   * Keys that looked orphaned in an earlier good read, each with the identity of the FILE it was missing
   * from ({@link readIdentity}): a key is deleted only when it still looks so in a read that says something
   * DIFFERENT around its lesson (the same half-published export read twice is one sighting). No clock.
   */
  absent: Record<string, string>;
  /**
   * `ok`, or `unreadable`: the sealed copy could not be examined now (no device key, the cipher down, a
   * format this build does not write). Nothing is cached, merged or written while it is: it says nothing
   * about what the copy holds.
   */
  status: 'ok' | 'unreadable';
  /** The devices that published each note tombstone, for its compaction by proof ({@link Acked}). */
  acked: Acked;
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
  /**
   * The device ids in the self thread's MLS tree (this one included), or `null` when the tree cannot be
   * read or is not confirmed as the account's own: the note tombstones are compacted only against a tree
   * that was read ({@link compactNoteTombstones}).
   */
  treeDevices?(selfKey: string): Promise<string[] | null>;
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

/**
 * The read-modify-writes of the sealed copy, one after the other on this document and under a Web Lock
 * across the tabs. A job is SHORT: it reads, decides and writes, and never waits on the network.
 */
let chain: Promise<unknown> = Promise.resolve();
function rmw<T>(job: () => Promise<T>): Promise<T> {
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
  absent?: Record<string, string>;
  acked?: Acked;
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
  absent: {},
  acked: {},
  status: 'ok',
});
const UNREADABLE = (): Persisted => ({ ...EMPTY(), status: 'unreadable' });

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
  // Aged in memory at every read (logged once per batch): an entry a stale copy brought back is never shown.
  // A pure reader persists nothing, so the same sealed text must not log its drops again at every cache miss.
  if (held.status === 'ok') held.layer = agedHeld(held, 'read', rawOf(userId)).held.layer;
  cache = held.status === 'ok' ? { userId, deviceKey, raw: rawOf(userId), held } : null;
  return held;
}

/**
 * THE EXIT FROM A COPY THAT WILL NOT OPEN (a PIN change whose re-seal failed, a damaged entry): the old
 * text is moved aside under the first free `parked-N` slot (kept, never read again, an earlier parked
 * copy never overwritten), the layer starts EMPTY, and `announcedIn` is null so the next opening
 * announces and the other devices restore what they hold. When every slot is taken the copy is left
 * where it is and nothing is written over it (`false`): the layer stays unreadable rather than lose a
 * third copy.
 */
function parkAside(userId: string, why: string): boolean {
  try {
    const key = ACCOUNT_KEY.timetablePersonal(userId, SLOT);
    const raw = localStorage.getItem(key);
    if (raw === null) return true;
    const slot = PARKED_SLOTS.find(
      (s) => localStorage.getItem(ACCOUNT_KEY.timetablePersonal(userId, s)) === null
    );
    if (!slot) {
      Log.w(
        'timetable',
        `the personal layer kept here ${why}, and ${PARKED_SLOTS.length} earlier copies are already parked: nothing is written over it`
      );
      return false;
    }
    localStorage.setItem(ACCOUNT_KEY.timetablePersonal(userId, slot), raw);
    localStorage.removeItem(key);
    Log.w(
      'timetable',
      `the personal layer kept here ${why}: moved aside (${slot}), starting empty and asking the other devices`
    );
    return true;
  } catch (e) {
    Log.w('timetable', `the unopenable personal layer could not be moved aside: ${String(e)}`);
    return false;
  }
}

async function openPersisted(userId: string, deviceKey: string): Promise<Persisted> {
  const found = await store.read(userId, deviceKey, SLOT, SLOT);
  if (found.state === 'unreadable') return UNREADABLE();
  if (found.state === 'absent') return EMPTY();
  if (found.state === 'unopenable') {
    return parkAside(userId, 'will not open') ? EMPTY() : UNREADABLE();
  }
  if (!isStored(found.value)) {
    // It OPENED, so it is a copy some build wrote - maybe a NEWER one, in a format this build does not
    // know. Parking it would hide a layer a newer build still reads: refuse to touch it instead.
    Log.w(
      'timetable',
      'the kept personal layer is in a format this build does not read: left untouched'
    );
    return UNREADABLE();
  }
  const parsed = parseSnapshot({ v: found.value.v, e: found.value.e });
  const entries = parsed.ok ? parsed.entries : [];
  const absent: Record<string, string> = {};
  if (
    found.value.absent &&
    typeof found.value.absent === 'object' &&
    !Array.isArray(found.value.absent)
  ) {
    for (const [k, day] of Object.entries(found.value.absent)) {
      if (typeof day === 'string') absent[k] = day;
    }
  }
  return {
    layer: mergeEntries(emptyLayer(), entries).layer,
    dirty: found.value.dirty,
    announcedIn: found.value.announcedIn ?? null,
    absent,
    acked: ackedOf(found.value.acked),
    status: 'ok',
  };
}

/** The acks of a stored copy, whatever shape a damaged one has: only string lists of strings are kept. */
function ackedOf(raw: unknown): Acked {
  const out: Acked = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (Array.isArray(v)) out[k] = v.filter((d): d is string => typeof d === 'string');
  }
  return out;
}

async function persist(userId: string, deviceKey: string, p: Persisted): Promise<SealedWrite> {
  if (p.status !== 'ok') return 'failed';
  const body: Stored = {
    v: LAYER_FORMAT,
    e: entriesOf(p.layer),
    dirty: p.dirty,
    announcedIn: p.announcedIn,
    absent: p.absent,
    acked: p.acked,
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

/** The sealed text whose age-out drops were last logged by a pure read. */
let lastAgeLogged: string | null | undefined;

/**
 * Drops from `held` every hide, slot and tombstone of them whose session is past ({@link ageOut}) and says so: a
 * batch that leaves is one log line, never silent. THE SAME RULE runs on every device, which is why a
 * stale snapshot that brings an old entry back only makes the next pass drop it again.
 */
function agedHeld(
  held: Persisted,
  why: string,
  onceFor?: string | null
): { held: Persisted; dropped: number } {
  const cutoff = ageCutoff(clock());
  const out = ageOut(held.layer, cutoff);
  if (out.dropped.length === 0) return { held, dropped: 0 };
  if (onceFor !== undefined) {
    if (lastAgeLogged === onceFor)
      return { held: { ...held, layer: out.layer }, dropped: out.dropped.length };
    lastAgeLogged = onceFor;
  }
  const live = out.dropped.filter((e) => e.v !== null).length;
  Log.d(
    'timetable',
    `personal layer (${why}): ${out.dropped.length} entries of sessions before ${new Date(cutoff).toISOString().slice(0, 10)} aged out (${live} live, ${out.dropped.length - live} deleted)`
  );
  return { held: { ...held, layer: out.layer }, dropped: out.dropped.length };
}

/** The first UTC day (`YYYY-MM-DD`) a hide or an own all-day slot may be on: the age-out edge. */
export function ageEdgeDay(): string {
  return new Date(ageCutoff(clock())).toISOString().slice(0, 10);
}

/** The age-out edge as the device's own wall time (`YYYY-MM-DDTHH:mm`), for a timed slot's earliest start. */
export function ageEdgeLocal(): string {
  const d = new Date(ageCutoff(clock()));
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Whether a lesson that starts at `start` is before the age-out edge: a hide or an own slot there is refused. */
export function isBeforeAgeEdge(start: Date): boolean {
  return start.getTime() < ageCutoff(clock());
}

/** What a local edit came to. */
export type LocalEdit =
  | { ok: true; layer: Layer }
  | { ok: false; reason: 'full' | 'too_large' | 'invalid' | 'past' | 'locked' | 'not_kept' };

/**
 * One local edit: written to the sealed copy FIRST and marked `dirty`, then told to the other devices.
 * The member's change is never refused for want of a self thread; it is refused, visibly, when the
 * layer is full (`full`, `too_large`): nothing the member wrote is ever deleted to make room.
 */
export function editPersonalLayer(key: string, value: EntryValue | null): Promise<LocalEdit> {
  return rmw(async (): Promise<LocalEdit> => {
    const userId = currentUserId();
    const c = carrier;
    const deviceKey = c?.deviceKey() ?? null;
    if (!userId || !c || !deviceKey) return { ok: false, reason: 'locked' };
    const loaded = await loadPersisted(userId, deviceKey);
    if (loaded.status !== 'ok') return { ok: false, reason: 'not_kept' };
    const { held } = agedHeld(loaded, 'edit');
    const edit = editLayer(held.layer, key, value, c.deviceId, ageCutoff(clock()));
    if (!edit.ok) return edit;
    // A no-op (the automatic colour of a subject with no override, an already-deleted entry): nothing to keep or tell.
    if (edit.layer === held.layer) return { ok: true, layer: edit.layer };
    if (
      (await persist(userId, deviceKey, { ...held, layer: edit.layer, dirty: true })) !== 'written'
    ) {
      return { ok: false, reason: 'not_kept' };
    }
    notify(userId);
    void flushPersonalLayer();
    return { ok: true, layer: edit.layer };
  });
}

/** A flush in progress, and what asked for another while it ran. */
let flushing: Promise<void> | null = null;
let flushAgain: { announce: boolean } | null = null;
/** Whether a flush asked for while one ran wants an announcement (read after an await, so never narrowed). */
function foldedAnnounce(): boolean {
  return flushAgain?.announce ?? false;
}
/** An announcement a failed flush could not make: asked again by the next flush. */
let owedAnnounce = false;

/**
 * Tells the other devices what is owed, and announces this device's snapshot once per self thread (and
 * again after a snapshot it dropped). `announce` is passed by the section's opening only. Safe to call
 * at any time and any number of times: with nothing owed and the thread already announced, it does
 * nothing, and a call made while one runs is folded into it.
 */
export function flushPersonalLayer(opts: { announce?: boolean } = {}): Promise<void> {
  if (flushing) {
    flushAgain = { announce: (flushAgain?.announce ?? false) || opts.announce === true };
    return flushing;
  }
  flushing = (async () => {
    try {
      let next: { announce: boolean } | null = {
        announce: opts.announce === true || owedAnnounce,
      };
      owedAnnounce = false;
      while (next) {
        flushAgain = null;
        try {
          await flushOnce(next);
        } catch (e) {
          // A flush that threw loses nothing: the request (its own and any folded into it) is kept for the
          // next flush, and `dirty` still says a change is owed.
          owedAnnounce = next.announce || foldedAnnounce();
          Log.w('timetable', `personal layer: a flush failed, kept for the next one: ${String(e)}`);
          return;
        }
        next = flushAgain;
      }
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

async function flushOnce(opts: { announce: boolean }): Promise<void> {
  // 1. Decide, under the lock.
  const plan = await rmw(async () => {
    const userId = currentUserId();
    const c = carrier;
    const deviceKey = c?.deviceKey() ?? null;
    if (!userId || !c || !deviceKey) return null;
    const held = await loadPersisted(userId, deviceKey);
    if (held.status !== 'ok') return null;
    const lost = personalLayerWasLost(userId);
    // Without a change owed, only the Calendrier's own opening (or a dropped snapshot) announces: an
    // account that never uses it sends nothing.
    if (!held.dirty && !opts.announce && !lost) return null;
    return { userId, c, deviceKey, held, lost };
  });
  if (!plan) return;
  const { userId, c, deviceKey, held, lost } = plan;
  // 2. The network, with NO lock held: a slow `ensureSelf` or `send` blocks no edit and no other tab.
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
  const json = encodeSnapshot(held.layer, c.deviceId);
  let devices: string[] | null = null;
  try {
    devices = (await c.treeDevices?.(selfKey)) ?? null;
  } catch (e) {
    Log.w('timetable', `personal layer: the self thread's devices could not be read: ${String(e)}`);
  }
  let sent = false;
  try {
    sent = await c.send(selfKey, json);
  } catch (e) {
    Log.w('timetable', `personal layer: not sent: ${String(e)}`);
  }
  if (!sent) return;
  // 3. Record it, under the lock: `dirty` clears only when the layer is still the one that was sent.
  const stillSame = await rmw(async () => {
    const now = await loadPersisted(userId, deviceKey);
    if (now.status !== 'ok') return true;
    const same = encodeSnapshot(now.layer, c.deviceId) === json;
    // Alone in the tree (or every other device already acknowledged): the tombstones owe nothing more.
    const compacted = compactNoteTombstones(now.layer, now.acked, devices, c.deviceId);
    await persist(userId, deviceKey, {
      ...now,
      layer: compacted.layer,
      acked: compacted.acked,
      dirty: same ? false : now.dirty,
      announcedIn: selfKey,
    });
    return same;
  });
  clearPersonalLayerLost(userId);
  if (!stillSame) flushAgain = { announce: false };
  Log.d(
    'timetable',
    `personal layer: snapshot of ${held.layer.size} entries told on the self thread`
  );
}

/**
 * Applies a snapshot received on the self thread: merged into the sealed copy, what is past aged out,
 * listeners told, and ANSWERED when this device holds something the sender's claims lack. The caller
 * (the pipeline) has already checked the frame is the account's own, on a self row; the carrier confirms
 * the thread from its MLS members before an answer is sent on it.
 *
 * A snapshot that cannot be kept (the copy cannot be examined) is DROPPED and marked lost, so this
 * device announces its own at its next flush and the others answer.
 *
 * @returns what was done, for the pipeline's log.
 */
export async function receivePersonalSnapshot(
  userId: string,
  deviceKey: string,
  selfKey: string,
  data: unknown
): Promise<{ merged: boolean; answered: boolean; dropped: number } | { refused: string }> {
  const parsed = parseSnapshot(data);
  if (!parsed.ok) return { refused: 'a snapshot format this build does not read' };
  const sender = typeof (data as { d?: unknown }).d === 'string' ? (data as { d: string }).d : '';
  // The tree is read BEFORE the lock (it is the network side): it decides which tombstones are proven.
  let devices: string[] | null = null;
  try {
    devices = (await carrier?.treeDevices?.(selfKey)) ?? null;
  } catch (e) {
    Log.w('timetable', `personal layer: the self thread's devices could not be read: ${String(e)}`);
  }
  // 1. Merge and keep, under the lock.
  const step = await rmw(
    async (): Promise<
      { refused: string } | { held: Persisted; changed: boolean; answer: boolean }
    > => {
      const held = await loadPersisted(userId, deviceKey);
      if (held.status !== 'ok') {
        markPersonalLayerLost(userId);
        return {
          refused: 'the layer kept here cannot be examined now; it will be asked for again',
        };
      }
      const merge = mergeEntries(held.layer, parsed.entries);
      // What is past is dropped the same way on every device: a stale peer bringing it back changes nothing.
      const { held: aged0 } = agedHeld({ ...held, layer: merge.layer }, 'received');
      // A NOTE TOMBSTONE THIS DEVICE LEARNS is acknowledged by publishing its own snapshot (the proof the
      // others compact by); one it already held is not (an exchange ends when nobody learns anything).
      let learnedTombstone = false;
      for (const e of aged0.layer.values()) {
        if (e.v !== null || kindOf(e.k) !== 'n') continue;
        const was = held.layer.get(e.k);
        if (!was || was.r !== e.r || was.d !== e.d) learnedTombstone = true;
      }
      const acked = recordAcks(aged0.acked, aged0.layer, parsed.claims, sender);
      const compacted = compactNoteTombstones(aged0.layer, acked, devices, carrier?.deviceId ?? '');
      if (compacted.dropped.length > 0) {
        Log.d(
          'timetable',
          `personal layer: ${compacted.dropped.length} note tombstones acknowledged by every device, compacted`
        );
      }
      const aged: Persisted = { ...aged0, layer: compacted.layer, acked: compacted.acked };
      const changed = !layersEqual(aged.layer, held.layer);
      if (changed || aged.acked !== held.acked) await persist(userId, deviceKey, aged);
      if (changed) notify(userId);
      return {
        held: aged,
        changed,
        answer: holdsNewerThan(aged.layer, parsed.claims) || learnedTombstone,
      };
    }
  );
  if ('refused' in step) return step;
  // 2. Answer, with no lock held.
  let answered = false;
  const c = carrier;
  if (step.answer && c) {
    try {
      // Only a thread confirmed from its MLS members is answered on.
      const confirmed = await c.findSelf();
      if (confirmed === selfKey) {
        answered = await c.send(selfKey, encodeSnapshot(step.held.layer, c.deviceId));
      } else {
        Log.w(
          'timetable',
          "personal layer: the thread is not confirmed as this account's own, no answer"
        );
      }
    } catch (e) {
      Log.w('timetable', `personal layer: the answer was not sent: ${String(e)}`);
    }
  } else if (step.answer) {
    Log.w('timetable', 'personal layer: holding newer than a peer but no carrier to answer with');
  }
  if (answered && step.held.announcedIn !== selfKey) {
    await rmw(async () => {
      const now = await loadPersisted(userId, deviceKey);
      if (now.status === 'ok') await persist(userId, deviceKey, { ...now, announcedIn: selfKey });
    });
  }
  return { merged: step.changed, answered, dropped: parsed.dropped };
}

/**
 * Deletes, silently, the hides and notes whose session the school removed, from the layer as it is
 * NOW (merged with whatever peers sent while the screen was open, never the screen's older copy).
 *
 * A key is deleted only when it looks orphaned in a read that SAYS something different around its lesson
 * than the read of the first sighting ({@link Persisted.absent} holds that identity, {@link readIdentity}:
 * the lessons within a week of the entry's date, never the bytes of the file, which a generated export
 * changes on every fetch): the first read only records it, any read that does not list it forgets it. The
 * same half-published export read twice, whatever the hour or the day, is ONE sighting; what the school
 * published, not a clock, is the proof of a second one. A school file that never changes again keeps the
 * entry until its next change (the slow, safe side). An entry written under another derivation of the
 * occurrence key, and an entry of a link the account no longer has, are never candidates
 * ({@link orphanKeys}); a removed link's notes go only when the member removes it ({@link forgetLinkEntries}).
 *
 * @returns how many entries were deleted
 */
export function purgeOrphanedEntries(
  read: TimetableRead,
  knownLinkIds: ReadonlySet<string>
): Promise<number> {
  return rmw(async () => {
    const userId = currentUserId();
    const c = carrier;
    const deviceKey = c?.deviceKey() ?? null;
    if (!userId || !c || !deviceKey) return 0;
    const loaded = await loadPersisted(userId, deviceKey);
    if (loaded.status !== 'ok') return 0;
    const { held } = agedHeld(loaded, 'purge');
    const candidates = orphanKeys(
      held.layer,
      read.links,
      { from: read.from, to: read.to },
      sessionIdsOfRead(read.links),
      knownLinkIds,
      OCC_VERSION
    );
    // THE IDENTITY OF WHAT EACH CANDIDATE WAS NOT FOUND IN: the lessons of its link within a week of its
    // date (every read that can make it a candidate covers that span, so the identity does not depend on
    // the window the screen happened to ask for). No clock, no bytes.
    const identityOf = (key: string): string => {
      const linkId = decodeURIComponent(key.slice(2).split('|')[0] ?? '');
      const at = Date.parse((held.layer.get(key)?.v as { at?: string } | null)?.at ?? '');
      const events = read.links.find((l) => l.linkId === linkId)?.events ?? [];
      return readIdentity(
        events.filter((e) => Math.abs(Date.parse(e.start) - at) <= PURGE_MARGIN_MS)
      );
    };
    const doomed = candidates.filter((k) => {
      const first = held.absent[k];
      return first !== undefined && first !== identityOf(k);
    });
    const absent: Record<string, string> = {};
    for (const k of candidates)
      if (!doomed.includes(k)) absent[k] = held.absent[k] ?? identityOf(k);
    let layer = held.layer;
    for (const key of doomed) {
      const edit = editLayer(layer, key, null, c.deviceId);
      if (edit.ok) layer = edit.layer;
    }
    const changed = doomed.length > 0;
    const sameAbsent = JSON.stringify(absent) === JSON.stringify(held.absent);
    if (!changed && sameAbsent && held === loaded) return 0;
    await persist(userId, deviceKey, { ...held, layer, dirty: held.dirty || changed, absent });
    if (changed) {
      Log.d('timetable', `personal layer: ${doomed.length} entries of vanished sessions purged`);
      notify(userId);
      void flushPersonalLayer();
    }
    return doomed.length;
  });
}

/**
 * The member REMOVES a link: its hides and notes go with it, as ordinary deletions (so they reach the
 * other devices). THE ONLY WAY an entry of a link leaves because of the link - an absence never does
 * (`orphanKeys`) - and the caller has said so in its confirmation. Re-adding the link is a new link.
 *
 * @returns how many entries were deleted
 */
export function forgetLinkEntries(linkId: string): Promise<number> {
  return rmw(async () => {
    const userId = currentUserId();
    const c = carrier;
    const deviceKey = c?.deviceKey() ?? null;
    if (!userId || !c || !deviceKey) return 0;
    const loaded = await loadPersisted(userId, deviceKey);
    if (loaded.status !== 'ok') return 0;
    let layer = loaded.layer;
    let n = 0;
    for (const key of keysOfLink(layer, linkId)) {
      const edit = editLayer(layer, key, null, c.deviceId);
      if (edit.ok) {
        layer = edit.layer;
        n += 1;
      } else {
        Log.w(
          'timetable',
          `personal layer: an entry of the removed link could not be deleted (${edit.reason})`
        );
      }
    }
    if (n === 0) return 0;
    if ((await persist(userId, deviceKey, { ...loaded, layer, dirty: true })) !== 'written')
      return 0;
    Log.i('timetable', `personal layer: ${n} entries of a removed link deleted with it`);
    notify(userId);
    void flushPersonalLayer();
    return n;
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
  flushing = null;
  flushAgain = null;
  owedAnnounce = false;
  lastAgeLogged = undefined;
  clock = () => Date.now();
}
