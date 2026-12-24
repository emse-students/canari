import { appVersionAtLeast } from './app-version';

/**
 * The first build that composes a channel push title ON THE DEVICE, from its own copy of the
 * community and salon names (sealed-names slice E2c, steps 1 to 4:
 * docs/wiki/protocols/sealed-names-slice-e2-cd.md). Below it, a build reads `workspaceName` and
 * `channelName` from the push payload, so the server must keep sending them.
 *
 * Tied to the floor mechanism of docs/wiki/legacy-compatibility.md: it is a CORE version, because
 * `appVersionAtLeast` ignores a pre-release suffix. It names the stable that carries the native
 * readers (E2c steps 3 and 4); the lead re-reads it against `git tag --contains` before the switch is
 * flipped, and flips it only once the legacy floor has passed it.
 */
export const DEVICE_COMPOSED_TITLES_FLOOR = '1.12.3';

/** The `data` keys that carry a name in a channel push, and that a composing device never receives. */
export const PUSH_NAME_DATA_KEYS = ['workspaceName', 'channelName'] as const;

/**
 * The title a composing device is sent in place of `<community> - #<salon>`: the app's own name, the
 * same word the iOS alert already falls back to (`title || 'Canari'`). The device replaces it with the
 * title it composes; it names nobody.
 */
export const CONTENT_FREE_PUSH_TITLE = 'Canari';

/**
 * THE SWITCH, OFF BY DEFAULT: `PUSH_DEVICE_COMPOSED_TITLES=1` on the host opens it, nothing else. Read
 * at every send (never cached), so a restart of the service is the whole flip. The lead flips it once
 * E2c steps 3 and 4 have shipped AND the legacy floor has passed {@link DEVICE_COMPOSED_TITLES_FLOOR};
 * until then every push is exactly what it was.
 */
export function deviceComposedTitlesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PUSH_DEVICE_COMPOSED_TITLES === '1';
}

/** Whether a push `data` map names a community or a salon, i.e. is a push this feature concerns. */
export function carriesPushNames(data: Record<string, string>): boolean {
  return PUSH_NAME_DATA_KEYS.some((key) => key in data);
}

/**
 * Whether a device's registered build composes titles itself: `true` only when its build is KNOWN
 * (`key_package.deviceAppVersion`, joined to the push token by user and device id) and at least
 * {@link DEVICE_COMPOSED_TITLES_FLOOR}. An unknown build is NOT composing: it keeps the names, since
 * stripping them from a build that cannot compose would draw a blank notification.
 */
export function composesTitlesOnDevice(deviceAppVersion: string | null | undefined): boolean {
  return appVersionAtLeast(deviceAppVersion, DEVICE_COMPOSED_TITLES_FLOOR) === true;
}

/**
 * The push as a composing device is sent it: the content-free title and `data` without the names.
 * The channel id and every other field are kept, so the device names the channel by id alone.
 */
export function contentFreePush(
  title: string,
  data: Record<string, string>
): { title: string; data: Record<string, string> } {
  const kept = { ...data };
  for (const key of PUSH_NAME_DATA_KEYS) delete kept[key];
  return { title: CONTENT_FREE_PUSH_TITLE, data: kept };
}
