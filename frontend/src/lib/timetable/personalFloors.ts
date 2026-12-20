/**
 * THE FLOORS OF THE PERSONAL LAYER: how a deleted note stays deleted without a tombstone that lives for
 * ever (owner, 2026-12-20, "Garder les notes"; decision
 * `docs/wiki/decisions/2026-12-19/calendrier-personal-layer-in-mes-notes.md`). Pure: no DOM, no storage.
 *
 * A FLOOR is `(hash of a note's key) -> r`: every entry of that key whose counter is at or below `r` is
 * REFUSED on merge, whoever sends it and whenever it arrives, and a local one is dropped. Deleting a note
 * writes a floor at the deleted entry's counter plus one, and no tombstone. A later edit of the same key
 * starts above the floor ({@link coverR}), so a re-created note always wins. A floor is a join (the
 * higher counter wins), so devices that exchange snapshots in ANY order hold the same floors.
 *
 * A removed LINK is a floor too, on the pseudo key `L:<linkId>` (link ids are never reused): the hides and
 * notes of that link are refused for good, so one written elsewhere and synced late is dropped.
 *
 * A floor is PUBLISHED (it rides every snapshot, `f`) until every device that could hold the note live
 * has acknowledged it: {@link releasable}. The devices that could are ALL the ids this device ever saw
 * publish or sit in the self thread's tree ({@link Persisted.known}), NOT the current tree: a device that
 * left the tree and comes back keeps its sealed layer, so leaving proves nothing. A released floor moves
 * to `retired` (kept locally, never sent, first in first out), so a stale snapshot that still carries it
 * is refused and is not read as news (which is what ends every exchange: nobody answers a floor they
 * already retired).
 */

/** Floors kept PUBLISHED at most (their own cap, apart from the layer's budget): 2000 of about 24 characters. */
export const MAX_FLOORS = 2000;
/** Retired floors kept locally at most: the refusal memory that ends exchanges, evicted first in first out. */
export const MAX_RETIRED = 4000;
/** The most floors a peer's snapshot may carry before the rest is dropped: twice our own cap. */
export const MAX_INCOMING_FLOORS = 2 * MAX_FLOORS;

/** Floors by key hash: the counter at and below which an entry of that key is refused. */
export type Floors = Readonly<Record<string, number>>;

/** What a device refuses: the floors it still publishes and the ones it has retired. */
export interface FloorBook {
  floors: Floors;
  retired: Floors;
}

/** The empty book. */
export const EMPTY_BOOK: FloorBook = { floors: {}, retired: {} };

const MASK_64 = (BigInt(1) << BigInt(64)) - BigInt(1);
const FNV_PRIME = BigInt('0x100000001b3');
const FNV_OFFSET = BigInt('0xcbf29ce484222325');

/**
 * The 64-bit FNV-1a hash of `key` as 16 hex characters: what a floor is filed under. A COLLISION would
 * make a floor refuse a different key's entries at or below its counter; at 2000 floors the chance is
 * about 1e-13, the accepted residual (the decision page says so).
 */
export function hashKey(key: string): string {
  let h = FNV_OFFSET;
  for (let i = 0; i < key.length; i++) {
    h ^= BigInt(key.charCodeAt(i));
    h = (h * FNV_PRIME) & MASK_64;
  }
  return h.toString(16).padStart(16, '0');
}

const HASH = /^[0-9a-f]{16}$/;

/** Whether `s` is a floor hash as {@link hashKey} writes it. */
export function isHash(s: string): boolean {
  return HASH.test(s);
}

/** The pseudo key of a removed link. */
export function linkFloorKey(linkId: string): string {
  return `L:${linkId}`;
}

/** The link id a hide or note key names, or `null` for any other key (an own slot, a colour). */
export function linkIdOfKey(key: string): string | null {
  if (key.charAt(1) !== ':' || (key.charAt(0) !== 'h' && key.charAt(0) !== 'n')) return null;
  try {
    return decodeURIComponent(key.slice(2).split('|')[0] ?? '');
  } catch {
    return null;
  }
}

/** The counter `book` refuses for a note `key`: its floor or retired floor, whichever is higher; 0 when none. */
export function noteCoverR(book: FloorBook, key: string): number {
  const h = hashKey(key);
  return Math.max(book.floors[h] ?? 0, book.retired[h] ?? 0);
}

/** Whether the link a hide or note key names was removed (a floor on the link, published or retired). */
export function linkRemoved(book: FloorBook, key: string): boolean {
  const linkId = linkIdOfKey(key);
  if (linkId === null) return false;
  const h = hashKey(linkFloorKey(linkId));
  return (book.floors[h] ?? 0) > 0 || (book.retired[h] ?? 0) > 0;
}

/**
 * Whether `book` refuses an entry (`key`, `r`): a note at or below its floor, or a hide or note of a
 * removed link at any counter.
 */
export function refuses(book: FloorBook, key: string, r: number): boolean {
  if (linkRemoved(book, key)) return true;
  return key.startsWith('n:') && r <= noteCoverR(book, key);
}

/** The floor of `a` raised to the higher of the two per hash; `a` itself when `b` adds nothing. */
export function joinFloors(a: Floors, b: Floors): { floors: Floors; raised: string[] } {
  let next: Record<string, number> | null = null;
  const raised: string[] = [];
  for (const [h, r] of Object.entries(b)) {
    if (r > (a[h] ?? 0)) {
      next ??= { ...a };
      next[h] = r;
      raised.push(h);
    }
  }
  return { floors: next ?? a, raised };
}

/** `floors` cleaned from a stored or received object: only 16-hex keys with a whole counter 1..max. */
export function floorsOf(
  raw: unknown,
  max: number,
  maxR: number
): { floors: Floors; dropped: number } {
  const out: Record<string, number> = {};
  let dropped = 0;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { floors: out, dropped };
  for (const [h, r] of Object.entries(raw as Record<string, unknown>)) {
    if (
      Object.keys(out).length < max &&
      isHash(h) &&
      typeof r === 'number' &&
      Number.isSafeInteger(r) &&
      r >= 1 &&
      r <= maxR
    ) {
      out[h] = r;
    } else dropped += 1;
  }
  return { floors: out, dropped };
}

/** The retired floors with `added` appended, the oldest evicted first once past {@link MAX_RETIRED}. */
export function retire(retired: Floors, added: Floors): Floors {
  const next: Record<string, number> = { ...retired };
  for (const [h, r] of Object.entries(added)) {
    // Delete then set so a re-retired hash goes to the back of the order.
    delete next[h];
    next[h] = Math.max(r, retired[h] ?? 0);
  }
  const keys = Object.keys(next);
  for (let i = 0; i < keys.length - MAX_RETIRED; i++) delete next[keys[i]];
  return next;
}

/** Acknowledgements: floor hash to the slots (indexes into `known`) of the devices that published it. */
export type FloorAcks = Readonly<Record<string, readonly number[]>>;

/**
 * The devices that EVER published on the account, or sat in the self thread's tree, as this device saw
 * them. A slot is never reused: a device proven gone is blanked (`''`), so the slots acks name stay true.
 */
export type KnownDevices = readonly string[];

/** `known` with every id of `ids` present; `known` itself when nothing is new. Blank ids are ignored. */
export function registerDevices(known: KnownDevices, ids: readonly string[]): KnownDevices {
  let next: string[] | null = null;
  for (const id of ids) {
    if (id === '' || (next ?? known).includes(id)) continue;
    next ??= [...known];
    next.push(id);
  }
  return next ?? known;
}

/** What a sender's snapshot says about the keys of the floors we hold: its floors and its live notes. */
export interface SenderCover {
  floors: Floors;
  /** Highest counter of a LIVE note by key hash: a note above our floor was written after the deletion. */
  liveNotes: ReadonlyMap<string, number>;
}

/** Whether the sender knows the deletion `floorR` of hash `h`: its floor reaches it, or it wrote past it. */
export function covers(cover: SenderCover, h: string, floorR: number): boolean {
  return (cover.floors[h] ?? 0) >= floorR || (cover.liveNotes.get(h) ?? 0) > floorR;
}

/**
 * Records that `from` acknowledged every floor of `held` it covers. `known` gains `from`. Acks of a hash
 * that is no longer a held floor are dropped. Returns the same objects when nothing changed.
 */
export function recordFloorAcks(
  acks: FloorAcks,
  known: KnownDevices,
  held: Floors,
  cover: SenderCover,
  from: string
): { acks: FloorAcks; known: KnownDevices } {
  const nextKnown = registerDevices(known, [from]);
  const slot = from === '' ? -1 : nextKnown.indexOf(from);
  let next: Record<string, readonly number[]> | null = null;
  for (const h of Object.keys(acks)) {
    if (held[h] === undefined) {
      next ??= { ...acks };
      delete next[h];
    }
  }
  if (slot >= 0) {
    for (const [h, r] of Object.entries(held)) {
      if (!covers(cover, h, r)) continue;
      const have = (next ?? acks)[h] ?? [];
      if (have.includes(slot)) continue;
      next ??= { ...acks };
      next[h] = [...have, slot];
    }
  }
  return { acks: next ?? acks, known: nextKnown };
}

/**
 * The floors every known device (this one excepted) has acknowledged: safe to stop publishing. NOTHING is
 * releasable without `treeRead` (the self thread's tree read and confirmed now): an unreadable tree could
 * hide a device that has never been seen.
 */
export function releasable(
  held: Floors,
  acks: FloorAcks,
  known: KnownDevices,
  selfDevice: string,
  treeRead: boolean
): string[] {
  if (!treeRead) return [];
  const needed: number[] = [];
  known.forEach((id, slot) => {
    if (id !== '' && id !== selfDevice) needed.push(slot);
  });
  return Object.keys(held).filter((h) => needed.every((s) => acks[h]?.includes(s)));
}

/** Whether a floor of `held` has not been acknowledged by `from` and `from` does not cover it: an answer is owed. */
export function floorOwedTo(
  held: Floors,
  acks: FloorAcks,
  known: KnownDevices,
  from: string
): boolean {
  const slot = known.indexOf(from);
  return Object.keys(held).some((h) => slot < 0 || !acks[h]?.includes(slot));
}
