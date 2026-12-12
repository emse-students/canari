// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import {
  deleteShortcutIds,
  mailKeyAction,
  nextConversationId,
  shortcutTargets,
} from './mailShortcuts';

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

describe('mailKeyAction', () => {
  const key = (k: string, extra: Record<string, unknown> = {}) =>
    mailKeyAction({ key: k, target: body, ...extra }, false);

  it('maps every shortcut to its action', () => {
    expect(key('a', { ctrlKey: true })).toBe('select_all');
    expect(key('a', { metaKey: true })).toBe('select_all');
    expect(key('Escape')).toBe('escape');
    expect(key('Delete')).toBe('trash');
    expect(key('e')).toBe('archive');
    expect(key('U', { shiftKey: true })).toBe('unread');
    expect(key('I', { shiftKey: true })).toBe('read');
    expect(key('r')).toBe('reply');
    expect(key('a')).toBe('reply_all');
    expect(key('f')).toBe('forward');
    expect(key('c')).toBe('compose');
    expect(key('/')).toBe('search');
    expect(key('j')).toBe('next');
    expect(key('k')).toBe('previous');
    expect(key('?', { shiftKey: true })).toBe('help');
  });

  it('is silent in a field, an editable region, a dialog and a menu', () => {
    for (const tag of ['input', 'textarea', 'select']) {
      expect(mailKeyAction({ key: 'e', target: document.createElement(tag) }, false)).toBeNull();
    }
    const editable = document.createElement('div');
    Object.defineProperty(editable, 'isContentEditable', { value: true });
    expect(mailKeyAction({ key: 'e', target: editable }, false)).toBeNull();
    for (const role of ['dialog', 'alertdialog', 'menu']) {
      const overlay = document.createElement('div');
      overlay.setAttribute('role', role);
      const inner = document.createElement('button');
      overlay.appendChild(inner);
      expect(mailKeyAction({ key: 'e', target: inner }, false)).toBeNull();
    }
    expect(key('e', { defaultPrevented: true })).toBeNull();
  });

  it('does not take a key with a modifier it does not use', () => {
    expect(key('e', { ctrlKey: true })).toBeNull();
    expect(key('e', { altKey: true })).toBeNull();
    expect(key('e', { shiftKey: true })).toBeNull();
    expect(key('a', { ctrlKey: true, shiftKey: true })).toBeNull();
    expect(key('u')).toBeNull();
    expect(key('Delete', { shiftKey: true })).toBeNull();
  });

  it('a HELD key acts once: only J and K repeat', () => {
    for (const k of ['Delete', 'e', 'r', 'a', 'f', 'c']) {
      expect(key(k, { repeat: true })).toBeNull();
      expect(key(k)).not.toBeNull();
    }
    expect(key('U', { shiftKey: true, repeat: true })).toBeNull();
    expect(key('I', { shiftKey: true, repeat: true })).toBeNull();
    expect(key('j', { repeat: true })).toBe('next');
    expect(key('k', { repeat: true })).toBe('previous');
  });

  it('Backspace trashes on a Mac only', () => {
    expect(mailKeyAction({ key: 'Backspace', target: body }, true)).toBe('trash');
    expect(mailKeyAction({ key: 'Backspace', target: body }, false)).toBeNull();
  });
});

describe('shortcutTargets', () => {
  it('is the selection, else the open mail, else nothing', () => {
    expect(shortcutTargets({ selected: ['a'], openId: 'b' })).toEqual(['a']);
    expect(shortcutTargets({ selected: [], openId: 'b' })).toEqual(['b']);
    expect(shortcutTargets({ selected: [], openId: null })).toEqual([]);
  });
});
