import { Log } from '$lib/utils/Log';

/**
 * What the person is told about their suspension. Both fields are null while only the bare edge
 * answer is known (`403 ACCOUNT_SUSPENDED` carries no date or reason); the refresh answer fills them.
 */
export interface AccountSuspensionDetails {
  suspendedAt: string | null;
  reason: string | null;
}

/**
 * The current suspension of the signed-in account, or null. Never persisted: the server is the truth.
 * A PLAIN variable, not a rune: this module is reached from the MLS worker (through the fetch
 * wrappers), where a rune module dies at load. The page draws it through
 * `accountSuspension.svelte.ts`, a mirror fed by {@link onAccountSuspensionChange}.
 */
let current: AccountSuspensionDetails | null = null;

/** Who mirrors the suspension for drawing; told after every change, with the new value. */
const changeListeners: ((next: AccountSuspensionDetails | null) => void)[] = [];

/**
 * Registers a listener told the new suspension after every change. Used by the page mirror only, so
 * a reactive reader exists without this module being a rune module. Returns the unregister function.
 */
export function onAccountSuspensionChange(
  listener: (next: AccountSuspensionDetails | null) => void
): () => void {
  changeListeners.push(listener);
  return () => {
    const at = changeListeners.indexOf(listener);
    if (at !== -1) changeListeners.splice(at, 1);
  };
}

/** Tells every mirror the new value; one failing listener never keeps the others from hearing it. */
function announceChange(): void {
  for (const listener of changeListeners.slice()) {
    try {
      listener(current);
    } catch (e) {
      Log.w('accountSuspension.change listener failed', { error: String(e) });
    }
  }
}

/**
 * Who must stop when the account turns out suspended: every socket (chat, calls, mail relay) and
 * every reconnect loop registers here, so the store knows no service and imports none (no cycle).
 */
const stoppers: (() => void)[] = [];

/**
 * Registers what to stop when this run first learns the account is suspended. Called again after a
 * lift is noticed and a new suspension is learned, so a stopper must be idempotent. Returns the
 * unregister function.
 */
export function onAccountSuspended(stop: () => void): () => void {
  stoppers.push(stop);
  return () => {
    const at = stoppers.indexOf(stop);
    if (at !== -1) stoppers.splice(at, 1);
  };
}

/** Whether this run knows the account to be suspended: the question a reconnect asks before it dials. */
export function isAccountSuspended(): boolean {
  return current !== null;
}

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
  const first = current === null;
  Log.d('accountSuspension.note', { dated: next.suspendedAt !== null, first });
  current = next;
  announceChange();
  if (!first) return;
  // THE FIRST NOTE STOPS EVERYTHING THAT HOLDS A CONNECTION OPEN: a socket already upgraded is not
  // asked again by the edge, so it is closed from here (docs/wiki/services/account-suspension.md).
  // One failing stopper never keeps the others from running.
  for (const stop of stoppers.slice()) {
    try {
      stop();
    } catch (e) {
      Log.w('accountSuspension.stopper failed', { error: String(e) });
    }
  }
}

/** Forgets the suspension (a lift reached the client as an ordinary ended session, or a sign-out). */
export function clearAccountSuspension(): void {
  if (current === null) return;
  Log.d('accountSuspension.clear');
  current = null;
  announceChange();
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

/**
 * The WebSocket close code the chat gateway ends a socket with when the account was suspended while
 * it was open (apps/chat-gateway `SUSPENDED_CLOSE_CODE`, docs/wiki/services/account-suspension.md).
 */
export const ACCOUNT_SUSPENDED_CLOSE_CODE = 4403;

/**
 * Notes the suspension when a socket closed with {@link ACCOUNT_SUSPENDED_CLOSE_CODE}: the server
 * said it, so the existing suspension path runs at once (every stopper, every reconnect loop
 * refusing) and no reconnect is dialled just to be refused with a 403.
 *
 * The flag below is global, so a socket closing late must not mark an account that is not its own:
 * `owner` carries the account the socket was opened for and the one active now, and a 4403 from a
 * socket whose account is no longer the active one is ignored (said in the log, nothing noted).
 *
 * @returns whether the code was the suspension close (noted or not).
 */
export function noteSuspensionFromCloseCode(
  code: number,
  owner?: { opened: string | null; active: string | null }
): boolean {
  if (code !== ACCOUNT_SUSPENDED_CLOSE_CODE) return false;
  if (owner && owner.opened !== null && owner.active !== owner.opened) {
    Log.w(
      'accountSuspension.closeCode: ignored - the socket belonged to an account no longer active'
    );
    return true;
  }
  Log.d('accountSuspension.closeCode: the gateway closed this socket, the account is suspended');
  noteAccountSuspended();
  return true;
}
