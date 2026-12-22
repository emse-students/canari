import { Log } from '$lib/utils/Log';

/**
 * What the person is told about their suspension. Both fields are null while only the bare edge
 * answer is known (`403 ACCOUNT_SUSPENDED` carries no date or reason); the refresh answer fills them.
 */
export interface AccountSuspensionDetails {
  suspendedAt: string | null;
  reason: string | null;
}

/** The current suspension of the signed-in account, or null. Never persisted: the server is the truth. */
let current = $state<AccountSuspensionDetails | null>(null);

/** The suspension to draw, or null when the account is not suspended as far as this run knows. */
export function getAccountSuspension(): AccountSuspensionDetails | null {
  return current;
}

/**
 * Records that the server refused this account as suspended. Details, when given, replace what was
 * known; a later bare note never erases details already learned. Touches nothing else: the stored
 * identity and the local encrypted state stay (charter principle 2, the essential is never lost).
 */
export function noteAccountSuspended(details?: Partial<AccountSuspensionDetails>): void {
  const next: AccountSuspensionDetails = {
    suspendedAt: details?.suspendedAt ?? current?.suspendedAt ?? null,
    reason: details?.reason ?? current?.reason ?? null,
  };
  Log.d('accountSuspension.note', { dated: next.suspendedAt !== null });
  current = next;
}

/** Forgets the suspension (a lift reached the client as an ordinary ended session, or a sign-out). */
export function clearAccountSuspension(): void {
  if (current === null) return;
  Log.d('accountSuspension.clear');
  current = null;
}

/**
 * Reads the body of a 403 and, when it is the typed suspension refusal, notes it. Branches on the
 * `code` field only, never on the message.
 *
 * @returns whether the body was the suspension refusal.
 */
export function noteSuspensionFromBody(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const { code, suspendedAt, reason } = body as {
    code?: unknown;
    suspendedAt?: unknown;
    reason?: unknown;
  };
  if (code !== 'ACCOUNT_SUSPENDED') return false;
  noteAccountSuspended({
    suspendedAt: typeof suspendedAt === 'string' ? suspendedAt : null,
    reason: typeof reason === 'string' ? reason : null,
  });
  return true;
}
