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
 * - it throws anything else: the server ANSWERED with a refusal, repeating would be refused again -
 *   the entry is DROPPED, said at error level with its kind and target, and its live listener told.
 *
 * A kind with no handler registered (a build older than the entry) is kept, with a warning.
 */
import { connectivity } from '$lib/stores/connectivity.svelte';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { isTransportFailure } from '$lib/utils/transportFailure';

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

/** A handler's way to say "not yet": a precondition (session, salon) is missing - keep the entry. */
export class OwedWriteNotReadyError extends Error {
  constructor(why: string) {
    super(`owed write not ready: ${why}`);
    this.name = 'OwedWriteNotReadyError';
  }
}

const handlers = new Map<string, OwedHandler>();
/** Surfaces to tell when THEIR write ends in this page life (lost on a kill, which is expected). */
const listeners = new Map<string, (outcome: OwedOutcome) => void>();
const inFlight = new Set<string>();
/** The entries of an account whose storage refused the write: kept in memory, loudly. */
const memoryOnly = new Map<string, Map<string, OwedWrite>>();

let stopStarted: (() => void) | null = null;

/** Registers the handler of `kind`; a second registration replaces the first. */
export function registerOwedHandler(kind: string, handler: OwedHandler): void {
  handlers.set(kind, handler);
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
  if (at >= 0) {
    console.debug(`[OWED] ${key} replaced by a later write`);
    all[at] = entry;
  } else {
    all.push(entry);
  }
  writeAll(userId, all);
  if (live) listeners.set(listenerKey(userId, key), live);
  else listeners.delete(listenerKey(userId, key));
  console.log(`[OWED] ${key} owed (${all.length} in the ledger), client id ${entry.clientId}`);
  return entry;
}

const listenerKey = (userId: string, key: string) => `${userId}|${key}`;

/** Whether a write is owed under `kind:target`. */
export function isWriteOwed(userId: string, kind: string, target: string): boolean {
  const key = `${kind}:${target}`;
  return readAll(userId).some((e) => e.key === key);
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
  listeners.delete(listenerKey(userId, key));
  if (kept.length === all.length) return;
  console.debug(`[OWED] ${key} forgotten`);
  writeAll(userId, kept);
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

async function deliverOne(userId: string, entry: OwedWrite): Promise<void> {
  const handler = handlers.get(entry.kind);
  if (!handler) {
    console.warn(`[OWED] ${entry.key} kept: no handler for kind "${entry.kind}" in this build`);
    return;
  }
  const lk = listenerKey(userId, entry.key);
  try {
    await handler(entry, userId);
  } catch (error) {
    if (error instanceof OwedWriteNotReadyError) {
      console.log(`[OWED] ${entry.key} kept for the next trigger: ${error.message}`);
      return;
    }
    if (isTransportFailure(error)) {
      console.warn(`[OWED] ${entry.key} kept: no answer (${String(error)})`);
      return;
    }
    console.error(`[OWED] ${entry.key} DROPPED: the server refused it - ${String(error)}`);
    settle(userId, entry);
    const live = listeners.get(lk);
    listeners.delete(lk);
    live?.({ kind: 'dropped', error });
    return;
  }
  console.log(`[OWED] ${entry.key} delivered (client id ${entry.clientId})`);
  settle(userId, entry);
  const live = listeners.get(lk);
  listeners.delete(lk);
  live?.({ kind: 'sent' });
}

/**
 * One attempt at every owed write of `userId`, independent of each other. An entry already being
 * delivered by this page is skipped. `why` names the trigger in the log.
 */
export async function flushOwedWrites(userId: string, why: string): Promise<void> {
  const entries = readAll(userId).filter((e) => !inFlight.has(`${userId}|${e.key}`));
  if (entries.length === 0) return;
  console.log(`[OWED] flush (${why}): ${entries.length} owed write(s) of this account`);
  await Promise.all(
    entries.map(async (entry) => {
      const flight = `${userId}|${entry.key}`;
      inFlight.add(flight);
      try {
        await deliverOne(userId, entry);
      } catch (e) {
        console.error(`[OWED] ${entry.key} threw on delivery:`, e);
      } finally {
        inFlight.delete(flight);
      }
    })
  );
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
  memoryOnly.clear();
  if (opts.handlers) handlers.clear();
}
