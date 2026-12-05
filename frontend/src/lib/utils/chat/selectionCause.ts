/**
 * WHY A CONVERSATION WAS SELECTED, NAMED BY THE CALLER THAT SELECTED IT.
 *
 * Every selection goes through `useConversations.selectConversation`, which writes ONE
 * `[SELECT] <key> from=<cause>` line. A selection that replaced the one the reader was typing in
 * (the reload-carried selection landing 18 s and 43 s after the reader had picked another
 * conversation, owner's web log of 1.8.3, 2026-11-28) could not be told from the reader's own tap:
 * neither path said it selected anything. The cause is a type, passed by every caller, so a new
 * entry point cannot select without naming itself.
 *
 * - `tap`: the reader pressed a conversation, a salon, "Mes notes", a contact, an invitation;
 * - `notif-click`: the reader clicked a notification (web, or the page's own on a phone);
 * - `deep-link`: an OS link (a native notification tap, an app link) reached the page;
 * - `share`: the reader picked the conversation a share is sent to;
 * - `pending-open`: another page asked for it explicitly (the posts mini panel, a profile's DM);
 * - `reload-restore`: the conversation open before a leader-tab reload, put back after it;
 * - `history-back`: a Back returned to the chat page, and the entry carried the conversation a
 *   navigation (a shared post opened from it) had closed;
 * - `group-create`: a group this device created, rejoined or answered for selects itself;
 * - `channel-autoselect`: opening a community selects its first salon.
 */
export type SelectionCause =
  | 'tap'
  | 'notif-click'
  | 'deep-link'
  | 'share'
  | 'pending-open'
  | 'reload-restore'
  | 'history-back'
  | 'group-create'
  | 'channel-autoselect';

/** The causes a landing (`notifNav`) carries to the selection it ends in. */
export type LandingCause = Extract<SelectionCause, 'tap' | 'notif-click' | 'deep-link' | 'share'>;
