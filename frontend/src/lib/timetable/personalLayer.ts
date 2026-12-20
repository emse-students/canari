/**
 * THE CALENDRIER'S PERSONAL LAYER, AS A PURE MODEL (owner, 2026-12-19; decision
 * `docs/wiki/decisions/2026-12-19/calendrier-personal-layer-in-mes-notes.md`).
 *
 * What the member adds ON TOP of the school's lessons: a session hidden, a note on a session, an own slot,
 * a subject colour. It is kept on the device and told to the member's other devices as a FULL SNAPSHOT
 * on their own "Mes notes" thread (end-to-end, charter principles 1 and 2); the server holds nothing.
 *
 * THE MERGE IS A STATE-BASED, PER-ENTRY LAST-WRITER-WINS REGISTER WITH NO CLOCK. Every entry carries
 * `r` (a counter: the highest `r` this device had seen for that entry, plus one) and `d` (the writing
 * device's id). An entry beats another when `r` is higher, and on the same `r` when `d` is greater as a
 * string. That order is total, so the merge is commutative, associative and idempotent: devices
 * that receive the same set of snapshots in ANY order and ANY number of times hold the same layer. A
 * causally later edit always wins (it started from a higher `r`); two edits made without seeing each
 * other keep the one of the greater device id. No wall clock arbitrates anything.
 *
 * A DELETION IS AN ENTRY (`v: null`, a tombstone), or it would not converge. THE LAYER IS BOUNDED, NEVER BY
 * EVICTION. A hide, an own slot and their tombstones (which carry the DATE of the session they deleted,
 * `a`) are dropped by the same rule on every device once that date lies before the cut-off
 * ({@link ageCutoff}), and an old one a stale snapshot brings back is dropped again at the next pass.
 * A NOTE NEVER AGES (owner, 2026-12-20), so it has NO tombstone: deleting it writes a FLOOR
 * ({@link FloorBook}, `personalFloors.ts`) that refuses every entry of that key at or below the deleted
 * counter, for ever on the device and on the wire until every device ever seen has acknowledged it. A growing
 * edit past the budget is REFUSED, visibly, instead of forgetting anything.
 *
 * Pure: no DOM, no storage, no network. The only date is the `nowMs` a caller passes to {@link ageCutoff}.
 */
import type { LinkRead } from './api';
import {
  EMPTY_BOOK,
  MAX_FLOORS,
  MAX_INCOMING_FLOORS,
  floorsOf,
  hashKey,
  joinFloors,
  noteCoverR,
  refuses,
  type FloorBook,
  type Floors,
} from './personalFloors';
import type { CalEvent } from './timetableLogic';

/** The snapshot's format number. A frame with another number is not read (and says so). */
export const LAYER_FORMAT = 1;

/** Live entries kept at most, all kinds together. */
export const MAX_LIVE = 500;
/** Days before today a session still counts: older entries and tombstones are dropped ({@link ageCutoff}). */
export const PAST_KEEP_DAYS = 62;
/** The encoded snapshot's ceiling in characters: it travels as ONE frame. */
export const MAX_SNAPSHOT_CHARS = 120_000;
/** A note's text and an own slot's title, in characters. */
export const MAX_NOTE = 240;
export const MAX_SLOT_TITLE = 80;
/** An id part (device id, subject key, slot id, a session id part), in characters. */
const MAX_PART = 120;
/** A session id, in characters: a longer one is not annotatable (a hostile or odd file). */
const MAX_SESSION_ID = 400;
/** A key, in characters: its kind prefix and the longest session id. */
const MAX_KEY = MAX_SESSION_ID + 2;
/** The highest counter an entry may carry: past it an entry is not read, and an edit is refused. */
export const MAX_R = 1_000_000;

/** The four kinds of entry, by the prefix of their key. */
export type EntryKind = 'h' | 'n' | 's' | 'c';

/** A hidden session. `at` is the session's start when it was hidden: it anchors the orphan purge. */
export interface HideValue {
  at: string;
  /** The `occ` derivation version the session id was made under (`OCC_VERSION`): only such an entry may be purged. */
  o?: number;
  /** The session's title when it was hidden, so "Cours masques" can name it. Optional: an older build drops it. */
  t?: string;
}
/** A note on a session. */
export interface NoteValue {
  at: string;
  t: string;
  /** As {@link HideValue.o}. */
  o?: number;
}
/** An own slot: private, never sent to a school link. `s` and `e` are ISO instants or dates. */
export interface SlotValue {
  t: string;
  s: string;
  e: string;
  ad: boolean;
}
/** A subject colour: the NAME of a colour token (`subject-3`), never a raw value. */
export interface ColourValue {
  c: string;
}
export type EntryValue = HideValue | NoteValue | SlotValue | ColourValue;

/** One register of the layer. `v: null` is a deletion that must keep travelling. */
export interface LayerEntry {
  /** `<kind>:<id>`. */
  k: string;
  r: number;
  d: string;
  v: EntryValue | null;
  /** A tombstone's anchor: the date of the session it deleted, so it ages out like the entry did. */
  a?: string;
}

/** The whole layer: entries by key. */
export type Layer = ReadonlyMap<string, LayerEntry>;

/** The empty layer. */
export function emptyLayer(): Layer {
  return new Map();
}

/** Clips `text` to `max` characters. */
function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

function isIso(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 10 && value.length <= 40;
}

/**
 * The identity of a session, which survives an ICS refresh: its LINK, its ICS `UID`, and `occ`, the
 * occurrence's ORIGINAL instant as the parser reports it (`''` for an event that does not repeat, so a
 * school moving a single event keeps its note; the RECURRENCE-ID for a moved occurrence of a series, so
 * moving one keeps its note too). `null` when the id would be unreasonably long.
 *
 * NEVER a title or a time match: an identity that guessed would put a note on another session.
 */
export function sessionIdOf(linkId: string, uid: string, occ: string | null): string | null {
  // A copy kept by an older build carries no occurrence: such a lesson cannot carry a note until re-read.
  if (occ === null) return null;
  const id = [linkId, uid, occ].map(encodeURIComponent).join('|');
  return id.length <= MAX_SESSION_ID ? id : null;
}

/** The key of an entry of `kind` for `id`. */
export function entryKey(kind: EntryKind, id: string): string {
  return `${kind}:${id}`;
}

/** The kind of a key, or `null` when it is not one of ours. */
export function kindOf(key: string): EntryKind | null {
  const kind = key.slice(0, 2);
  return kind === 'h:' || kind === 'n:' || kind === 's:' || kind === 'c:'
    ? (kind[0] as EntryKind)
    : null;
}

/** The optional `o` of a hide or a note, when it is a small whole number. */
function occOf(o: unknown): { o?: number } {
  return typeof o === 'number' && Number.isInteger(o) && o >= 0 && o <= 1000 ? { o } : {};
}

/** A value narrowed to the shape of `kind`, or `null` when it is not that shape. Clips, never guesses. */
export function parseValue(kind: EntryKind, raw: unknown): EntryValue | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const v = raw as Record<string, unknown>;
  switch (kind) {
    case 'h':
      if (!isIso(v.at)) return null;
      return {
        at: v.at,
        ...(typeof v.t === 'string' && v.t.trim() !== ''
          ? { t: clip(v.t.trim(), MAX_SLOT_TITLE) }
          : {}),
        ...occOf(v.o),
      };
    case 'n':
      return isIso(v.at) && typeof v.t === 'string' && v.t.trim() !== ''
        ? { at: v.at, t: clip(v.t, MAX_NOTE), ...occOf(v.o) }
        : null;
    case 's':
      return typeof v.t === 'string' && isIso(v.s) && isIso(v.e) && typeof v.ad === 'boolean'
        ? { t: clip(v.t.trim() || '-', MAX_SLOT_TITLE), s: v.s, e: v.e, ad: v.ad }
        : null;
    case 'c':
      return typeof v.c === 'string' && /^[a-z0-9-]{1,32}$/.test(v.c) ? { c: v.c } : null;
  }
}

/**
 * What orders two entries of the SAME counter and device (a restored backup, two tabs, a build that
 * stored the value differently): the value's own fields first, then how many OPTIONAL fields it carries
 * (an optional field - a hide's title, `o`, a tombstone's anchor - never makes an entry lose to one that
 * lacks it; EVERY FUTURE OPTIONAL FIELD MUST JOIN the `rich` count below, or an older build that omits it
 * could win a tie and erase it), then the complete text. A string that orders the same on every device.
 */
export function tieKey(e: LayerEntry): string {
  const v = e.v as unknown as Record<string, unknown> | null;
  const kind = kindOf(e.k);
  let core = '';
  if (v !== null) {
    core =
      kind === 'h'
        ? JSON.stringify({ at: v.at })
        : kind === 'n'
          ? JSON.stringify({ at: v.at, t: v.t })
          : JSON.stringify(v);
  }
  const rich =
    (kind === 'h' && v?.t !== undefined ? 1 : 0) +
    (v?.o !== undefined ? 1 : 0) +
    (e.a !== undefined ? 1 : 0);
  return `${core}\u0000${rich}\u0000${JSON.stringify(e.v)}${e.a ?? ''}`;
}

/**
 * Whether `a` beats `b`: the higher counter, then the greater device id, then {@link tieKey}, so the
 * order is TOTAL on distinct entries and two devices never keep different values for one (key, r, d).
 */
export function beats(a: LayerEntry, b: LayerEntry): boolean {
  if (a.r !== b.r) return a.r > b.r;
  if (a.d !== b.d) return a.d > b.d;
  return tieKey(a) > tieKey(b);
}

/** The entries of `layer`, tombstones included, in key order (the deterministic order of a snapshot). */
export function entriesOf(layer: Layer): LayerEntry[] {
  return [...layer.values()].sort((x, y) => (x.k < y.k ? -1 : x.k > y.k ? 1 : 0));
}

/** The live (not deleted) entries of one kind. */
export function liveOf<T extends EntryValue>(
  layer: Layer,
  kind: EntryKind
): { id: string; value: T; entry: LayerEntry }[] {
  const out: { id: string; value: T; entry: LayerEntry }[] = [];
  for (const entry of entriesOf(layer)) {
    if (entry.v !== null && kindOf(entry.k) === kind) {
      out.push({ id: entry.k.slice(2), value: entry.v as T, entry });
    }
  }
  return out;
}

/** The live value of one key, or `null`. */
export function valueOf<T extends EntryValue>(layer: Layer, key: string): T | null {
  const entry = layer.get(key);
  return entry && entry.v !== null ? (entry.v as T) : null;
}

/** How many live entries a layer holds. */
export function liveCount(layer: Layer): number {
  let n = 0;
  for (const e of layer.values()) if (e.v !== null) n += 1;
  return n;
}

/** What {@link editLayer} came to. `past`: a hide or an own slot on a session already past the age-out edge. */
export type EditOutcome =
  | {
      ok: true;
      layer: Layer;
      entry: LayerEntry | null;
      /** The floors after the edit, when it changed them (a deleted note): absent otherwise. */
      floors?: Floors;
    }
  | { ok: false; reason: 'full' | 'too_large' | 'invalid' | 'past' | 'floors_full' };

/** The encoded size of a layer, in characters. */
function sizeOf(layer: Layer): number {
  return encodeSnapshot(layer, '').length;
}

/** The date a live entry is anchored to (its session's start), or a tombstone's `a`; `null` for a colour or a note. */
export function anchorOf(e: LayerEntry): string | null {
  // A NOTE NEVER AGES (owner, 2026-12-20, "Garder les notes"; principle 2, the essential is never lost): it
  // stays until the member deletes it, and its tombstone stays so a lagging device cannot bring it back.
  const kind = kindOf(e.k);
  if (kind !== 'h' && kind !== 's') return null;
  if (e.v === null) return e.a ?? null;
  return kind === 'h' ? (e.v as HideValue).at : (e.v as SlotValue).s;
}

/** The instant before which a session is past for good: the start of today (UTC) minus {@link PAST_KEEP_DAYS}. */
export function ageCutoff(nowMs: number): number {
  return pastEdgeOf(nowMs);
}

/**
 * THE ONE DAY DEFINITION of the layer's past edge: the start of the UTC day of `ms` minus
 * {@link PAST_KEEP_DAYS}. The age-out, the refusal of an edit past it and the read window's `from`
 * (`readWindow`, anchored on the view) all use it, so a lesson a view shows is never one the layer drops.
 */
export function pastEdgeOf(ms: number): number {
  const day = 86_400_000;
  return Math.floor(ms / day) * day - PAST_KEEP_DAYS * day;
}

/**
 * Drops every entry - live or tombstone - whose session lies before `cutoffMs`. THE ONE RULE that bounds
 * the layer, applied the same way on every device, so it needs no count cap and no tombstone limit; an
 * entry a peer's stale snapshot brings back is dropped again by the next pass. `dropped` is what left,
 * for the caller to log: nothing leaves without a line.
 */
export function ageOut(layer: Layer, cutoffMs: number): { layer: Layer; dropped: LayerEntry[] } {
  const kept = new Map<string, LayerEntry>();
  const dropped: LayerEntry[] = [];
  for (const e of layer.values()) {
    const anchor = anchorOf(e);
    const ms = anchor === null ? Number.NaN : Date.parse(anchor);
    if (!Number.isNaN(ms) && ms < cutoffMs) dropped.push(e);
    else kept.set(e.k, e);
  }
  return dropped.length === 0 ? { layer, dropped } : { layer: kept, dropped };
}

/** Whether two layers hold the same entries. */
export function layersEqual(a: Layer, b: Layer): boolean {
  return a === b || JSON.stringify(entriesOf(a)) === JSON.stringify(entriesOf(b));
}

/**
 * One local edit: `value` written to `key` (or `null`: deleted), stamped above everything this device
 * had seen for that entry and with this device's id. The stored value is the PARSED one (clipped). A
 * deletion leaves a tombstone anchored to the deleted session's date; a subject colour is never deleted
 * (going back to the automatic colour is the value `auto`), so it needs no tombstone.
 *
 * BOUNDS. An edit that does not GROW the encoded layer (a deletion, a shorter note, a purge) is never
 * refused, even when a merged layer is over the budget. An edit that grows it past the live-entry cap or
 * the size budget is REFUSED (`full`, `too_large`): nothing is forgotten to make room, because what is
 * forgotten is the member's own text. What is past (hides, slots) ages out on its own ({@link ageOut}); note tombstones are compacted by proof.
 */
export function editLayer(
  layer: Layer,
  key: string,
  value: EntryValue | null,
  deviceId: string,
  /** The age-out edge ({@link ageCutoff}): a hide or own slot before it is refused (`past`), never made and dropped silently. */
  cutoffMs?: number,
  /** What the device refuses already: a note's edit starts above its floor, a note's deletion adds one. */
  book: FloorBook = EMPTY_BOOK
): EditOutcome {
  const kind = kindOf(key);
  if (kind === null || key.length > MAX_KEY || deviceId === '' || deviceId.length > MAX_PART) {
    return { ok: false, reason: 'invalid' };
  }
  let stored = value === null ? null : parseValue(kind, value);
  if (value !== null && stored === null) return { ok: false, reason: 'invalid' };
  if (stored === null && kind === 'c') stored = { c: 'auto' };
  const held = layer.get(key);
  // The automatic colour of a subject with no override is what it already is: nothing to store (colour
  // entries would otherwise accumulate for every subject the member only looked at).
  if (kind === 'c' && stored !== null && (stored as { c: string }).c === 'auto') {
    if (!held || held.v === null || (held.v as { c: string }).c === 'auto') {
      return { ok: true, layer, entry: held ?? null };
    }
  }
  if (stored !== null && cutoffMs !== undefined && (kind === 'h' || kind === 's')) {
    const at = Date.parse(kind === 'h' ? (stored as HideValue).at : (stored as SlotValue).s);
    if (!Number.isNaN(at) && at < cutoffMs) return { ok: false, reason: 'past' };
  }
  if (kind === 'n' && stored === null) {
    // A NOTE IS DELETED BY A FLOOR, never a tombstone: nothing is left in the layer to bring it back.
    if (!held) return { ok: false, reason: 'invalid' };
    const h = hashKey(key);
    const at = Math.max(held.r, noteCoverR(book, key)) + 1;
    if (at > MAX_R) return { ok: false, reason: 'invalid' };
    if (book.floors[h] === undefined && Object.keys(book.floors).length >= MAX_FLOORS) {
      return { ok: false, reason: 'floors_full' };
    }
    const without = new Map(layer);
    without.delete(key);
    return { ok: true, layer: without, entry: null, floors: { ...book.floors, [h]: at } };
  }
  let anchor: string | undefined;
  if (stored === null) {
    // Deleting what is not there is nothing to say; deleting what is already deleted is done.
    if (!held) return { ok: false, reason: 'invalid' };
    if (held.v === null) return { ok: true, layer, entry: held };
    anchor = anchorOf(held) ?? undefined;
  }
  const r = Math.max(held?.r ?? 0, kind === 'n' ? noteCoverR(book, key) : 0) + 1;
  if (r > MAX_R) return { ok: false, reason: 'invalid' };
  const entry: LayerEntry = {
    k: key,
    r,
    d: deviceId,
    v: stored,
    ...(anchor !== undefined ? { a: anchor } : {}),
  };
  const next = new Map(layer);
  next.set(key, entry);
  const growing = stored !== null && held?.v == null;
  if (growing && liveCount(next) > MAX_LIVE) return { ok: false, reason: 'full' };
  if (sizeOf(next) > Math.max(MAX_SNAPSHOT_CHARS, sizeOf(layer))) {
    return { ok: false, reason: 'too_large' };
  }
  return { ok: true, layer: next, entry };
}

/** What a merge came to: the merged layer, and whether it differs from the local one. */
export interface MergeResult {
  layer: Layer;
  changed: boolean;
}

/**
 * Merges received entries into `local`: per key, the entry that {@link beats} the other stays. The
 * same set of entries gives the same layer in any order, and merging twice changes nothing. Entries
 * are NOT bounded here beyond the tombstone bound: a peer's layer is taken whole, since refusing a
 * peer's entry would make two devices differ for ever.
 */
export function mergeEntries(local: Layer, incoming: readonly LayerEntry[]): MergeResult {
  const next = new Map(local);
  let changed = false;
  for (const entry of incoming) {
    const held = next.get(entry.k);
    if (!held || beats(entry, held)) {
      next.set(entry.k, entry);
      changed = true;
    }
  }
  return changed ? { layer: next, changed } : { layer: local, changed: false };
}

/** What {@link mergeState} came to. */
export interface StateMerge {
  layer: Layer;
  /** The published floors after the merge. */
  floors: Floors;
  /** The layer or the floors differ from the local ones. */
  changed: boolean;
  /** A floor this device had neither published nor retired reached it: the news that is acknowledged by publishing. */
  learnedFloor: boolean;
}

/**
 * {@link mergeEntries} UNDER THE FLOORS. A floor of the sender (`incomingFloors`, or a note tombstone an
 * older build wrote, read as one) joins ours when it is above both our floor and our retired one - that
 * is {@link StateMerge.learnedFloor}; one already retired is stale news and is neither adopted nor
 * answered, which is what ends an exchange. Every local entry the book then refuses is dropped, and an
 * incoming entry it refuses is never taken. The merge stays commutative, associative and idempotent.
 */
export function mergeState(
  local: Layer,
  book: FloorBook,
  incoming: readonly LayerEntry[],
  incomingFloors: Floors
): StateMerge {
  const wire: Record<string, number> = { ...incomingFloors };
  for (const e of incoming) {
    if (e.v === null && kindOf(e.k) === 'n') {
      const h = hashKey(e.k);
      wire[h] = Math.max(wire[h] ?? 0, e.r);
    }
  }
  const news: Record<string, number> = {};
  for (const [h, r] of Object.entries(wire)) {
    if (r > Math.max(book.floors[h] ?? 0, book.retired[h] ?? 0)) news[h] = r;
  }
  const joined = joinFloors(book.floors, news);
  const next: FloorBook = { floors: joined.floors, retired: book.retired };
  const layer = new Map(local);
  let layerChanged = false;
  for (const e of local.values()) {
    if (refuses(next, e.k, e.r)) {
      layer.delete(e.k);
      layerChanged = true;
    }
  }
  for (const entry of incoming) {
    if (entry.v === null && kindOf(entry.k) === 'n') continue;
    if (refuses(next, entry.k, entry.r)) continue;
    const held = layer.get(entry.k);
    if (!held || beats(entry, held)) {
      layer.set(entry.k, entry);
      layerChanged = true;
    }
  }
  return {
    layer: layerChanged ? layer : local,
    floors: joined.floors,
    changed: layerChanged || joined.raised.length > 0,
    learnedFloor: joined.raised.length > 0,
  };
}

/**
 * What a snapshot CLAIMS to hold, key by key, whether or not this build can read the value: the basis of
 * the answer rule. An entry this build cannot read (a value a newer build accepts, a counter past the
 * cap) still claims its key, with the highest possible counter, so it never makes us answer for it.
 */
export interface Claim {
  k: string;
  r: number;
  d: string;
  /** {@link tieKey} of the entry, when this build could read it (an unreadable entry has none and is never answered). */
  x?: string;
}

/**
 * Whether `local` holds something the sender's CLAIMS lack or hold older: the one reason to ANSWER a
 * snapshot. A claim is compared on its raw (key, counter, device), so what this build dropped cannot
 * start an exchange the sender's parser would drop again. It terminates: an answer carries information
 * its asker did not have, so after one round both hold the same layer and neither has anything to add.
 */
export function holdsNewerThan(local: Layer, claims: readonly Claim[]): boolean {
  const theirs = new Map(claims.map((c) => [c.k, c]));
  for (const entry of local.values()) {
    const other = theirs.get(entry.k);
    if (!other) return true;
    if (entry.r !== other.r) {
      if (entry.r > other.r) return true;
      continue;
    }
    if (entry.d !== other.d) {
      if (entry.d > other.d) return true;
      continue;
    }
    // The same tie-break as {@link beats}, so the two rules can never disagree about who is newer.
    if (other.x !== undefined && tieKey(entry) > other.x) return true;
  }
  return false;
}

/** The snapshot frame's data: the writer's device id, every entry in key order and the floors it still publishes. */
export interface SnapshotData {
  v: typeof LAYER_FORMAT;
  d: string;
  e: LayerEntry[];
  /** The published floors, by key hash; absent when there are none. */
  f?: Floors;
}

/**
 * The snapshot of `layer` as the frame's JSON text. The floors ride with it but are NOT part of the layer's
 * size budget ({@link MAX_SNAPSHOT_CHARS}): they have their own cap ({@link MAX_FLOORS}).
 */
export function encodeSnapshot(layer: Layer, deviceId: string, floors?: Floors): string {
  const f = floors ? Object.keys(floors).sort() : [];
  const data: SnapshotData = {
    v: LAYER_FORMAT,
    d: deviceId,
    e: entriesOf(layer),
    ...(f.length > 0 ? { f: Object.fromEntries(f.map((h) => [h, floors![h]])) } : {}),
  };
  return JSON.stringify(data);
}

/**
 * Reads a received snapshot. A format this build does not know is refused whole (`format`); an entry
 * that is not shaped as one of ours is dropped and counted, never guessed at. Every entry that names a
 * key also yields a {@link Claim}, readable or not (`r` past {@link MAX_R} claims the highest counter).
 */
export function parseSnapshot(
  data: unknown
):
  | { ok: true; entries: LayerEntry[]; claims: Claim[]; floors: Floors; dropped: number }
  | { ok: false; reason: 'format' } {
  const raw = data as { v?: unknown; e?: unknown; f?: unknown } | null;
  if (!raw || raw.v !== LAYER_FORMAT || !Array.isArray(raw.e))
    return { ok: false, reason: 'format' };
  const entries: LayerEntry[] = [];
  const claims: Claim[] = [];
  let dropped = 0;
  for (const item of raw.e as unknown[]) {
    const e = item as Partial<LayerEntry> | null;
    const key = typeof e?.k === 'string' && e.k.length <= MAX_KEY ? e.k : null;
    const claim: Claim | null =
      key === null
        ? null
        : {
            k: key,
            r: typeof e?.r === 'number' && e.r >= 1 && e.r <= MAX_R ? e.r : Infinity,
            d: typeof e?.d === 'string' ? e.d : '',
          };
    if (claim) claims.push(claim);
    const kind = key !== null ? kindOf(key) : null;
    const ok =
      e !== null &&
      kind !== null &&
      typeof e.r === 'number' &&
      Number.isSafeInteger(e.r) &&
      e.r > 0 &&
      e.r <= MAX_R &&
      typeof e.d === 'string' &&
      e.d !== '' &&
      e.d.length <= MAX_PART;
    if (!ok) {
      dropped += 1;
      continue;
    }
    const v = e.v === null ? null : parseValue(kind, e.v);
    if (e.v !== null && v === null) {
      dropped += 1;
      continue;
    }
    const entry: LayerEntry = {
      k: key as string,
      r: e.r as number,
      d: e.d as string,
      v,
      ...(v === null && isIso((e as { a?: unknown }).a) ? { a: (e as { a: string }).a } : {}),
    };
    if (claim) claim.x = tieKey(entry);
    entries.push(entry);
  }
  const wired = floorsOf(raw.f, MAX_INCOMING_FLOORS, MAX_R);
  return { ok: true, entries, claims, floors: wired.floors, dropped: dropped + wired.dropped };
}

/** How far inside a read's window an entry must lie to be purged: a session moved a little stays safe. */
export const PURGE_MARGIN_MS = 7 * 86_400_000;

/**
 * The keys that LOOK orphaned in this read: their session no longer exists. A candidate, never yet a
 * deletion: the caller deletes only a key that is a candidate in TWO SUCCESSIVE reads (durable state, no
 * clock), so one odd read (an empty calendar after a portal session expired, a newly skipped event)
 * erases nothing.
 *
 * A hide or a note is a candidate only when ALL hold: its link was read now with status `ok`, NOT
 * truncated, with NO event skipped or unsupported (a partial parse proves nothing) and AT LEAST ONE event
 * (a link that drops to zero events is a failure to look into, not a school that cancelled everything);
 * the read's window covers its anchor `at` with a margin ({@link PURGE_MARGIN_MS}); and no event of the
 * read carries its session id. Never by title or time, and never for a link the account no longer has.
 *
 * @param sessionIds the session ids of every event of the read, per link
 * @param occVersion the `occ` derivation this build reads under: an entry stamped with another is skipped
 */
export function orphanKeys(
  layer: Layer,
  reads: readonly LinkRead[],
  window: { from: string; to: string },
  sessionIds: ReadonlyMap<string, ReadonlySet<string>>,
  knownLinkIds: ReadonlySet<string>,
  occVersion: number
): string[] {
  const from = new Date(window.from).getTime() + PURGE_MARGIN_MS;
  const to = new Date(window.to).getTime() - PURGE_MARGIN_MS;
  const readable = new Set(
    reads
      .filter(
        (r) =>
          r.status === 'ok' &&
          !r.truncated &&
          r.events.length > 0 &&
          (r.skipped ?? 1) === 0 &&
          (r.unsupported ?? 1) === 0
      )
      .map((r) => r.linkId)
  );
  const out: string[] = [];
  for (const kind of ['h', 'n'] as const) {
    for (const { id, value } of liveOf<HideValue | NoteValue>(layer, kind)) {
      const linkId = decodeURIComponent(id.split('|')[0] ?? '');
      // An entry of a link the account no longer has is NEVER a candidate on an absence: a link's notes
      // and hides go only when the member removes that link, as part of that action (`keysOfLink`).
      if (!knownLinkIds.has(linkId)) continue;
      if (!readable.has(linkId)) continue;
      // An entry made under another derivation of the occurrence key may name a session that this
      // build would spell differently: it is never purged on the strength of a read (it ages out).
      if (value.o !== occVersion) continue;
      const at = new Date(value.at).getTime();
      if (Number.isNaN(at) || at < from || at >= to) continue;
      if (!sessionIds.get(linkId)?.has(id)) out.push(entryKey(kind, id));
    }
  }
  return out;
}

/** The keys of every hide and note of `linkId`: what removing that link, by the member, takes with it. */
export function keysOfLink(layer: Layer, linkId: string): string[] {
  const out: string[] = [];
  for (const kind of ['h', 'n'] as const) {
    for (const { id } of liveOf<HideValue | NoteValue>(layer, kind)) {
      if (decodeURIComponent(id.split('|')[0] ?? '') === linkId) out.push(entryKey(kind, id));
    }
  }
  return out;
}

/** The session ids of every event of a read, per link, for {@link orphanKeys}. */
export function sessionIdsOfRead(reads: readonly LinkRead[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const read of reads) {
    const ids = new Set<string>();
    for (const e of read.events) {
      const id = sessionIdOf(read.linkId, e.uid, e.occ ?? null);
      if (id !== null) ids.add(id);
    }
    out.set(read.linkId, ids);
  }
  return out;
}

/** A lesson as the views draw it with the layer on it. */
export interface Annotated {
  event: CalEvent;
  /** The member's note on it, or `null`. */
  note: string | null;
  /** Its session id, or `null` when it cannot carry a note (an id too long). */
  sessionId: string | null;
}

/** What the layer makes of the school's lessons. */
export interface LayerView {
  /** The lessons to draw: hidden sessions left out, own slots added, a note attached to each. */
  shown: Annotated[];
  /** How many sessions the layer hides in this read (for the "Cours masques" entry). */
  hidden: Annotated[];
}

/** The own slots of the layer as events (their `linkId` is `own`). */
export function slotEvents(layer: Layer, color: string): CalEvent[] {
  const out: CalEvent[] = [];
  for (const { id, value } of liveOf<SlotValue>(layer, 's')) {
    const start = value.ad ? new Date(`${value.s}T00:00:00`) : new Date(value.s);
    const end = value.ad ? new Date(`${value.e}T00:00:00`) : new Date(value.e);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) continue;
    out.push({
      key: `own:${id}`,
      linkId: 'own',
      linkName: '',
      color,
      uid: `own:${id}`,
      occ: null,
      title: value.t,
      allDay: value.ad,
      start,
      end,
      room: null,
      description: null,
      teacher: null,
    });
  }
  return out;
}

/**
 * The layer laid over the school's lessons: a HIDDEN session leaves `shown` and goes to `hidden` (the
 * member's list), a note is attached, own slots are added. The hide is decided AFTER the identity is
 * resolved, on the exact session id, so hiding one session never touches another of the series.
 */
export function applyLayer(events: readonly CalEvent[], layer: Layer, ownColor: string): LayerView {
  const shown: Annotated[] = [];
  const hidden: Annotated[] = [];
  for (const event of events) {
    const sessionId = sessionIdOf(event.linkId, event.uid, event.occ);
    const note =
      sessionId === null ? null : (valueOf<NoteValue>(layer, entryKey('n', sessionId))?.t ?? null);
    const row = { event, note, sessionId };
    if (sessionId !== null && valueOf(layer, entryKey('h', sessionId)) !== null) hidden.push(row);
    else shown.push(row);
  }
  for (const event of slotEvents(layer, ownColor)) {
    shown.push({ event, note: null, sessionId: null });
  }
  shown.sort((a, b) => a.event.start.getTime() - b.event.start.getTime());
  return { shown, hidden };
}
