/**
 * THE ONE PREDICATE for "may push plaintext be written to this device now" (round 11 of #5363).
 *
 * `loginImpl` owns the facts (the device is confirmed by the server, the preview was not withdrawn,
 * no sign-out since the login started, the login was not aborted) and registers them here as ONE
 * guard; every other taker of the push cache (the resume and signal path in `ChatBackgroundService`)
 * asks this module instead of keeping a weaker copy of its own.
 */
let guard: (() => boolean) | null = null;

/** Called once per login with the login's own conditions. */
export function registerPlaintextGuard(next: () => boolean): void {
  guard = next;
}

/**
 * Whether `selfId`'s push cache may be written now: the session still belongs to `selfId`
 * (`sessionUserId`) AND the login's guard holds (device confirmed, not withdrawn, not signed out, not
 * aborted). No registered guard means no login confirmed this device: refused.
 */
export function mayWritePushPlaintext(selfId: string, sessionUserId: string | null): boolean {
  return guard !== null && sessionUserId === selfId && guard();
}
