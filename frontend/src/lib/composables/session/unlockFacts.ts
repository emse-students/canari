/**
 * THE FACTS A COLD START NEEDS TO CHOOSE ITS UNLOCK, READ WHILE THE GATES IN FRONT OF IT RUN
 * (notification-tap chantier, 2026-12-26).
 *
 * `startLoginFlow` used to ask, one after the other: is an unsettled PIN reset owed, is a native call
 * answer pending, is biometric unlock configured, is its key in the keystore, is a prompt due, and
 * (on the vault path) what is in the vault. Six native or storage round trips in a chain, each
 * waiting for the one before although none reads what the one before wrote. The first two are GATES
 * (either may end the flow); the rest are plain READS, and a read that is started early and consumed
 * late changes no decision, only when its answer exists.
 *
 * WHAT THIS MODULE DOES NOT DO: it does not skip a gate and it does not decide anything. The caller
 * still awaits both gates first and still takes every branch itself; it only finds the answers
 * already there. A read whose result a gate made moot is dropped with a log line, never acted on.
 *
 * EVERY READ HERE IS SIDE-EFFECT FREE for the decision (the vault read may clear a blob that can
 * never open, which it does for the same blob at the later read too). Nothing is installed into the
 * session: the device key stays inside the returned promise until the login takes it.
 */

import type { VaultedDeviceKey } from '$lib/utils/deviceKeyVault';

/** What the biometric reads found for a saved user whose biometric unlock is configured. */
export interface BiometricFacts {
  /** The keystore holds this install's key, so an automatic biometric attempt applies. */
  keyPresent: boolean;
  /** Whether this launch must raise the sheet; `false` when no key is present (never asked). */
  promptDue: boolean;
}

/** The vault read: `read: false` when biometrics are configured (the vault is not this path). */
export type EarlyVault = { read: false } | { read: true; value: VaultedDeviceKey | null };

/** The reads, each started once; every promise is already guarded against an unhandled rejection. */
export interface UnlockFacts {
  /** Whether biometric unlock is configured. Never rejects. */
  configured: Promise<boolean>;
  /** Key presence and cadence; `null` when not configured or this install has no device id. */
  biometric: Promise<BiometricFacts | null>;
  /** The vault slot of this account, read only when biometrics are not configured. */
  vault: Promise<EarlyVault>;
}

/** What the reads call; every one is a native or storage round trip in production. */
export interface UnlockFactsDeps {
  /** Whether biometric unlock is configured (flag, then the native flags). */
  isBiometricConfigured(): Promise<boolean>;
  /** The keystore alias of this install's key for `userId`, or `null` with no stored device id. */
  keystoreAliasOf(userId: string): string | null;
  /** Whether the keystore holds `alias`; never prompts. */
  isKeyPresent(alias: string): Promise<boolean>;
  /** Whether this launch must raise the biometric sheet (cadence and last proof). */
  isPromptDue(): Promise<boolean>;
  /** Joins the device-key lock before the key is read, as the login does. */
  joinKeyLock(userId: string): void;
  /** Reads the vault slot of `userId`. */
  loadVault(userId: string): Promise<VaultedDeviceKey | null>;
  log(line: string): void;
  /** Milliseconds clock, for the timing line only. */
  now(): number;
}

/**
 * Starts every read of the unlock decision at once and returns their promises.
 *
 * The configured flag gates the other two reads (a vault is not read when biometrics are
 * configured, a keystore is not asked when they are not), so those two start as soon as the flag
 * answers: the chain is `flag -> keystore -> cadence` or `flag -> vault`, instead of those plus the
 * gates in front of them. Logs the elapsed time of each read, so the next run on the phone shows
 * how much of the gates' time they hid.
 *
 * @param userId - The saved user the cold start unlocks.
 * @param deps - The reads (injected so the order is testable without a phone).
 */
export function startUnlockFacts(userId: string, deps: UnlockFactsDeps): UnlockFacts {
  const startedAt = deps.now();
  deps.log('[UNLOCK_FACTS] reading the unlock facts alongside the gates');
  const since = (): number => Math.round(deps.now() - startedAt);

  const configured = deps.isBiometricConfigured().catch((e: unknown) => {
    deps.log(`[UNLOCK_FACTS] biometric flag unreadable - treated as not configured: ${String(e)}`);
    return false;
  });

  const biometric = configured.then(async (isConfigured): Promise<BiometricFacts | null> => {
    if (!isConfigured) return null;
    const alias = deps.keystoreAliasOf(userId);
    if (alias === null) {
      deps.log('[UNLOCK_FACTS] biometric configured but no stored device id - no keystore read');
      return null;
    }
    const keyPresent = await deps.isKeyPresent(alias).catch((e: unknown) => {
      deps.log(`[UNLOCK_FACTS] keystore presence unreadable - treated as absent: ${String(e)}`);
      return false;
    });
    // The cadence is asked only for a key that is there: the sheet is for a key (same as before).
    const promptDue = keyPresent ? await deps.isPromptDue() : false;
    deps.log(
      `[UNLOCK_FACTS] biometric facts ready after ${since()} ms (keyPresent=${keyPresent}, promptDue=${promptDue})`
    );
    return { keyPresent, promptDue };
  });

  const vault = configured.then(async (isConfigured): Promise<EarlyVault> => {
    if (isConfigured) return { read: false };
    deps.joinKeyLock(userId);
    const value = await deps.loadVault(userId);
    deps.log(
      `[UNLOCK_FACTS] vault read after ${since()} ms (${value === null ? 'empty' : 'a key'})`
    );
    return { read: true, value };
  });

  // The caller consumes these after two gates that may end the flow: a promise nobody then awaits
  // must not become an unhandled rejection, and its failure is said once here. The caller that DOES
  // await it still receives the rejection.
  for (const [name, p] of [
    ['biometric', biometric],
    ['vault', vault],
  ] as const) {
    p.catch((e: unknown) => deps.log(`[UNLOCK_FACTS] the ${name} read failed: ${String(e)}`));
  }

  return { configured, biometric, vault };
}
