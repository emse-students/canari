/**
 * Remembers which launch URL a WebView session has already acted on.
 *
 * `getCurrent()` does not answer "was this app started by a deep link just now". It answers "what is
 * the last deep link this PROCESS was handed", and it keeps answering it for the life of the
 * process: the Rust plugin holds `currentUrl`, set once from the launch intent and updated only by
 * `onNewIntent`. A WebView reload does not reset any of that - but it does wipe every module-level
 * variable in this bundle, which is where the guard against replaying it used to live.
 *
 * So the guard was erased by exactly the event it existed to survive. Measured on the device
 * 2026-08-07: a WebView reloaded **fifteen minutes** after a notification launch re-ran
 * `checkCurrentUrl`, got the original launch URL back, and re-published `notifNav` - yanking the
 * user into that conversation, whose target had already been consumed a quarter of an hour earlier.
 * The reload paths that reach this in production are the MLS fatal-error banner, the
 * version-mismatch reload and tab-leadership demotion; none of them is meant to navigate anywhere.
 *
 * `sessionStorage` is not a convenience here, it is the correct lifetime: it survives a reload of
 * the same WebView and is empty in a new one, which is the same boundary as the plugin's
 * `currentUrl`. A process that really was cold-started by a new deep link therefore still processes
 * it, because its storage is empty too.
 *
 * THE LIVE `onOpenUrl` PATH WRITES THE SAME CLAIM, without being gated by it. A tap on a
 * backgrounded app is delivered there AND is what `getCurrent()` answers on the resume right after,
 * so the re-read must know it was already acted on (measured twice per tap, Mi 9T, 2026-10-01).
 *
 * ON ANDROID THE BOUNDARY IS THE PROCESS, NOT THE WEBVIEW (Mi 9T, 2026-12-07). The paragraph above
 * said "a new WebView is the same boundary as the plugin's `currentUrl`", and it is not: a text-size
 * or display-size change recreates the ACTIVITY (`fontScale` and `density` are not in
 * `configChanges`), which builds a new WebView with an empty `sessionStorage` while the plugin keeps
 * answering the morning's `fr.emse.canari://callback?code=...`. The empty storage let it through, the
 * callback page was routed to again, and a signed-in app showed "the sign-in failed". So on Android the
 * claim is ALSO taken in native memory (`window.canariDeepLink`, `MainActivity`), which outlives every
 * WebView and dies with the process exactly like `currentUrl`. `sessionStorage` stays the claim
 * everywhere else (iOS and desktop never recreate the WebView under a running process).
 *
 * THE NATIVE CLAIM IS A PROMISE since 2026-12-27 (the bridge moved onto the origin-checked message
 * port, which is one-way: the shell answers). The WebView-local claim is still decided SYNCHRONOUSLY,
 * before the first await, so a repeat in this WebView is refused at once and the claim is posted in the
 * order it was made; only the process-wide half waits for the answer. `onOpenUrl` (which acts at once
 * and only records) does not wait for it.
 */

import {
  guardedStorage,
  guardedStorageRead,
  sessionStorageOrNull,
} from '$lib/utils/browserStorage';
import { isAndroidTauriRuntime } from '$lib/utils/appVersion';
import { isPageHiddenError } from '$lib/mobile/pageHidden';

const STORAGE_KEY = 'canari:deeplink:handled';

/**
 * `sessionStorage` throws rather than returning null when storage is denied (some privacy modes,
 * and any `file://`-like origin). Losing the persistence is acceptable - degrading to the old
 * in-memory behaviour - but throwing out of a deep-link handler is not.
 */
function safeSessionStorage(): Storage | null {
  return sessionStorageOrNull('deepLinkClaims');
}

/**
 * The name the bridge has on the message port (`libs/contracts/android-page-bridges.json`, dispatched
 * by `MainActivity`). `deepLinkClaims.test.ts` pairs it with the contract and the Kotlin text: a
 * rename on one side only would turn every recreated activity back into a replay, silently.
 */
export const NATIVE_BRIDGE_NAME = 'canariDeepLink';

/** The Android bridge (`MainActivity.answerDeepLinkClaim`): the claim a process keeps across WebViews. */
export interface NativeLaunchClaim {
  /**
   * Whether this process has NOT yet acted on `url`. It does not consume it: the shell consumes only
   * on `acknowledge`, so an answer dropped on the way (no live WebView, a reload) never loses the link.
   */
  claim(url: string): Promise<boolean> | boolean;
  /** Tells the shell this page holds a "first sight" answer and acts on `url`: now a repeat. */
  acknowledge?(url: string): void;
}

/** The bridge when this WebView has one (Android), else null. */
function nativeLaunchClaim(): NativeLaunchClaim | null {
  const bridge = (globalThis as unknown as Record<string, NativeLaunchClaim | undefined>)[
    NATIVE_BRIDGE_NAME
  ];
  return bridge && typeof bridge.claim === 'function' ? bridge : null;
}

export interface DeepLinkClaims {
  /**
   * Claims `url` for this session. Resolves `true` the first time it is seen and `false` for every
   * repeat, so the caller processes a launch URL exactly once however often it re-reads it. The
   * WebView-local half is recorded before this returns; the caller that only RECORDS may ignore the
   * promise (it never rejects).
   */
  claim(url: string): Promise<boolean>;
  /** Forgets the claim. Exists for tests and for a deliberate re-arm; nothing in the app calls it. */
  reset(): void;
}

/**
 * Builds a claim store over `store`, falling back to memory when it is unavailable.
 *
 * The in-memory mirror is not redundant with the storage: it keeps the guard working when storage
 * is denied, and it makes a claim survive a `sessionStorage` write that silently fails on quota.
 */
export function createDeepLinkClaims(
  store: Storage | null = safeSessionStorage(),
  native: () => NativeLaunchClaim | null = nativeLaunchClaim,
  onAndroid: () => boolean = isAndroidTauriRuntime
): DeepLinkClaims {
  let memo: string | null = null;
  let accusedMissingBridge = false;

  const read = (): string | null => {
    if (memo !== null) return memo;
    return guardedStorageRead(
      'deepLinkClaims',
      'reading the claim',
      'taken as no claim; a replayed launch URL is acted on again',
      () => store?.getItem(STORAGE_KEY) ?? null,
      null
    );
  };

  return {
    async claim(url: string): Promise<boolean> {
      if (read() === url) return false;
      memo = url;
      guardedStorage(
        'deepLinkClaims',
        'persisting a claim',
        'memory-only; the guard holds until the next reload',
        () => store?.setItem(STORAGE_KEY, url)
      );
      // The process-scoped claim, asked AFTER the local one is recorded so a refusal here is also
      // remembered by this WebView. A bridge that throws is accused and treated as no claim held:
      // the local guard above already decided, and a replay is the lesser harm than a lost link.
      try {
        const bridge = native();
        if (!bridge && onAndroid() && !accusedMissingBridge) {
          // On Android the bridge is registered by the activity for every WebView it creates, so its
          // absence is the primary path failing (a renamed bridge, a WebView made elsewhere), not a
          // normal case: say so, once per claim store, and fall back to this WebView's claim.
          accusedMissingBridge = true;
          console.error(
            `[deeplink] Android without the ${NATIVE_BRIDGE_NAME} bridge: a recreated activity will replay its launch URL`
          );
        }
        if (bridge && !(await bridge.claim(url))) {
          console.log(
            '[deeplink] launch URL already acted on earlier in this process (the activity was recreated), ignoring the replay'
          );
          return false;
        }
        // The answer is in hand and the caller acts on it: consume the link process-wide, now.
        bridge?.acknowledge?.(url);
      } catch (err) {
        if (isPageHiddenError(err)) {
          // THE DOCUMENT IS GOING AWAY: not a failed claim, and not a document to act in. The link is
          // un-claimed here (memory and storage) so the NEXT document, which asks the shell again, acts.
          console.log(
            '[deeplink] the page is being hidden before the shell answered: the link is left to the next document'
          );
          memo = null;
          guardedStorage(
            'deepLinkClaims',
            'releasing the claim of a hidden page',
            'the stored claim stays; the next document of this session may skip the link',
            () => store?.removeItem(STORAGE_KEY)
          );
          return false;
        }
        console.error(
          '[deeplink] the native launch-URL claim failed, using this WebView only:',
          err
        );
      }
      return true;
    },
    reset(): void {
      memo = null;
      // The memo is already cleared, which is the half that matters; a refusal is said once.
      guardedStorage(
        'deepLinkClaims',
        'clearing the claim',
        'the stored claim stays until the tab closes',
        () => store?.removeItem(STORAGE_KEY)
      );
    },
  };
}

/** The app-wide instance. One per WebView session, which is the boundary this guards. */
export const deepLinkClaims: DeepLinkClaims = createDeepLinkClaims();
