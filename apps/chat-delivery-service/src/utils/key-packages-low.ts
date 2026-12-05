import { appVersionAtLeast } from './app-version';

/**
 * Below this many usable one-time packages, a claim tells the device its pool is low
 * (`key_packages_low`): half the pool a client refills to (`BaseMlsService.ONE_TIME_POOL_SIZE`, 50).
 *
 * **WHY A SIGNAL, AND WHY HERE.** A client refilled its pool only when its socket opened, so a
 * device that stayed connected through more than fifty joins was served its static last-resort row
 * from then on - measured on dev during the `1.4.1-alpha.4` replay, a phone connected for 2 h 30
 * after its last top-up held 0. The server is the one place that knows the count the moment a claim
 * changes it, so it says so to the device, which runs the same round a connection runs
 * ([key-package-pool](../../../../docs/wiki/protocols/key-package-pool.md#a-claim-tells-the-device-its-pool-is-low-2026-12-03)).
 *
 * Half, not empty: the signal reaches only a CONNECTED device, and a round takes seconds, so the
 * pool must still hold packages for the claims that arrive while it runs.
 */
export const KEY_PACKAGES_LOW_WATERMARK = 25;

/**
 * The first build that routes `key_packages_low`. An older build answers an unknown control frame
 * with `[WS RCV] frame type ... reached no handler` at WARN, so the server never sends it one - the
 * same rule as a notification type's client floor (`notification-client-floor.ts`). A pre-release
 * of this version counts as this version (`appVersionAtLeast`).
 */
export const KEY_PACKAGES_LOW_CLIENT_FLOOR = '1.8.7';

/**
 * Whether a device whose build is `deviceAppVersion` is told its pool is low. Checked BEFORE the
 * pool is counted, so a device that could not route the frame costs no query.
 *
 * An unknown build (never reported, unreadable) is not told: it fails closed, as a frame it cannot
 * route is noise on its console.
 */
export function routesKeyPackagesLow(deviceAppVersion: string | null | undefined): boolean {
  return appVersionAtLeast(deviceAppVersion, KEY_PACKAGES_LOW_CLIENT_FLOOR) === true;
}

/** Whether a pool holding `usable` packages after a claim is low enough to tell its device. */
export function poolIsLow(usable: number): boolean {
  return usable < KEY_PACKAGES_LOW_WATERMARK;
}
