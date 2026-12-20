/**
 * THE PROFILE'S FOLLOW BUTTON, AS DATA: three states, what a tap does in each, and what a refusal
 * reads as. Kept out of the page so the rules are tested without mounting it.
 *
 * - no row: "Suivre" - the tap ASKS, and the button shows the request at once ("Demande envoyee").
 * - `pending`: "Demande envoyee" - the tap WITHDRAWS the request, nothing asked.
 * - `accepted`: "Abonne" - the tap UNFOLLOWS after a confirmation, because following again means
 *   asking again (every personal account is private).
 */
import { m } from '$lib/paraglide/messages';
import {
  ACCOUNT_RESTRICTED,
  FOLLOW_BLOCKED,
  FOLLOW_CHANGED,
  FOLLOW_DAILY_LIMIT,
  FOLLOW_PENDING_LIMIT,
  FOLLOW_TARGET_NOT_FOUND,
  type FollowStatus,
} from './api';

/** What a tap on the button does, given where the reader stands. */
export type FollowAction = 'ask' | 'withdraw' | 'unfollow';

/** The action a tap takes from `status`. */
export function followActionOf(status: FollowStatus | null): FollowAction {
  if (status === 'accepted') return 'unfollow';
  if (status === 'pending') return 'withdraw';
  return 'ask';
}

/**
 * The status the button shows the moment it is tapped, before the server answers - the label flips
 * on the tap (a dead control on a bad link reads as a broken one), and a refusal puts it back.
 */
export function optimisticStatusAfter(action: FollowAction): FollowStatus | null {
  return action === 'ask' ? 'pending' : null;
}

/** The button's label for `status`. */
export function followLabel(status: FollowStatus | null): string {
  if (status === 'accepted') return m.profile_public_following_btn();
  if (status === 'pending') return m.profile_follow_requested_btn();
  return m.profile_public_follow_btn();
}

/**
 * The sentence a refused tap reads as, from the refusal's CODE - never its message. A block is
 * worded neutrally: it never says which side blocked.
 */
export function describeFollowRefusal(code: string | null): string {
  if (code === FOLLOW_BLOCKED) return m.refusal_follow_blocked();
  if (code === FOLLOW_TARGET_NOT_FOUND) return m.refusal_follow_target_not_found();
  if (code === FOLLOW_PENDING_LIMIT) return m.refusal_follow_pending_limit();
  if (code === FOLLOW_DAILY_LIMIT) return m.refusal_follow_daily_limit();
  if (code === FOLLOW_CHANGED) return m.refusal_follow_changed();
  if (code === ACCOUNT_RESTRICTED) return m.refusal_account_restricted();
  return m.profile_follow_error();
}

/** What the "Suivre en retour" button draws: the offer, the request it became, or the follow. */
export type FollowBackView = 'follow_back' | 'requested' | 'following';

/**
 * THE FOLLOW-BACK BUTTON, AS DATA (owner, 2026-11-09). `status` is where the reader stands with the
 * person who just got accepted (`'hidden'` for a blocked account in either direction, `undefined`
 * while unknown); `offered` is whether the offer was already drawn in this session.
 *
 * - no row: the offer - "Suivre en retour".
 * - `pending` / `accepted`: drawn ONLY once the offer was drawn (it is the answer to the tap, "Demande
 *   envoyee" or "Abonne"); a pair that was already pending or following on arrival gets nothing.
 * - unknown, `'hidden'`: nothing.
 */
export function followBackView(
  status: FollowStatus | null | undefined | 'hidden',
  offered: boolean
): FollowBackView | null {
  if (status === null) return 'follow_back';
  if (!offered) return null;
  if (status === 'pending') return 'requested';
  if (status === 'accepted') return 'following';
  return null;
}
