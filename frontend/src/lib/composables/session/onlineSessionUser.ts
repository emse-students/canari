import { Log } from '$lib/utils/Log';

/** The three session facts that say whether the server can be asked for this account. */
export interface OnlineSessionFacts {
  isLoggedIn: boolean;
  userId: string | null | undefined;
  /** True after an offline unlock: the account is open locally but holds no live access token. */
  isOfflineSession: boolean;
}

/**
 * The account whose server-side work (push registration, admin queue counts) may start, or null.
 *
 * An offline unlock opens the account without a token, so a request would be refused (401) and a
 * refused request must never be the way we learn that; promotion to an online session flips the
 * gate on. The token itself is never read here: `getToken` is its one owner.
 *
 * @param session  The session's reactive facts (read inside an effect or a derived to follow them).
 */
export function onlineSessionUser(session: OnlineSessionFacts): string | null {
  if (!session.isLoggedIn || !session.userId) return null;
  if (session.isOfflineSession) {
    Log.d('SESSION', 'offline session: server-side work waits for the promotion');
    return null;
  }
  return session.userId;
}
