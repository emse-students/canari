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
import { incomingShare } from '$lib/stores/incomingShare.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import { m } from '$lib/paraglide/messages';
import { MessageWrittenError } from '$lib/utils/chat/messageWrittenError';

// The sidebar and the thread record their props instead of drawing (registered before the page's graph loads).
vi.doMock(
  '$lib/components/chat/ChatArea.svelte',
  () => import('../../test/stubs/ChatAreaProbe.svelte')
);
// The pick vetting and the share staging read real files and the network: stood in for, the release
// is what these cases observe.
const stageSharedFiles = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]) => ({ staged: 0, lost: 0, tooLarge: [] }))
);
// A preparation that never ends: the upload-limit fetch or the re-encode behind a picked file.
const vetting = vi.hoisted(() => ({ hangs: false }));
vi.doMock('$lib/video/videoDurationLimit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/video/videoDurationLimit')>()),
  vetPickedFiles: async (files: File[]) => (vetting.hangs ? new Promise<File[]>(() => {}) : files),
}));
vi.doMock('$lib/media', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/media')>();
  class MediaServiceStub extends actual.MediaService {
    override async uploadLimits() {
      return null;
    }
  }
  return { ...actual, MediaService: MediaServiceStub };
});
vi.doMock('$lib/mobile/incomingShareDrain', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/mobile/incomingShareDrain')>()),
  stageSharedFiles,
}));
vi.doMock(
  '$lib/components/sidebar/Sidebar.svelte',
  () => import('../../test/stubs/SidebarProbe.svelte')
);

useLoadBounds();

// The sign-out counter, movable by a test: a sign-out during a release.
const signOut = vi.hoisted(() => ({ generation: 0 }));
vi.doMock('$lib/stores/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/auth')>()),
  signOutGeneration: () => signOut.generation,
}));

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
    vetting.hangs = false;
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
    const select = sidebarProbe.props.onSelectConversation as (name: string) => void;
    select('landing');
    await page.settle();
    expect(
      chatAreaProbe.props.composerLocked,
      'the landing thread lost its held-send composer'
    ).toBe(false);
    // A tap on another tile ends the landing: that thread is read-only until MLS is ready.
    select('other');
    await page.settle();
    expect(chatAreaProbe.props.composerLocked, 'a thread other than the landing is writable').toBe(
      true
    );
    expect(chatAreaProbe.props.localPreview, 'the thread is not inert').toBe(true);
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

  /** A landing preview with a second conversation to tap; the landing thread is selected. */
  async function landingThenTap(options: { deliveryNeverSettles?: boolean } = {}) {
    page = await mountMainChatPage({
      ...options,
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
    return {
      select,
      /** A tile tap moves the selection, then MLS comes up. */
      async tapOtherThenGoLive() {
        select('other');
        await page.settle();
        page.fakes.goLive();
        await page.settle();
      },
    };
  }
  const callsOf = (method: string) => page.fakes.calls.filter((c) => c.method === method);
  const targetOf = (call: { args: unknown[] }, at: number) =>
    (call.args[at] as { selectedContact: string | null }).selectedContact;

  // THE SAME FOUR CASES FOR EVERY KIND OF HELD SEND (blocker 2 and its gap): held on the landing
  // thread, a tile tap moves the selection, MLS comes up - it goes into ITS OWN conversation.
  it('a TEXT held on the landing thread is sent into the landing conversation, never the selected one', async () => {
    const t = await landingThenTap();
    page.fakes.drafts.set('landing', 'hello from the landing');
    (chatAreaProbe.props.onSend as () => void)();
    await page.settle();
    expect(page.fakes.drafts.get('landing'), 'the text was cleared at the tap').toBe('');
    await t.tapOtherThenGoLive();
    const sent = callsOf('handleSendChat');
    expect(sent).toHaveLength(1);
    expect(targetOf(sent[0], 0), 'the text went to the selected conversation').toBe('landing');
    expect(sent[0].args[1]).toBe('hello from the landing');
    expect(page.fakes.drafts.get('landing'), 'a sent text came back as a draft').toBe('');
  });

  it('PICKED FILES held on the landing thread are staged in the landing conversation', async () => {
    const t = await landingThenTap();
    const file = new File(['x'], 'p.jpg', { type: 'image/jpeg' });
    (chatAreaProbe.props.onFilesSelected as (files: File[]) => void)([file]);
    await page.settle();
    expect(callsOf('handleFilesSelected'), 'staged before MLS was ready').toHaveLength(0);
    await t.tapOtherThenGoLive();
    await page.settle();
    const staged = callsOf('handleFilesSelected');
    expect(staged).toHaveLength(1);
    expect(targetOf(staged[0], 1), 'the files went to the selected conversation').toBe('landing');
  });

  it('a VOICE NOTE held on the landing thread is sent into the landing conversation', async () => {
    const t = await landingThenTap();
    const note = new File(['x'], 'v.m4a', { type: 'audio/mp4' });
    (chatAreaProbe.props.onSendVoiceNote as (f: File, l: null) => void)(note, null);
    await page.settle();
    expect(callsOf('sendVoiceNote')).toHaveLength(0);
    await t.tapOtherThenGoLive();
    const sent = callsOf('sendVoiceNote');
    expect(sent).toHaveLength(1);
    expect(targetOf(sent[0], 1), 'the note went to the selected conversation').toBe('landing');
  });

  it('a SHARE held on the landing thread is staged in the landing conversation', async () => {
    const t = await landingThenTap();
    incomingShare.offer({
      text: '',
      files: [{ path: 'shared/a.jpg', name: 'a.jpg', mime: 'image/jpeg', size: 1 }],
    });
    incomingShare.chooseTarget('landing');
    await page.settle();
    expect(stageSharedFiles, 'staged before MLS was ready').not.toHaveBeenCalled();
    await t.tapOtherThenGoLive();
    await page.settle();
    expect(stageSharedFiles).toHaveBeenCalledTimes(1);
    expect(stageSharedFiles.mock.calls[0][1], 'the share went to the selected conversation').toBe(
      'landing'
    );
  });

  it('a tile tap with NOTHING held ends the landing preview, as before', async () => {
    const t = await landingThenTap();
    await t.tapOtherThenGoLive();
    expect(callsOf('discardLandingPreview'), 'the preview was kept for no hold').toHaveLength(1);
  });

  it('a tile tap with a send held keeps the landing preview until MLS releases the hold into it', async () => {
    const t = await landingThenTap();
    page.fakes.drafts.set('landing', 'keep me');
    (chatAreaProbe.props.onSend as () => void)();
    await page.settle();
    t.select('other');
    await page.settle();
    expect(callsOf('discardLandingPreview'), 'the preview was discarded under a hold').toEqual([]);
    expect(page.fakes.convs.landingPreviewKey).toBe('landing');
    expect(page.fakes.conversations.has('landing'), 'the landing row left the map').toBe(true);
  });

  it('a sign-out at localReady drops the hold, and nothing is released after the next sign-in', async () => {
    const t = await landingThenTap();
    page.fakes.drafts.set('landing', 'must not follow the next account');
    (chatAreaProbe.props.onSend as () => void)();
    await page.settle();
    t.select('other');
    await page.settle();
    // The sign-out withdraws the preview (`withdrawLandingPreview`), which is what ends the hold.
    (page.fakes.convs.discardLandingPreview as (reason: string) => void)('signed out');
    await page.settle();
    page.fakes.goLive();
    await page.settle();
    expect(callsOf('handleSendChat'), 'a dropped hold was released into the next session').toEqual(
      []
    );
  });

  it('a text whose delivery never settles does not hold back the voice note behind it', async () => {
    await landingThenTap({ deliveryNeverSettles: true });
    page.fakes.drafts.set('landing', 'stuck salon text');
    (chatAreaProbe.props.onSend as () => void)();
    const note = new File(['x'], 'v.m4a', { type: 'audio/mp4' });
    (chatAreaProbe.props.onSendVoiceNote as (f: File, l: null) => void)(note, null);
    await page.settle();
    page.fakes.goLive();
    await page.settle();
    expect(callsOf('handleSendChat')).toHaveLength(1);
    expect(callsOf('sendVoiceNote'), 'the note waited for the delivery of the text').toHaveLength(
      1
    );
  });

  it('a sign-out in the middle of a release does not run the later holds', async () => {
    await landingThenTap();
    // The first hold's send signs out: what is behind it belongs to the session that ended.
    const realSend = page.fakes.messaging.handleSendChat as (...a: unknown[]) => Promise<boolean>;
    page.fakes.messaging.handleSendChat = (...args: unknown[]) => {
      signOut.generation += 1;
      return realSend(...args);
    };
    page.fakes.drafts.set('landing', 'first');
    (chatAreaProbe.props.onSend as () => void)();
    const note = new File(['x'], 'v.m4a', { type: 'audio/mp4' });
    (chatAreaProbe.props.onSendVoiceNote as (f: File, l: null) => void)(note, null);
    await page.settle();
    page.fakes.goLive();
    await page.settle();
    expect(callsOf('handleSendChat')).toHaveLength(1);
    expect(callsOf('sendVoiceNote'), 'a hold ran under another session').toEqual([]);
    expect(toastStore.current?.message).toBe(m.chat_send_held_not_sent({ count: 1 }));
  });

  type Opts = { onEnqueued?: (durable: boolean) => void };
  const type = async (text: string) => {
    page.fakes.drafts.set('landing', text);
    (chatAreaProbe.props.onSend as () => void)();
    await page.settle();
  };
  const pickVideo = () =>
    (chatAreaProbe.props.onFilesSelected as (files: File[]) => void)([
      new File(['x'], 'v.mp4', { type: 'video/mp4' }),
    ]);
  /** Replaces the fake send; `calls` still records what it was given. */
  function fakeSend(send: (opts: Opts) => Promise<boolean>) {
    const record = page.fakes.messaging.handleSendChat as (...a: unknown[]) => Promise<boolean>;
    page.fakes.messaging.handleSendChat = (...args: unknown[]) => {
      void record(...args);
      return send(args[2] as Opts);
    };
  }

  it('a text held behind a file that never finishes preparing is queued, the file still counted', async () => {
    await landingThenTap();
    vetting.hangs = true;
    pickVideo();
    await type('after the video');
    page.fakes.goLive();
    await page.settle();
    expect(callsOf('handleSendChat'), 'the text waited for the preparation').toHaveLength(1);
    expect(chatAreaProbe.props.heldNotice).toBe(m.chat_send_held({ count: 1 }));
  });

  it('leaving the page after the session ended reports a hold still preparing', async () => {
    await landingThenTap();
    vetting.hangs = true;
    pickVideo();
    await page.settle();
    page.fakes.goLive();
    await page.settle();
    page.fakes.endSession();
    await page.settle();
    page.unmount();
    expect(toastStore.current?.message).toBe(m.chat_send_held_not_sent({ count: 1 }));
  });

  it('a text that throws after its durable write is not given back', async () => {
    await landingThenTap();
    fakeSend(async () => {
      throw new MessageWrittenError('m1', new Error('flush'));
    });
    await type('written');
    page.fakes.goLive();
    await page.settle();
    expect(page.fakes.drafts.get('landing'), 'a second Send would post it twice').toBe('');
  });

  it('a held text the salon ledger refused goes back to its draft and stays counted', async () => {
    await landingThenTap();
    fakeSend((opts) => {
      opts.onEnqueued?.(false);
      return new Promise<boolean>(() => {});
    });
    await type('only in memory');
    page.fakes.goLive();
    await page.settle();
    expect(page.fakes.drafts.get('landing')).toBe('only in memory');
    expect(chatAreaProbe.props.heldNotice).toBe(m.chat_send_held({ count: 1 }));
  });

  it('a throw after a refused ledger write gives the text back: nothing durable holds it', async () => {
    await landingThenTap();
    page.fakes.goLive();
    await page.settle();
    fakeSend(async (opts) => {
      await Promise.resolve();
      opts.onEnqueued?.(false);
      throw new MessageWrittenError('m1', new Error('post'));
    });
    await type('nowhere durable');
    expect(page.fakes.drafts.get('landing')).toBe('nowhere durable');
  });

  it('a send made with the session up is not given back by a refused ledger alone', async () => {
    await landingThenTap();
    page.fakes.goLive();
    await page.settle();
    fakeSend(async (opts) => {
      await Promise.resolve();
      opts.onEnqueued?.(false);
      return true;
    });
    await type('delivering');
    expect(page.fakes.drafts.get('landing'), 'a delivering send came back as a draft').toBe('');
  });

  it('a hold taken before the account was named is still sent once it is', async () => {
    page = await mountMainChatPage({
      loggedIn: false,
      localReady: true,
      userId: '',
      landingPreviewKey: 'landing',
      conversations: [['landing', { id: 'landing' }]],
    });
    await page.settle();
    (sidebarProbe.props.onSelectConversation as (name: string) => void)('landing');
    await page.settle();
    await type('early');
    page.fakes.setUserId('me');
    page.fakes.goLive();
    await page.settle();
    expect(callsOf('handleSendChat')).toHaveLength(1);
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
