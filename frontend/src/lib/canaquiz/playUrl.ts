import { appPathFromPathname } from '$lib/utils/internalPath';

/**
 * THE GAME A PLAYER IS IN LIVES IN THE URL (`?game=`): a reload (F5, a phone that recreated the
 * page, a tab promoted to leader) comes back to the game instead of the code screen, which nobody
 * can read once the projector has moved to the questions. The id grants nothing: the server answers
 * its state only to a player of that game.
 */
const PARAM = 'game';

/** The app path of the play page once a game is joined: the id set, the spent join code removed. */
export function joinedGameUrl(current: Pick<URL, 'href'>, gameId: string): string {
  const next = new URL(current.href);
  next.searchParams.delete('code');
  next.searchParams.set(PARAM, gameId);
  return `${appPathFromPathname(next.pathname)}${next.search}`;
}

/** The app path back on the code screen: the game this account is not in (any more) is removed. */
export function leftGameUrl(current: Pick<URL, 'href'>): string {
  const next = new URL(current.href);
  next.searchParams.delete(PARAM);
  return `${appPathFromPathname(next.pathname)}${next.search}`;
}

/**
 * The game to come back to, or null. A join code in the same URL wins: it was scanned on purpose,
 * for another game.
 */
export function rejoinableGameId(params: Pick<URLSearchParams, 'get'>): string | null {
  if (params.get('code')) return null;
  return params.get(PARAM) || null;
}
