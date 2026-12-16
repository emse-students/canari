// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  noteSalonStreamState,
  resetSalonUnread,
  withdrawAllSalonLastMessageProofs,
  withdrawSalonLastMessageProof,
} from '$lib/utils/chat/salonUnread';
import {
  beginTailFetch,
  fetchedSalonLine,
  landTailLine,
  noteTailFrameArrival,
  noteTailStreamState,
} from '$lib/utils/chat/salonTailLedger.svelte';

/**
 * The fetched tail of a salon (home card) follows the SAME events as the stored-copy proof: these tests
 * pin the wiring in salonUnread, each failing if its call is removed.
 */
const KEY = 'channel_aaaaaaaa-0000-0000-0000-000000000001';
const LINE = { messageId: 'm1', content: 'x' };
const stand = () => {
  const t = beginTailFetch(KEY)!;
  expect(landTailLine(t, LINE)).toBe(true);
};

describe('salonUnread -> the fetched tail ledger', () => {
  beforeEach(() => {
    resetSalonUnread();
    noteSalonStreamState(true);
  });

  it('a stream drop (withdrawAll) drops the lines and orphans an answer in flight', () => {
    stand();
    const t2 = beginTailFetch('channel_aaaaaaaa-0000-0000-0000-000000000002')!;
    withdrawAllSalonLastMessageProofs(new Map());
    expect(fetchedSalonLine(KEY)).toBeUndefined();
    noteTailStreamState(true);
    expect(landTailLine(t2, LINE)).toBe(false);
  });

  it('a session reset drops the lines and orphans an answer in flight', () => {
    stand();
    noteSalonStreamState(true);
    const inFlight = beginTailFetch('channel_aaaaaaaa-0000-0000-0000-000000000002')!;
    resetSalonUnread();
    noteSalonStreamState(true);
    expect(fetchedSalonLine(KEY)).toBeUndefined();
    expect(landTailLine(inFlight, LINE)).toBe(false);
  });

  it('a stale answer of the old session does not delete the marker of the new session request', () => {
    const old = beginTailFetch(KEY)!;
    resetSalonUnread();
    noteSalonStreamState(true);
    expect(beginTailFetch(KEY)).not.toBeNull();
    landTailLine(old, null);
    // A new stamp, so only the in-flight marker can still refuse a second request.
    noteTailFrameArrival(KEY);
    // The new request is still in flight: nothing else may start for the salon.
    expect(beginTailFetch(KEY)).toBeNull();
  });

  it('a live delete or edit of the line row withdraws it, another row does not', () => {
    stand();
    withdrawSalonLastMessageProof(new Map(), KEY, 'm-other', 'removed');
    expect(fetchedSalonLine(KEY)).toBeDefined();
    withdrawSalonLastMessageProof(new Map(), KEY, 'm1', 'edited');
    expect(fetchedSalonLine(KEY)).toBeUndefined();
  });
});
