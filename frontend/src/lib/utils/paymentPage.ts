import { Log } from '$lib/utils/Log';
import { m } from '$lib/paraglide/messages';
import { showToast } from '$lib/stores/toast.svelte';
import { navigateExternal } from '$lib/utils/openExternal';
import { isMobileTauriRuntime } from '$lib/utils/appVersion';
import { closePaymentPage, openPaymentPage } from '$lib/services/customTabsCommands';

/**
 * Lydia's payer page, shown INSIDE the app on a phone (owner, 2026-12-12) instead of handing the
 * payer to the system browser: a Chrome Custom Tab on Android, a `SFSafariViewController` on iOS,
 * both kept over Canari with a native close that lands back on the page that asked.
 *
 * Web and desktop keep {@link navigateExternal} (a redirect, the system browser): there is no
 * in-app surface there. The WHOLE return handling is unchanged and owned by the callers: a payment
 * state is read from Lydia on each return (`watchReturnsToApp`), never inferred from how the page
 * closed.
 *
 * The one thing a phone adds: on iOS the sheet going away raises NO foreground edge (it is in-app),
 * so its end is announced as {@link PAYMENT_PAGE_ENDED_EVENT} and `watchReturnsToApp` reads on it,
 * exactly as on a return to the screen. On Android the Custom Tab is another activity: its end IS
 * the foreground edge the watch already reads.
 */

/**
 * THE ONE LIST of hosts a payer page may be on (https only), derived from the two Lydia base URLs
 * the backend calls (`lydia-payment-provider.ts`: production and homologation). The native side
 * keeps its own copy of the same list (Rust `payer_url.rs`, Kotlin, Swift): `paymentPageAllowlist.test.ts`
 * fails when the four drift. `customtabs:allow-open-payment-page` is granted to the whole webview,
 * so a script that got into it must not be able to open an arbitrary page in a Canari-branded
 * in-app browser: the allowlist is enforced here AND in each native layer.
 */
export const LYDIA_PAYER_HOSTS: readonly string[] = ['lydia-app.com', 'homologation.lydia-app.com'];

/** True when `url` is an https address on one of {@link LYDIA_PAYER_HOSTS} (no credentials, default port). */
export function isLydiaPayerUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.protocol === 'https:' &&
    LYDIA_PAYER_HOSTS.includes(parsed.hostname) &&
    parsed.username === '' &&
    parsed.password === '' &&
    parsed.port === ''
  );
}

/** Dispatched on `window` when the payer's page went away without the app leaving the screen (iOS). */
export const PAYMENT_PAGE_ENDED_EVENT = 'canari:payment-page-ended';

/**
 * Presents `url` (a Lydia payer page our own backend minted - never a message's link, so not
 * safety-checked, like {@link navigateExternal}). On a phone it resolves once the page is REQUESTED,
 * NOT when it ends: on iOS the native answer comes when the sheet goes away, minutes later, and a
 * submit button held that long would be a stuck form. Its end is {@link PAYMENT_PAGE_ENDED_EVENT}
 * (iOS) or the app's foreground edge (Android), both read by `watchReturnsToApp`.
 *
 * A page that could not open is NOT papered over with the system browser (a fallback is a signal,
 * never a path): it is logged at ERROR and told to the payer, who still has the pay button.
 */
export async function navigateToPayerPage(url: string): Promise<void> {
  if (!isMobileTauriRuntime()) {
    Log.d('paymentPage', 'not a phone: the payer page opens as before');
    await navigateExternal(url);
    return;
  }
  if (!isLydiaPayerUrl(url)) {
    // Never logged with its URL: it names a payment request. A refusal is an ACCUSATION: our own
    // backend minted this address, so reaching here means something upstream is wrong.
    console.error('[paymentPage] ERROR refused a payer page that is not a Lydia https address');
    showToast(m.payer_page_open_failed());
    return;
  }
  Log.d('paymentPage', 'opening the payer page in the in-app browser');
  releasePayerReturn();
  openPaymentPage(url)
    .then((outcome) => {
      if (outcome === 'dismissed') {
        Log.d('paymentPage', 'the payer page was closed (iOS sheet): announcing its end');
        announcePaymentPageEnded();
      } else {
        // Android: the Custom Tab only LAUNCHED; its end is the app's foreground edge.
        Log.d('paymentPage', `the payer page was launched (${outcome}), its end is not known yet`);
      }
    })
    .catch((err: unknown) => {
      console.error('[paymentPage] ERROR the in-app payer page could not be opened', err);
      showToast(m.payer_page_open_failed());
    });
}

/**
 * The payment's own return reached the app: close the payer's page that may still be over it (iOS
 * keeps the sheet up after its redirect to our scheme). Harmless where nothing is open.
 */
export async function closePayerPage(): Promise<void> {
  if (!isMobileTauriRuntime()) return;
  // The return is HERE (the deep link) and its own page reads the payment: the sheet's end that
  // follows is the same return, not a second one.
  claimPayerReturn();
  try {
    const outcome = await closePaymentPage();
    Log.d('paymentPage', `payment return: payer page closed (${outcome})`);
  } catch (err) {
    console.warn('[paymentPage] closing the payer page on return failed', err);
  }
}

function announcePaymentPageEnded(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(PAYMENT_PAGE_ENDED_EVENT));
}

/** Calls `onEnded` whenever the payer's page went away in-app (iOS). Returns the unsubscribe. */
export function onPaymentPageEnded(onEnded: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(PAYMENT_PAGE_ENDED_EVENT, onEnded);
  return () => window.removeEventListener(PAYMENT_PAGE_ENDED_EVENT, onEnded);
}

/**
 * THE DURABLE FACT "THIS RETURN WAS HANDLED". One return of the payer raises up to three signals
 * on iOS (the foreground edge, the sheet's end, the deep link); each would read Lydia. The first
 * to arrive claims the return, the others find it claimed. It is cleared by a fact, never a timer:
 * the payer leaving the app screen again, or a new payer page being opened.
 */
let payerReturnClaimed = false;

/** True for the FIRST signal of a return, false for the others of the same return. */
export function claimPayerReturn(): boolean {
  if (payerReturnClaimed) {
    Log.d('paymentPage', 'this return was already handled, not read again');
    return false;
  }
  payerReturnClaimed = true;
  return true;
}

/** A new return can happen: the app left the screen again, or a payer page was opened. */
export function releasePayerReturn(): void {
  payerReturnClaimed = false;
}
