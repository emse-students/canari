/**
 * THE PREFERENCES A COLD START NEEDS TO CHOOSE ITS UNLOCK, READ WHILE THE GATES IN FRONT OF IT RUN
 * (notification-tap chantier, 2026-12-26).
 *
 * `startLoginFlow` used to ask, one after the other: is an unsettled PIN reset owed, is a native call
 * answer pending, is biometric unlock configured, is a prompt due. The first two are GATES (either
 * may end the flow, and the second may run a login that wipes keys); the last two are PREFERENCES
 * (the configured flag and the prompt cadence), which no gate writes. A preference read early and
 * consumed late changes no decision, only when its answer exists.
 *
 * WHAT IS DELIBERATELY NOT HERE: anything a gate can change. The keystore presence and the vault are
 * STATE - a failed call-only login clears the device key - so the caller reads them after both gates,
 * exactly as before. (A first version prefetched the vault and would have handed the key a gate had
 * just refused and wiped back to the login; refused in review of #5411.) Both reads below are
 * side-effect free: the flag only caches itself, the cadence only logs.
 */

/** The reads, each started once; every promise is already guarded against an unhandled rejection. */
export interface UnlockFacts {
  /** Whether biometric unlock is configured. Never rejects. */
  configured: Promise<boolean>;
  /** Whether this launch must raise the biometric sheet; `false` when not configured (never asked). */
  promptDue: Promise<boolean>;
}

/** What the reads call; every one is a native or storage round trip in production. */
export interface UnlockFactsDeps {
  /** Whether biometric unlock is configured (flag, then the native flags). */
  isBiometricConfigured(): Promise<boolean>;
  /** Whether this launch must raise the biometric sheet (cadence and last proof). */
  isPromptDue(): Promise<boolean>;
  log(line: string): void;
  /** Milliseconds clock, for the timing line only. */
  now(): number;
}

/**
 * Starts both preference reads at once and returns their promises. The cadence is asked only when
 * biometrics are configured, as before. Logs the elapsed time of the chain so the next run on the
 * phone shows how early the answers were ready.
 *
 * @param deps - The reads (injected so the order is testable without a phone).
 */
export function startUnlockFacts(deps: UnlockFactsDeps): UnlockFacts {
  const startedAt = deps.now();
  deps.log('[UNLOCK_FACTS] reading the unlock preferences alongside the gates');

  const configured = deps.isBiometricConfigured().catch((e: unknown) => {
    deps.log(`[UNLOCK_FACTS] biometric flag unreadable - treated as not configured: ${String(e)}`);
    return false;
  });

  const promptDue = configured.then(async (isConfigured) => {
    if (!isConfigured) return false;
    const due = await deps.isPromptDue();
    deps.log(
      `[UNLOCK_FACTS] preferences ready after ${Math.round(deps.now() - startedAt)} ms (promptDue=${due})`
    );
    return due;
  });
  // Consumed after two gates that may end the flow: a promise nobody then awaits must not become an
  // unhandled rejection, and its failure is said once here. A caller that DOES await it still
  // receives the rejection.
  promptDue.catch((e: unknown) => deps.log(`[UNLOCK_FACTS] the cadence read failed: ${String(e)}`));

  return { configured, promptDue };
}
