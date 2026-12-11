/**
 * A CanaQuiz character as the server holds it: seven indices into the drawing's catalogue, nothing
 * else (docs/wiki/frontend/modules/canaquiz.md, "Characters"). The catalogue itself (the polygons, the
 * names) lives in the frontend; the server only needs how MANY options each slot has, so it refuses an
 * index no client could draw. The sizes equal `libs/contracts/canaquiz-character.json`, which
 * `canaquiz-character.spec.ts` reads, and the picker validates with the same file.
 */

/** How many options each slot of the catalogue has. */
export const CHARACTER_SIZES = {
  skin: 8,
  hair: 7,
  hairColor: 8,
  hat: 13,
  outfit: 10,
  outfitColor: 6,
  accessory: 9,
} as const;

export type CharacterField = keyof typeof CHARACTER_SIZES;

/** The slots in the order the validator checks them, so the FIRST refusal is the same on every side. */
export const CHARACTER_FIELDS = Object.keys(CHARACTER_SIZES) as readonly CharacterField[];

/** A character: one index per slot, each in `[0, CHARACTER_SIZES[slot])`. */
export type CanaquizCharacter = Record<CharacterField, number>;

/** The stable `code` of a refused character; the picker words it from `reason` and `field`. */
export const CANAQUIZ_CHARACTER_INVALID = 'CANAQUIZ_CHARACTER_INVALID';

export const CHARACTER_REASONS = [
  'not_an_object',
  'unknown_field',
  'missing_field',
  'not_integer',
  'out_of_range',
] as const;
export type CharacterReason = (typeof CHARACTER_REASONS)[number];

/** Why a body is not a character: the first slot found wrong, and how. */
export interface CharacterRefusal {
  reason: CharacterReason;
  field: string | null;
}

/** The caller's own refusal, thrown at the boundary and mapped to a typed 400 by the controller. */
export class CanaquizCharacterInvalidError extends Error {
  constructor(readonly refusal: CharacterRefusal) {
    super(`canaquiz character refused: ${refusal.reason} (${refusal.field ?? 'whole body'})`);
    this.name = 'CanaquizCharacterInvalidError';
  }
}

/**
 * Judges a body against the catalogue sizes. Returns the character, or the first refusal: a body that
 * is not a plain object, then a field the catalogue does not have, then each slot in
 * {@link CHARACTER_FIELDS} order - missing, not an integer, out of range. Never throws.
 */
export function validateCharacter(
  body: unknown
): { ok: true; character: CanaquizCharacter } | { ok: false; refusal: CharacterRefusal } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, refusal: { reason: 'not_an_object', field: null } };
  }
  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!(CHARACTER_FIELDS as readonly string[]).includes(key)) {
      return { ok: false, refusal: { reason: 'unknown_field', field: key } };
    }
  }
  const character = {} as CanaquizCharacter;
  for (const field of CHARACTER_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(record, field)) {
      return { ok: false, refusal: { reason: 'missing_field', field } };
    }
    const value = record[field];
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      return { ok: false, refusal: { reason: 'not_integer', field } };
    }
    if (value < 0 || value >= CHARACTER_SIZES[field]) {
      return { ok: false, refusal: { reason: 'out_of_range', field } };
    }
    character[field] = value;
  }
  return { ok: true, character };
}
