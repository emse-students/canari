import { REPLY_SWIPE_LOCK_PX } from '$lib/utils/messageSwipeReply';

/**
 * THE MAIL LIST'S ROW GESTURES, AS ARITHMETIC (docs/wiki/mail-client-transport.md#as-built---lot-3).
 *
 * A shared gesture is shared as arithmetic (durable rules): the row component only feeds pointer
 * positions in and paints what these functions answer, so what the reader sees before letting go is,
 * by construction, what letting go does - and every mapping is a test.
 *
 * - Each side is a SETTING of this device ({@link MailSwipeSetting}, owner 2026-12-10), defaulting to
 *   what the swipe always did: RIGHT toggles read / unread (the row stays, its weight changes), LEFT
 *   archives it (the row leaves).
 * - The choice is context aware: "archive" in the archive folder puts the mail back in the inbox
 *   (`unarchive`), and "delete" in the Trash restores it to the inbox (`restore`) - never a
 *   permanent delete from a swipe.
 * - The stroke's direction is decided ONCE, under the engines' touch slop
 *   ({@link REPLY_SWIPE_LOCK_PX}, the reply swipe's measured value): a mostly vertical stroke is the
 *   list's scroll and never moves a row.
 */

/** What a completed swipe does, once the folder listed has been taken into account. */
export type MailSwipeAction =
  | 'archive'
  | 'unarchive'
  | 'toggle_read'
  | 'toggle_flag'
  | 'trash'
  | 'restore'
  | 'move';

/** What the reader picks for one side: an action as the setting names it, or nothing. */
export type MailSwipeChoice = 'archive' | 'trash' | 'toggle_read' | 'toggle_flag' | 'move' | 'none';

/** Every choice, in the order the settings list offers them. */
export const MAIL_SWIPE_CHOICES: readonly MailSwipeChoice[] = [
  'archive',
  'trash',
  'toggle_read',
  'toggle_flag',
  'move',
  'none',
];

/** The two choices of this device. */
export interface MailSwipeSetting {
  left: MailSwipeChoice;
  right: MailSwipeChoice;
}

/** TODAY'S behaviour: nobody who never touches the setting sees a change. */
export const DEFAULT_MAIL_SWIPE_SETTING: MailSwipeSetting = {
  left: 'archive',
  right: 'toggle_read',
};

/** Narrows stored text to a choice; `null` for anything else (the default is used then). */
export function parseMailSwipeChoice(raw: unknown): MailSwipeChoice | null {
  return MAIL_SWIPE_CHOICES.find((c) => c === raw) ?? null;
}

/** The action a choice means in the folder listed; `null` for "none". */
export function mailSwipeActionFor(
  choice: MailSwipeChoice,
  isArchive: boolean,
  isTrash: boolean
): MailSwipeAction | null {
  switch (choice) {
    case 'none':
      return null;
    case 'archive':
      return isArchive ? 'unarchive' : 'archive';
    case 'trash':
      return isTrash ? 'restore' : 'trash';
    default:
      return choice;
  }
}

/** Horizontal travel past which letting go acts. */
export const MAIL_SWIPE_TRIGGER_PX = 96;
/** Past this the row stops following the finger (it is armed long before). */
export const MAIL_SWIPE_MAX_DRAG_PX = 160;

/** Where a stroke stands. */
export type MailSwipePhase = 'pending' | 'horizontal' | 'vertical';

/** The two actions a list's rows offer, by side, for the folder listed. */
export interface MailSwipeSides {
  right: MailSwipeAction | null;
  left: MailSwipeAction | null;
}

/**
 * The actions the rows of a folder offer (`isArchive` / `isTrash`: that folder is listed), from the
 * reader's `setting` (the default is the swipe as it always was).
 */
export function mailSwipeSides(
  isArchive: boolean,
  setting: MailSwipeSetting = DEFAULT_MAIL_SWIPE_SETTING,
  isTrash = false
): MailSwipeSides {
  return {
    right: mailSwipeActionFor(setting.right, isArchive, isTrash),
    left: mailSwipeActionFor(setting.left, isArchive, isTrash),
  };
}

/** The phase after a move of (`dx`, `dy`) from the stroke's start. Decided once, then kept. */
export function mailSwipePhase(phase: MailSwipePhase, dx: number, dy: number): MailSwipePhase {
  if (phase !== 'pending') return phase;
  if (Math.abs(dx) < REPLY_SWIPE_LOCK_PX && Math.abs(dy) < REPLY_SWIPE_LOCK_PX) return 'pending';
  return Math.abs(dy) > Math.abs(dx) ? 'vertical' : 'horizontal';
}

/** The row's drawn offset for a horizontal travel `dx`: 0 toward a side with no action. */
export function mailSwipeOffset(dx: number, sides: MailSwipeSides): number {
  if (dx > 0 && sides.right === null) return 0;
  if (dx < 0 && sides.left === null) return 0;
  return Math.max(-MAIL_SWIPE_MAX_DRAG_PX, Math.min(MAIL_SWIPE_MAX_DRAG_PX, dx));
}

/** The action letting go NOW does, for a drawn offset; `null` while it is not armed. */
export function mailSwipeAction(offset: number, sides: MailSwipeSides): MailSwipeAction | null {
  if (offset >= MAIL_SWIPE_TRIGGER_PX) return sides.right;
  if (offset <= -MAIL_SWIPE_TRIGGER_PX) return sides.left;
  return null;
}
