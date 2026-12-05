import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/composables/useNotifications.svelte', () => ({
  NOTIFICATION_ICON: 'ic_notification',
}));

import {
  MAIL_SHOWN_CAP,
  mailShownAdded,
  mailShownCheckOf,
  mailShownCleared,
  mailShownListed,
  mailShownRead,
  mailShownText,
  pageShownNotices,
  takeDownShownMailNotices,
  type MailShownStore,
} from './mailShownNotices';
import type { MessageSummary, Page } from './mailTypes';
import { shownCheckRequest } from './zimbraRequests';

/**
 * THE iOS PAGE'S LIST OF THE MAIL NOTICES IT SHOWS (`mailShownNotices.ts`): which notices a recheck
 * takes down, the flood notice as one group, the cap, the file's form, and the take-down asked
 * before the list is shortened. The rules are Android's (`MailShownTest.kt`), held here for the page.
 */

const msg = (id: string, unread: boolean) =>
  ({ id, flags: { unread } }) as unknown as MessageSummary;
const page = (items: MessageSummary[], hasMore = false): Page<MessageSummary> =>
  ({ items, hasMore }) as Page<MessageSummary>;

function memoryStore(initial: string | null = null) {
  const state = { raw: initial, writable: true };
  const store: MailShownStore = {
    read: async () => state.raw,
    write: async (_u, raw) => {
      if (!state.writable) return false;
      state.raw = raw;
      return true;
    },
  };
  return { state, store };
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
    const empty = { ids: [], flood: [] };
    expect(
      mailShownAdded({ ids: [1, 2], flood: [] }, { kind: 'single', ids: [2, 3] }).list
    ).toEqual({ ids: [1, 2, 3], flood: [] });
    const full = mailShownAdded({ ids: [1, 2, 3], flood: [] }, { kind: 'single', ids: [4, 5] }, 3);
    expect(full).toEqual({ list: { ids: [3, 4, 5], flood: [] }, pushedOut: [1, 2] });
    expect(mailShownAdded(empty, { kind: 'single', ids: [1] }).pushedOut).toEqual([]);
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
  it('lists BEFORE the post, then takes down what the recheck found read, the list shortened after', async () => {
    const { state, store } = memoryStore();
    const takeDown = vi.fn(async () => true);
    const shown = pageShownNotices('u1', store, takeDown);
    await shown.list({ kind: 'single', ids: [12, 11] });
    expect(await shown.listed()).toEqual([12, 11]);
    await shown.clear([11]);
    expect(takeDown).toHaveBeenCalledWith([11], false);
    expect(mailShownRead(state.raw)).toEqual({ ids: [12], flood: [] });
  });

  it('a flood read everywhere takes its one notice down', async () => {
    const { store } = memoryStore();
    const takeDown = vi.fn(async () => true);
    const shown = pageShownNotices('u1', store, takeDown);
    await shown.list({ kind: 'flood', ids: [16, 15, 14, 13, 12, 11] });
    await shown.clear([16, 15, 14]);
    expect(takeDown).not.toHaveBeenCalled();
    await shown.clear([13, 12, 11]);
    expect(takeDown).toHaveBeenCalledWith([], true);
    expect(await shown.listed()).toEqual([]);
  });

  it('a single pushed out beyond the cap has its notice taken down', async () => {
    const ids = Array.from({ length: MAIL_SHOWN_CAP }, (_, i) => i + 1);
    const { store } = memoryStore(mailShownText({ ids, flood: [] }));
    const takeDown = vi.fn(async () => true);
    await pageShownNotices('u1', store, takeDown).list({ kind: 'single', ids: [500] });
    expect(takeDown).toHaveBeenCalledWith([1], false);
  });

  it('a list that cannot be written takes nothing down and says the notice is untracked', async () => {
    const { state, store } = memoryStore();
    state.writable = false;
    const takeDown = vi.fn(async () => true);
    await pageShownNotices('u1', store, takeDown).list({ kind: 'single', ids: [1] });
    expect(takeDown).not.toHaveBeenCalled();
  });

  it('the forget takes every listed notice down, and asks nothing for an empty list', async () => {
    const takeDown = vi.fn(async () => true);
    await takeDownShownMailNotices('u1', memoryStore().store, takeDown);
    expect(takeDown).not.toHaveBeenCalled();
    const { store } = memoryStore(mailShownText({ ids: [1, 2], flood: [7] }));
    await takeDownShownMailNotices('u1', store, takeDown);
    expect(takeDown).toHaveBeenCalledWith([1, 2], true);
  });
});
