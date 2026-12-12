import { clientPlatform } from '$lib/utils/appVersion';
import { isCoarsePointerDevice } from '$lib/utils/pointerDevice';

/**
 * WHAT A WIN WAS PLAYED WITH (owner, 2026-12-10, after an attacker and defender review): the pointer that pressed the
 * cells and the kind of device, sent with a ranked win and shown to a global admin on the game's profile page. It is
 * CONTEXT THAT EXCUSES, never evidence that accuses: a fast rhythm on a phone played with a thumb reads differently
 * from the same rhythm with a mouse. The server never refuses or marks a win by it.
 * docs/wiki/frontend/modules/minesweeper.md, "What a win was played with".
 */

/** The pointer that made a game's presses: one kind, or `mixed` when none made nearly all of them. */
export type DominantPointer = 'mouse' | 'touch' | 'pen' | 'mixed';

/** The kind of device a game was played on, from what the app knows of its platform. */
export type DeviceClass = 'android-app' | 'ios-app' | 'desktop-app' | 'web-mobile' | 'web-desktop';

/** A kind of pointer is the game's when it made at least this share of the trusted presses. */
const DOMINANT_SHARE = 0.9;

/** Trusted presses of one game, per pointer kind. */
export interface PointerTally {
  mouse: number;
  touch: number;
  pen: number;
}

/** An empty tally, for one game. */
export function createPointerTally(): PointerTally {
  return { mouse: 0, touch: 0, pen: 0 };
}

/** Counts a press (`pointerdown`) the browser itself made; a script's events, and other event types, count nothing. */
export function notePress(
  tally: PointerTally,
  trusted: boolean,
  type: string,
  pointerType: string
): void {
  if (!trusted || type !== 'pointerdown') return;
  if (pointerType === 'mouse' || pointerType === 'touch' || pointerType === 'pen')
    tally[pointerType]++;
}

/**
 * The pointer of the game: the kind that made at least 90% of its trusted presses, `mixed` when none did, null when
 * there was no trusted press at all (a keyboard, or a build that did not watch).
 */
export function dominantPointer(tally: PointerTally): DominantPointer | null {
  const total = tally.mouse + tally.touch + tally.pen;
  if (total === 0) return null;
  for (const kind of ['mouse', 'touch', 'pen'] as const)
    if (tally[kind] >= DOMINANT_SHARE * total) return kind;
  return 'mixed';
}

/**
 * The device class: the native shell when there is one (`android-app`, `ios-app`, `desktop-app` for macOS, Windows,
 * Linux), else the web on a device whose primary pointer is coarse (`web-mobile`: a phone or a tablet) or fine
 * (`web-desktop`).
 */
export function deviceClass(
  platform: string = clientPlatform(),
  coarse: boolean = isCoarsePointerDevice()
): DeviceClass {
  if (platform === 'android') return 'android-app';
  if (platform === 'ios') return 'ios-app';
  if (platform !== 'web') return 'desktop-app';
  return coarse ? 'web-mobile' : 'web-desktop';
}
