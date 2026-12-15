import { invoke } from '@tauri-apps/api/core';
import { isIosTauriRuntime } from '$lib/utils/appVersion';

/**
 * RUNS THE PAGE'S LAST WORK BEFORE iOS SUSPENDS IT UNDER A BACKGROUND TASK (2026-11-02).
 *
 * A read made inside the 2 s window before leaving the app is delivered when the app leaves the
 * screen - handed to the outbox, whose send is an encrypt and a POST - and nothing held the process
 * for it: iOS suspended the app seconds later and the read reached the account's other devices at
 * the next open. The native shell begins a `canari-leave-flush` background task on
 * `begin_background_flush` and ends it on `end_background_flush` (`canari_push.mm`,
 * `commands::background_flush`).
 *
 * NO TIMER. The hold is asked for BEFORE the work and ended when the work settles, whichever way;
 * the only other end is iOS's own expiration, which the shell logs as an ERROR - the read is then
 * still owed (durable, and mirrored for the native drain) and leaves with the next one.
 *
 * Holds are independent (the shell keys them by id), so the in-app log's leave-screen write
 * (`appLog.ts`, reason `applog`, 2026-12-15) runs under its own beside the read marks'.
 *
 * Every other runtime runs `work` as it is: a web tab, a desktop window and an Android app are not
 * suspended seconds after leaving the screen.
 *
 * @param reason what the hold is for, in the native log.
 * @param work the delivery; its rejection is reported here and ends the hold as `failed`.
 */
export async function holdWhileLeaving(
  reason: string,
  work: () => Promise<unknown>
): Promise<void> {
  if (!isIosTauriRuntime()) {
    await work();
    return;
  }
  let hold: number | null = null;
  try {
    hold = await invoke<number | null>('begin_background_flush', { reason });
  } catch (e) {
    // The work still runs, unheld - exactly as it did before the hold existed - and this accuses.
    console.error(`[LEAVE_FLUSH] no hold for ${reason}: ${String(e)}`);
  }
  let outcome = 'done';
  try {
    await work();
  } catch (e) {
    outcome = 'failed';
    console.error(`[LEAVE_FLUSH] ${reason}: the delivery threw: ${String(e)}`);
  } finally {
    if (hold !== null) {
      try {
        await invoke('end_background_flush', { hold, outcome });
      } catch (e) {
        console.error(
          `[LEAVE_FLUSH] hold ${hold} not ended (${outcome}): ${String(e)} - iOS ends it at its deadline`
        );
      }
    }
  }
}

/** The page's deliveries owed when the app leaves the screen, by name (`registerLeavingFlush`). */
const leavingFlushes = new Map<string, () => Promise<void>>();

/**
 * Registers a delivery the app owes when it LEAVES THE SCREEN (a read mark), run by the leave
 * sequence (`screenLifecycle.ts`) BEFORE the outbox is handed off and the MLS state checkpointed.
 *
 * WHY THE LEAVE RUNS IT, AND NOT ITS OWN SCREEN LISTENER (review of #4249). A DM read mark is an
 * encrypted send through the outbox. Run from a listener of its own, it raced the leave: it could
 * encrypt AFTER the checkpoint had exported the state and the guard was released, while the native
 * drain sent from that export - both at the same generation, refused by the peer as
 * `SecretReuseError`. Ordered inside the leave, it is in the export.
 *
 * @returns the unregistration.
 */
export function registerLeavingFlush(name: string, work: () => Promise<void>): () => void {
  leavingFlushes.set(name, work);
  return () => {
    if (leavingFlushes.get(name) === work) leavingFlushes.delete(name);
  };
}

/**
 * Runs every registered leaving delivery and resolves when all have settled. ISOLATED PER DELIVERY:
 * one that throws is said with its name and the others still run.
 */
export async function runLeavingFlushes(): Promise<void> {
  await Promise.all(
    [...leavingFlushes].map(async ([name, work]) => {
      try {
        await work();
      } catch (e) {
        console.error(`[LEAVE_FLUSH] ${name} failed: ${String(e)}`);
      }
    })
  );
}
