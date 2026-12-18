import type { GameState } from './gameTypes';

/** The part of SvelteKit's `Navigation` the guard reads. */
export interface LeavingNavigation {
  /** The page is being unloaded (a reload, a tab close, an external link): the browser's own business. */
  willUnload: boolean;
  to: { url: { pathname: string } } | null;
}

/**
 * WHETHER LEAVING THE PLAYER'S PAGE MUST ASK FIRST. A player in a game that has not ended (lobby,
 * question, reveal, ranking) who taps the back arrow, the system back or a link would otherwise drop out of
 * it with no warning; their score and place are kept by the server but the round they were playing is
 * gone. Nothing is asked for a finished game, a player the host removed, the code screen (nothing to
 * lose) or a navigation that stays on the page (the address rewrite after a join). `here` is the page's own
 * path.
 */
export function shouldConfirmLeave(
  game: Pick<GameState, 'status' | 'me'> | null,
  nav: LeavingNavigation,
  here: string
): boolean {
  if (!game || nav.willUnload || !nav.to) return false;
  if (nav.to.url.pathname === here) return false;
  if (game.status === 'finished' || game.me?.removed) return false;
  return true;
}
