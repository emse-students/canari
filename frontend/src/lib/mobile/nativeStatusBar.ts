import { isAndroidTauriRuntime, isIosTauriRuntime } from '$lib/utils/appVersion';

/** The Android bridge: `canariTheme` (`MainActivity.ThemeBridge`), which also owns the system bars. */
interface AndroidStatusBarBridge {
  setStatusBarHidden?: (hidden: boolean) => void;
}
/** The iOS handler: `canariStatusBar` (`canari_ios.mm`), body `"hide"` or `"show"`. */
interface IosStatusBarHandler {
  postMessage: (body: string) => void;
}

/** How many screens hold the bar hidden right now: it shows again when the last one lets go. */
let holders = 0;

function post(hidden: boolean): void {
  try {
    if (isAndroidTauriRuntime()) {
      const bridge = (window as Window & { canariTheme?: AndroidStatusBarBridge }).canariTheme;
      if (bridge?.setStatusBarHidden) bridge.setStatusBarHidden(hidden);
      else
        console.debug('[status-bar] this Android build has no setStatusBarHidden - bar unchanged');
    } else if (isIosTauriRuntime()) {
      const handler = (
        globalThis as unknown as {
          webkit?: { messageHandlers?: { canariStatusBar?: IosStatusBarHandler } };
        }
      ).webkit?.messageHandlers?.canariStatusBar;
      if (handler) handler.postMessage(hidden ? 'hide' : 'show');
      else console.debug('[status-bar] this iOS build has no canariStatusBar - bar unchanged');
    }
  } catch (e) {
    console.error(`[status-bar] native refused hidden=${hidden}:`, e);
  }
}

/**
 * HIDES THE SYSTEM STATUS BAR until the returned release runs (owner, 2026-12-14: the CanaReels viewer
 * in landscape draws edge to edge). Counted, so two holders never show the bar under each other.
 * A no-op in a browser, which owns its own chrome; the release is idempotent.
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
