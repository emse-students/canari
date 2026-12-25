/**
 * The capability a build states on `register-device` when it composes a channel push title ON THE
 * DEVICE, from its own copy of the community and salon names (sealed-names slice E2c, steps 3 and 4:
 * docs/wiki/protocols/sealed-names-slice-e2-cd.md). Stored as `key_package."composedTitlesVersion"`
 * (migration 243), 0 for a build that states nothing. The device's own statement decides, never a
 * guess from its version string (the precedent is `SELF_CONVERSATION_VERSION`): no client states it
 * until the readers of E2c steps 3 and 4 ship, so a build that cannot compose is never stripped.
 */
export const COMPOSED_TITLES_VERSION = 1;

/**
 * The capability a registration states: a non-negative integer, else 0 (states nothing - every
 * build before E2c, and any unreadable value: fail closed, the names are kept).
 */
export function parseComposedTitlesVersion(raw: unknown): number {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 32767 ? raw : 0;
}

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
 * E2c steps 3 and 4 have shipped, so a build states the capability; until then no device does and
 * every push is exactly what it was.
 */
export function deviceComposedTitlesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PUSH_DEVICE_COMPOSED_TITLES === '1';
}

/** Whether a push `data` map names a community or a salon, i.e. is a push this feature concerns. */
export function carriesPushNames(data: Record<string, string>): boolean {
  return PUSH_NAME_DATA_KEYS.some((key) => key in data);
}

/**
 * Whether a device composes titles itself: only when it STATED the capability
 * (`key_package.composedTitlesVersion >= COMPOSED_TITLES_VERSION`). Absent, 0 or no key package at
 * all keeps the names: stripping them from a build that cannot compose would draw a blank notification.
 */
export function composesTitlesOnDevice(composedTitlesVersion: number | null | undefined): boolean {
  return (composedTitlesVersion ?? 0) >= COMPOSED_TITLES_VERSION;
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
