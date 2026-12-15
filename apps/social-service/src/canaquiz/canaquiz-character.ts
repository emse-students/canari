/**
 * The character a GUEST draws at join. The catalogue sizes mirror core-service's
 * `canaquiz-character.ts` (the account character) and the picker's own; `libs/contracts/
 * canaquiz-character.json` is the one source, and `canaquiz-character.spec.ts` asserts these
 * constants equal it and that this validator judges every shared case like the others.
 */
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
export const CHARACTER_FIELDS = Object.keys(CHARACTER_SIZES) as readonly CharacterField[];
export type CanaquizCharacter = Record<CharacterField, number>;

export interface CharacterRefusal {
  reason: 'not_an_object' | 'unknown_field' | 'missing_field' | 'not_integer' | 'out_of_range';
  field: string | null;
}

/** Judges a body against the catalogue sizes; the first refusal, in field order. Never throws. */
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
