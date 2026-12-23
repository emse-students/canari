import { Log } from '$lib/utils/Log';
import type { ScreenAwakeHolder } from '$lib/mobile/screenAwake';
import type { GameState } from './gameTypes';

/**
 * Whether a game screen must keep the device awake: a projector that dims mid-question, or a phone
 * that locks before the reveal, drops out of the game (the page is hidden, the socket goes quiet).
 * Wanted from the lobby to the last ranking; a finished game, a removed player and the code screen
 * (no state) have nothing to wait for.
 */
export function gameNeedsScreen(game: Pick<GameState, 'status' | 'me'> | null): boolean {
  if (!game) return false;
  return game.status !== 'finished' && game.me?.removed !== true;
}

/**
 * The screen hold of ONE game page, asked of the platform only when it CHANGES, and again on each
 * return to the page (the engine drops a wake lock with a hidden page). Same shape as the publish
 * queue's hold; the platform picks the holder (`screenAwakeHolder('canaquiz')`).
 */
export class GameScreenHold {
  private wanted = false;

  constructor(
    private readonly screen: Pick<ScreenAwakeHolder, 'hold' | 'release'>,
    private readonly isVisible: () => boolean = () =>
      typeof document === 'undefined' || !document.hidden
  ) {}

  /** The page's wish changed (or may have): acts only on a real change. */
  sync(wanted: boolean): void {
    if (wanted === this.wanted) return;
    this.wanted = wanted;
    Log.d('CANAQUIZ', wanted ? 'the game keeps the screen on' : 'the game lets the screen sleep');
    if (wanted) void this.screen.hold();
    else this.screen.release();
  }

  /** The page is on screen again: a hold still wanted is asked again, once. */
  becameVisible(): void {
    if (!this.wanted || !this.isVisible()) return;
    Log.d('CANAQUIZ', 'back on screen, the screen hold is asked again');
    void this.screen.hold();
  }

  /** Listens to the page's visibility; returns the function that stops it. */
  watchVisibility(): () => void {
    if (typeof document === 'undefined') return () => {};
    const again = () => this.becameVisible();
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }
}
