/**
 * THE PERSONAL LAYER ON THIS DEVICE AND BETWEEN THE MEMBER'S DEVICES (owner, 2026-12-19; decision
 * `docs/wiki/decisions/2026-12-19/calendrier-personal-layer-in-mes-notes.md`).
 *
 * Not reactive and not Svelte: the MLS pipeline (the receiving half) and the screen's store
 * (`personalLayerStore.svelte.ts`) both use it. It owns three things.
 *
 * 1. THE SEALED COPY. The layer, plus two small facts about its sync, is kept sealed under the device
 *    key (`sealedDraftStore`, one slot). Every read-modify-write is SERIALISED through one chain, so a
 *    frame landing while a local edit is being written never loses either.
 * 2. THE FRAME. `calendar_personal` carries a FULL SNAPSHOT, sent on the account's own "Mes notes"
 *    thread, the only channel only the member's devices belong to. Silent and durable like every control
 *    event. A receiver merges ({@link mergeEntries}), keeps what it merged, and ANSWERS with its own
 *    snapshot only when it holds something the sender lacked ({@link holdsNewerThan}), which also
 *    serves a device that has just joined: it announces its (maybe empty) snapshot once and every
 *    device holding more answers. No ask frame, no join detection, no clock.
 * 3. THE CARRIER. The chat host registers how to reach "Mes notes" ({@link setPersonalCarrier}); this
 *    module never imports the chat singleton.
 *
 * THE SELF GROUP MAY NOT EXIST YET. A local edit is ALWAYS written to the sealed copy first and marked
 * `dirty`. {@link flushPersonalLayer} then asks the carrier for the self thread (created silently, as
 * "Tout marquer comme lu" does, or `arriving` while another device's Welcome has not reached this
 * one). Only a snapshot ENQUEUED clears `dirty`; until then the next flush (a change, the section's
 * opening, a new carrier) tries again. Nothing is lost and nothing waits on a timer.
 */
import { currentUserId } from '$lib/stores/userState.svelte';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import { sealedDraftStore, type SealedWrite } from '$lib/utils/sealedDraftStore';
import {
  LAYER_FORMAT,
  editLayer,
  emptyLayer,
  encodeSnapshot,
  entriesOf,
  holdsNewerThan,
  mergeEntries,
  parseSnapshot,
  type EntryValue,
  type Layer,
  type LayerEntry,
} from './personalLayer';

import { CALENDAR_PERSONAL_EVENT } from './personalLayerFrame';
export { CALENDAR_PERSONAL_EVENT };

const SLOT = 'layer';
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
  /** The sealed copy is there and will not open: nothing is written over it. */
  frozen: boolean;
}

/** How this device reaches "Mes notes". Registered by the chat host once a session is up. */
export interface PersonalCarrier {
  /** This install's device id: the tie-break of the merge. */
  deviceId: string;
  /** The device key the sealed copy is under, or `null` while the session is locked. */
  deviceKey(): string | null;
  /**
   * The self thread's key, created silently when the account has none. `null` when it is not available
   * now (still arriving from another device, or a failure: logged by the carrier).
   */
  ensureSelf(): Promise<string | null>;
  /** The self thread's key when this device already holds it, else `null`. Creates nothing. */
  findSelf(): string | null;
  /** Enqueues one snapshot on the self thread; false when the queue could not take it. */
  send(selfKey: string, snapshotJson: string): Promise<boolean>;
}

let carrier: PersonalCarrier | null = null;
// A plain Set: a registry of listeners, not state a screen reads.
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a registry
const listeners = new Set<(userId: string) => void>();

export function setPersonalCarrier(next: PersonalCarrier | null): void {
  if (next === null) cache = null;
  carrier = next;
  if (next) void flushPersonalLayer();
}

/** The device key the sealed copy is under, or `null` while no session carries one. */
export function personalDeviceKey(): string | null {
  return carrier?.deviceKey() ?? null;
}

/** Tells `listener` whenever a received snapshot changed the layer on this device. */
export function onPersonalLayerChanged(listener: (userId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The writes of one device, one after the other. */
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(job: () => Promise<T>): Promise<T> {
  const run = chain.then(job, job);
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
}

function isStored(raw: unknown): raw is Stored {
  const s = raw as Partial<Stored> | null;
  return !!s && s.v === LAYER_FORMAT && Array.isArray(s.e) && typeof s.dirty === 'boolean';
}

/**
 * What this device holds in MEMORY of the sealed copy. The store logs every read it makes, and this
 * module reads at each edit, flush and frame: one read per session (and per change made by another tab,
 * which the `storage` event announces) keeps that to one line, and keeps a frame and a gesture from
 * each opening the same entry again.
 */
let cache: { userId: string; deviceKey: string; held: Persisted } | null = null;

/** Forgets the memory copy: the next read opens the sealed one. */
export function dropPersonalLayerCache(): void {
  cache = null;
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (!event.key?.startsWith(ACCOUNT_KEY.timetablePersonal('', '').slice(0, -1))) return;
    // Another tab of this browser wrote the layer: what we hold is stale, and so is what screens draw.
    const userId = cache?.userId ?? currentUserId();
    cache = null;
    if (userId) notify(userId);
  });
}

/** What this device keeps for `userId` (empty when nothing, or when it cannot be opened: `frozen`). */
export async function loadPersisted(userId: string, deviceKey: string): Promise<Persisted> {
  if (cache && cache.userId === userId && cache.deviceKey === deviceKey) return cache.held;
  const held = await openPersisted(userId, deviceKey);
  if (!held.frozen) cache = { userId, deviceKey, held };
  return held;
}

async function openPersisted(userId: string, deviceKey: string): Promise<Persisted> {
  const found = await store.read(userId, deviceKey, SLOT, SLOT);
  if (found.state === 'absent') {
    return { layer: emptyLayer(), dirty: false, announcedIn: null, frozen: false };
  }
  if (found.state === 'unopenable' || !isStored(found.value)) {
    Log.w(
      'timetable',
      'the personal layer kept on this device will not open: nothing is written over it'
    );
    return { layer: emptyLayer(), dirty: false, announcedIn: null, frozen: true };
  }
  const parsed = parseSnapshot({ v: found.value.v, e: found.value.e });
  const entries = parsed.ok ? parsed.entries : [];
  return {
    layer: mergeEntries(emptyLayer(), entries).layer,
    dirty: found.value.dirty,
    announcedIn: found.value.announcedIn ?? null,
    frozen: false,
  };
}

async function persist(userId: string, deviceKey: string, p: Persisted): Promise<SealedWrite> {
  if (p.frozen) return 'failed';
  const body: Stored = {
    v: LAYER_FORMAT,
    e: entriesOf(p.layer),
    dirty: p.dirty,
    announcedIn: p.announcedIn,
  };
  const outcome = await store.write(userId, deviceKey, SLOT, SLOT, body);
  if (outcome === 'written') cache = { userId, deviceKey, held: p };
  if (outcome !== 'written') {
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
    if (held.frozen) return { ok: false, reason: 'not_kept' };
    const edit = editLayer(held.layer, key, value, c.deviceId);
    if (!edit.ok) return edit;
    const next: Persisted = { ...held, layer: edit.layer, dirty: true };
    if ((await persist(userId, deviceKey, next)) !== 'written') {
      return { ok: false, reason: 'not_kept' };
    }
    notify(userId);
    void flushPersonalLayer();
    return { ok: true, layer: edit.layer };
  });
}

/**
 * Tells the other devices what is owed, and announces this device's snapshot once per self thread.
 * `announce` is passed by the section's opening only. Safe to call at any time and any number of times:
 * with nothing owed and the thread already
 * announced, it does nothing.
 */
export function flushPersonalLayer(opts: { announce?: boolean } = {}): Promise<void> {
  return serial(async () => {
    const userId = currentUserId();
    const c = carrier;
    const deviceKey = c?.deviceKey() ?? null;
    if (!userId || !c || !deviceKey) return;
    const held = await loadPersisted(userId, deviceKey);
    if (held.frozen) return;
    // Without a change owed, only the Calendrier's own opening announces: an account that never uses it
    // sends nothing.
    if (!held.dirty && opts.announce !== true) return;
    // Nothing to say once no change is owed and this thread was already told.
    if (!held.dirty && held.announcedIn !== null && held.announcedIn === c.findSelf()) return;
    let selfKey: string | null = null;
    try {
      // A change owed may CREATE "Mes notes"; a bare announcement never does (an account that never
      // used the Calendrier gets no thread from it).
      selfKey = held.dirty ? await c.ensureSelf() : c.findSelf();
    } catch (e) {
      Log.w('timetable', `personal layer: no self thread to carry it: ${String(e)}`);
    }
    if (!selfKey) {
      Log.d('timetable', 'personal layer: no self thread yet, the change stays owed');
      return;
    }
    if (!held.dirty && held.announcedIn === selfKey) return;
    let sent = false;
    try {
      sent = await c.send(selfKey, encodeSnapshot(held.layer, c.deviceId));
    } catch (e) {
      Log.w('timetable', `personal layer: not sent: ${String(e)}`);
    }
    if (!sent) return;
    await persist(userId, deviceKey, { ...held, dirty: false, announcedIn: selfKey });
    Log.d(
      'timetable',
      `personal layer: snapshot of ${held.layer.size} entries told on the self thread`
    );
  });
}

/**
 * Applies a snapshot received on the self thread: merged into the sealed copy, listeners told, and
 * ANSWERED when this device holds something the sender lacked. The caller (the pipeline) has already
 * checked the frame is the account's own, on its self thread.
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
    if (held.frozen) return { refused: 'the layer kept here will not open' };
    const merge = mergeEntries(held.layer, parsed.entries);
    // Whether to answer is decided on the MERGED layer against what the sender said: it lacks
    // whatever we hold that is newer, or that it did not name.
    const answer = holdsNewerThan(merge.layer, parsed.entries);
    let announcedIn = held.announcedIn;
    let answered = false;
    const c = carrier;
    if (answer && c) {
      try {
        answered = await c.send(selfKey, encodeSnapshot(merge.layer, c.deviceId));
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

function notify(userId: string): void {
  for (const l of listeners) {
    try {
      l(userId);
    } catch (e) {
      Log.w('timetable', `a personal layer listener failed: ${String(e)}`);
    }
  }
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
