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
 * (`unbaselined`), so an upgrade never alerts about devices the account always had.
 * See `docs/wiki/protocols/mls-protocol.md#own-device-fingerprints-kept-locally-2026-12-24`.
 */

/** Past this many kept keys the oldest go: an account has a handful of devices, this is a ceiling. */
export const MAX_KEPT_OWN_DEVICE_KEYS = 128;

interface Kept {
  baselined: boolean;
  /** `deviceEventKey` strings, oldest first. */
  keys: string[];
}

/** What the local record says about one key of the account's devices. */
export type OwnKeyStatus = 'known' | 'unknown' | 'unbaselined';

function read(userId: string): Kept {
  const empty: Kept = { baselined: false, keys: [] };
  try {
    const raw = localStorage.getItem(ACCOUNT_KEY.ownDeviceFingerprints(userId));
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<Kept>;
    const keys = Array.isArray(parsed.keys)
      ? parsed.keys.filter((k): k is string => typeof k === 'string')
      : [];
    return { baselined: parsed.baselined === true, keys };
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
      JSON.stringify({ baselined: kept.baselined, keys })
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
  return kept.keys.includes(key) ? 'known' : 'unknown';
}

/** Whether the one-time baseline was taken for this account on this device. */
export function isOwnDeviceBaselined(userId: string): boolean {
  return read(userId).baselined;
}

/**
 * Adds keys to the record. With `baseline` the record is marked baselined - called once, by the
 * pass that read every listed device (`baselineOwnDeviceFingerprints`); a baselined record is never
 * re-seeded from the server's list, which would hand the server the trust back.
 */
export function recordOwnDeviceKeys(
  userId: string,
  keys: readonly string[],
  opts: { baseline?: boolean } = {}
): void {
  const kept = read(userId);
  if (opts.baseline && kept.baselined) {
    console.debug('[OWN_DEVICE_KEYS] already baselined - the server list does not re-seed it');
    return;
  }
  const merged = [...kept.keys];
  for (const key of keys) if (!merged.includes(key)) merged.push(key);
  write(userId, { baselined: kept.baselined || opts.baseline === true, keys: merged });
  console.log(
    `[OWN_DEVICE_KEYS] ${keys.length} key(s) kept${opts.baseline ? ' (baseline taken)' : ''}`
  );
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
