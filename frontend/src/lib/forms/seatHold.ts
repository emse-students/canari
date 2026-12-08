/**
 * A CAPPED FORM'S SEAT HOLD, AS THE FILL PAGE SEES IT (owner decision of 2026-11-17, amended
 * 2026-12-07: no button, the hold is taken at the person's first answer input; forms.md, "A capped
 * form may hold a seat for 10 minutes").
 *
 * The server keeps the hold and decides everything: whether a seat is free, the ten minutes, the one
 * hold per account and form, and the submit that spends it. The page only draws it - the
 * countdown, the expired state - and counts down from the SECONDS the server answered, on the
 * browser's monotonic clock: never from a wall clock, whose offset to the server it cannot know.
 */

/** The live hold as `GET forms/:id/check` and `POST forms/:id/seat-hold` name it. */
export interface SeatHoldView {
  /** What the hold has left, read from the server's database clock when it answered. */
  secondsLeft: number;
}

/** What the page knows when it decides whether a hold is available. */
export interface SeatHoldOfferState {
  /** The form's capacity: a form with none holds no seat. */
  maxSubmissions: number | null | undefined;
  /** An anonymous form holds none: a hold names its holder. */
  anonymous: boolean | null | undefined;
  signedIn: boolean;
  formFull: boolean;
  submitted: boolean;
  editing: boolean;
  closed: boolean;
  notOpenYet: boolean;
  maySubmit: boolean;
  preview: boolean;
  /** A hold is live now: the countdown is drawn, nothing more is asked. */
  holding: boolean;
}

/**
 * Whether a hold is available: a signed-in person, on an open capped named form with a
 * seat free, who has not answered and holds no seat yet. `seatHoldDue` takes it, at an input. The server re-checks every one of these.
 */
export function seatHoldOffered(state: SeatHoldOfferState): boolean {
  return (
    !!state.maxSubmissions &&
    state.maxSubmissions > 0 &&
    !state.anonymous &&
    state.signedIn &&
    !state.formFull &&
    !state.submitted &&
    !state.editing &&
    !state.closed &&
    !state.notOpenYet &&
    state.maySubmit &&
    !state.preview &&
    !state.holding
  );
}

/** What the page knows when an answer input fires. */
export interface SeatHoldDueState {
  /** `seatHoldOffered` for the page now. */
  offered: boolean;
  /** A request for the hold is already in flight. */
  busy: boolean;
  /** A hold was taken on this visit and not given back, or its request was refused (re-armed by a lapse or a reconnect). */
  taken: boolean;
}

/**
 * Whether the person's own answer input takes the hold now: one is available, no request is in
 * flight, and this visit has not taken one that the person gave back (a release is never undone by
 * the next keystroke). A lapsed hold clears `taken`, so the next input takes it again; the server
 * refuses with FORM_FULL when its seat went, and the page then shows the form as full: no retry loop.
 */
export function seatHoldDue(state: SeatHoldDueState): boolean {
  return state.offered && !state.busy && !state.taken;
}

/** The instant (on the monotonic clock, in ms) a hold answered with `secondsLeft` ends. */
export function holdEndsAt(secondsLeft: number, nowMs: number): number {
  return nowMs + Math.max(0, secondsLeft) * 1000;
}

/** Whole seconds a hold has left at `nowMs`, never negative; 0 means it has lapsed. */
export function holdSecondsLeft(endsAtMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((endsAtMs - nowMs) / 1000));
}

/** A countdown as "m:ss" ("9:41"). */
export function holdCountdownText(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}
