import { describe, expect, it } from 'vitest';
import { DEFAULT_MAIL_SWIPE_SETTING } from './mailGestures';
import { mailSwipeSetting, setMailSwipeChoice } from './mailSwipeSetting.svelte';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/** A minimal Storage over a map, so each test has its own device. */
function device(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  } as unknown as Storage;
}

describe('the per-device swipe setting', () => {
  it("reads the defaults (today's swipe) when nothing is stored", () => {
    expect(mailSwipeSetting('fresh-user', device())).toEqual(DEFAULT_MAIL_SWIPE_SETTING);
  });

  it('keeps a choice per side, and the other side stays', () => {
    const store = device();
    setMailSwipeChoice('u-sides', 'left', 'none', store);
    expect(mailSwipeSetting('u-sides', store)).toEqual({ left: 'none', right: 'toggle_read' });
    expect(JSON.parse(store.getItem(ACCOUNT_KEY.mailSwipe('u-sides'))!)).toEqual({
      left: 'none',
      right: 'toggle_read',
    });
  });

  it('a stored read comes back on a new document (the storage is the truth)', () => {
    const store = device({
      [ACCOUNT_KEY.mailSwipe('u-stored')]: JSON.stringify({ left: 'trash', right: 'move' }),
    });
    expect(mailSwipeSetting('u-stored', store)).toEqual({ left: 'trash', right: 'move' });
  });

  it('a malformed or unknown value never disables a gesture: the default side is used', () => {
    const junk = device({ [ACCOUNT_KEY.mailSwipe('u-junk')]: '{not json' });
    expect(mailSwipeSetting('u-junk', junk)).toEqual(DEFAULT_MAIL_SWIPE_SETTING);
    const partial = device({
      [ACCOUNT_KEY.mailSwipe('u-partial')]: JSON.stringify({ left: 'bogus', right: 'toggle_flag' }),
    });
    expect(mailSwipeSetting('u-partial', partial)).toEqual({
      left: 'archive',
      right: 'toggle_flag',
    });
  });
});
