/**
 * THE VERSION PROBE MAY BLOCK A LOGIN BUTTON. IT MAY NOT BLOCK AN UNLOCK.
 *
 * `refreshAppVersionCheck()` calls `GET /api/version` behind a retry ladder of 3 x 8 s timeouts
 * plus backoff. Awaiting it is right in exactly one place: the login button, where a client below
 * `minClientVersion` must be refused before a round trip to Authentik, and where the press has
 * already raised a spinner that says so (see docs/wiki/frontend/modules/auth.md).
 *
 * On the unlock path it was pure cost. `mayPromptForPin` awaited it before the PIN keypad and the
 * BiometricPrompt, so on a degraded link the fingerprint prompt could be held back ~26 s - and then
 * answered from the cached verdict the store had ALREADY hydrated synchronously at import. The
 * await never produced the first verdict, only a newer one (Pixel 6a, 4.2-4.6 s from launch to
 * prompt, 2026-09-15).
 *
 * Nothing is weakened by reading the verdict instead of waiting for it: `PlatformGateOverlay` is
 * mounted in the root layout and derives from the same store, so a refresh that lands on a blocking
 * answer raises the gate over whatever the session has reached. The overlay is the enforcement.
 *
 * THE ALLOWED SET IS PINNED RATHER THAN THE UNLOCK PATH SEARCHED, because the failure mode is a new
 * await appearing somewhere nobody thought of as "the unlock path". This test fails on any of them.
 */
import { describe, expect, it } from 'vitest';
import { readSource, relativeTo, sourceFiles } from '../../test/sourceTree';

/** `await refreshAppVersionCheck(` - a caller made to wait for the probe. */
const AWAITS_THE_PROBE = /\bawait\s+refreshAppVersionCheck\s*\(/;

/**
 * The login button, and nothing else.
 *
 * Both of its awaits are deliberate: one on the OIDC button, one on the password form. A further
 * entry here should be a decision someone wrote down, not a line that drifted in.
 */
const ALLOWED = new Set([
  'lib/components/auth/LoginPage.svelte',
  // DECIDED 2026-10-22 (calls flip review): `callsAvailableAnswered()` waits for the FIRST answer so
  // an incoming call invite, or the session-start sibling check, is judged on the server's kill
  // switch and not on its `off` default. Both run in an OPEN session, never in front of an unlock
  // prompt, and the wait is skipped once any answer exists.
  'lib/utils/callsAvailability.ts',
  // DECIDED 2026-11-10 (alpha.6, Pour toi showed the old Suivis rows): `rankedFeedsKnown` in
  // `listPosts` waits for the FIRST answer only for a RANKED list (Pour toi, the ranked CanaReels
  // list) while the capability is `null`, so the list is never asked as another list on a default
  // nobody measured. The feed runs in an OPEN session, never in front of an unlock prompt; the
  // device's stored copy is drawn meanwhile, and the wait is skipped once any answer exists.
  'lib/posts/api.ts',
  // DECIDED 2026-12-05 (owner decision 11, a call answered without the app lock):
  // `callAnswerUnlockModeNow()` reads the switch from a check made NOW - a cached `on` must never
  // outlive an emergency `off`, since what it weakens is the app lock. It runs only once a fresh
  // answer from the native ring is held, on a phone, never on an ordinary launch; and the call it
  // opens needs the network the probe uses. Pinned below to that one function.
  'lib/stores/appVersionCheck.svelte.ts',
]);

describe('the version probe never sits in front of an unlock', () => {
  it('has no caller awaiting it outside the login button', () => {
    const offenders = sourceFiles({ under: 'src', extensions: ['ts', 'svelte'], tests: 'exclude' })
      .map(({ path, text }) => ({ rel: relativeTo(path, 'src'), text }))
      .filter(({ rel }) => !ALLOWED.has(rel))
      .filter(({ text }) => AWAITS_THE_PROBE.test(text))
      .map(({ rel }) => rel);

    expect(
      offenders,
      `Call refreshAppVersionCheck() without awaiting it, and read the verdict with ` +
        `shouldBlockSessionUnlock() / isBelowMinClientVersion(). The store hydrates that verdict ` +
        `from cache at import, so the await buys a fresher answer at the price of a round trip - ` +
        `and behind its retry ladder that price is up to ~26 s in front of the user's keypad or ` +
        `fingerprint prompt. PlatformGateOverlay raises the gate on its own when the refresh lands.`
    ).toEqual([]);
  });

  it("the probe's own file awaits it in callAnswerUnlockModeNow alone", () => {
    const store = readSource('src/lib/stores/appVersionCheck.svelte.ts');
    const awaits = [...store.matchAll(/\bawait\s+refreshAppVersionCheck\s*\(/g)];
    expect(awaits).toHaveLength(1);
    const fn = store.indexOf('export async function callAnswerUnlockModeNow(');
    expect(fn).toBeGreaterThan(0);
    expect(store.slice(fn, store.indexOf('\n}\n', fn))).toMatch(AWAITS_THE_PROBE);
  });

  it('still guards the login button, which is where waiting is correct', () => {
    // The complement of the rule above: if these awaits ever disappear, a client below
    // minClientVersion would be sent to Authentik before anything refused it.
    const loginPage = readSource('src/lib/components/auth/LoginPage.svelte');
    expect(AWAITS_THE_PROBE.test(loginPage)).toBe(true);
  });
});
