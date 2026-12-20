/**
 * THE FLOORS OF THE PERSONAL LAYER: how a deleted note stays deleted without a tombstone that has to be
 * kept alive by a clock or by a count of devices (owner, 2026-12-20, "Garder les notes"; decision
 * `docs/wiki/decisions/2026-12-19/calendrier-personal-layer-in-mes-notes.md`). Pure: no DOM, no storage.
 *
 * A FLOOR is `(hash of a note's key) -> r`: every entry of that key whose counter is at or below `r` is
 * REFUSED on merge, whoever sends it and whenever it arrives, and a local one is dropped. Deleting a note
 * writes a floor at the deleted entry's counter plus one, and no tombstone. A later edit of the same key
 * starts above the floor ({@link noteCoverR}), so a re-created note always wins.
 *
 * A removed LINK is a floor too, on the pseudo key `L:<linkId>` at {@link LINK_FLOOR} (link ids are never
 * reused): the hides and notes of that link are refused for good, so one written elsewhere and synced late
 * is dropped.
 *
 * FLOORS ARE NEVER RELEASED (lead, 2026-12-20). A release needs a proof that no device can still hold the
 * note live, and none exists: a device may arrive after it (a new enrolment, a sealed copy that restarted
 * empty), a removed device may come back with its layer, and a floor learned after a peer released it can
 * never be released in turn. So the set only GROWS, joined by the higher counter: any order of exchange
 * gives the same set, and an exchange ends because a device answers only when its peer lacks something it
 * holds. The set is bounded by {@link MAX_FLOORS}, never by forgetting a deletion silently.
 *
 * THE VALUE OF A FLOOR STAYS A PLAIN NUMBER, and no device id or any pair is ever put in `f`: a build that
 * reads `f` compares those numbers to decide whether its peer lacks one, and a value it could not compare
 * would make it answer every snapshot for ever. A change of the floors' shape is a new snapshot format.
 */

/**
 * Floors kept at most, a deletion past it being REFUSED (their own cap, apart from the layer's budget and
 * from MAX_LIVE). A floor is about 24 characters in a snapshot (a 16-character hash, its quotes, colon and
 * comma, a counter of 1 to 7 digits): 5000 of them are about 120 000 characters, the size of the layer's own
 * budget, so a snapshot never exceeds about twice that.
 */
export const MAX_FLOORS = 5000;

/** The counter of a removed link's floor: above every counter, so the cap at a join never drops it first. */
export const LINK_FLOOR = 1_000_000;

/** Floors by key hash: the counter at and below which an entry of that key is refused. */
export type Floors = Readonly<Record<string, number>>;

const MASK_64 = (BigInt(1) << BigInt(64)) - BigInt(1);
const FNV_PRIME = BigInt('0x100000001b3');
const FNV_OFFSET = BigInt('0xcbf29ce484222325');

/**
 * The 64-bit FNV-1a hash of `key` as 16 hex characters: what a floor is filed under. A COLLISION would
 * make a floor refuse a different key's entries at or below its counter; at 5000 floors the chance is
 * about 7e-13, the accepted residual (the decision page says so).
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

/** The counter `floors` refuses for a note `key`; 0 when none. */
export function noteCoverR(floors: Floors, key: string): number {
  return floors[hashKey(key)] ?? 0;
}

/** Whether the link a hide or note key names was removed. */
export function linkRemoved(floors: Floors, key: string): boolean {
  const linkId = linkIdOfKey(key);
  return linkId !== null && (floors[hashKey(linkFloorKey(linkId))] ?? 0) > 0;
}

/**
 * Whether `floors` refuse an entry (`key`, `r`): a note at or below its floor, or a hide or note of a
 * removed link at any counter.
 */
export function refuses(floors: Floors, key: string, r: number): boolean {
  if (linkRemoved(floors, key)) return true;
  return key.startsWith('n:') && r <= noteCoverR(floors, key);
}

/** `a` raised to the higher counter per hash of `b`; `a` itself when `b` adds nothing. */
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

/**
 * `floors` held to `max`, keeping the HIGHEST counters (a removed link's floor is above all of them). Never
 * silent: `dropped` is what left, for the caller to log as an error that accuses.
 */
export function capFloors(floors: Floors, max: number): { floors: Floors; dropped: number } {
  const hashes = Object.keys(floors);
  if (hashes.length <= max) return { floors, dropped: 0 };
  const kept = hashes
    .sort((x, y) => floors[y] - floors[x] || (x < y ? -1 : 1))
    .slice(0, max)
    .sort();
  return {
    floors: Object.fromEntries(kept.map((h) => [h, floors[h]])),
    dropped: hashes.length - max,
  };
}

/** `floors` cleaned from a stored or received object: only 16-hex keys with a whole counter 1..maxR. */
export function floorsOf(raw: unknown, maxR: number): { floors: Floors; dropped: number } {
  const out: Record<string, number> = {};
  let dropped = 0;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { floors: out, dropped };
  for (const [h, r] of Object.entries(raw as Record<string, unknown>)) {
    if (isHash(h) && typeof r === 'number' && Number.isSafeInteger(r) && r >= 1 && r <= maxR) {
      out[h] = r;
    } else dropped += 1;
  }
  return { floors: out, dropped };
}

/** Whether `mine` holds a floor `theirs` lacks or holds lower: the one reason a floor is answered. */
export function floorsAhead(mine: Floors, theirs: Floors): boolean {
  return Object.entries(mine).some(([h, r]) => (theirs[h] ?? 0) < r);
}
