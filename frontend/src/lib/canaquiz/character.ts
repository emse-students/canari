import { m } from '$lib/paraglide/messages';
import { Log } from '$lib/utils/Log';

/**
 * A CanaQuiz character: seven indices into the drawing's catalogue (`characterArt.ts`), the same ones
 * core-service stores on the account and validates against the same sizes
 * (`libs/contracts/canaquiz-character.json`, asserted by `character.test.ts`). Names of every option
 * are Paraglide messages; the picker and the drawing read nothing else.
 * docs/wiki/frontend/modules/canaquiz.md, "Characters".
 */
export interface CanaquizCharacter {
  skin: number;
  hair: number;
  hairColor: number;
  hat: number;
  outfit: number;
  outfitColor: number;
  accessory: number;
}

export type CharacterField = keyof CanaquizCharacter;

/** What a character's face says. */
export type CharacterMood = 'happy' | 'joy' | 'think' | 'worried';

/** How many options each slot has; equal to `sizes` of the shared contract. */
export const CHARACTER_SIZES: Readonly<Record<CharacterField, number>> = {
  skin: 8,
  hair: 7,
  hairColor: 8,
  hat: 13,
  outfit: 10,
  outfitColor: 6,
  accessory: 9,
};

/** The slots in validation order (the shared contract's `fields`). */
export const CHARACTER_FIELDS: readonly CharacterField[] = [
  'skin',
  'hair',
  'hairColor',
  'hat',
  'outfit',
  'outfitColor',
  'accessory',
];

export const CHARACTER_MOODS: readonly CharacterMood[] = ['happy', 'joy', 'think', 'worried'];

/**
 * The grand uniform keeps its original navy tunic for this outfit colour; the others mix theirs into
 * the cloth (`characterArt.ts`). So that colour is NAMED navy for the uniform, whatever the shared
 * colour row says (`characterOptionName`).
 */
export const UNIFORM_NAVY_COLOUR = 0;
const UNIFORM_OUTFIT = 0;

/** The `code` of a refused character, shared with the server. */
export const CANAQUIZ_CHARACTER_INVALID = 'CANAQUIZ_CHARACTER_INVALID';

type CharacterReason =
  | 'not_an_object'
  | 'unknown_field'
  | 'missing_field'
  | 'not_integer'
  | 'out_of_range';

/** Why a spec is not a character: the first slot found wrong, and how. */
export interface CharacterRefusal {
  reason: CharacterReason;
  field: string | null;
}

/** What a member starts from: the first option of every slot. */
export const DEFAULT_CHARACTER: Readonly<CanaquizCharacter> = {
  skin: 0,
  hair: 0,
  hairColor: 0,
  hat: 0,
  outfit: 0,
  outfitColor: 0,
  accessory: 0,
};

/**
 * Judges a spec against the catalogue sizes, in the same order as the server
 * (`apps/core-service/src/users/canaquiz-character.ts`): not an object, an unknown field, then each
 * slot - missing, not an integer, out of range. `canaquiz-character.cases.json` pins the two together.
 */
export function validateCharacter(
  spec: unknown
): { ok: true; character: CanaquizCharacter } | { ok: false; refusal: CharacterRefusal } {
  if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) {
    return { ok: false, refusal: { reason: 'not_an_object', field: null } };
  }
  const record = spec as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!(CHARACTER_FIELDS as readonly string[]).includes(key)) {
      return { ok: false, refusal: { reason: 'unknown_field', field: key } };
    }
  }
  const character = { ...DEFAULT_CHARACTER };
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

/**
 * One random option per slot. `rng` is a `[0, 1)` source, injected so a test (and the picker's "Au
 * hasard") never depends on a clock or on `Math.random` being seeded.
 */
export function randomCharacter(rng: () => number = Math.random): CanaquizCharacter {
  const out = { ...DEFAULT_CHARACTER };
  for (const field of CHARACTER_FIELDS) {
    out[field] = Math.min(CHARACTER_SIZES[field] - 1, Math.floor(rng() * CHARACTER_SIZES[field]));
  }
  return out;
}

/** The previous (`-1`) or next (`1`) option of one slot, wrapping at both ends; the others stay. */
export function stepCharacter(
  spec: CanaquizCharacter,
  field: CharacterField,
  delta: 1 | -1
): CanaquizCharacter {
  const size = CHARACTER_SIZES[field];
  return { ...spec, [field]: (spec[field] + delta + size) % size };
}

const SKIN_NAMES: readonly (() => string)[] = [
  m.canaquiz_char_skin_0,
  m.canaquiz_char_skin_1,
  m.canaquiz_char_skin_2,
  m.canaquiz_char_skin_3,
  m.canaquiz_char_skin_4,
  m.canaquiz_char_skin_5,
  m.canaquiz_char_skin_6,
  m.canaquiz_char_skin_7,
];
const HAIR_NAMES: readonly (() => string)[] = [
  m.canaquiz_char_hair_0,
  m.canaquiz_char_hair_1,
  m.canaquiz_char_hair_2,
  m.canaquiz_char_hair_3,
  m.canaquiz_char_hair_4,
  m.canaquiz_char_hair_5,
  m.canaquiz_char_hair_6,
];
const HAIRCOLOR_NAMES: readonly (() => string)[] = [
  m.canaquiz_char_haircolor_0,
  m.canaquiz_char_haircolor_1,
  m.canaquiz_char_haircolor_2,
  m.canaquiz_char_haircolor_3,
  m.canaquiz_char_haircolor_4,
  m.canaquiz_char_haircolor_5,
  m.canaquiz_char_haircolor_6,
  m.canaquiz_char_haircolor_7,
];
const HAT_NAMES: readonly (() => string)[] = [
  m.canaquiz_char_hat_0,
  m.canaquiz_char_hat_1,
  m.canaquiz_char_hat_2,
  m.canaquiz_char_hat_3,
  m.canaquiz_char_hat_4,
  m.canaquiz_char_hat_5,
  m.canaquiz_char_hat_6,
  m.canaquiz_char_hat_7,
  m.canaquiz_char_hat_8,
  m.canaquiz_char_hat_9,
  m.canaquiz_char_hat_10,
  m.canaquiz_char_hat_11,
  m.canaquiz_char_hat_12,
];
const OUTFIT_NAMES: readonly (() => string)[] = [
  m.canaquiz_char_outfit_0,
  m.canaquiz_char_outfit_1,
  m.canaquiz_char_outfit_2,
  m.canaquiz_char_outfit_3,
  m.canaquiz_char_outfit_4,
  m.canaquiz_char_outfit_5,
  m.canaquiz_char_outfit_6,
  m.canaquiz_char_outfit_7,
  m.canaquiz_char_outfit_8,
  m.canaquiz_char_outfit_9,
];
const OUTFITCOLOR_NAMES: readonly (() => string)[] = [
  m.canaquiz_char_outfitcolor_0,
  m.canaquiz_char_outfitcolor_1,
  m.canaquiz_char_outfitcolor_2,
  m.canaquiz_char_outfitcolor_3,
  m.canaquiz_char_outfitcolor_4,
  m.canaquiz_char_outfitcolor_5,
];
const ACC_NAMES: readonly (() => string)[] = [
  m.canaquiz_char_acc_0,
  m.canaquiz_char_acc_1,
  m.canaquiz_char_acc_2,
  m.canaquiz_char_acc_3,
  m.canaquiz_char_acc_4,
  m.canaquiz_char_acc_5,
  m.canaquiz_char_acc_6,
  m.canaquiz_char_acc_7,
  m.canaquiz_char_acc_8,
];

/** One row of the picker: its slot, the label of the slot and the name of each option. */
export interface CharacterSlot {
  field: CharacterField;
  label: () => string;
  names: readonly (() => string)[];
}

/** The name of the option a spec has chosen in a row: the colour row says what the outfit really is. */
export function characterOptionName(slot: CharacterSlot, spec: CanaquizCharacter): string {
  if (
    slot.field === 'outfitColor' &&
    spec.outfit === UNIFORM_OUTFIT &&
    spec.outfitColor === UNIFORM_NAVY_COLOUR
  )
    return m.canaquiz_char_outfitcolor_navy();
  return slot.names[spec[slot.field]]();
}

/** The picker's rows, in the order the mock-up shows them. */
export const CHARACTER_SLOTS: readonly CharacterSlot[] = [
  { field: 'skin', label: m.canaquiz_char_slot_skin, names: SKIN_NAMES },
  { field: 'hair', label: m.canaquiz_char_slot_hair, names: HAIR_NAMES },
  { field: 'hairColor', label: m.canaquiz_char_slot_haircolor, names: HAIRCOLOR_NAMES },
  { field: 'hat', label: m.canaquiz_char_slot_hat, names: HAT_NAMES },
  { field: 'outfit', label: m.canaquiz_char_slot_outfit, names: OUTFIT_NAMES },
  { field: 'outfitColor', label: m.canaquiz_char_slot_outfitcolor, names: OUTFITCOLOR_NAMES },
  { field: 'accessory', label: m.canaquiz_char_slot_acc, names: ACC_NAMES },
];

/**
 * The six rows of the game picker (the mock-up has no outfit-colour row): the outfit colour is
 * drawn at random whenever the outfit changes, see {@link stepGameCharacter}.
 */
export const GAME_SLOTS: readonly CharacterSlot[] = CHARACTER_SLOTS.filter(
  (slot) => slot.field !== 'outfitColor'
);

/** Steps one game-picker row; a new outfit comes with a random colour, since no row picks one. */
export function stepGameCharacter(
  spec: CanaquizCharacter,
  field: CharacterField,
  delta: 1 | -1,
  rng: () => number = Math.random
): CanaquizCharacter {
  const next = stepCharacter(spec, field, delta);
  if (field !== 'outfit') return next;
  const size = CHARACTER_SIZES.outfitColor;
  Log.d('CANAQUIZ', 'game picker: outfit changed, drawing a new outfit colour');
  return { ...next, outfitColor: Math.min(size - 1, Math.floor(rng() * size)) };
}

/** What the character page draws: the picker, the "not open" card, or an error with a retry. */
export type CharacterPageState = 'open' | 'unavailable' | 'failed';

/**
 * Reads the availability probe into the page state. A probe that throws is `failed`, never `open`:
 * an unknown answer is not a yes (a fallback is a signal, not a path), so the page offers a retry.
 */
export async function characterPageState(
  probe: () => Promise<boolean>
): Promise<CharacterPageState> {
  Log.d('CANAQUIZ', 'reading the availability for the character page');
  try {
    if (await probe()) return 'open';
    Log.d('CANAQUIZ', 'feature switched off on this estate, picker not drawn');
    return 'unavailable';
  } catch (err) {
    Log.w('CANAQUIZ', `availability unknown, picker not drawn: ${String(err)}`);
    return 'failed';
  }
}
