// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PENDING_CONTACT_KEY,
  dropCarriedConversation,
  parseCarriedConversation,
  rememberSelectionForReload,
  requestConversationOpening,
  setSelectionProvider,
} from './selectionAcrossReload';

describe('rememberSelectionForReload', () => {
  beforeEach(() => {
    sessionStorage.clear();
    setSelectionProvider(() => '');
  });

  it('writes the open conversation as a RESTORE, where MainChatPage reads it after the load', () => {
    setSelectionProvider(() => 'conv-1');
    const log = vi.fn();
    rememberSelectionForReload(log);
    expect(parseCarriedConversation(sessionStorage.getItem(PENDING_CONTACT_KEY))).toEqual({
      kind: 'restore',
      key: 'conv-1',
    });
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('writes nothing when no conversation is open', () => {
    rememberSelectionForReload(vi.fn());
    expect(sessionStorage.getItem(PENDING_CONTACT_KEY)).toBeNull();
  });

  it('logs and survives a provider that throws', () => {
    setSelectionProvider(() => {
      throw new Error('boom');
    });
    const log = vi.fn();
    expect(() => rememberSelectionForReload(log)).not.toThrow();
    expect(log.mock.calls[0][0]).toContain('boom');
  });
});

describe('the two kinds of carried conversation', () => {
  beforeEach(() => sessionStorage.clear());

  it("the mini panel's ask is an OPEN", () => {
    requestConversationOpening('conv-2', sessionStorage);
    expect(parseCarriedConversation(sessionStorage.getItem(PENDING_CONTACT_KEY))).toEqual({
      kind: 'open',
      key: 'conv-2',
    });
  });

  it('a value of another shape is said and read as nothing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parseCarriedConversation('conv-3')).toBeNull();
    expect(parseCarriedConversation(JSON.stringify({ kind: 'other', key: 'x' }))).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

describe('dropCarriedConversation', () => {
  beforeEach(() => sessionStorage.clear());

  it("removes either kind, and names the reader's selection that superseded it", () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    requestConversationOpening('conv-4', sessionStorage);
    dropCarriedConversation('conv-5', 'tap');
    expect(sessionStorage.getItem(PENDING_CONTACT_KEY)).toBeNull();
    expect(String(log.mock.calls[0][0])).toContain('from=tap');
  });

  it('says nothing when nothing was carried', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    dropCarriedConversation('conv-5', 'tap');
    expect(log).not.toHaveBeenCalled();
  });
});
