/**
 * THE WRITES THE SERVER OWES AN ANSWER FOR, KEPT ACROSS A KILL (owner, 2026-11-30: "tout ce qui peut
 * se faire hors ligne doit pouvoir se faire hors ligne ... tout ce qui a besoin d'internet est mis
 * en attente").
 *
 * ONE generic, durable, per-account base for the writes that SET a state or CREATE one under a
 * client-minted id, so a later like, vote, follow or preference joins it by registering a `kind`
 * and a handler - never a second queue. It is the durable sibling of `salonOwed.ts` (memory only,
 * for the writes that must not outlive their page: a pin or a vote replayed a day later would
 * overwrite what the community decided since).
 *
 * WHAT IS KEPT. One entry per `kind:target`, LATEST WINS (a reaction toggled twice owes the last
 * state alone), each carrying its `clientId` and a JSON payload. The `clientId` is minted ONCE when
 * the write is first owed and is what the server answers a repeat with: idempotence comes from that
 * id (or, for a report, from the server's own one-report-per-reporter rule) and never from a clock -
 * there is no timestamp in an entry, and no timer drives a flush.
 *
 * WHERE. `localStorage`, one key per account ({@link ACCOUNT_KEY.owedWrites}, swept by an account
 * deletion): small, synchronous - an entry is on the device BEFORE the first attempt leaves - and
 * the same store the salon unsent ledger already trusts. A store that refuses the write is said so,
 * loudly: the write then lives in memory only and a kill loses it.
 *
 * WHEN IT GOES. At session start, at every `connectivity.onReconnect`, and when the page comes back
 * to the foreground ({@link startOwedWrites}). A flush is one attempt per entry, entries independent
 * of each other (one waiting for its salon to load never holds another), and an entry already in
 * flight is skipped, so a flapping link cannot send one twice from this page. Another tab flushing
 * the same entry sends the same `clientId`, which the server answers with the row it holds.
 *
 * WHAT A HANDLER'S ANSWER MEANS (decided by TYPE, never by a message):
 * - it resolves: delivered, the entry goes;
 * - it throws {@link OwedWriteNotReadyError}: a precondition is missing (the session or the salon is
 *   not up yet), the entry STAYS for the next trigger;
 * - it throws a transport failure (`isTransportFailure`): no answer, the entry STAYS;
 * - it throws a TERMINAL refusal ({@link isTerminalRefusal}: an `ApiRefusalError` the server answered
 *   below 500 - not 401, 408 or 429, which a later session or a later minute changes - or a
 *   `SalonNotLoadableError`): repeating would be refused again, so the entry is DROPPED, said at
 *   error level with its kind and target, and its live listener told;
 * - it throws ANYTHING ELSE (a 5xx, a maintenance 503, 408, 429, an expired session, a transient
 *   answer, a split identity, a local `TypeError`): nothing says a repeat would fail, so the entry
 *   STAYS for the next trigger, said at warn. A write is never lost to an error that is not a verdict.
 *
 * A kind with no handler registered (a build older than the entry) is kept, with a warning.
 */
import { playAppSound } from '$lib/utils/appSound';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { MutedError } from '$lib/moderation/muteCheck';
import { SalonNotLoadableError } from '$lib/utils/graine/salonSendGate';

/** One owed write as it is kept on the device. */
export interface OwedWrite {
  /** `kind:target` - what the write decides; a later write under the same key replaces this one. */
  key: string;
  kind: string;
  target: string;
  /** Minted when the write is first owed; what makes a repeat one write on the server. */
  clientId: string;
  /** What the handler needs to rebuild the request; JSON only. */
  payload: unknown;
}

/** What a write is owed with: its kind, its target, its payload; the id is minted unless given. */
export interface OweSpec {
  kind: string;
  target: string;
  payload: unknown;
  clientId?: string;
}

/** How one owed write ended in THIS page life, for the surface that owes it. */
export type OwedOutcome = { kind: 'sent' } | { kind: 'dropped'; error: unknown };

/** Delivers one owed write; see the module header for what its answer means. */
export type OwedHandler = (entry: OwedWrite, userId: string) => Promise<void>;

/**
 * Whether an error is the server's FINAL word on a write: an answered refusal below 500 other than
 * 401 (the session may be renewed), 408 and 429 (a later minute answers differently), or a salon this
 * account no longer holds. Decided by type and status, never by a message.
 */
export function isTerminalRefusal(error: unknown): boolean {
  if (error instanceof SalonNotLoadableError) return true;
  // Moderation said no (`assertNotMuted`): repeating would be refused again until a moderator lifts it.
  if (error instanceof MutedError) return true;
  if (!(error instanceof ApiRefusalError)) return false;
  const status = error.status;
  return status < 500 && status !== 401 && status !== 408 && status !== 429;
}

/** A handler's way to say "not yet": a precondition (session, salon) is missing - keep the entry. */
export class OwedWriteNotReadyError extends Error {
  constructor(why: string) {
    super(`owed write not ready: ${why}`);
    this.name = 'OwedWriteNotReadyError';
  }
}

const handlers = new Map<string, OwedHandler>();
/** Optional per-kind wait for a precondition, run BEFORE the lock is taken (it may take long). */
const readiness = new Map<string, OwedHandler>();
/**
 * Surfaces to tell when THEIR write ends in this page life (lost on a kill, which is expected),
 * keyed by CLIENT ID: a write that replaced an older one under the same `kind:target` is another
 * write, and the older one's answer must never reach it (it would revert an edit still owed).
 */
const listeners = new Map<string, (outcome: OwedOutcome) => void>();
/** The deliveries this page is running, by `user|key`: a tap on the same key waits for them. */
const inFlight = new Map<string, Promise<void>>();
/**
 * The writes (`userId|clientId`) whose delivery was tried and KEPT in this page life: the ones that
 * make the "delivered" sound when they finally go through. A write delivered at its first attempt
 * is just sent, and says nothing (principle 3).
 */
const keptOnce = new Set<string>();
/** The entries of an account whose storage refused the write: kept in memory, loudly. */
const memoryOnly = new Map<string, Map<string, OwedWrite>>();

let stopStarted: (() => void) | null = null;

/** Registers the handler of `kind`; a second registration replaces the first. */
export function registerOwedHandler(kind: string, handler: OwedHandler, ready?: OwedHandler): void {
  handlers.set(kind, handler);
  if (ready) readiness.set(kind, ready);
  else readiness.delete(kind);
}

function storageKey(userId: string): string {
  return ACCOUNT_KEY.owedWrites(userId);
}

function readAll(userId: string): OwedWrite[] {
  const mem = [...(memoryOnly.get(userId)?.values() ?? [])];
  let stored: OwedWrite[] = [];
  try {
    const raw = localStorage.getItem(storageKey(userId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    stored = Array.isArray(parsed) ? (parsed as OwedWrite[]) : [];
  } catch (e) {
    console.warn(`[OWED] ledger unreadable: ${String(e)}`);
  }
  const keys = new Set(stored.map((e) => e.key));
  return [...stored, ...mem.filter((e) => !keys.has(e.key))];
}

function writeAll(userId: string, entries: OwedWrite[]): void {
  try {
    if (entries.length === 0) localStorage.removeItem(storageKey(userId));
    else localStorage.setItem(storageKey(userId), JSON.stringify(entries));
    memoryOnly.delete(userId);
  } catch (e) {
    console.error(
      `[OWED] ledger NOT written - ${entries.length} owed write(s) live in memory only, a kill now loses them: ${String(e)}`
    );
    memoryOnly.set(userId, new Map(entries.map((e2) => [e2.key, e2])));
  }
}

const REFUSED_KEPT = 50;
const refusedKey = (userId: string) => `${storageKey(userId)}:refused`;

function readRefused(userId: string): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(refusedKey(userId)) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch (e) {
    console.warn(`[OWED] refusal record unreadable: ${String(e)}`);
    return [];
  }
}

/**
 * Records, on the device, that the server REFUSED the write `clientId`, so a tab that did not send it
 * (another tab took the lock) can tell a refusal from a delivery once the entry has left the ledger.
 * Durable state, bounded by count, never a clock.
 */
function recordRefused(userId: string, clientId: string): void {
  try {
    const next = [...readRefused(userId).filter((c) => c !== clientId), clientId].slice(
      -REFUSED_KEPT
    );
    localStorage.setItem(refusedKey(userId), JSON.stringify(next));
  } catch (e) {
    console.error(`[OWED] refusal of ${clientId} NOT recorded for other tabs: ${String(e)}`);
  }
}

/**
 * Owes a write: written to the device FIRST, replacing any entry under the same key, then it waits
 * for the next trigger. `live` is told how it ends if this page life is still there when it does.
 * Returns the entry, whose `clientId` the caller may already show.
 */
export function oweWrite(
  userId: string,
  spec: OweSpec,
  live?: (outcome: OwedOutcome) => void
): OwedWrite {
  const key = `${spec.kind}:${spec.target}`;
  const entry: OwedWrite = {
    key,
    kind: spec.kind,
    target: spec.target,
    clientId: spec.clientId ?? crypto.randomUUID(),
    payload: spec.payload,
  };
  const all = readAll(userId);
  const at = all.findIndex((e) => e.key === key);
  const prev = at >= 0 ? all[at] : undefined;
  if (at >= 0) {
    console.debug(`[OWED] ${key} replaced by a later write`);
    all[at] = entry;
  } else {
    all.push(entry);
  }
  writeAll(userId, all);
  // The replaced write's listener goes with it: it described a write that no longer stands.
  if (prev) listeners.delete(listenerKey(userId, prev.clientId));
  if (live) listeners.set(listenerKey(userId, entry.clientId), live);
  console.log(`[OWED] ${key} owed (${all.length} in the ledger), client id ${entry.clientId}`);
  return entry;
}

const listenerKey = (userId: string, clientId: string) => `${userId}|${clientId}`;

/** Whether a write is owed under `kind:target`. */
export function isWriteOwed(userId: string, kind: string, target: string): boolean {
  const key = `${kind}:${target}`;
  return readAll(userId).some((e) => e.key === key);
}

/**
 * Whether `entry` is STILL the write owed under its key: a later write replaces it, and a delivery
 * of the older one must then neither settle nor draw anything over the newer state.
 */
export function isOwedEntryCurrent(userId: string, entry: OwedWrite): boolean {
  return readAll(userId).some((e) => e.key === entry.key && e.clientId === entry.clientId);
}

/** The writes owed by `userId`, in the order they were owed. */
export function listOwedWrites(userId: string): OwedWrite[] {
  return readAll(userId);
}

/** Forgets the write owed under `kind:target`: its author gave it up, or a later answer settled it. */
export function forgetOwedWrite(userId: string, kind: string, target: string): void {
  const key = `${kind}:${target}`;
  const all = readAll(userId);
  const kept = all.filter((e) => e.key !== key);
  for (const gone of all.filter((e) => e.key === key)) {
    listeners.delete(listenerKey(userId, gone.clientId));
  }
  if (kept.length === all.length) return;
  console.debug(`[OWED] ${key} forgotten`);
  writeAll(userId, kept);
}

/**
 * Forgets every owed write of `kind` whose target starts with `targetPrefix`: what was owed for a
 * thing that no longer exists (a deleted message's edit and reactions).
 */
export function forgetOwedWritesFor(userId: string, kind: string, targetPrefix: string): void {
  const all = readAll(userId);
  const gone = all.filter((e) => e.kind === kind && e.target.startsWith(targetPrefix));
  if (gone.length === 0) return;
  for (const e of gone) listeners.delete(listenerKey(userId, e.clientId));
  console.debug(`[OWED] ${gone.length} ${kind} write(s) forgotten for ${targetPrefix}`);
  writeAll(
    userId,
    all.filter((e) => !gone.includes(e))
  );
}

/** Removes `key` from the ledger only if it still holds THIS entry (a later write may have replaced it). */
function settle(userId: string, entry: OwedWrite): void {
  const all = readAll(userId);
  const current = all.find((e) => e.key === entry.key);
  if (!current || current.clientId !== entry.clientId) return;
  writeAll(
    userId,
    all.filter((e) => e.key !== entry.key)
  );
}

/**
 * ONE SENDER PER WRITE TARGET ACROSS TABS (Web Locks, no clock). The ledger lives in `localStorage`,
 * shared by every tab of the origin, so two tabs can both read an entry and both send it: an older
 * write (a heart, a block) could then land AFTER a newer one the other tab took over. The lock is per
 * `kind:target` (the thing the order matters for), covers ONLY the re-check, the network send and the
 * settle, and is never held while waiting for a precondition (a salon that never loads must not delay
 * a block, here or in another tab). Without `navigator.locks` (an old webview, a test) the work runs
 * directly, as before.
 */
async function underTargetLock<T>(userId: string, key: string, work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks?.request) return work();
  return locks.request(`canari-owed-writes:${userId}:${key}`, work) as Promise<T>;
}

/** What a failed attempt means for the entry: kept for a later trigger, or refused for good (dropped, told). */
function afterFailure(userId: string, entry: OwedWrite, lk: string, error: unknown): void {
  if (error instanceof OwedWriteNotReadyError) {
    console.log(`[OWED] ${entry.key} kept for the next trigger: ${error.message}`);
    keptOnce.add(lk);
    return;
  }
  if (isTransportFailure(error)) {
    console.warn(`[OWED] ${entry.key} kept: no answer (${String(error)})`);
    keptOnce.add(lk);
    return;
  }
  if (!isTerminalRefusal(error)) {
    console.warn(`[OWED] ${entry.key} kept for the next trigger: not a verdict (${String(error)})`);
    keptOnce.add(lk);
    return;
  }
  console.error(`[OWED] ${entry.key} DROPPED: the server refused it - ${String(error)}`);
  recordRefused(userId, entry.clientId);
  settle(userId, entry);
  keptOnce.delete(lk);
  const live = listeners.get(lk);
  listeners.delete(lk);
  live?.({ kind: 'dropped', error });
}

/**
 * One delivery attempt. True when a write that had been KEPT after a failure was finally delivered
 * (the caller sounds once per sweep, never per write). The handler's own `ready` step (a salon
 * loading) is awaited OUTSIDE the lock; only the re-check, the send and the settle hold it.
 */
async function deliverOne(userId: string, entry: OwedWrite): Promise<boolean> {
  const handler = handlers.get(entry.kind);
  if (!handler) {
    console.warn(`[OWED] ${entry.key} kept: no handler for kind "${entry.kind}" in this build`);
    return false;
  }
  const lk = listenerKey(userId, entry.clientId);
  const ready = readiness.get(entry.kind);
  if (ready) {
    try {
      await ready(entry, userId);
    } catch (error) {
      afterFailure(userId, entry, lk, error);
      return false;
    }
  }
  return underTargetLock(userId, entry.key, async () => {
    if (!isOwedEntryCurrent(userId, entry)) {
      console.debug(
        `[OWED] ${entry.key} skipped: another tab settled or replaced it while this one waited`
      );
      return false;
    }
    try {
      await handler(entry, userId);
    } catch (error) {
      afterFailure(userId, entry, lk, error);
      return false;
    }
    console.log(`[OWED] ${entry.key} delivered (client id ${entry.clientId})`);
    settle(userId, entry);
    // Finally delivered after having been kept: the CALLER sounds, once per sweep.
    const wasKept = keptOnce.delete(lk);
    const live = listeners.get(lk);
    listeners.delete(lk);
    live?.({ kind: 'sent' });
    return wasKept;
  });
}

/**
 * One attempt at every owed write of `userId`, independent of each other. An entry already being
 * delivered by this page is skipped. `why` names the trigger in the log; `onlyKey` limits the
 * attempt to one entry (a tap settling its own write must not wait for another's salon to load).
 */
export async function flushOwedWrites(
  userId: string,
  why: string,
  onlyKey?: string
): Promise<void> {
  // Offline nothing can be answered: the reconnect is the trigger that matters, so say nothing.
  if (connectivity.isOffline) {
    console.debug(`[OWED] flush (${why}) skipped: the device is offline`);
    return;
  }
  // A tap on a key whose older write is being delivered waits for that delivery (and for the
  // replacement it re-flushes), so the tap reports ITS OWN outcome and never a guess.
  if (onlyKey !== undefined) {
    for (let running = inFlight.get(`${userId}|${onlyKey}`); running;) {
      console.debug(`[OWED] flush (${why}): ${onlyKey} is being delivered, waiting for it`);
      await running;
      const next = inFlight.get(`${userId}|${onlyKey}`);
      running = next === running ? undefined : next;
    }
  }
  const entries = readAll(userId).filter(
    (e) => (onlyKey === undefined || e.key === onlyKey) && !inFlight.has(`${userId}|${e.key}`)
  );
  if (entries.length === 0) return;
  console.log(`[OWED] flush (${why}): ${entries.length} owed write(s) of this account`);
  let deliveredAfterKept = 0;
  await Promise.all(
    entries.map((entry) => {
      const flight = `${userId}|${entry.key}`;
      const run = (async () => {
        try {
          const kept = await deliverOne(userId, entry);
          if (kept) deliveredAfterKept++;
        } catch (e) {
          console.error(`[OWED] ${entry.key} threw on delivery:`, e);
        } finally {
          inFlight.delete(flight);
          // A write that replaced this one while it was in flight was skipped as "in flight": it goes now.
          const replacement = readAll(userId).find(
            (e) => e.key === entry.key && e.clientId !== entry.clientId
          );
          if (replacement) void flushOwedWrites(userId, 'replaced during a delivery');
        }
      })();
      inFlight.set(flight, run);
      return run;
    })
  );
  if (deliveredAfterKept > 0) {
    console.log(`[OWED] flush (${why}): ${deliveredAfterKept} kept write(s) delivered, one sound`);
    playAppSound('delivered');
  }
}

/**
 * How a tap on a set write ended: `sent` (the server holds it), `pending` (no answer yet, the entry
 * stays and goes at the next reconnect or session start, also after a kill), `dropped` (the server
 * refused it: the screen goes back to what the server says) or `superseded` (a later tap replaced it
 * while it was in flight; that one will say how it ended).
 */
export type SetWriteResult = 'sent' | 'pending' | 'dropped' | 'superseded';

/**
 * THE ONE PATH OF A TAP ON A SET WRITE: owes it (device first), attempts it at once through the
 * base's own delivery, and says how THIS tap's entry ended. There is no second, live path beside it,
 * so a stale entry can never replay over a newer live write.
 */
export async function oweAndSend(
  userId: string,
  spec: { kind: string; target: string; payload: unknown; clientId?: string }
): Promise<SetWriteResult> {
  if (!userId.trim()) {
    console.warn(`[OWED] ${spec.kind}:${spec.target} not owed: no signed-in account`);
    return 'dropped';
  }
  let outcome: OwedOutcome | undefined;
  const entry = oweWrite(userId, spec, (o) => {
    outcome = o;
  });
  await flushOwedWrites(userId, 'tap', entry.key);
  if (outcome) return outcome.kind === 'sent' ? 'sent' : 'dropped';
  if (isOwedEntryCurrent(userId, entry)) return 'pending';
  // Not owed any more and no word reached this page: ANOTHER TAB took the entry. Its refusal is on
  // the device (this tab must roll back), a later write under the key means a later tap speaks, and
  // otherwise the other tab delivered it.
  if (readRefused(userId).includes(entry.clientId)) {
    console.warn(`[OWED] ${entry.key} was refused by another tab: this tab rolls back`);
    return 'dropped';
  }
  if (readAll(userId).some((e) => e.key === entry.key)) return 'superseded';
  console.log(`[OWED] ${entry.key} was delivered by another tab`);
  return 'sent';
}

/**
 * Starts the triggers for `userId`: a flush now (the session is up), one at every reconnect and one
 * whenever the page returns to the foreground. Idempotent for the same call; the returned stop (and
 * {@link stopOwedWrites}) ends them - the durable ledger stays for the account's next session.
 */
export function startOwedWrites(userId: string): () => void {
  stopOwedWrites();
  void flushOwedWrites(userId, 'session start');
  const offReconnect = connectivity.onReconnect(() => void flushOwedWrites(userId, 'reconnect'));
  const onVisible = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      void flushOwedWrites(userId, 'foreground');
    }
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  const stop = () => {
    offReconnect();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisible);
    }
    if (stopStarted === stop) stopStarted = null;
  };
  stopStarted = stop;
  return stop;
}

/** Ends the triggers and forgets the live listeners; the durable entries stay on the device. */
export function stopOwedWrites(): void {
  stopStarted?.();
  stopStarted = null;
  listeners.clear();
}

/** Test seam: forgets every page-life fact (handlers excepted unless asked) - a kill, in memory. */
export function resetOwedWritesForTest(opts: { handlers?: boolean } = {}): void {
  stopOwedWrites();
  inFlight.clear();
  keptOnce.clear();
  memoryOnly.clear();
  if (opts.handlers) {
    handlers.clear();
    readiness.clear();
  }
}
