import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/**
 * The key fingerprints this device keeps of its OWN account's devices - a local record the server
 * cannot edit, so that "a new device was added to your account" no longer depends on the server's
 * word about how old a key is (`isNewToItsOwner`, which a lying device list could silence).
 *
 * Nothing here touches MLS keys or openmls state: it records `deviceEventKey`-shaped strings
 * (`userId:deviceId|fingerprint`, first 8 bytes of SHA-256 over the signature key, hex), which are
 * public identifiers, no secret.
 *
 * Trust model, in one paragraph: the record is seeded ONCE, from the device list, the first time
 * every listed device answered (`baselined`) - a trust on first use, the same bargain the pins make
 * - and afterwards only a device the owner was ALERTED to is added. The rule it enables
 * (`ownKeyStatus`): once baselined, a key of the account's devices absent from the record raises the
 * alert whatever age the server states for it. Before the baseline the rule stays out of the way
 * (`unbaselined`, or `pending` for a device the baseline could not read), so an upgrade never alerts about devices the account always had.
 * See `docs/wiki/protocols/own-device-fingerprints.md`.
 */

/** Past this many kept keys the oldest go: an account has a handful of devices, this is a ceiling. */
export const MAX_KEPT_OWN_DEVICE_KEYS = 128;

interface Kept {
  baselined: boolean;
  /** `deviceEventKey` strings, oldest first. */
  keys: string[];
  /**
   * Devices listed at the baseline whose keys the server did not answer, each with the number of
   * registrations that missed them: their keys are taken on the first answer, and until then the
   * rule leaves them to the server's age ({@link OwnKeyStatus} `pending`).
   */
  pending: Record<string, number>;
}

/** What the local record says about one key of the account's devices. */
export type OwnKeyStatus = 'known' | 'unknown' | 'unbaselined' | 'pending';

function read(userId: string): Kept {
  const empty: Kept = { baselined: false, keys: [], pending: {} };
  try {
    const raw = localStorage.getItem(ACCOUNT_KEY.ownDeviceFingerprints(userId));
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<Kept>;
    const keys = Array.isArray(parsed.keys)
      ? parsed.keys.filter((k): k is string => typeof k === 'string')
      : [];
    const pending: Record<string, number> = {};
    if (parsed.pending && typeof parsed.pending === 'object') {
      for (const [id, n] of Object.entries(parsed.pending)) {
        if (typeof n === 'number') pending[id] = n;
      }
    }
    return { baselined: parsed.baselined === true, keys, pending };
  } catch (e) {
    // Unreadable reads as NOT baselined: the rule stays out of the way rather than alerting on
    // every device the account has.
    console.error(`[OWN_DEVICE_KEYS] record unreadable, treated as not baselined: ${String(e)}`);
    return empty;
  }
}

function write(userId: string, kept: Kept): void {
  try {
    const keys = kept.keys.slice(-MAX_KEPT_OWN_DEVICE_KEYS);
    localStorage.setItem(
      ACCOUNT_KEY.ownDeviceFingerprints(userId),
      JSON.stringify({ baselined: kept.baselined, keys, pending: kept.pending })
    );
  } catch (e) {
    console.error(`[OWN_DEVICE_KEYS] record not persisted: ${String(e)}`);
  }
}

/**
 * What this device's record says about `key` (a `deviceEventKey`). `unknown` is the only answer
 * that overrides the server's age.
 */
export function ownKeyStatus(userId: string, key: string): OwnKeyStatus {
  const kept = read(userId);
  if (!kept.baselined) return 'unbaselined';
  if (kept.keys.includes(key)) return 'known';
  // A device whose keys the baseline could not read: its key is not "unknown", it is unread.
  const device = deviceIdOfKey(key);
  return device !== null && device in kept.pending ? 'pending' : 'unknown';
}

/** Whether the one-time baseline was taken for this account on this device. */
export function isOwnDeviceBaselined(userId: string): boolean {
  return read(userId).baselined;
}

function deviceIdOfKey(key: string): string | null {
  const bar = key.lastIndexOf('|');
  const colon = key.indexOf(':');
  return bar < 0 || colon < 0 || colon > bar ? null : key.slice(colon + 1, bar);
}

/**
 * Adds keys to the record. With `baseline` the record is marked baselined and `pendingDevices`
 * (listed devices that did not answer) are noted - called once, by the pass that read the device
 * list (`baselineOwnDeviceFingerprints`); a baselined record is never re-seeded from the server's
 * list, which would hand the server the trust back.
 */
export function recordOwnDeviceKeys(
  userId: string,
  keys: readonly string[],
  opts: { baseline?: boolean; pendingDevices?: readonly string[] } = {}
): void {
  const kept = read(userId);
  if (opts.baseline && kept.baselined) {
    console.debug('[OWN_DEVICE_KEYS] already baselined - the server list does not re-seed it');
    return;
  }
  const merged = [...kept.keys];
  for (const key of keys) if (!merged.includes(key)) merged.push(key);
  const pending = { ...kept.pending };
  for (const id of opts.pendingDevices ?? []) pending[id] = 1;
  write(userId, { baselined: kept.baselined || opts.baseline === true, keys: merged, pending });
  console.log(
    `[OWN_DEVICE_KEYS] ${keys.length} key(s) kept${opts.baseline ? ' (baseline taken)' : ''}, ${Object.keys(pending).length} device(s) pending`
  );
}

/** The devices the baseline could not read yet, with the registrations that missed each. */
export function pendingBaselineDevices(userId: string): Record<string, number> {
  return read(userId).pending;
}

/** A pending device answered: its keys are kept and it is pending no more. */
export function resolvePendingDevice(
  userId: string,
  deviceId: string,
  keys: readonly string[]
): void {
  const kept = read(userId);
  if (!(deviceId in kept.pending)) return;
  const merged = [...kept.keys];
  for (const key of keys) if (!merged.includes(key)) merged.push(key);
  const pending = { ...kept.pending };
  delete pending[deviceId];
  write(userId, { ...kept, keys: merged, pending });
  console.log(
    `[OWN_DEVICE_KEYS] pending device ${deviceId.slice(0, 8)}... answered, its keys kept`
  );
}

/** A registration missed a pending device again; answers how many have now. */
export function missPendingDevice(userId: string, deviceId: string): number {
  const kept = read(userId);
  if (!(deviceId in kept.pending)) return 0;
  const count = kept.pending[deviceId] + 1;
  write(userId, { ...kept, pending: { ...kept.pending, [deviceId]: count } });
  return count;
}

/** Every key kept, for the expert view (`deviceId` and fingerprint split out), oldest first. */
export function keptOwnDeviceKeys(
  userId: string
): Array<{ deviceId: string; fingerprint: string }> {
  return read(userId).keys.flatMap((k) => {
    const bar = k.lastIndexOf('|');
    const colon = k.indexOf(':');
    if (bar < 0 || colon < 0 || colon > bar) return [];
    return [{ deviceId: k.slice(colon + 1, bar), fingerprint: k.slice(bar + 1) }];
  });
}
