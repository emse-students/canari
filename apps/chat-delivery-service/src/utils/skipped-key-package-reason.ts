/**
 * The closed set of reasons a client may report for a KeyPackage its inviter refused. It mirrors the
 * client's `SkippedKeyPackageReason` (`frontend/src/lib/mls-client/skippedKeyPackage.ts`), itself the
 * wire names of the Rust classification: a distinction carried as a TYPE, never read out of a message.
 */
export const SKIPPED_KEY_PACKAGE_REASONS = [
  'undecodable',
  'expired',
  'not-yet-valid',
  'missing-lifetime',
  'invalid-signature',
  'unsupported-protocol-version',
  'malformed',
  'internal',
  'identity-mismatch',
  'signature-key-changed',
  'conversation-kind-unsupported',
] as const;

export type SkippedKeyPackageReason = (typeof SKIPPED_KEY_PACKAGE_REASONS)[number];

/** Narrows an untrusted wire value to the allowlist; anything else is refused by the caller. */
export function isSkippedKeyPackageReason(value: unknown): value is SkippedKeyPackageReason {
  return (
    typeof value === 'string' && (SKIPPED_KEY_PACKAGE_REASONS as readonly string[]).includes(value)
  );
}

/**
 * Counts seats by the inviter's reported reason, for the hourly stranded-seat report: `a=2 b=1`,
 * most frequent first, `unreported` for a seat no inviter reported (an older client, a failed report,
 * or a cause other than a skip). A value outside the allowlist is counted as `unreported` too, since
 * the column is only ever written through the validated endpoint and anything else is not a reason.
 */
export function skippedReasonBreakdown(
  seats: ReadonlyArray<{ skippedReason: string | null }>
): string {
  const counts = new Map<string, number>();
  for (const seat of seats) {
    const key = isSkippedKeyPackageReason(seat.skippedReason) ? seat.skippedReason : 'unreported';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([reason, n]) => `${reason}=${n}`)
    .join(' ');
}
