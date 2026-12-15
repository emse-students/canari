import { isAndroidTauriRuntime, isIosTauriRuntime } from '$lib/utils/appVersion';

/** The Android bridge: `canariTheme` (`MainActivity.ThemeBridge`), which also owns the system bars. */
interface AndroidStatusBarBridge {
  setStatusBarHidden?: (hidden: boolean) => void;
}

/** How many screens hold the bar hidden right now: it shows again when the last one lets go. */
let holders = 0;

/**
 * Android only. iOS is a logged no-op: the app keeps `UIViewControllerBasedStatusBarAppearance` off so
 * its status bar style follows the theme, which leaves UIKit ignoring `prefersStatusBarHidden`; on a
 * notched iPhone the OS itself hides the bar in landscape.
 */
function post(hidden: boolean): void {
  try {
    if (isAndroidTauriRuntime()) {
      const bridge = (window as Window & { canariTheme?: AndroidStatusBarBridge }).canariTheme;
      if (bridge?.setStatusBarHidden) bridge.setStatusBarHidden(hidden);
      else
        console.debug('[status-bar] this Android build has no setStatusBarHidden - bar unchanged');
    } else if (isIosTauriRuntime()) {
      console.debug(`[status-bar] iOS leaves the bar to the OS, hidden=${hidden} not applied`);
    }
  } catch (e) {
    console.error(`[status-bar] native refused hidden=${hidden}:`, e);
  }
}

/**
 * HIDES THE SYSTEM STATUS BAR (Android) until the returned release runs (owner, 2026-12-14: the
 * CanaReels viewer in landscape draws edge to edge). Counted, so two holders never show the bar under
 * each other. A no-op in a browser and on iOS; the release is idempotent.
 */
export function holdStatusBarHidden(reason: string): () => void {
  console.debug(`[status-bar] hidden (${reason}), holders ${holders} -> ${holders + 1}`);
  holders += 1;
  if (holders === 1) post(true);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders -= 1;
    console.debug(`[status-bar] released (${reason}), holders ${holders}`);
    if (holders === 0) post(false);
  };
}

/** Test seam: forget every holder. */
export function resetStatusBarForTest(): void {
  holders = 0;
}
