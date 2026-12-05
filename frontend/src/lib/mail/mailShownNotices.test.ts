import { describe, expect, it, vi } from 'vitest';
import {
  endShownMailNotices,
  forgetShownMailNotices,
  onListLock,
  pageShownNotices,
  type MailShownStore,
  type ShownRead,
} from './mailShownNotices';
import {
  MAIL_SHOWN_CAP,
  mailShownAdded,
  mailShownCheckOf,
  mailShownCleared,
  mailShownListed,
  mailShownRead,
  mailShownText,
} from './mailShownRules';
import type { MessageSummary, Page } from './mailTypes';
import { shownCheckRequest } from './zimbraRequests';

/**
 * THE iOS PAGE'S LIST OF THE MAIL NOTICES IT SHOWS (`mailShownRules.ts`, `mailShownNotices.ts`):
 * which notices a recheck takes down, the flood notice as one group, the cap, the file's form, the
 * take-down asked BEFORE the list is shortened, an id kept when its take-down failed, a list that
 * could not be read never written over, and one lock per account. The rules are Android's
 * (`MailShownTest.kt`), held here for the page.
 */

const msg = (id: string, unread: boolean) =>
  ({ id, flags: { unread } }) as unknown as MessageSummary;
const page = (items: MessageSummary[], hasMore = false): Page<MessageSummary> =>
  ({ items, hasMore }) as Page<MessageSummary>;

/** An in-memory store that records every read and write in `events`, in order. */
function memoryStore(initial: string | null = null) {
  const state = { raw: initial, writable: true, readable: true, events: [] as string[] };
  const store: MailShownStore = {
    read: async (): Promise<ShownRead> => {
      state.events.push('read');
      return state.readable ? { kind: 'read', raw: state.raw } : { kind: 'failed' };
    },
    write: async (_u, raw) => {
      state.events.push('write');
      if (!state.writable) return false;
      state.raw = raw;
      return true;
    },
  };
  return { state, store };
}

/** A take-down that records its call in `events` and answers `ok`. */
function takeDownInto(events: string[], ok = true) {
  return vi.fn(async (ids: readonly number[], flood: boolean) => {
    events.push(`take-down ${ids.join(',')}${flood ? ' +flood' : ''}`);
    return ok;
  });
}

describe('the rules', () => {
  it('a mail read, deleted or moved is taken down - one still unread in the inbox is kept', () => {
    // 1 read (flag gone), 2 still unread, 3 absent (deleted, or moved out of the inbox).
    expect(mailShownCheckOf([1, 2, 3], page([msg('1', false), msg('2', true)]))).toEqual([1, 3]);
  });

  it('an answer that says more is held cannot prove a mail read - nothing is taken down', () => {
    expect(mailShownCheckOf([1, 2], page([msg('2', true)], true))).toBeNull();
  });

  it('an item of another mailbox in the answer never keeps a notice', () => {
    expect(mailShownCheckOf([1], page([msg('acct:1', true)]))).toEqual([1]);
  });

  it('the check asks for exactly the listed ids, in the inbox, one page - the query Android sends', () => {
    expect(shownCheckRequest([7, 9])).toEqual({
      SearchRequest: {
        _jsns: 'urn:zimbraMail',
        query: 'inid:"2" item:{7,9}',
        types: 'message',
        offset: 0,
        limit: 2,
      },
    });
    expect(() => shownCheckRequest([])).toThrow();
  });

  it('a post adds each id once, and beyond the cap the oldest single notice is pushed out', () => {
    expect(
      mailShownAdded({ ids: [1, 2], flood: [] }, { kind: 'single', ids: [2, 3] }).list
    ).toEqual({ ids: [1, 2, 3], flood: [] });
    const full = mailShownAdded({ ids: [1, 2, 3], flood: [] }, { kind: 'single', ids: [4, 5] }, 3);
    expect(full).toEqual({ list: { ids: [3, 4, 5], flood: [] }, pushedOut: [1, 2] });
  });

  it('a flood is one group, replaced by the next flood, capped to its newest mails', () => {
    const first = mailShownAdded(
      { ids: [1], flood: [] },
      { kind: 'flood', ids: [9, 8, 7, 6, 5, 4] }
    );
    expect(first.list).toEqual({ ids: [1], flood: [9, 8, 7, 6, 5, 4] });
    const second = mailShownAdded(first.list, { kind: 'flood', ids: [20, 19, 18, 17, 16, 15] });
    expect(second.list.flood).toEqual([20, 19, 18, 17, 16, 15]);
    const many = Array.from({ length: MAIL_SHOWN_CAP + 10 }, (_, i) => 1000 - i);
    expect(mailShownAdded(first.list, { kind: 'flood', ids: many }).list.flood).toEqual(
      many.slice(0, MAIL_SHOWN_CAP)
    );
  });

  it('the flood notice goes only once NONE of its mails is left, and only listed singles are taken down', () => {
    const list = { ids: [1, 2], flood: [10, 11] };
    expect(mailShownListed(list)).toEqual([1, 2, 10, 11]);
    expect(mailShownCleared(list, [1, 10])).toEqual({
      list: { ids: [2], flood: [11] },
      takeDown: [1],
      floodGone: false,
    });
    expect(mailShownCleared({ ids: [2], flood: [11] }, [11])).toEqual({
      list: { ids: [2], flood: [] },
      takeDown: [],
      floodGone: true,
    });
    expect(mailShownCleared({ ids: [], flood: [] }, [5]).floodGone).toBe(false);
  });

  it('the file round-trips, and anything unreadable is said as such', () => {
    const list = { ids: [5, 6], flood: [9] };
    expect(mailShownRead(mailShownText(list))).toEqual(list);
    expect(mailShownRead(null)).toEqual({ ids: [], flood: [] });
    expect(mailShownRead('not json')).toBeNull();
    expect(mailShownRead('{"v":2,"ids":[1]}')).toBeNull();
    expect(mailShownRead('{"v":1}')).toBeNull();
    expect(mailShownRead('{"v":1,"ids":[1,1,0,-3,"x",2.5]}')).toEqual({ ids: [1], flood: [] });
  });
});

describe('the page list (iOS)', () => {
  it('a recheck takes the notice down FIRST, then shortens the list', async () => {
    const { state, store } = memoryStore(mailShownText({ ids: [12, 11], flood: [] }));
    const takeDown = takeDownInto(state.events);
    const shown = pageShownNotices('u1', store, takeDown);
    state.events.length = 0;
    expect(await shown.clear([11])).toEqual({ kind: 'cleared', notices: 1 });
    expect(state.events).toEqual(['read', 'take-down 11', 'write']);
    expect(mailShownRead(state.raw)).toEqual({ ids: [12], flood: [] });
  });

  it('a take-down that failed keeps its ids listed, and the list is not written', async () => {
    const { state, store } = memoryStore(mailShownText({ ids: [12, 11], flood: [] }));
    const shown = pageShownNotices('u1', store, takeDownInto(state.events, false));
    expect(await shown.clear([11])).toEqual({ kind: 'failed' });
    expect(state.events).not.toContain('write');
    expect(await shown.listed()).toEqual([12, 11]);
  });

  it('a flood read everywhere takes its one notice down, mails of it alone take nothing down', async () => {
    const { state, store } = memoryStore();
    const takeDown = takeDownInto(state.events);
    const shown = pageShownNotices('u1', store, takeDown);
    await shown.list({ kind: 'flood', ids: [16, 15, 14, 13, 12, 11] });
    expect(await shown.clear([16, 15, 14])).toEqual({ kind: 'cleared', notices: 0 });
    expect(takeDown).not.toHaveBeenCalled();
    expect(await shown.clear([13, 12, 11])).toEqual({ kind: 'cleared', notices: 1 });
    expect(takeDown).toHaveBeenCalledWith([], true);
    expect(await shown.listed()).toEqual([]);
  });

  it('a single pushed out beyond the cap is taken down BEFORE the list is written; a failure keeps it', async () => {
    const ids = Array.from({ length: MAIL_SHOWN_CAP }, (_, i) => i + 1);
    const ok = memoryStore(mailShownText({ ids, flood: [] }));
    await pageShownNotices('u1', ok.store, takeDownInto(ok.state.events)).list({
      kind: 'single',
      ids: [500],
    });
    expect(ok.state.events).toEqual(['read', 'take-down 1', 'write']);
    expect(mailShownRead(ok.state.raw)!.ids).not.toContain(1);
    const failed = memoryStore(mailShownText({ ids, flood: [] }));
    await pageShownNotices('u1', failed.store, takeDownInto(failed.state.events, false)).list({
      kind: 'single',
      ids: [500],
    });
    expect(mailShownRead(failed.state.raw)!.ids).toEqual([...ids, 500]);
  });

  it('a list that could not be READ is never written over, and nothing is taken down', async () => {
    const { state, store } = memoryStore(mailShownText({ ids: [1], flood: [] }));
    state.readable = false;
    const takeDown = takeDownInto(state.events);
    const shown = pageShownNotices('u1', store, takeDown);
    await shown.list({ kind: 'single', ids: [2] });
    expect(await shown.clear([1])).toEqual({ kind: 'failed' });
    expect(await shown.listed()).toEqual([]);
    await endShownMailNotices('u1', store, takeDown);
    expect(state.events).not.toContain('write');
    expect(takeDown).not.toHaveBeenCalled();
  });

  it('the end of the client takes every listed notice down and empties the list; a failure keeps it', async () => {
    const { state, store } = memoryStore(mailShownText({ ids: [1, 2], flood: [7] }));
    await endShownMailNotices('u1', store, takeDownInto(state.events, false));
    expect(mailShownRead(state.raw)).toEqual({ ids: [1, 2], flood: [7] });
    const takeDown = takeDownInto(state.events);
    await endShownMailNotices('u1', store, takeDown);
    expect(takeDown).toHaveBeenCalledWith([1, 2], true);
    expect(mailShownRead(state.raw)).toEqual({ ids: [], flood: [] });
  });

  it('the forget takes the notices down, then erases; a failed take-down writes the list back', async () => {
    const { state, store } = memoryStore(mailShownText({ ids: [1], flood: [] }));
    const forget = vi.fn(async () => {
      state.events.push('forget');
      state.raw = null;
    });
    await forgetShownMailNotices('u1', forget, store, takeDownInto(state.events));
    expect(state.events).toEqual(['read', 'take-down 1', 'forget']);
    state.raw = mailShownText({ ids: [1], flood: [] });
    state.events.length = 0;
    await forgetShownMailNotices('u1', forget, store, takeDownInto(state.events, false));
    expect(state.events).toEqual(['read', 'take-down 1', 'forget', 'write']);
    expect(mailShownRead(state.raw)).toEqual({ ids: [1], flood: [] });
  });

  it('one lock per account: a forget asked during a recheck runs after it, never in between', async () => {
    const { state, store } = memoryStore(mailShownText({ ids: [1, 2], flood: [] }));
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const shown = pageShownNotices('u1', store, async (ids) => {
      state.events.push(`take-down ${ids.join(',')}`);
      await held;
      return true;
    });
    const clearing = shown.clear([1]);
    const forgetting = forgetShownMailNotices(
      'u1',
      async () => {
        state.events.push('forget');
      },
      store,
      takeDownInto(state.events)
    );
    await vi.waitFor(() => expect(state.events).toContain('take-down 1'));
    expect(state.events).not.toContain('forget');
    release();
    await Promise.all([clearing, forgetting]);
    expect(state.events).toEqual(['read', 'take-down 1', 'write', 'read', 'take-down 2', 'forget']);
    // Another account's lock is its own.
    expect(await onListLock('u2', async () => 'free')).toBe('free');
  });
});
