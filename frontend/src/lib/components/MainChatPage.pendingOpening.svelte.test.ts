// @vitest-environment happy-dom
/**
 * THE MOUNTED CHAT PAGE FOLLOWS A CARRIED OPENING.
 *
 * Replaces a test that read `MainChatPage.svelte` as text to prove the page calls
 * `followPendingChatOpening`: a mounted page is given an ask through session storage (what the posts
 * mini panel writes) and must select that conversation, naming `pending-open`. Unwiring the call, or
 * wiring it to the wrong facts, leaves the selection empty and this fails.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mountMainChatPage,
  preloadMainChatPage,
  type MountedChatPage,
} from '../../test/mainChatPageHarness.svelte';
import { useLoadBounds } from '../../test/loadBound';
import { requestConversationOpening } from '$lib/utils/chat/selectionAcrossReload';

/** The first import of the page's module graph is cold: well past the default 5 s. */
useLoadBounds();

const KEY = 'g-asked-from-the-mini-panel';
const SALON = 'channel_salon-asked-for';

describe('MainChatPage, mounted, applies a carried opening', () => {
  let page: MountedChatPage;
  beforeAll(preloadMainChatPage, 180_000);
  beforeEach(() => {
    sessionStorage.clear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => page?.unmount());

  it('selects the asked conversation as soon as its row exists and loads its history', async () => {
    requestConversationOpening(KEY, sessionStorage);
    page = await mountMainChatPage();
    await page.settle();
    expect(page.fakes.selections).toEqual([]);

    page.seedConversation(KEY);
    await page.settle();
    expect(page.fakes.selections).toEqual([[KEY, 'pending-open']]);
    expect(page.fakes.calls.filter((c) => c.method === 'loadHistoryForConversation')).toHaveLength(
      1
    );
  });

  it('selects an asked salon as a salon, its row lit', async () => {
    requestConversationOpening(SALON, sessionStorage);
    page = await mountMainChatPage({ conversations: [[SALON, { id: SALON }]] });
    await page.settle();
    expect(page.fakes.selections).toEqual([[SALON, 'pending-open']]);
    expect(page.fakes.channels.selectedChannelConversationId).toBe(SALON);
  });

  it('applies nothing while signed out', async () => {
    requestConversationOpening(KEY, sessionStorage);
    page = await mountMainChatPage({ loggedIn: false, conversations: [[KEY, { id: KEY }]] });
    await page.settle();
    expect(page.fakes.selections).toEqual([]);
  });
});
