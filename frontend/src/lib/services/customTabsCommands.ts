import { invoke } from '@tauri-apps/api/core';
import { Log } from '$lib/utils/Log';
import { isSignInUrl } from '$lib/utils/inAppBrowserAllowlist';

/**
 * Command name for the direct JS -> Rust call into `tauri-plugin-customtabs` (WP-OIDC-TAB-1).
 *
 * Same unchecked-at-compile-time contract as `keystoreCommands.ts`: the prefix is the Tauri
 * plugin name (`Builder::new("customtabs")`), NOT the Android class identifier passed to
 * `register_android_plugin` ("app.tauri.customtabs"), and the command must be listed in the
 * plugin's `build.rs` COMMANDS array or the IPC boundary refuses it silently.
 * `nativePluginCommands.test.ts` pins both against the Rust sources.
 */

/** Tauri plugin name - the prefix of the command below. */
export const CUSTOM_TABS_PLUGIN = 'customtabs';

/** Rust command name (snake_case, as declared in the plugin's `generate_handler!`). */
export const CUSTOM_TABS_COMMAND_NAMES = {
  openCustomTab: 'open_custom_tab',
  openPaymentPage: 'open_payment_page',
  closePaymentPage: 'close_payment_page',
  signInLinkState: 'sign_in_link_state',
} as const;

/** Fully-qualified `invoke()` identifier for the custom-tabs command. */
export function customTabsCommand(name: keyof typeof CUSTOM_TABS_COMMAND_NAMES): string {
  return `plugin:${CUSTOM_TABS_PLUGIN}|${CUSTOM_TABS_COMMAND_NAMES[name]}`;
}

/**
 * How the in-app browser surface ended, as the native side knows it - ONE contract for both
 * platforms, mirrored by `CustomTabOutcome` in the plugin's `src/models.rs`:
 * - `completed` (iOS): the sheet caught the `fr.emse.canari://` redirect and handed it to the
 *   deep-link pipeline - `/auth/callback` takes over from here.
 * - `cancelled` (iOS): the user closed the sheet. Nothing will come back, and no visibility, focus
 *   or foreground edge is raised either - an in-app sheet raises none - so the caller must act on
 *   this answer itself.
 * - `handedOff` (Android): the Custom Tab is an activity the OS owns; its end is the app's
 *   foreground edge, which the login page observes.
 * - `dismissed` (iOS, payment page only): the payer's page (a `SFSafariViewController`) is gone,
 *   closed by the payer. No foreground edge is raised either.
 * - `completed` is also the payment page's answer on iOS when the payment's own return (the deep
 *   link) closed it: the page that link opens reads the payment.
 * A failure is not an outcome: the command rejects.
 */
export type CustomTabOutcome = 'completed' | 'cancelled' | 'handedOff' | 'dismissed';

const CUSTOM_TAB_OUTCOMES: readonly CustomTabOutcome[] = [
  'completed',
  'cancelled',
  'handedOff',
  'dismissed',
];

/**
 * Reads the plugin's answer as a {@link CustomTabOutcome}. An answer naming no known outcome is a
 * contract drift between the two sides, thrown as one - never guessed at.
 */
export function parseCustomTabOutcome(answer: unknown): CustomTabOutcome {
  const outcome = (answer as { outcome?: unknown } | null | undefined)?.outcome;
  const known = CUSTOM_TAB_OUTCOMES.find((o) => o === outcome);
  if (!known) {
    throw new Error(`the in-app browser answered no known outcome: ${JSON.stringify(answer)}`);
  }
  return known;
}

/** An `https` sign-in return the iOS session is asked to watch for, and who takes the address. */
export interface HttpsCallbackRequest {
  redirectUri: string;
  onCallback: (callbackUrl: string) => void;
}

/** A sign-in page address the allowlist refused: a typed refusal, never read from its message. */
export class SignInPageRefusedError extends Error {
  constructor() {
    super('the sign-in page is not an https address on the identity provider');
    this.name = 'SignInPageRefusedError';
  }
}

/**
 * Presents `url` in the in-app browser (a Chrome Custom Tab, an ASWebAuthenticationSession) and
 * resolves with how it ended. On iOS that is when the sheet goes away, possibly minutes later - an
 * awaiting caller is held for that long, by design.
 *
 * Only the identity provider's https pages open (`isSignInUrl`): the command is granted to the whole
 * webview, so the native side refuses the rest too. A refusal here is logged at ERROR and thrown as
 * a {@link SignInPageRefusedError} without calling the plugin; the URL is never logged (it carries
 * the OIDC state).
 */
export async function openCustomTab(
  url: string,
  https?: HttpsCallbackRequest
): Promise<CustomTabOutcome> {
  if (!isSignInUrl(url)) {
    console.error('[customTabs] ERROR refused a sign-in page that is not on the identity provider');
    throw new SignInPageRefusedError();
  }
  Log.d('customTabs', 'opening the sign-in page in the in-app browser');
  const answer = await invoke(customTabsCommand('openCustomTab'), {
    url,
    ...(https ? { callbackUrl: https.redirectUri } : {}),
  });
  const outcome = parseCustomTabOutcome(answer);
  if (https && outcome === 'completed') {
    // The system hands an `https` callback to the session only, never to the app's link delivery.
    const returned = (answer as { callbackUrl?: unknown }).callbackUrl;
    if (typeof returned !== 'string') {
      console.error('[customTabs] ERROR the session completed and handed no callback address back');
      throw new Error('the in-app browser completed without the https callback address');
    }
    // Never logged: it carries the authorization code.
    Log.d('customTabs', 'the https callback came back through the session');
    https.onCallback(returned);
  }
  return outcome;
}

/**
 * Presents a payment's payer page in the in-app browser (a Chrome Custom Tab on Android, a
 * `SFSafariViewController` on iOS) and resolves with how it ended: `dismissed` on iOS when the
 * page goes away, `handedOff` on Android. Not the sign-in surface: no consent alert, and the end is
 * the payer's, not a redirect to our scheme.
 */
export async function openPaymentPage(url: string): Promise<CustomTabOutcome> {
  return parseCustomTabOutcome(await invoke(customTabsCommand('openPaymentPage'), { url }));
}

/** Closes the payer's page when the payment's own return reached the app (iOS; a no-op on Android). */
export async function closePaymentPage(): Promise<CustomTabOutcome> {
  return parseCustomTabOutcome(await invoke(customTabsCommand('closePaymentPage')));
}

/** Whether the system verified a host as an App Link of this install; mirrors `HostVerification`. */
export type HostVerification = 'verified' | 'unverified' | 'unknown';

const HOST_VERIFICATIONS: readonly HostVerification[] = ['verified', 'unverified', 'unknown'];

/**
 * Asks Android whether `host` is a verified App Link of this install (the signing key decides, so no
 * build-time value can). Anything but `verified` is logged with the native side's reason. A command
 * that fails or answers no known state is `unknown`: the caller then keeps the custom scheme.
 */
export async function signInHostVerification(host: string): Promise<HostVerification> {
  try {
    const answer = (await invoke(customTabsCommand('signInLinkState'), { host })) as {
      state?: unknown;
      reason?: unknown;
    };
    const state = HOST_VERIFICATIONS.find((v) => v === answer?.state);
    if (!state) {
      console.error(`[customTabs] ERROR no known link state: ${JSON.stringify(answer)}`);
      return 'unknown';
    }
    if (state !== 'verified') {
      console.info(`[customTabs] ${host} is ${state} as an App Link: ${String(answer.reason)}`);
    }
    return state;
  } catch (error) {
    console.error(`[customTabs] ERROR the link state of ${host} could not be read`, error);
    return 'unknown';
  }
}
