/**
 * THE DOCUMENT THE REFERENTS SIGN: the form, the emergency contacts, the acknowledgement, and their own
 * names. Its hash is in the signed chain, so a server can neither add "your name?" to the form nor
 * swap two names and have a depositor exclude the wrong person.
 */
import type { FormItem } from '$lib/forms/api';
import { sha256Hex } from './hash';
import { VssError } from './engine';
import { isQuietProse } from './prose';

/** Somebody to call before, or instead of, filing a report. */
export interface EmergencyContact {
  name: string;
  phone?: string;
  url?: string;
  note?: string;
}

export interface SchemeDocument {
  /** The referents' names by account, as their colleagues signed them. */
  names: Record<string, string>;
  /** What the first screen says, in Markdown. */
  welcome: string;
  emergency: EmergencyContact[];
  questions: FormItem[];
  /** Shown by the depositor's own app once the report is filed. */
  acknowledgement: string;
  /** Years a CLOSED dossier is kept before the machine destroys it (the server reads the same number). */
  retentionYears: number;
  /** Days an erase asked for by the depositor waits, so a pressured one can be cancelled. */
  eraseDelayDays: number;
}

const VERSION = 1;

/** Until the referents give their number (owner, 2026-12-19): five years after closure. */
export const DEFAULT_RETENTION_YEARS = 5;
/** Until the referents give their number (owner, 2026-12-19): two weeks. */
export const DEFAULT_ERASE_DELAY_DAYS = 14;
/** The bounds of the two numbers: the core refuses a retention outside 1..30, the server a delay outside 1..365. */
export const RETENTION_YEARS_RANGE = { min: 1, max: 30 } as const;
export const ERASE_DELAY_DAYS_RANGE = { min: 1, max: 365 } as const;

const isWhole = (value: unknown, range: { min: number; max: number }): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= range.min && value <= range.max;

/**
 * The questions a report may hold. A file is encrypted on the phone and sent on routes of its own
 * (`attachments.ts`); no price, no audience: the builder's other types need a server that reads the
 * answers.
 */
export const REPORT_QUESTION_TYPES: readonly string[] = [
  'short_text',
  'long_text',
  'single_choice',
  'multiple_choice',
  'dropdown',
  'linear_scale',
  'file',
  'text_block',
];

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string';
const isOptionalText = (value: unknown) => value === undefined || isText(value);

const isProse = (value: unknown): value is string => isText(value) && isQuietProse(value);

/** The widest scale a question draws, one button per step. */
const SCALE_STEPS = 11;

function isScale(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (!isFields(value)) return false;
  const { min, max, minLabel, maxLabel } = value;
  return (
    Number.isInteger(min) &&
    Number.isInteger(max) &&
    (min as number) < (max as number) &&
    (max as number) - (min as number) < SCALE_STEPS &&
    isOptionalText(minLabel) &&
    isOptionalText(maxLabel)
  );
}

function isContact(value: unknown): boolean {
  return (
    isFields(value) &&
    isText(value.name) &&
    isOptionalText(value.phone) &&
    isOptionalText(value.note) &&
    (value.url === undefined || (isText(value.url) && value.url.startsWith('https://')))
  );
}

/** Shown according to another ANSWER, the one condition this device can judge alone. */
function isAnswerCondition(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (isFields(value) && Object.keys(value).every((key) => key === 'answer'))
  );
}

function isQuestion(value: unknown): boolean {
  if (!isFields(value)) return false;
  const { id, type, label, required, options } = value;
  const optionsFit =
    options === undefined ||
    (Array.isArray(options) &&
      options.every((option) => isFields(option) && isText(option.id) && isText(option.label)));
  return (
    isText(id) &&
    isText(label) &&
    typeof required === 'boolean' &&
    isText(type) &&
    REPORT_QUESTION_TYPES.includes(type) &&
    // A picture would be asked from a server by whoever reads the form, and a condition on the
    // profile needs one that knows who answers.
    value.imageUrl === undefined &&
    (value.description === undefined || value.description === null || isProse(value.description)) &&
    isScale(value.scale) &&
    isAnswerCondition(value.showIf) &&
    optionsFit
  );
}

/** A document with nothing in it yet: the first one a scheme's referents write. */
export const EMPTY_DOCUMENT: SchemeDocument = {
  names: {},
  welcome: '',
  emergency: [],
  questions: [],
  acknowledgement: '',
  retentionYears: DEFAULT_RETENTION_YEARS,
  eraseDelayDays: DEFAULT_ERASE_DELAY_DAYS,
};

/**
 * The text the referents sign: its SHA-256 goes into the chain's `publish-form`. The fields in a fixed
 * order, so a document unchanged is the same text.
 */
export function encodeDocument(document: SchemeDocument): string {
  const { names, welcome, emergency, questions, acknowledgement, retentionYears, eraseDelayDays } =
    document;
  return JSON.stringify({
    v: VERSION,
    names,
    welcome,
    emergency,
    questions,
    acknowledgement,
    retentionYears,
    eraseDelayDays,
  });
}

/**
 * Reads a document after checking that it is THE one the chain signs.
 *
 * @param hash the hash the chain (or the report filed under it) carries.
 * @throws VssError `document` when it is another text or not a document, `update-required` when it
 *   comes from a newer app.
 */
export async function readSignedDocument(text: string, hash: string): Promise<SchemeDocument> {
  if ((await sha256Hex(new TextEncoder().encode(text))) !== hash) throw new VssError('document');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new VssError('document');
  }
  if (!isFields(value)) throw new VssError('document');
  if (value.v !== VERSION) throw new VssError('update-required');
  const { names, welcome, emergency, questions, acknowledgement } = value;
  // A document signed before the life cycle says neither number: the defaults then apply, as on the server.
  const { retentionYears = DEFAULT_RETENTION_YEARS, eraseDelayDays = DEFAULT_ERASE_DELAY_DAYS } =
    value;
  const reads =
    isWhole(retentionYears, RETENTION_YEARS_RANGE) &&
    isWhole(eraseDelayDays, ERASE_DELAY_DAYS_RANGE) &&
    isFields(names) &&
    Object.values(names).every(isText) &&
    isProse(welcome) &&
    isProse(acknowledgement) &&
    Array.isArray(emergency) &&
    emergency.every(isContact) &&
    Array.isArray(questions) &&
    questions.every(isQuestion);
  if (!reads) throw new VssError('document');
  return {
    names: names as Record<string, string>,
    welcome,
    emergency: emergency as EmergencyContact[],
    questions: (questions as FormItem[]).map((question) => ({
      ...question,
      options: question.options?.map((option) => ({ ...option, priceModifier: 0 })),
    })),
    acknowledgement,
    retentionYears: retentionYears as number,
    eraseDelayDays: eraseDelayDays as number,
  };
}
