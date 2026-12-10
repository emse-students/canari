import type { IMlsService } from './IMlsService';
import { mlsGestureHost } from '$lib/mls-client/mlsGestureHost';

/** What answering a `key_packages_low` frame came to. */
export type KeyPackageTopUpOutcome = 'topped-up' | 'not-leader' | 'failed';

/**
 * Answers the server's `key_packages_low` frame: a claim left this device's one-time pool below half
 * (`KEY_PACKAGES_LOW_WATERMARK`, delivery service), so the device runs NOW the round a connection
 * runs, instead of waiting for its next connection.
 *
 * **WHY THE SERVER SAYS SO.** The pool used to be refilled only when the socket opened, so a device
 * that stayed connected through more than fifty joins was served its static last-resort row from
 * then on. The server is the one place that knows the count when a claim changes it
 * ([key-package-pool](../../../../docs/wiki/protocols/key-package-pool.md)).
 *
 * **THE SAME ROUND, JOINED, NEVER A SECOND ONE.** `generateKeyPackage` without `fresh` joins a round
 * already in flight, so a burst of claims - one frame each - costs one round, and a round that finds
 * the pool full and its last-resort package with half its life left mints nothing. The round also
 * renews that package once it is past half its life, which is what keeps the row the server serves
 * from elapsing ([mls-protocol](../../../../docs/wiki/protocols/mls-protocol.md#the-two-kinds-of-key-package)).
 *
 * Only a copy that may commit mints, and the gate is the SAME predicate `generateKeyPackage` refuses
 * on (`refusesCommitsHere`): a follower, or a promoted tab whose reload is pending, leaves it to the
 * leader rather than meeting `FollowerTabKeyPackageError` and its warning. A failure is logged and ends there: the next connection runs
 * the round anyway, and a later claim sends the frame again.
 */
export async function topUpKeyPackagesOnLowSignal(
  mlsService: Pick<IMlsService, 'generateKeyPackage'>,
  deviceKeyB64: string,
  usable: number | null,
  log: (line: string) => void
): Promise<KeyPackageTopUpOutcome> {
  if (!mlsGestureHost().runsHere()) {
    log('[KP] key_packages_low on a copy that may not mint - the leader tops the pool up');
    return 'not-leader';
  }
  log(
    `[KP] key_packages_low - ${usable ?? 'an unknown number of'} one-time package(s) left, topping the pool up now`
  );
  try {
    await mlsService.generateKeyPackage(deviceKeyB64);
    return 'topped-up';
  } catch (e) {
    console.warn(
      `[KP] the top-up asked by key_packages_low failed - the pool refills at the next connection: ${String(e).slice(0, 200)}`
    );
    return 'failed';
  }
}
