import { BadRequestException } from '@nestjs/common';
import { formAreaRefusal } from '../common/form-refusal-codes';

/**
 * SEATS PER ANSWER (G-SEATS) AND THE EARLY-BIRD PRICE (G-DATEPRICE), owner decisions of 2026-12-25
 * (`docs/wiki/frontend/modules/forms-seats-earlybird-instalments.md`). The pure rules, in one place so
 * `submit`, `resumePayment` and the capacity reads cannot disagree:
 *
 * - an answer takes `seats` seats, 1..`maxSeatsPerAnswer`; the respondent is seat 1 and every other
 *   guest has a NAME (`seatNames`, `seats - 1` of them);
 * - capacity is the SUM of seats, never a count of rows (`seatsFit`);
 * - the early-bird discount applies to the whole answer total, then the seats multiply it
 *   (`applyAnswerFactors`), and the percent that applied is FROZEN on the row when the answer is
 *   sent (the server's database clock decides, never the page).
 */

/** The most seats one answer may take, whatever the form allows (mirrors the migration's CHECK). */
export const MAX_SEATS_PER_ANSWER = 10;
/** The longest name of a guest. */
export const SEAT_NAME_MAX = 80;
/** The most an early-bird may take off: the discount is a lower price, never a free answer. */
export const EARLY_BIRD_MAX_PERCENT = 90;

/** The form fields these rules read. */
export interface SeatsForm {
  anonymous?: boolean | null;
  requiresPayment?: boolean | null;
  maxSeatsPerAnswer?: number | null;
  /** The capacity in seats; empty or 0 for none. */
  maxSubmissions?: number | null;
  earlyBirdEndsAt?: Date | string | null;
  earlyBirdPercent?: number | null;
}

const bad = (
  code: 'FORM_SEATS_INVALID' | 'FORM_SEATS_CONFIG' | 'FORM_EARLY_BIRD_CONFIG',
  why: string
) => new BadRequestException(formAreaRefusal(code, why));

/**
 * Refuses a form configuration these rules cannot honour, as a typed 400: more than one seat on an
 * ANONYMOUS form (its answers wait in batches counted by rows, and a guest name would be kept beside
 * an answer that promised none), an early-bird with one of its two halves missing, or on a form that
 * charges nothing.
 */
export function assertSeatsAndEarlyBirdConfig(form: SeatsForm): void {
  const max = form.maxSeatsPerAnswer ?? 1;
  if (!Number.isInteger(max) || max < 1 || max > MAX_SEATS_PER_ANSWER) {
    throw bad('FORM_SEATS_CONFIG', `maxSeatsPerAnswer must be 1 to ${MAX_SEATS_PER_ANSWER}`);
  }
  // A party larger than the whole capacity could never fit: it would head the waiting list forever.
  if (form.maxSubmissions && max > form.maxSubmissions) {
    throw bad(
      'FORM_SEATS_CONFIG',
      `the capacity (${form.maxSubmissions}) is below the seats one answer may take (${max})`
    );
  }
  if (max > 1 && form.anonymous) {
    throw bad('FORM_SEATS_CONFIG', 'an anonymous form takes one seat per answer');
  }
  const hasPercent = form.earlyBirdPercent != null;
  const hasEnd = form.earlyBirdEndsAt != null;
  if (hasPercent !== hasEnd) {
    throw bad('FORM_EARLY_BIRD_CONFIG', 'an early-bird needs both its end and its percent');
  }
  if (hasPercent) {
    const percent = form.earlyBirdPercent as number;
    if (!Number.isInteger(percent) || percent < 1 || percent > EARLY_BIRD_MAX_PERCENT) {
      throw bad(
        'FORM_EARLY_BIRD_CONFIG',
        `the early-bird percent is 1 to ${EARLY_BIRD_MAX_PERCENT}`
      );
    }
    if (!form.requiresPayment) {
      throw bad('FORM_EARLY_BIRD_CONFIG', 'an early-bird needs a form that charges');
    }
  }
}

/** What a submit asks for, judged. */
export interface SeatsRequest {
  seats: number;
  /** The other guests' names, `seats - 1` of them; null for one seat. */
  seatNames: string[] | null;
}

/**
 * Judges the seats a submit asks for against the form: absent means one seat; more than the form
 * allows, a non-integer, a missing or empty guest name, a name past the bound, or names sent for a
 * single seat are a typed 400 `FORM_SEATS_INVALID`. Names are trimmed.
 */
export function parseSeatsRequest(
  form: Pick<SeatsForm, 'maxSeatsPerAnswer' | 'maxSubmissions'>,
  input: { seats?: unknown; seatNames?: unknown }
): SeatsRequest {
  // Never more than the whole capacity: such a party could not fit even an empty form, and as the
  // head of the waiting list it would block the line for good.
  const allowed = Math.min(form.maxSeatsPerAnswer ?? 1, form.maxSubmissions || Infinity);
  const seats = input.seats === undefined || input.seats === null ? 1 : input.seats;
  if (typeof seats !== 'number' || !Number.isInteger(seats) || seats < 1 || seats > allowed) {
    throw bad('FORM_SEATS_INVALID', `seats must be a whole number from 1 to ${allowed}`);
  }
  if (seats === 1) {
    if (Array.isArray(input.seatNames) && input.seatNames.length > 0) {
      throw bad('FORM_SEATS_INVALID', 'guest names were sent for a single seat');
    }
    return { seats: 1, seatNames: null };
  }
  const names = input.seatNames;
  if (!Array.isArray(names) || names.length !== seats - 1) {
    throw bad('FORM_SEATS_INVALID', `${seats - 1} guest name(s) are needed for ${seats} seats`);
  }
  const trimmed = names.map((name) => (typeof name === 'string' ? name.trim() : ''));
  if (trimmed.some((name) => name === '' || name.length > SEAT_NAME_MAX)) {
    throw bad('FORM_SEATS_INVALID', `each guest needs a name of 1 to ${SEAT_NAME_MAX} characters`);
  }
  return { seats, seatNames: trimmed };
}

/** Whether `seats` more seats fit in a form of `max` seats of which `taken` are taken. */
export function seatsFit(taken: number, seats: number, max: number): boolean {
  return taken + seats <= max;
}

/**
 * The early-bird percent an answer sent NOW gets: the form's, while the instant has not passed
 * (`beforeEnd` is the DATABASE clock's verdict, asked once by the submit), else null.
 */
export function earlyBirdAppliedPercent(
  form: Pick<SeatsForm, 'earlyBirdPercent' | 'earlyBirdEndsAt'>,
  beforeEnd: boolean
): number | null {
  if (form.earlyBirdPercent == null || form.earlyBirdEndsAt == null) return null;
  return beforeEnd ? form.earlyBirdPercent : null;
}

/**
 * The charged total from the quoted one: the early-bird discount first (rounded to the cent, half
 * up), then the seats. ONE function for `submit` (fresh factors) and `resumePayment` (the stored
 * ones), so a resume never charges another amount than the send did.
 */
export function applyAnswerFactors(
  totalCents: number,
  factors: { seats: number; earlyBirdPercent: number | null }
): number {
  const discounted =
    factors.earlyBirdPercent == null
      ? totalCents
      : Math.round((totalCents * (100 - factors.earlyBirdPercent)) / 100);
  return discounted * factors.seats;
}
