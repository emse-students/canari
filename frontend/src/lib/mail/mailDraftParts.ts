import { Log } from '$lib/utils/Log';

/** One attachment a save was asked to hold: `name` and `source` are null when the composer never knew them. */
export interface CarriedPart {
  name: string | null;
  /** The upload this part came from, when it came from one the reader can remove. */
  source: string | null;
}

/** A part of the saved draft as the read-back lists it. */
export interface StoredPart {
  part: string;
  filename: string;
}

/** What the composer may trust about the parts of a saved draft. */
export interface ProvenParts {
  /** Every part of the draft, with the upload it is known to be (null: not one the reader can remove). */
  parts: { part: string; filename: string; source: string | null }[];
  /** Uploads whose part cannot be told from another part of the same name: removing one is unprovable. */
  ambiguous: string[];
}

export type PartsProof = { ok: true; proven: ProvenParts } | { ok: false; reason: string };

/**
 * Decides whether a read-back of a saved draft can be mapped to what the save carried, from FACTS only:
 * the number of parts and their file names. Zimbra renumbers every part on every save and offers no id
 * the composer controls per part, so a part is tied to its upload ONLY when its name is the sole one of
 * that name on both sides. Anything else is refused, never guessed:
 * - the part count differs (a part was lost or added),
 * - a carried name is not in the read-back often enough (Zimbra renamed it: sanitising, dedup suffix),
 * - an upload that is no longer present (removed meanwhile) shares its name with another part.
 * Uploads sharing a name with another part are returned `ambiguous`: they are held, but removing one is
 * unprovable. `live` says which uploads the reader still has.
 */
export function proveDraftParts(
  carried: CarriedPart[],
  stored: StoredPart[],
  live: (uploadId: string) => boolean
): PartsProof {
  Log.d('MAIL-PARTS', `proving ${stored.length} stored part(s) against ${carried.length} carried`);
  if (stored.length !== carried.length) {
    return { ok: false, reason: `${stored.length} part(s) stored, ${carried.length} carried` };
  }
  const byName = (names: (string | null)[]) => {
    const counts = new Map<string, number>();
    for (const n of names) if (n !== null) counts.set(n, (counts.get(n) ?? 0) + 1);
    return counts;
  };
  const carriedNames = byName(carried.map((c) => c.name));
  const storedNames = byName(stored.map((s) => s.filename));
  const ambiguousNames = new Set<string>();
  for (const [name, count] of carriedNames) {
    const have = storedNames.get(name) ?? 0;
    if (have < count) return { ok: false, reason: 'a carried file name is not in the saved draft' };
    if (have > 1 || count > 1) ambiguousNames.add(name);
  }
  const ambiguous: string[] = [];
  for (const c of carried) {
    if (c.source === null || c.name === null || !ambiguousNames.has(c.name)) continue;
    if (!live(c.source))
      return { ok: false, reason: 'a removed file shares its name with another' };
    ambiguous.push(c.source);
  }
  const sourceOf = new Map<string, string>();
  for (const c of carried) {
    if (c.source !== null && c.name !== null && !ambiguousNames.has(c.name)) {
      sourceOf.set(c.name, c.source);
    }
  }
  const parts = stored.map((s) => ({ ...s, source: sourceOf.get(s.filename) ?? null }));
  return { ok: true, proven: { parts, ambiguous } };
}
