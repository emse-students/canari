/**
 * The data key a social push carries to name the OLDEST app build that can open it. It is read
 * and REMOVED by `MessagingService.sendPushToUser` (it never reaches a device): a token whose device
 * is KNOWN to run an older build is skipped, so no phone is rung for a screen its build answers
 * with a 404 ("X est en live" below the lives floor, social-service `live-client-version.ts`).
 */
export const MIN_APP_VERSION_DATA_KEY = 'minAppVersion';

const CORE = /^(\d+)\.(\d+)\.(\d+)$/;

function core(raw: string): number[] | null {
  const m = CORE.exec(raw.trim().split(/[-+]/, 1)[0]?.trim() ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Whether `raw` carries a pre-release suffix (`1.5.4-alpha.2`); build metadata (`+x`) is not one. */
function isPreRelease(raw: string): boolean {
  return /^[^-+]*-/.test(raw.trim());
}

/**
 * Whether a device's reported build (`key_package.deviceAppVersion`) is at least `floor`: `true`,
 * `false`, or `null` when the build is not known (never reported, or unreadable). The caller decides
 * what unknown means. By default a pre-release suffix is ignored (`1.5.4-alpha.2` is a `1.5.4`
 * build): every floor table of this service and its SQL twin in social-service read it so. With
 * `strictPreRelease` the semver order holds instead: a pre-release is BELOW its own `x.y.z`
 * (`1.5.4-alpha.2` is not at least `1.5.4`), for a floor an alpha of that version cannot meet
 * because it predates the capability (the device-composed salon title).
 */
export function appVersionAtLeast(
  version: string | null | undefined,
  floor: string,
  options: { strictPreRelease?: boolean } = {}
): boolean | null {
  const have = version ? core(version) : null;
  const want = core(floor);
  if (!have || !want) return null;
  for (let i = 0; i < 3; i++) {
    if (have[i] !== want[i]) return have[i] > want[i];
  }
  if (options.strictPreRelease && version && isPreRelease(version) && !isPreRelease(floor)) {
    return false;
  }
  return true;
}

/**
 * The HTTP header a client names its build in (`X-Canari-Client-Version`, read lower-case) - the
 * same header social-service reads for the lives and the bell (`common/client-version.ts`).
 */
export const CLIENT_VERSION_HEADER = 'x-canari-client-version';

/**
 * The build a request is assumed to run when it names NONE: every build up to `1.6.9` sends no
 * {@link CLIENT_VERSION_HEADER} to this service (the header joins its calls in `1.6.10`). A fact
 * about the builds, never a setting - the twin of social-service's `HEADERLESS_CLIENT_VERSION`.
 */
export const HEADERLESS_CLIENT_VERSION = '1.6.9';

/**
 * THE KEYS OF `floors` A BUILD KNOWS: every key whose floor (`null` = every admitted build) the
 * build meets. A request that names no build is {@link HEADERLESS_CLIENT_VERSION}; one that names an
 * unreadable build knows only the `null`-floor keys - fail closed. The one implementation for every
 * per-key floor table of this service (today the notification categories).
 */
export function keysKnownBy<K extends string>(
  floors: Readonly<Record<K, string | null>>,
  clientVersion: string | undefined
): K[] {
  const version = clientVersion?.trim() || HEADERLESS_CLIENT_VERSION;
  return (Object.keys(floors) as K[]).filter((key) => {
    const floor = floors[key];
    return floor === null || appVersionAtLeast(version, floor) === true;
  });
}

/**
 * The data key a SALON push carries to ask for the device-composed title (sealed community state,
 * E2c): its value is the oldest build that composes `<community> - #<salon>` itself from the sealed
 * native copy of the names. Read and REMOVED by `MessagingService.sendPushToUser`, never forwarded.
 * A device KNOWN to run that build or a later one (a pre-release of the floor's own `x.y.z` is
 * EARLIER, semver order) AND KNOWN to be Android ({@link DEVICE_COMPOSE_PLATFORMS}) is sent the channel id only (no
 * {@link DEVICE_COMPOSED_NAME_KEYS}, the title {@link CONTENT_FREE_CHANNEL_TITLE}); every other
 * device, an unknown build included, is sent exactly what the caller built. Absent: nobody is.
 */
export const COMPOSE_TITLE_FROM_DATA_KEY = 'composeTitleFrom';

/**
 * The push platforms whose native reader of the sealed names exists. iOS joins when E2c PR 4 (the
 * notification service extension) ships and adds its platform here; until then an iOS token is
 * always sent the names, whatever its build. An unknown platform is not in the set.
 */
export const DEVICE_COMPOSE_PLATFORMS: readonly string[] = ['android'];

/** The payload fields that spell a name the server read in clear: gone for a device that composes. */
export const DEVICE_COMPOSED_NAME_KEYS = ['workspaceName', 'channelName'] as const;

/**
 * The title of a salon push whose names the device composes. It names nothing, so the APNs alert
 * title (what an iPhone shows if its extension cannot run) and the FCM `title` carry no community
 * or salon name.
 */
export const CONTENT_FREE_CHANNEL_TITLE = 'Canari';

/** `data` without the fields the device composes from its own sealed copy of the names. */
export function stripDeviceComposedNames(data: Record<string, string>): Record<string, string> {
  const out = { ...data };
  for (const k of DEVICE_COMPOSED_NAME_KEYS) delete out[k];
  return out;
}
