// @vitest-environment happy-dom
/**
 * THE CHAT PAGE AT `localReady` (design local-ready-boot-design.md section 3 and test 7): the list
 * mounts from local state, read-only. Every handler that needs MLS or the server is ABSENT before
 * `mlsReady`, a tile tap opens the stored page only, and the composer is locked - except on the
 * notification landing's thread.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mountMainChatPage,
  preloadMainChatPage,
  type MountedChatPage,
} from '../../test/mainChatPageHarness.svelte';
import { sidebarProbe, chatAreaProbe } from '../../test/sidebarProbe';
import { useLoadBounds } from '../../test/loadBound';

// The sidebar and the thread record their props instead of drawing (registered before the page's graph loads).
vi.doMock(
  '$lib/components/chat/ChatArea.svelte',
  () => import('../../test/stubs/ChatAreaProbe.svelte')
);
vi.doMock(
  '$lib/components/sidebar/Sidebar.svelte',
  () => import('../../test/stubs/SidebarProbe.svelte')
);

useLoadBounds();

/** The handlers of the sidebar that create, rename, reorder, leave or delete: MLS or the server. */
const WRITES = [
  'onAddContact',
  'onCreateGroup',
  'onCreateChannel',
  'onCreateWorkspace',
  'onInviteChannelMember',
  'onUpdateWorkspaceImage',
  'onRenameWorkspace',
  'onReorderCommunities',
  'onReorderChannels',
  'onLeaveWorkspace',
  'onDeleteWorkspace',
  'onOpenSelfConversation',
] as const;

describe('MainChatPage at localReady', () => {
  let page: MountedChatPage;
  beforeAll(preloadMainChatPage, 180_000);
  beforeEach(() => {
    sidebarProbe.props = {};
    sidebarProbe.mounted = false;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => page?.unmount());

  it('mounts the list from local state, with every writing handler absent', async () => {
    page = await mountMainChatPage({ loggedIn: false, localReady: true });
    await page.settle();
    expect(sidebarProbe.mounted, 'the list did not mount at localReady').toBe(true);
    for (const name of WRITES) {
      expect(sidebarProbe.props[name], `${name} exists before mlsReady`).toBeUndefined();
    }
    expect(sidebarProbe.props.previewOnly).toBe(true);
  });

  it('gives the same list its handlers once MLS is ready', async () => {
    page = await mountMainChatPage({ loggedIn: true });
    await page.settle();
    for (const name of WRITES) {
      expect(typeof sidebarProbe.props[name], `${name} missing after mlsReady`).toBe('function');
    }
  });

  it('draws nothing before localReady', async () => {
    page = await mountMainChatPage({ loggedIn: false, localReady: false });
    await page.settle();
    expect(sidebarProbe.mounted).toBe(false);
  });

  it('a tile tap at localReady opens the stored page and calls no network load', async () => {
    page = await mountMainChatPage({
      loggedIn: false,
      localReady: true,
      conversations: [['g1', { id: 'g1' }]],
    });
    await page.settle();
    (sidebarProbe.props.onSelectConversation as (name: string) => void)('g1');
    await page.settle();
    const opened = page.fakes.calls.filter((c) => c.method === 'openConversationThread');
    expect(opened).toHaveLength(1);
    expect(opened[0].args[3], 'the tap claimed MLS was ready').toBe(false);
    expect(page.fakes.calls.filter((c) => c.method === 'loadHistoryForConversation')).toEqual([]);
    expect(page.fakes.calls.filter((c) => c.method === 'ensureMls')).toEqual([]);
  });

  it('locks the composer of every thread but the notification landing, whose held-send composer stays', async () => {
    page = await mountMainChatPage({
      loggedIn: false,
      localReady: true,
      landingPreviewKey: 'landing',
      conversations: [
        ['landing', { id: 'landing' }],
        ['other', { id: 'other' }],
      ],
    });
    await page.settle();
    (sidebarProbe.props.onSelectConversation as (name: string) => void)('other');
    await page.settle();
    expect(chatAreaProbe.props.composerLocked, 'a thread other than the landing is writable').toBe(
      true
    );
    expect(chatAreaProbe.props.localPreview, 'the thread is not inert').toBe(true);
    (sidebarProbe.props.onSelectConversation as (name: string) => void)('landing');
    await page.settle();
    expect(
      chatAreaProbe.props.composerLocked,
      'the landing thread lost its held-send composer'
    ).toBe(false);
  });

  it('the same tap once MLS is ready loads the history', async () => {
    page = await mountMainChatPage({ loggedIn: true, conversations: [['g1', { id: 'g1' }]] });
    await page.settle();
    (sidebarProbe.props.onSelectConversation as (name: string) => void)('g1');
    await page.settle();
    const opened = page.fakes.calls.filter((c) => c.method === 'openConversationThread');
    expect(opened[0].args[3]).toBe(true);
    expect(page.fakes.calls.filter((c) => c.method === 'loadHistoryForConversation')).toHaveLength(
      1
    );
  });

  it('a text held on the landing thread comes back to ITS draft when a tile tap moved the selection before mlsReady (blocker 2)', async () => {
    page = await mountMainChatPage({
      loggedIn: false,
      localReady: true,
      landingPreviewKey: 'landing',
      conversations: [
        ['landing', { id: 'landing' }],
        ['other', { id: 'other' }],
      ],
    });
    await page.settle();
    const select = sidebarProbe.props.onSelectConversation as (name: string) => void;
    select('landing');
    await page.settle();
    page.fakes.drafts.set('landing', 'hello from the landing');
    (chatAreaProbe.props.onSend as () => void)();
    await page.settle();
    expect(page.fakes.drafts.get('landing'), 'the text was cleared at the tap').toBe('');
    // A tile tap at localReady moves the selection; then MLS comes up.
    select('other');
    await page.settle();
    page.fakes.goLive();
    await page.settle();
    const sent = page.fakes.calls.filter((c) => c.method === 'handleSendChat');
    expect(sent, 'the text was sent into another conversation').toEqual([]);
    expect(page.fakes.drafts.get('landing'), 'the held text was lost').toContain(
      'hello from the landing'
    );
  });

  it('a held text whose conversation is still selected is sent once MLS is ready', async () => {
    page = await mountMainChatPage({
      loggedIn: false,
      localReady: true,
      landingPreviewKey: 'landing',
      conversations: [['landing', { id: 'landing' }]],
    });
    await page.settle();
    (sidebarProbe.props.onSelectConversation as (name: string) => void)('landing');
    await page.settle();
    page.fakes.drafts.set('landing', 'still here');
    (chatAreaProbe.props.onSend as () => void)();
    await page.settle();
    page.fakes.goLive();
    await page.settle();
    expect(page.fakes.calls.filter((c) => c.method === 'handleSendChat')).toHaveLength(1);
  });

  it('opening a thread at localReady records no read; the session coming up acknowledges the open one', async () => {
    page = await mountMainChatPage({
      loggedIn: false,
      localReady: true,
      conversations: [['g1', { id: 'g1' }]],
    });
    await page.settle();
    (sidebarProbe.props.onSelectConversation as (name: string) => void)('g1');
    await page.settle();
    expect(page.fakes.calls.filter((c) => c.method === 'acknowledgeRead')).toEqual([]);
    page.fakes.goLive();
    await page.settle();
    expect(page.fakes.calls.filter((c) => c.method === 'acknowledgeRead')).toHaveLength(1);
  });

  it('holds the sidebar empty state until the local load has answered', async () => {
    page = await mountMainChatPage({ loggedIn: false, localReady: true, localListAnswered: false });
    await page.settle();
    expect(sidebarProbe.props.listPending).toBe(true);
    page.unmount();
    page = await mountMainChatPage({ loggedIn: false, localReady: true, localListAnswered: true });
    await page.settle();
    expect(sidebarProbe.props.listPending).toBe(false);
  });
});
