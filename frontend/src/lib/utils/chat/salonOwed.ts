/**
 * SALON WRITES OWED TO THE NEXT RECONNECT (WP-OFF-3, WP-OFF-4): a send, an edit, a reaction, a pin
 * or a vote that met no answer while the device was offline, or was held because it was.
 *
 * The reconnect (`connectivity.onReconnect`: the browser's `online`, or the server answering again
 * after a transport failure) is the event that changes the answer, so it is the only trigger - never
 * a clock. Each write is registered under a KEY naming what it decides (`send:<id>`,
 * `pin:<message>`, ...), and a later write under the same key REPLACES the owed one: a pin then an
 * unpin made offline owe the unpin alone, and a vote changed twice owes the last choice.
 *
 * Every write here is safe to repeat - a send and a sealed row by their client id, which the server
 * answers with the row it holds (migration 090); a pin and a vote because they SET a state - so a
 * write that did land before its answer was lost costs nothing when it goes again.
 *
 * Memory only, on purpose, for a pin or a vote: replayed the next day they would overwrite whatever
 * the community decided since, and a send's durable half is the unsent ledger (`salonUnsent.ts`).
 * An EDIT and a REACTION are different: each is idempotent on its client row id, so they may outlive
 * the page, and are owed to the durable base (`owedWrites.ts`) through the `durable` argument of
 * {@link deliverSalonWrite}.
 */
import { connectivity } from '$lib/stores/connectivity.svelte';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { refusalStatus } from '$lib/utils/apiRefusal';
import { GraineSealUnavailableError } from '$lib/utils/graine/sealUnavailable';
import { SalonNotLoadableError } from '$lib/utils/graine/salonSendGate';
import { forgetOwedWrite, oweWrite, type OweSpec } from './owedWrites';

/** One owed write: delivers it and classifies its own outcome (it may owe itself again). */
export type OwedSalonWrite = () => Promise<void>;

const owed = new Map<string, OwedSalonWrite>();
let stopOnReconnect: (() => void) | null = null;

/** Owes `write` to the next reconnect under `key`, replacing anything already owed under it. */
export function oweSalonWrite(key: string, write: OwedSalonWrite): void {
  if (owed.has(key)) console.debug(`[SALON-OWED] ${key} replaced by a later write`);
  owed.set(key, write);
  if (stopOnReconnect) return;
  stopOnReconnect = connectivity.onReconnect(() => void deliverOwedSalonWrites());
}

/** Whether a write is owed under `key` - a later gesture on the same thing replaces it. */
export function isSalonWriteOwed(key: string): boolean {
  return owed.has(key);
}

/** Forgets the write owed under `key`: its author gave it up, or a later answer settled it. */
export function forgetOwedSalonWrite(key: string): void {
  owed.delete(key);
}

/**
 * Delivers every owed write. The set is emptied BEFORE any goes, so a reconnect landing during the
 * delivery cannot send one twice, and a write that meets the link down again owes itself to the NEXT
 * reconnect. One write's failure is logged and never stops the others.
 */
export async function deliverOwedSalonWrites(): Promise<void> {
  const writes = [...owed];
  owed.clear();
  stopOnReconnect?.();
  stopOnReconnect = null;
  if (writes.length === 0) return;
  console.log(`[SALON-OWED] reconnect: ${writes.length} salon write(s) owed, delivered again`);
  await Promise.all(
    writes.map(async ([key, write]) => {
      try {
        await write();
      } catch (e) {
        console.error(`[SALON-OWED] owed write ${key} threw on delivery:`, e);
      }
    })
  );
}

/** Where one salon write ended: sent, owed to the reconnect, or failed with `error`. */
export type SalonWriteOutcome =
  | { kind: 'sent' }
  | { kind: 'owed' }
  | { kind: 'failed'; error: unknown };

/**
 * Delivers one salon write (WP-OFF-4: an edit, a reaction, a pin, a vote), owing it to the reconnect
 * instead of failing it whenever the link is down - checked BEFORE the attempt (an offline device
 * seals nothing and posts nothing), and after a transport failure that left the store offline (set
 * by that very failure, `trackedFetch` reporting it before it rethrows). A write owed and delivered
 * later settles through the same `settle`, so its caller writes its outcome handling once.
 *
 * `durable` makes the owed write survive a kill: it is owed to the durable base
 * ({@link oweWrite}) instead of the memory map, under its own client id, and the base's handler of its
 * kind delivers it - in this page life or the next - telling `settle` how it ended when the page is
 * still there. Without it the write is memory only: a pin or a vote must not outlive its page.
 *
 * Every other failure is `failed` and the caller decides, with {@link nothingLeftTheDevice}, whether
 * its optimistic local state must be taken back - never for a transport failure, whose outcome is
 * unknown.
 */
export async function deliverSalonWrite(
  key: string,
  attempt: () => Promise<void>,
  settle: (outcome: SalonWriteOutcome) => void,
  durable?: { userId: string; spec: OweSpec }
): Promise<void> {
  const owe = (why: string) => {
    console.log(`[SALON-OWED] ${key} owed to the reconnect: ${why}`);
    if (durable) {
      oweWrite(durable.userId, durable.spec, (outcome) =>
        settle(
          outcome.kind === 'sent' ? { kind: 'sent' } : { kind: 'failed', error: outcome.error }
        )
      );
    } else {
      oweSalonWrite(key, () => deliverSalonWrite(key, attempt, settle));
    }
    settle({ kind: 'owed' });
  };
  if (connectivity.isOffline) {
    owe('the device is offline');
    return;
  }
  try {
    await attempt();
  } catch (error) {
    if (isTransportFailure(error) && connectivity.isOffline) {
      owe(`no answer and the device went offline (${String(error)})`);
      return;
    }
    settle({ kind: 'failed', error });
    return;
  }
  // A later gesture that went straight through supersedes an older one still owed under the key.
  if (durable) forgetOwedWrite(durable.userId, durable.spec.kind, durable.spec.target);
  settle({ kind: 'sent' });
}

/**
 * Whether a failed salon write left NOTHING the server or a peer may hold - the only case where its
 * optimistic local state is taken back ("rollback only when nothing is left", WP-OFF-4): a seal this
 * device could not make, or an answer below 500 (the server refused before storing).
 *
 * NO ANSWER IS NOT NOTHING. A transport failure with the link still up - a request deadline, a reply
 * lost on the way back - is an UNKNOWN outcome, exactly as `deliverSalonSend` reads it: the server
 * may have stored the write and broadcast it, and taking it back here would leave this device
 * disagreeing for good with every peer that holds it (a reaction undone at a LATER instant beats this
 * device's own frame when it arrives). So it stays on screen. A 5xx may come from a proxy AFTER the
 * write was stored, so it is not nothing either.
 */
export function nothingLeftTheDevice(error: unknown): boolean {
  if (error instanceof GraineSealUnavailableError || error instanceof SalonNotLoadableError) {
    return true;
  }
  const status = refusalStatus(error);
  return status !== null && status < 500;
}

/** Drops every owed write: the session that owed them ended. */
export function resetOwedSalonWrites(): void {
  if (owed.size > 0) console.log(`[SALON-OWED] ${owed.size} owed write(s) dropped: session ended`);
  owed.clear();
  stopOnReconnect?.();
  stopOnReconnect = null;
}
