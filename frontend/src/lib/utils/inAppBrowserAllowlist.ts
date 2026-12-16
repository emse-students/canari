/**
 * THE ONE TS DEFINITION of which pages the in-app browser (a Custom Tab, a Safari sheet) may open,
 * https only and an exact host, per kind of page. `customtabs:default` and the two payer grants are
 * given to the whole webview, so a script that got into it must not be able to open an arbitrary
 * page in a Canari-branded in-app browser: each list is enforced here AND in each native layer
 * (Rust `url_gate.rs`, Kotlin `UrlGate.kt`, Swift `UrlGate.swift`), and `inAppBrowserAllowlist.test.ts`
 * fails when the four sources drift.
 */

/**
 * Hosts of Lydia's payer page, derived from the two Lydia base URLs the backend calls
 * (`lydia-payment-provider.ts`: production and homologation).
 */
export const LYDIA_PAYER_HOSTS: readonly string[] = ['lydia-app.com', 'homologation.lydia-app.com'];

import { authentikUrl } from '$lib/utils/authentikUrl';
import { Log } from '$lib/utils/Log';

/**
 * The host of the sign-in and sign-out pages: the identity provider of THIS build, the host of the
 * same `VITE_AUTHENTIK_URL` the auth store builds the sign-in URL from (`authentikUrl()`) - never
 * a second list, so a host move is one secret. Empty when the build has none or it is not an https
 * origin: then every sign-in page is refused, logged.
 */
function signInHosts(): readonly string[] {
  const configured = authentikUrl();
  try {
    const parsed = new URL(configured);
    if (parsed.protocol === 'https:' && parsed.hostname !== '') return [parsed.hostname];
  } catch {
    // Not a URL: handled below, with the other unusable values.
  }
  Log.d('inAppBrowser', 'ERROR the build has no https identity provider: no sign-in page opens');
  return [];
}

/** True when `url` is an https address on one of `hosts` (no credentials, default port). */
function isHttpsOnHost(url: string, hosts: readonly string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.protocol === 'https:' &&
    hosts.includes(parsed.hostname) &&
    parsed.username === '' &&
    parsed.password === '' &&
    parsed.port === ''
  );
}

/** True when `url` is a payer page we may open. */
export function isLydiaPayerUrl(url: string): boolean {
  return isHttpsOnHost(url, LYDIA_PAYER_HOSTS);
}

/** True when `url` is a sign-in or sign-out page of this build's identity provider. */
export function isSignInUrl(url: string): boolean {
  return isHttpsOnHost(url, signInHosts());
}
