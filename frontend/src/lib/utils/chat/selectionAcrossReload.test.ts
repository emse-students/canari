// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TAB_ID } from '../tabIdentity';
import {
  PENDING_CONTACT_KEY,
  PENDING_DIRECT_PEER_KEY,
  claimCarriedConversationForThisLoad,
  dropCarriedConversation,
  parseCarriedConversation,
  readCarriedConversation,
  rememberSelectionForReload,
  requestConversationOpening,
  setSelectionProvider,
} from './selectionAcrossReload';

const stored = () => parseCarriedConversation(sessionStorage.getItem(PENDING_CONTACT_KEY));

describe('rememberSelectionForReload', () => {
  beforeEach(() => {
    sessionStorage.clear();
    setSelectionProvider(() => '');
  });

  it('writes the open conversation as an UNCLAIMED restore, for the load the reload starts', () => {
    setSelectionProvider(() => 'conv-1');
    const log = vi.fn();
    rememberSelectionForReload(log);
    expect(stored()).toEqual({ kind: 'restore', key: 'conv-1', load: null });
    expect(log).toHaveBeenCalledTimes(1);
    // The writing page itself never reads it, nor removes it (a demotion's reload can wait).
    expect(readCarriedConversation(sessionStorage)).toBeNull();
    expect(sessionStorage.getItem(PENDING_CONTACT_KEY)).not.toBeNull();
  });

  it("with nothing open, hands this load's unapplied value on as the next load's restore", () => {
    // A mini panel press not applied yet, and a claimed restore not landed yet (a promotion during
    // the login reloads before the rows are seeded): both are still what the reader asked to see.
    for (const write of [
      () => requestConversationOpening('conv-asked', sessionStorage),
      () => {
        sessionStorage.setItem(
          PENDING_CONTACT_KEY,
          JSON.stringify({ kind: 'restore', key: 'conv-asked', load: null })
        );
        claimCarriedConversationForThisLoad();
      },
    ]) {
      sessionStorage.clear();
      write();
      rememberSelectionForReload(vi.fn());
      expect(stored()).toEqual({ kind: 'restore', key: 'conv-asked', load: null });
    }
  });

  it("with nothing open, leaves another load's value to the next boot, which drops it", () => {
    const value = JSON.stringify({ kind: 'open', key: 'conv-old', load: 'an-earlier-load' });
    sessionStorage.setItem(PENDING_CONTACT_KEY, value);
    rememberSelectionForReload(vi.fn());
    expect(sessionStorage.getItem(PENDING_CONTACT_KEY)).toBe(value);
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

describe('one load, never later', () => {
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    sessionStorage.clear();
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('the boot claims the restore the previous page wrote, and this load reads it', () => {
    sessionStorage.setItem(
      PENDING_CONTACT_KEY,
      JSON.stringify({ kind: 'restore', key: 'conv-1', load: null })
    );
    claimCarriedConversationForThisLoad();
    expect(readCarriedConversation(sessionStorage)).toEqual({
      kind: 'restore',
      key: 'conv-1',
      load: TAB_ID,
    });
  });

  it('the boot drops a value an earlier load claimed or wrote, and says so', () => {
    for (const value of [
      { kind: 'restore', key: 'conv-1', load: 'an-earlier-load' },
      { kind: 'open', key: 'conv-2', load: 'an-earlier-load' },
    ]) {
      sessionStorage.setItem(PENDING_CONTACT_KEY, JSON.stringify(value));
      claimCarriedConversationForThisLoad();
      expect(sessionStorage.getItem(PENDING_CONTACT_KEY)).toBeNull();
    }
    expect(
      log.mock.calls.filter((c: unknown[]) => String(c[0]).includes('earlier page load'))
    ).toHaveLength(2);
  });

  it('a value of another load met by the reader is dropped, never applied', () => {
    sessionStorage.setItem(
      PENDING_CONTACT_KEY,
      JSON.stringify({ kind: 'restore', key: 'conv-1', load: 'another-load' })
    );
    expect(readCarriedConversation(sessionStorage)).toBeNull();
    expect(sessionStorage.getItem(PENDING_CONTACT_KEY)).toBeNull();
  });
});

describe('the two kinds of carried conversation', () => {
  beforeEach(() => sessionStorage.clear());

  it("the mini panel's ask is an OPEN of this load", () => {
    requestConversationOpening('conv-2', sessionStorage);
    expect(stored()).toEqual({ kind: 'open', key: 'conv-2', load: TAB_ID });
  });

  it('a value of another shape is said at LOG level and read as nothing', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parseCarriedConversation('conv-3')).toBeNull();
    expect(parseCarriedConversation(JSON.stringify({ kind: 'other', key: 'x', load: null }))).toBe(
      null
    );
    expect(log).toHaveBeenCalledTimes(2);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('dropCarriedConversation', () => {
  beforeEach(() => sessionStorage.clear());

  it("removes either kind, and names the reader's selection that superseded it", () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    requestConversationOpening('conv-4', sessionStorage);
    dropCarriedConversation({ label: 'conv-5...', from: 'tap', how: 'picked' });
    expect(sessionStorage.getItem(PENDING_CONTACT_KEY)).toBeNull();
    expect(String(log.mock.calls[0][0])).toContain('conv-5... picked first (from=tap)');
  });

  it('removes the DM ask too: a newer pick wins over a person asked earlier', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    sessionStorage.setItem(PENDING_DIRECT_PEER_KEY, JSON.stringify({ owner: 'me', peer: 'p' }));
    dropCarriedConversation({ label: 'conv-5...', from: 'notif-click', how: 'landing' });
    expect(sessionStorage.getItem(PENDING_DIRECT_PEER_KEY)).toBeNull();
    expect(String(log.mock.calls[0][0])).toContain(
      'DM ask dropped - conv-5... landing published first (from=notif-click)'
    );
  });

  it('says nothing when nothing was carried', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    dropCarriedConversation({ label: 'conv-5...', from: 'tap', how: 'picked' });
    expect(log).not.toHaveBeenCalled();
  });
});
