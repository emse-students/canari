/**
 * The web app's offer of the desktop client (owner, 2026-12-30: "Une ligne discrete dans le menu").
 *
 * WHERE IT SHOWS: the web app on a wide screen, on a computer, never inside a native app (Tauri) and
 * never on a phone. Nothing pops up by itself: one line in the Menu and one block in the settings.
 *
 * WHICH FILE: the version-less alias the stable release carries for each OS
 * (`.github/scripts/desktop-stable-aliases.sh`), served by GitHub under `releases/latest/download/`,
 * which always names the newest STABLE. The versioned names (`Canari_1.12.6_windows.setup.exe`) would
 * need the version, which a web page cannot know without a request; an alias is one constant.
 */
import { DESKTOP_APP_PROMO_COMPILED } from '$lib/features';
import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import { Log } from '$lib/utils/Log';

/** The three desktop systems an installer exists for. */
export type DesktopOs = 'windows' | 'macos' | 'linux';

/** One installer of the newest stable release. */
export interface DesktopInstaller {
  os: DesktopOs;
  /** The release asset name (the alias `desktop-stable-aliases.sh` publishes). */
  file: string;
  /** The direct download URL of that asset on the newest stable release. */
  url: string;
}

const RELEASE_BASE = 'https://github.com/emse-students/canari/releases/latest/download';

/** The alias each OS downloads: Windows setup, macOS disk image, Linux AppImage (self-updating). */
const FILES: Record<DesktopOs, string> = {
  windows: 'Canari_windows.setup.exe',
  macos: 'Canari_macos.dmg',
  linux: 'Canari_linux.AppImage',
};

/** The width (px) from which the app draws its desktop rail: the same `md` breakpoint. */
export const DESKTOP_MIN_WIDTH_PX = 768;

/**
 * The desktop system a browser runs on, or `null` for a phone or tablet and for anything unknown
 * (ChromeOS has no installer). An iPad reports itself as a Mac: `maxTouchPoints` tells them apart.
 */
export function desktopOsFromUserAgent(userAgent: string, maxTouchPoints = 0): DesktopOs | null {
  if (/Android|iPhone|iPad|iPod|CrOS|Mobile/i.test(userAgent)) return null;
  if (/Windows NT/i.test(userAgent)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(userAgent)) return maxTouchPoints > 1 ? null : 'macos';
  if (/Linux|X11/i.test(userAgent)) return 'linux';
  return null;
}

/** The installer for an OS. */
export function installerFor(os: DesktopOs): DesktopInstaller {
  return { os, file: FILES[os], url: `${RELEASE_BASE}/${FILES[os]}` };
}

/** What decides whether the offer shows; every fact is a parameter so a test can vary it. */
export interface OfferFacts {
  compiled: boolean;
  inNativeApp: boolean;
  wide: boolean;
  userAgent: string;
  maxTouchPoints?: number;
}

/** The installer to offer for these facts, or `null` when nothing should show (and why is logged). */
export function desktopInstallerOffer(facts: OfferFacts): DesktopInstaller | null {
  if (!facts.compiled) return null;
  if (facts.inNativeApp) {
    Log.d('desktopInstaller', 'no offer: already inside a native app');
    return null;
  }
  if (!facts.wide) {
    Log.d('desktopInstaller', 'no offer: narrow screen');
    return null;
  }
  const os = desktopOsFromUserAgent(facts.userAgent, facts.maxTouchPoints ?? 0);
  if (!os) {
    Log.d('desktopInstaller', 'no offer: not a desktop system');
    return null;
  }
  Log.d('desktopInstaller', `offering the ${os} installer`);
  return installerFor(os);
}

/** The offer for THIS browser, read from the window; `null` outside a browser. Call it after mount. */
export function readDesktopInstallerOffer(): DesktopInstaller | null {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return null;
  return desktopInstallerOffer({
    compiled: DESKTOP_APP_PROMO_COMPILED,
    inNativeApp: isTauriRuntime(),
    wide: window.matchMedia(`(min-width: ${DESKTOP_MIN_WIDTH_PX}px)`).matches,
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
  });
}
