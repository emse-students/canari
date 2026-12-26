/**
 * SEATS PER ANSWER (G-SEATS) AND THE EARLY-BIRD PRICE (G-DATEPRICE), the page's half
 * (`docs/wiki/frontend/modules/forms-seats-earlybird-instalments.md`). The SERVER judges everything
 * (`seats-and-early-bird.ts`: the seats the form allows, the instant on the database clock, the
 * capacity); this file only draws it and sends what it drew. The price arithmetic mirrors the
 * server's `applyAnswerFactors` and is pinned to the same table of cases (`seats.test.ts`).
 */

/** The most seats one answer may take, whatever the form allows (mirrors the server). */
export const MAX_SEATS_PER_ANSWER = 10;
/** The longest name of a guest (mirrors the server). */
export const SEAT_NAME_MAX = 80;

/** One answer's party: the seats it takes and the names of the guests beyond the respondent. */
export interface Party {
  seats: number;
  /** One per extra seat, `seats - 1` of them, possibly still empty while typed. */
  names: string[];
}

/** A party of one: the respondent alone. */
export const SOLO: Party = { seats: 1, names: [] };

/** The form fields the page reads. */
export interface SeatsForm {
  maxSeatsPerAnswer?: number | null;
  earlyBirdPercent?: number | null;
  earlyBirdEndsAt?: string | null;
}

/** How many seats the form lets an answer take (1 when it says nothing). */
export function seatsAllowed(form: SeatsForm): number {
  return Math.min(MAX_SEATS_PER_ANSWER, Math.max(1, form.maxSeatsPerAnswer ?? 1));
}

/** A party resized to `seats` (clamped to `max`): names kept, new ones empty, extra ones dropped. */
export function resizeParty(party: Party, seats: number, max: number): Party {
  const next = Math.min(Math.max(1, Math.trunc(seats)), max);
  const names = party.names.slice(0, next - 1);
  while (names.length < next - 1) names.push('');
  return { seats: next, names };
}

/** Whether every guest has a name the server will accept. */
export function partyReady(party: Party): boolean {
  return party.names.every((name) => {
    const trimmed = name.trim();
    return trimmed.length > 0 && trimmed.length <= SEAT_NAME_MAX;
  });
}

/** What a submit carries of the party: nothing for one seat, so an older server is never asked. */
export function partyPayload(party: Party): { seats?: number; seatNames?: string[] } {
  if (party.seats <= 1) return {};
  return { seats: party.seats, seatNames: party.names.map((name) => name.trim()) };
}

/**
 * The early-bird percent shown NOW, from the page's own clock - a DISPLAY only: the send is judged
 * by the server's database clock, and a page left open past the instant is charged the full price
 * and told so by the payment's amount.
 */
export function earlyBirdPercentNow(form: SeatsForm, nowMs: number): number | null {
  if (form.earlyBirdPercent == null || !form.earlyBirdEndsAt) return null;
  return new Date(form.earlyBirdEndsAt).getTime() > nowMs ? form.earlyBirdPercent : null;
}

/** The server's `applyAnswerFactors`: the discount first (rounded to the cent, half up), then the seats. */
export function partyTotal(
  quotedCents: number,
  seats: number,
  earlyBirdPercent: number | null
): number {
  const discounted =
    earlyBirdPercent == null
      ? quotedCents
      : Math.round((quotedCents * (100 - earlyBirdPercent)) / 100);
  return discounted * seats;
}

/**
 * The seats and early-bird fields of a form save, from what the editor holds. An anonymous form is
 * one seat, and an early-bird needs both halves and a form that charges: anything else is sent as
 * cleared (`null`), so a saved form never keeps a half-set discount.
 */
export function seatsConfigPayload(
  state: {
    maxSeatsPerAnswer: number | undefined;
    earlyBirdPercent: number | undefined;
    /** What the date field holds: a local date-time string, or empty. */
    earlyBirdEndsAt: string;
  },
  ctx: { anonymous: boolean; requiresPayment: boolean }
): {
  maxSeatsPerAnswer: number;
  earlyBirdPercent: number | null;
  earlyBirdEndsAt: string | null;
} {
  const seats = ctx.anonymous
    ? 1
    : Math.min(MAX_SEATS_PER_ANSWER, Math.max(1, Math.trunc(state.maxSeatsPerAnswer ?? 1) || 1));
  const complete =
    ctx.requiresPayment &&
    !!state.earlyBirdPercent &&
    state.earlyBirdPercent > 0 &&
    !!state.earlyBirdEndsAt;
  return {
    maxSeatsPerAnswer: seats,
    earlyBirdPercent: complete ? Math.min(90, Math.trunc(state.earlyBirdPercent as number)) : null,
    earlyBirdEndsAt: complete ? new Date(state.earlyBirdEndsAt).toISOString() : null,
  };
}

/** The server's provider minimum for ONE payment: a deposit under it is refused (migration 256). */
export const DEPOSIT_MIN_CENTS = 50;

/**
 * The payment-in-two-times fields of a form save (G-DEPOSIT), from what the editor holds. The
 * deposit is typed in euros per seat and sent in cents. Both halves are needed, and the form must be
 * one the server accepts a plan on (an association's online-only charging form, named answers, no
 * cotisation): anything else is sent as cleared (`null`), so a saved form never keeps a half plan
 * and the server's `FORM_DEPOSIT_CONFIG` refusal stays a backstop, not the normal path.
 */
export function depositConfigPayload(
  state: {
    /** Euros per seat, as typed; undefined or 0 for none. */
    depositEuros: number | undefined;
    /** A local date-time string, or empty. */
    balanceDueAt: string;
  },
  ctx: {
    anonymous: boolean;
    requiresPayment: boolean;
    isPublic: boolean;
    allowCashPayment: boolean;
    allowOnlinePayment: boolean;
    grantsCotisation: boolean;
    hasAssociation: boolean;
  }
): { depositCents: number | null; balanceDueAt: string | null } {
  const eligible =
    ctx.requiresPayment &&
    !ctx.anonymous &&
    !ctx.isPublic &&
    !ctx.allowCashPayment &&
    ctx.allowOnlinePayment &&
    !ctx.grantsCotisation &&
    ctx.hasAssociation;
  const cents = Math.round((state.depositEuros ?? 0) * 100);
  const complete = eligible && cents >= DEPOSIT_MIN_CENTS && !!state.balanceDueAt;
  return {
    depositCents: complete ? cents : null,
    balanceDueAt: complete ? new Date(state.balanceDueAt).toISOString() : null,
  };
}
