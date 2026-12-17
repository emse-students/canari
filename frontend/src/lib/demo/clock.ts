/**
 * THE DEMO'S CLOCK: one fixed instant, so every relative date ("il y a 2 h", "demain") reads the same
 * on every run and in every screenshot. Monday 14 December 2026, 10:00 in Paris (09:00 UTC).
 */
export const DEMO_NOW_MS = Date.UTC(2026, 11, 14, 9, 0, 0);

/** The demo instant `minutes` minutes before (negative: after) {@link DEMO_NOW_MS}, as an ISO string. */
export function minutesAgo(minutes: number): string {
  return new Date(DEMO_NOW_MS - minutes * 60_000).toISOString();
}

/** The demo instant `days` days after (negative: before) {@link DEMO_NOW_MS} at `hour:minute` UTC. */
export function dayAt(days: number, hour: number, minute = 0): string {
  const base = new Date(DEMO_NOW_MS);
  return new Date(
    Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + days, hour, minute)
  ).toISOString();
}

/**
 * Freezes `Date.now()` and `new Date()` at {@link DEMO_NOW_MS}. Timers keep running (`setTimeout`,
 * `performance.now` are untouched), only the wall clock stands still: a page shot twice reads the
 * same dates, which is what a before/after comparison needs.
 */
export function freezeClock(): void {
  const RealDate = Date;
  class FrozenDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(DEMO_NOW_MS);
      else super(...(args as [number]));
    }
    static now(): number {
      return DEMO_NOW_MS;
    }
  }
  globalThis.Date = FrozenDate as DateConstructor;
}
