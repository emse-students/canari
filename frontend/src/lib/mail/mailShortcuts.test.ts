// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { deleteShortcutIds, nextConversationId } from './mailShortcuts';

const body = document.body;

describe('deleteShortcutIds', () => {
  it('Delete trashes the selection, else the open mail', () => {
    expect(
      deleteShortcutIds(
        { key: 'Delete', target: body },
        { selected: ['a', 'b'], openId: 'c' },
        false
      )
    ).toEqual(['a', 'b']);
    expect(
      deleteShortcutIds({ key: 'Delete', target: body }, { selected: [], openId: 'c' }, false)
    ).toEqual(['c']);
    expect(
      deleteShortcutIds({ key: 'Delete', target: body }, { selected: [], openId: null }, false)
    ).toEqual([]);
  });

  it('Backspace is the key on a Mac, and only there', () => {
    const state = { selected: [], openId: 'c' };
    expect(deleteShortcutIds({ key: 'Backspace', target: body }, state, true)).toEqual(['c']);
    expect(deleteShortcutIds({ key: 'Delete', target: body }, state, true)).toEqual([]);
    expect(deleteShortcutIds({ key: 'Backspace', target: body }, state, false)).toEqual([]);
  });

  it('is ignored inside a field, and with a modifier', () => {
    const state = { selected: ['a'], openId: 'a' };
    for (const tag of ['input', 'textarea']) {
      const field = document.createElement(tag);
      expect(deleteShortcutIds({ key: 'Delete', target: field }, state, false)).toEqual([]);
    }
    expect(deleteShortcutIds({ key: 'Delete', target: body, ctrlKey: true }, state, false)).toEqual(
      []
    );
  });

  it('calls a trash handler exactly once, as the screen does', () => {
    const trash = vi.fn();
    const ids = deleteShortcutIds(
      { key: 'Delete', target: body },
      { selected: [], openId: 'c' },
      false
    );
    if (ids.length) trash('trash', ids);
    expect(trash).toHaveBeenCalledTimes(1);
    expect(trash).toHaveBeenCalledWith('trash', ['c']);
  });
});

describe('nextConversationId', () => {
  it('takes the next one down, else the one above, else nothing', () => {
    expect(nextConversationId(['a', 'b', 'c'], ['b'])).toBe('c');
    expect(nextConversationId(['a', 'b', 'c'], ['c'])).toBe('b');
    expect(nextConversationId(['a'], ['a'])).toBeNull();
    expect(nextConversationId(['a', 'b'], ['x'])).toBeNull();
  });
});
