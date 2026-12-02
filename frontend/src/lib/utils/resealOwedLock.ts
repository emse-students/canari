/**
 * "A RE-SEAL IS OWED IN ANOTHER TAB", SAID ACROSS REALMS WITHOUT A KEY (review of #4381).
 *
 * After a PIN reset elsewhere, a leader tab interrupted in the middle of its re-seal holds the only
 * copy of the old key in memory (`heldResealKey`, `sessionAuth.ts`) while the shared stores sit
 * partly under each key. A sibling tab reloaded meanwhile meets a state the new PIN does not open,
 * and the gate's one offer there is the restart, which WIPES those stores - the history the leader
 * could still finish moving. So while the key is held, the leader says so, and the gate withholds the
 * restart.
 *
 * THE MARKER IS A WEB LOCK, NOT A STORED FLAG. The browser releases a lock when the tab holding it
 * dies or reloads, so the marker lives exactly as long as the held key and no longer: a killed leader
 * can never leave a restart withheld forever, and no clock decides when it is stale. The lock carries
 * the account id and nothing else - no key material.
 *
 * No Web Locks: in practice a single-realm WebView (an old shell), where no other tab exists to be
 * told - so "not owed elsewhere" is the true answer there. The holder says it at ERROR once per page.
 * A REJECTED request (the lock manager refused it) publishes nothing and is said at ERROR; the held
 * key itself is unaffected, only the other tabs' warning is missing.
 */

const LOCK_PREFIX = 'canari-reseal-owed:';

/** The lock name for `userId`'s owed re-seal. */
function lockName(userId: string): string {
  return `${LOCK_PREFIX}${userId}`;
}

function webLocks(): LockManager | null {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  return locks && typeof locks.request === 'function' ? locks : null;
}

/** The release of the lock this realm holds, by account. */
const held = new Map<string, () => void>();
/** Whether the missing Web Locks were already said this page. */
let saidNoLocks = false;

/**
 * Publishes that `userId`'s re-seal is owed in THIS realm, until {@link releaseResealOwed}.
 * Idempotent: a second call while held does nothing.
 */
export function holdResealOwed(userId: string, log: (msg: string) => void): void {
  if (held.has(userId)) return;
  const locks = webLocks();
  if (!locks) {
    if (!saidNoLocks) {
      saidNoLocks = true;
      log('[PIN_RESEAL] ERROR: no Web Locks here - other tabs cannot be told a re-seal is owed');
    }
    return;
  }
  let release: () => void = () => {};
  const released = new Promise<void>((done) => (release = done));
  held.set(userId, release);
  void locks
    .request(lockName(userId), { mode: 'exclusive' }, () => released)
    .catch((e: unknown) =>
      log(`[PIN_RESEAL] ERROR: the re-seal-owed lock could not be held: ${String(e)}`)
    );
  log('[PIN_RESEAL] other tabs are told a re-seal is owed here');
}

/** Withdraws {@link holdResealOwed} for `userId`, when this realm held it. */
export function releaseResealOwed(userId: string, log: (msg: string) => void): void {
  const release = held.get(userId);
  if (!release) return;
  held.delete(userId);
  release();
  log('[PIN_RESEAL] the re-seal-owed marker is withdrawn');
}

/**
 * Whether ANOTHER realm holds `userId`'s re-seal-owed lock - a re-seal interrupted there that it can
 * still finish. `false` when Web Locks are missing or cannot be queried (said in the log): nothing
 * can be known, and the gate decides as before.
 */
export async function resealOwedElsewhere(
  userId: string,
  log: (msg: string) => void
): Promise<boolean> {
  const locks = webLocks();
  // No Web Locks: a single realm in practice, so nothing is owed ELSEWHERE.
  if (!locks || typeof locks.query !== 'function') return false;
  if (held.has(userId)) return false;
  try {
    const snapshot = await locks.query();
    return (snapshot.held ?? []).some((l) => l.name === lockName(userId));
  } catch (e) {
    log(`[PIN_RESEAL] the re-seal-owed lock could not be queried: ${String(e)}`);
    return false;
  }
}
