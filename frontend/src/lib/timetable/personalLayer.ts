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
 * A DELETION IS AN ENTRY (`v: null`, a tombstone), or it would not converge. Tombstones are bounded
 * ({@link MAX_TOMBSTONES}); a tombstone forgotten by the bound can let a stale snapshot bring an entry
 * back, which the orphan purge ({@link orphanKeys}) heals for sessions, and which is the accepted cost
 * for a hide that the member undid long ago.
 *
 * Pure: no DOM, no storage, no network, no clock.
 */
import type { LinkRead } from './api';
import type { CalEvent } from './timetableLogic';

/** The snapshot's format number. A frame with another number is not read (and says so). */
export const LAYER_FORMAT = 1;

/** Live entries kept at most, all kinds together. */
export const MAX_LIVE = 300;
/** Tombstones kept at most (the lowest `r` leave first). They count in the budget below. */
export const MAX_TOMBSTONES = 100;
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
  /** The session's title when it was hidden, so "Cours masques" can name it. Optional: an older build drops it. */
  t?: string;
}
/** A note on a session. */
export interface NoteValue {
  at: string;
  t: string;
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

/** A value narrowed to the shape of `kind`, or `null` when it is not that shape. Clips, never guesses. */
export function parseValue(kind: EntryKind, raw: unknown): EntryValue | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const v = raw as Record<string, unknown>;
  switch (kind) {
    case 'h':
      if (!isIso(v.at)) return null;
      return typeof v.t === 'string' && v.t.trim() !== ''
        ? { at: v.at, t: clip(v.t.trim(), MAX_SLOT_TITLE) }
        : { at: v.at };
    case 'n':
      return isIso(v.at) && typeof v.t === 'string' && v.t.trim() !== ''
        ? { at: v.at, t: clip(v.t, MAX_NOTE) }
        : null;
    case 's':
      return typeof v.t === 'string' && isIso(v.s) && isIso(v.e) && typeof v.ad === 'boolean'
        ? { t: clip(v.t.trim() || '-', MAX_SLOT_TITLE), s: v.s, e: v.e, ad: v.ad }
        : null;
    case 'c':
      return typeof v.c === 'string' && /^[a-z0-9-]{1,32}$/.test(v.c) ? { c: v.c } : null;
  }
}

/** A value as a string that orders the same on every device: the last tie-break of {@link beats}. */
function valueKey(v: EntryValue | null): string {
  return v === null ? '' : JSON.stringify(v);
}

/**
 * Whether `a` beats `b`: the higher counter, then the greater device id, then (for the same counter on
 * the same device, a restored backup or two tabs) the greater value, so the order is TOTAL on distinct
 * entries and two devices never keep different values for one (key, r, d).
 */
export function beats(a: LayerEntry, b: LayerEntry): boolean {
  if (a.r !== b.r) return a.r > b.r;
  if (a.d !== b.d) return a.d > b.d;
  return valueKey(a.v) > valueKey(b.v);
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

/** Keeps the layer inside its bounds: the oldest tombstones go first, then nothing else is dropped. */
function bounded(map: Map<string, LayerEntry>): Layer {
  const tombs = [...map.values()].filter((e) => e.v === null);
  if (tombs.length > MAX_TOMBSTONES) {
    tombs
      .sort((x, y) => x.r - y.r || (x.k < y.k ? -1 : 1))
      .slice(0, tombs.length - MAX_TOMBSTONES)
      .forEach((e) => map.delete(e.k));
  }
  return map;
}

/** How many live entries a layer holds. */
export function liveCount(layer: Layer): number {
  let n = 0;
  for (const e of layer.values()) if (e.v !== null) n += 1;
  return n;
}

/** What {@link editLayer} came to. */
export type EditOutcome =
  | { ok: true; layer: Layer; entry: LayerEntry; evicted: number }
  | { ok: false; reason: 'full' | 'too_large' | 'invalid' };

/** The encoded size of a layer, in characters. */
function sizeOf(layer: Layer): number {
  return encodeSnapshot(layer, '').length;
}

/**
 * One local edit: `value` written to `key` (or `null`: deleted), stamped above everything this device
 * had seen for that entry and with this device's id. The stored value is the PARSED one (clipped).
 *
 * BOUNDS. An edit that does not GROW the encoded layer (a deletion, a shorter note, a purge) is never
 * refused, even when a merged layer is over the budget: otherwise it could never be made smaller. An
 * edit that grows it past a bound first makes room, deterministically: the live hides and notes whose
 * session starts EARLIEST (`at`, then key) leave, as ordinary tombstones, until it fits - a semester
 * of hides never fills the layer, it only forgets the oldest sessions first. When nothing of that
 * kind is left to forget, the write is REFUSED (`full`, `too_large`), never truncated.
 */
export function editLayer(
  layer: Layer,
  key: string,
  value: EntryValue | null,
  deviceId: string
): EditOutcome {
  const kind = kindOf(key);
  if (kind === null || key.length > MAX_KEY || deviceId === '' || deviceId.length > MAX_PART) {
    return { ok: false, reason: 'invalid' };
  }
  const stored = value === null ? null : parseValue(kind, value);
  if (value !== null && stored === null) return { ok: false, reason: 'invalid' };
  const held = layer.get(key);
  const r = (held?.r ?? 0) + 1;
  if (r > MAX_R) return { ok: false, reason: 'invalid' };
  const entry: LayerEntry = { k: key, r, d: deviceId, v: stored };
  const before = sizeOf(layer);
  let next = new Map(layer);
  next.set(key, entry);
  let evicted = 0;
  const growing = value !== null && held?.v == null;
  const over = (m: Map<string, LayerEntry>) =>
    (growing && liveCount(m) > MAX_LIVE) ||
    sizeOf(bounded(new Map(m))) > Math.max(MAX_SNAPSHOT_CHARS, before);
  while (over(next)) {
    const oldest = oldestEvictable(next, key);
    if (!oldest) {
      return { ok: false, reason: liveCount(next) > MAX_LIVE ? 'full' : 'too_large' };
    }
    const gone = next.get(oldest)!;
    next.set(oldest, { k: oldest, r: gone.r + 1, d: deviceId, v: null });
    evicted += 1;
    if (gone.r + 1 > MAX_R) return { ok: false, reason: 'invalid' };
  }
  return { ok: true, layer: bounded(next), entry, evicted };
}

/** The live hide or note of the earliest session, other than `except`: the first to be forgotten. */
function oldestEvictable(map: ReadonlyMap<string, LayerEntry>, except: string): string | null {
  let best: { k: string; at: string } | null = null;
  for (const e of map.values()) {
    const kind = kindOf(e.k);
    if (e.v === null || e.k === except || (kind !== 'h' && kind !== 'n')) continue;
    const at = (e.v as HideValue | NoteValue).at;
    if (best === null || at < best.at || (at === best.at && e.k < best.k)) best = { k: e.k, at };
  }
  return best?.k ?? null;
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
  return changed ? { layer: bounded(next), changed } : { layer: local, changed: false };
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
    if (entry.r !== other.r ? entry.r > other.r : entry.d > other.d) return true;
  }
  return false;
}

/** The snapshot frame's data: the writer's device id and every entry in key order. */
export interface SnapshotData {
  v: typeof LAYER_FORMAT;
  d: string;
  e: LayerEntry[];
}

/** The snapshot of `layer` as the frame's JSON text. */
export function encodeSnapshot(layer: Layer, deviceId: string): string {
  const data: SnapshotData = { v: LAYER_FORMAT, d: deviceId, e: entriesOf(layer) };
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
  | { ok: true; entries: LayerEntry[]; claims: Claim[]; dropped: number }
  | { ok: false; reason: 'format' } {
  const raw = data as { v?: unknown; e?: unknown } | null;
  if (!raw || raw.v !== LAYER_FORMAT || !Array.isArray(raw.e))
    return { ok: false, reason: 'format' };
  const entries: LayerEntry[] = [];
  const claims: Claim[] = [];
  let dropped = 0;
  for (const item of raw.e as unknown[]) {
    const e = item as Partial<LayerEntry> | null;
    const key = typeof e?.k === 'string' && e.k.length <= MAX_KEY ? e.k : null;
    if (key !== null) {
      const r = typeof e?.r === 'number' && e.r >= 1 ? e.r : Infinity;
      claims.push({ k: key, r: r > MAX_R ? Infinity : r, d: typeof e?.d === 'string' ? e.d : '' });
    }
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
    entries.push({ k: key as string, r: e.r as number, d: e.d as string, v });
  }
  return { ok: true, entries, claims, dropped };
}

/** How far inside a read's window an entry must lie to be purged: a session moved a little stays safe. */
const PURGE_MARGIN_MS = 7 * 86_400_000;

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
 * read carries its session id. An entry of a link that is no longer the account's is a candidate too.
 * Never by title or time.
 *
 * @param sessionIds the session ids of every event of the read, per link
 */
export function orphanKeys(
  layer: Layer,
  reads: readonly LinkRead[],
  window: { from: string; to: string },
  sessionIds: ReadonlyMap<string, ReadonlySet<string>>,
  knownLinkIds: ReadonlySet<string>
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
      if (!knownLinkIds.has(linkId)) {
        out.push(entryKey(kind, id));
        continue;
      }
      if (!readable.has(linkId)) continue;
      const at = new Date(value.at).getTime();
      if (Number.isNaN(at) || at < from || at >= to) continue;
      if (!sessionIds.get(linkId)?.has(id)) out.push(entryKey(kind, id));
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
