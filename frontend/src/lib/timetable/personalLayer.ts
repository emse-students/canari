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
/** Tombstones kept at most (the lowest `r` leave first). */
export const MAX_TOMBSTONES = 200;
/** The encoded snapshot's ceiling in characters: it travels as ONE frame. */
export const MAX_SNAPSHOT_CHARS = 60_000;
/** A note's text and an own slot's title, in characters. */
export const MAX_NOTE = 240;
export const MAX_SLOT_TITLE = 80;
/** An id part (device id, subject key, slot id, a session id part), in characters. */
const MAX_PART = 120;
/** A session id, in characters: a longer one is not annotatable (a hostile or odd file). */
const MAX_SESSION_ID = 400;

/** The four kinds of entry, by the prefix of their key. */
export type EntryKind = 'h' | 'n' | 's' | 'c';

/** A hidden session. `at` is the session's start when it was hidden: it anchors the orphan purge. */
export interface HideValue {
  at: string;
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
      return isIso(v.at) ? { at: v.at } : null;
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

/**
 * Whether `a` beats `b`: the higher counter, and on a tie the greater device id. Total on distinct
 * (r, d) pairs; an equal pair is the same write.
 */
export function beats(a: Pick<LayerEntry, 'r' | 'd'>, b: Pick<LayerEntry, 'r' | 'd'>): boolean {
  return a.r !== b.r ? a.r > b.r : a.d > b.d;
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
  | { ok: true; layer: Layer; entry: LayerEntry }
  | { ok: false; reason: 'full' | 'too_large' | 'invalid' };

/**
 * One local edit: `value` written to `key` (or `null`: deleted), stamped above everything this device
 * had seen for that entry and with this device's id. A write that would put the layer over its bounds
 * is REFUSED, never truncated (the caller says so to the member).
 */
export function editLayer(
  layer: Layer,
  key: string,
  value: EntryValue | null,
  deviceId: string
): EditOutcome {
  const kind = kindOf(key);
  if (kind === null || key.length > MAX_PART + 2 || deviceId === '' || deviceId.length > MAX_PART) {
    return { ok: false, reason: 'invalid' };
  }
  if (value !== null && parseValue(kind, value) === null) return { ok: false, reason: 'invalid' };
  const held = layer.get(key);
  if (value !== null && held?.v == null && liveCount(layer) >= MAX_LIVE) {
    return { ok: false, reason: 'full' };
  }
  const entry: LayerEntry = { k: key, r: (held?.r ?? 0) + 1, d: deviceId, v: value };
  const next = new Map(layer);
  next.set(key, entry);
  const result = bounded(next);
  if (encodeSnapshot(result, deviceId).length > MAX_SNAPSHOT_CHARS) {
    return { ok: false, reason: 'too_large' };
  }
  return { ok: true, layer: result, entry };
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
 * Whether `local` holds something `incoming` lacks or holds older: the one reason to ANSWER a snapshot.
 * It terminates the exchange: an answer carries information its asker did not have, so after one round
 * both sides hold the same layer and neither has anything to add.
 */
export function holdsNewerThan(local: Layer, incoming: readonly LayerEntry[]): boolean {
  const theirs = new Map(incoming.map((e) => [e.k, e]));
  for (const entry of local.values()) {
    const other = theirs.get(entry.k);
    if (!other || beats(entry, other)) return true;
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
 * that is not shaped as one of ours is dropped and counted, never guessed at.
 */
export function parseSnapshot(
  data: unknown
): { ok: true; entries: LayerEntry[]; dropped: number } | { ok: false; reason: 'format' } {
  const raw = data as { v?: unknown; e?: unknown } | null;
  if (!raw || raw.v !== LAYER_FORMAT || !Array.isArray(raw.e))
    return { ok: false, reason: 'format' };
  const entries: LayerEntry[] = [];
  let dropped = 0;
  for (const item of raw.e as unknown[]) {
    const e = item as Partial<LayerEntry> | null;
    const kind = typeof e?.k === 'string' ? kindOf(e.k) : null;
    const ok =
      e !== null &&
      kind !== null &&
      typeof e.k === 'string' &&
      e.k.length <= MAX_PART + 2 &&
      typeof e.r === 'number' &&
      Number.isSafeInteger(e.r) &&
      e.r > 0 &&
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
    entries.push({ k: e.k as string, r: e.r as number, d: e.d as string, v });
  }
  return { ok: true, entries, dropped };
}

/** How far inside a read's window an entry must lie to be purged: a session moved a little stays safe. */
const PURGE_MARGIN_MS = 7 * 86_400_000;

/**
 * The keys to delete because their session no longer exists ("Effacee sans rien dire", owner,
 * 2026-12-19). A hide or a note is an ORPHAN only when ALL hold: its link was read now with status `ok`
 * and NOT truncated (a failed or partial read proves nothing), the read's window covers its anchor `at`
 * with a margin ({@link PURGE_MARGIN_MS}), and no event of that read carries its session id. An entry of
 * a link that is no longer the account's is an orphan too. Never by title or time.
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
    reads.filter((r) => r.status === 'ok' && !r.truncated).map((r) => r.linkId)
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
