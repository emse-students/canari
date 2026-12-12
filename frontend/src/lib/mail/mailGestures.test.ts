import { describe, expect, it } from 'vitest';
import { REPLY_SWIPE_LOCK_PX } from '$lib/utils/messageSwipeReply';
import {
  MAIL_SWIPE_MAX_DRAG_PX,
  MAIL_SWIPE_TRIGGER_PX,
  mailSwipeAction,
  mailSwipeOffset,
  mailSwipePhase,
  mailSwipeSides,
  DEFAULT_MAIL_SWIPE_SETTING,
  mailSwipeActionFor,
  parseMailSwipeChoice,
} from './mailGestures';

/** The row swipe as arithmetic: what is drawn before letting go is what letting go does. */

describe('mailSwipeSides', () => {
  it('right toggles read and left archives, in an ordinary folder', () => {
    expect(mailSwipeSides(false)).toEqual({ right: 'toggle_read', left: 'archive' });
  });

  it('in the archive folder the left swipe puts the mail back, read state still toggles', () => {
    expect(mailSwipeSides(true)).toEqual({ right: 'toggle_read', left: 'unarchive' });
  });
});

describe('mailSwipePhase', () => {
  it('stays pending under the touch slop, then decides once', () => {
    const under = REPLY_SWIPE_LOCK_PX - 1;
    expect(mailSwipePhase('pending', under, under)).toBe('pending');
    expect(mailSwipePhase('pending', REPLY_SWIPE_LOCK_PX + 2, 1)).toBe('horizontal');
    expect(mailSwipePhase('pending', 2, REPLY_SWIPE_LOCK_PX + 2)).toBe('vertical');
    // A stroke decided vertical (the list's scroll) never becomes a row swipe.
    expect(mailSwipePhase('vertical', 200, 0)).toBe('vertical');
    expect(mailSwipePhase('horizontal', 0, 200)).toBe('horizontal');
  });
});

describe('mailSwipeOffset and mailSwipeAction', () => {
  const sides = mailSwipeSides(false);

  it('clamps the drawn travel, and arms each side past the trigger only', () => {
    expect(mailSwipeOffset(500, sides)).toBe(MAIL_SWIPE_MAX_DRAG_PX);
    expect(mailSwipeOffset(-500, sides)).toBe(-MAIL_SWIPE_MAX_DRAG_PX);
    expect(mailSwipeAction(MAIL_SWIPE_TRIGGER_PX - 1, sides)).toBeNull();
    expect(mailSwipeAction(MAIL_SWIPE_TRIGGER_PX, sides)).toBe('toggle_read');
    expect(mailSwipeAction(-MAIL_SWIPE_TRIGGER_PX, sides)).toBe('archive');
  });

  it('a side with no action does not move the row, so it can never arm', () => {
    const none = { right: 'toggle_read', left: null } as const;
    expect(mailSwipeOffset(-300, none)).toBe(0);
    expect(mailSwipeAction(mailSwipeOffset(-300, none), none)).toBeNull();
  });
});

describe('the swipe setting', () => {
  it('the defaults are the old behaviour exactly, in every folder', () => {
    expect(DEFAULT_MAIL_SWIPE_SETTING).toEqual({ left: 'archive', right: 'toggle_read' });
    expect(mailSwipeSides(false, DEFAULT_MAIL_SWIPE_SETTING)).toEqual(mailSwipeSides(false));
    expect(mailSwipeSides(true)).toEqual({ right: 'toggle_read', left: 'unarchive' });
    expect(mailSwipeSides(false, undefined, true)).toEqual({
      right: 'toggle_read',
      left: 'archive',
    });
  });

  it('maps each choice to its action for each side', () => {
    const sides = mailSwipeSides(false, { left: 'trash', right: 'toggle_flag' });
    expect(sides).toEqual({ left: 'trash', right: 'toggle_flag' });
    expect(mailSwipeSides(false, { left: 'move', right: 'archive' })).toEqual({
      left: 'move',
      right: 'archive',
    });
  });

  it('"none" disables that side: it neither moves the row nor arms', () => {
    const sides = mailSwipeSides(false, { left: 'none', right: 'toggle_read' });
    expect(sides.left).toBeNull();
    expect(mailSwipeOffset(-300, sides)).toBe(0);
    expect(mailSwipeAction(mailSwipeOffset(-300, sides), sides)).toBeNull();
    const rightOff = mailSwipeSides(false, { left: 'archive', right: 'none' });
    expect(mailSwipeOffset(300, rightOff)).toBe(0);
  });

  it('archive becomes unarchive in the archive folder, on either side', () => {
    expect(mailSwipeActionFor('archive', true, false)).toBe('unarchive');
    expect(mailSwipeActionFor('archive', false, false)).toBe('archive');
    expect(mailSwipeSides(true, { left: 'toggle_read', right: 'archive' })).toEqual({
      left: 'toggle_read',
      right: 'unarchive',
    });
  });

  it('delete becomes a restore in the Trash, never a permanent delete', () => {
    expect(mailSwipeActionFor('trash', false, true)).toBe('restore');
    expect(mailSwipeActionFor('trash', false, false)).toBe('trash');
  });

  it('a stored value that is not a choice parses to null', () => {
    expect(parseMailSwipeChoice('toggle_flag')).toBe('toggle_flag');
    expect(parseMailSwipeChoice('delete')).toBeNull();
    expect(parseMailSwipeChoice(3)).toBeNull();
  });
});
