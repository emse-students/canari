/**
 * ONE TAKE, N SENDS (reels-in-chat RC-12, 15.1): `sendChatReelTakeTo` writes the take and one send
 * per target conversation in ONE `enqueueOutboxTake` call, draws one bubble per target, carries the
 * publish step's wait (`awaitsPublish`, its `takeId`), refuses to write a take nobody is sent to, and
 * writes nothing for a sign-out between the tap and the write. The chat camera's single conversation
 * is the one-target case.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SvelteMap } from 'svelte/reactivity';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  appendLog: () => {},
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
}));

const signOut = vi.hoisted(() => ({ count: 0 }));
vi.mock('$lib/stores/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/auth')>()),
  signOutGeneration: () => signOut.count,
}));

const enqueueTakeMock = vi.fn();
vi.mock('$lib/utils/chat/outbox', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/chat/outbox')>();
  return {
    ...actual,
    enqueueOutboxTake: (...args: unknown[]) => enqueueTakeMock(...args),
    applyOutboxPendingStatuses: async () => {},
  };
});
const posterMock = vi.hoisted(() => ({ poster: null as Blob | null }));
vi.mock('$lib/reels/capturePoster', () => ({ capturePosterOf: () => posterMock.poster }));
vi.mock('$lib/utils/mediaPlaceholder', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/mediaPlaceholder')>()),
  placeholderForImageFile: async () => 'thumb-hash',
}));

// A salon takes the take as an ATTACHMENT (RC-8): the machinery under it is its own tests', so the
// start and the post are captured here, and so are the upload's class and the preparer it is given.
const startSalonMock = vi.fn();
// The take's durable keep (blob + ledger entry) is its own tests'; here it records WHEN it ran.
const keepTakeMock = vi.fn();
const recordEntryMock = vi.fn();
const abandonMock = vi.fn();
const keptAtTapMock = vi.fn();
vi.mock('$lib/utils/chat/salonAttachmentSend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/chat/salonAttachmentSend')>()),
  startSalonAttachment: (...args: unknown[]) => startSalonMock(...args),
  keepSalonTakeAtTap: (...args: unknown[]) => keepTakeMock(...args),
  recordSalonTakeEntry: (...args: unknown[]) => recordEntryMock(...args),
  isSalonTakeKeptAtTap: (...args: unknown[]) => keptAtTapMock(...args),
  abandonSalonTake: (...args: unknown[]) => abandonMock(...args),
}));
const deliverSalonMock = vi.fn();
vi.mock('$lib/utils/chat/messaging', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/chat/messaging')>()),
  deliverSalonAttachment: (...args: unknown[]) => deliverSalonMock(...args),
}));
const uploadQueuedMock = vi.fn();
vi.mock('$lib/media', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/media')>();
  class MediaService extends actual.MediaService {
    override uploadQueuedAttachment(
      ...args: Parameters<InstanceType<typeof actual.MediaService>['uploadQueuedAttachment']>
    ) {
      return uploadQueuedMock(...args);
    }
  }
  return { ...actual, MediaService };
});

import type { Conversation } from '$lib/types';
import type { OutboxEntry } from '$lib/db';
import { OutboxEnqueueError } from '$lib/utils/chat/outbox';
import { m } from '$lib/paraglide/messages';
import { SalonEchoNotDrawnError } from '$lib/utils/chat/salonAttachmentSend';

type MessagingContext = import('./useMessaging.svelte').MessagingContext;

function convo(id: string): [string, Conversation] {
  return [
    `key-${id}`,
    {
      id,
      name: id,
      messages: [],
      unreadCount: 0,
      lastMessageAt: 0,
      lifecycle: 'active',
    } as never,
  ];
}

function makeContext() {
  return {
    conversations: new SvelteMap<string, Conversation>([convo('g-1'), convo('g-2'), convo('g-3')]),
    userId: 'me',
    selectedContact: 'key-g-1',
    selectedNow: () => 'key-g-1',
    setSendError: vi.fn(),
    log: vi.fn(),
    saveConversation: vi.fn().mockResolvedValue(undefined),
    playSendTone: vi.fn(),
    storage: null,
    ensureMls: vi.fn(() => {
      throw new Error('the take path asked the MLS service');
    }),
  } as unknown as MessagingContext;
}

const take = () => new File([new Uint8Array(8)], 'take.mp4', { type: 'video/mp4' });

async function freshMessaging() {
  vi.resetModules();
  const { useMessaging } = await import('./useMessaging.svelte');
  return useMessaging();
}

beforeEach(() => {
  signOut.count = 0;
  posterMock.poster = null;
  startSalonMock.mockReset();
  keepTakeMock.mockReset().mockResolvedValue('key-b64');
  recordEntryMock.mockReset().mockReturnValue(true);
  abandonMock.mockReset().mockResolvedValue(undefined);
  keptAtTapMock.mockReset().mockReturnValue(true);
  deliverSalonMock.mockReset().mockResolvedValue(null);
  uploadQueuedMock.mockReset().mockResolvedValue({ mediaId: 'm1' });
  enqueueTakeMock.mockReset();
  enqueueTakeMock.mockResolvedValue(undefined);
});

describe('sendChatReelTakeTo', () => {
  it('writes ONE take and one send per target in a single enqueue', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    const out = await messaging.sendChatReelTakeTo(take(), ['key-g-1', 'key-g-3'], ctx);

    expect(enqueueTakeMock).toHaveBeenCalledTimes(1);
    const [takeRow, sends, opts] = enqueueTakeMock.mock.calls[0] as [
      OutboxEntry,
      Array<{ entry: OutboxEntry }>,
      unknown,
    ];
    expect(takeRow.kind).toBe('reel-take');
    expect(sends.map((s) => s.entry.conversationId)).toEqual(['g-1', 'g-3']);
    expect(sends.every((s) => s.entry.media?.takeId === takeRow.id)).toBe(true);
    expect(takeRow.take?.sends.map((s) => s.conversationId)).toEqual(['g-1', 'g-3']);
    expect(opts).toBeUndefined();
    expect(out).toEqual({ takeId: takeRow.id, queued: 2 });
    // One bubble per target, filed under ITS conversation.
    expect(ctx.saveConversation).toHaveBeenCalledTimes(2);
    expect(ctx.conversations.get('key-g-1')!.messages).toHaveLength(1);
    expect(ctx.conversations.get('key-g-3')!.messages).toHaveLength(1);
    expect(ctx.conversations.get('key-g-2')!.messages).toHaveLength(0);
  });

  it("carries the publish step's wait and its take id, so the chats adopt that upload", async () => {
    const messaging = await freshMessaging();
    const out = await messaging.sendChatReelTakeTo(take(), ['key-g-1'], makeContext(), {
      takeId: 'take-from-the-sheet',
      awaitsPublish: true,
    });
    const [takeRow, , opts] = enqueueTakeMock.mock.calls[0] as [OutboxEntry, unknown, unknown];
    expect(takeRow.id).toBe('take-from-the-sheet');
    expect(opts).toEqual({ awaitsPublish: true });
    expect(out?.takeId).toBe('take-from-the-sheet');
  });

  it('sends a conversation named twice once, and skips one this device does not hold', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    const out = await messaging.sendChatReelTakeTo(take(), ['key-g-2', 'key-g-2', 'gone'], ctx);
    expect(out?.queued).toBe(1);
    expect((enqueueTakeMock.mock.calls[0][1] as unknown[]).length).toBe(1);
  });

  it('writes nothing, and says so, when no target is held', async () => {
    const messaging = await freshMessaging();
    expect(await messaging.sendChatReelTakeTo(take(), ['gone'], makeContext())).toBeNull();
    expect(enqueueTakeMock).not.toHaveBeenCalled();
  });

  it('writes nothing for a take whose account signed out since the tap', async () => {
    const messaging = await freshMessaging();
    const file = take();
    const arrayBuffer = file.arrayBuffer.bind(file);
    // The sign-out lands while the bytes are being read.
    file.arrayBuffer = async () => {
      signOut.count += 1;
      return arrayBuffer();
    };
    expect(await messaging.sendChatReelTakeTo(file, ['key-g-1'], makeContext())).toBeNull();
    expect(enqueueTakeMock).not.toHaveBeenCalled();
  });

  it('a refused write tells the member and draws no bubble', async () => {
    enqueueTakeMock.mockRejectedValue(new OutboxEnqueueError('no storage layer'));
    const messaging = await freshMessaging();
    const ctx = makeContext();
    expect(await messaging.sendChatReelTakeTo(take(), ['key-g-1', 'key-g-2'], ctx)).toBeNull();
    expect(ctx.setSendError).toHaveBeenCalledWith(m.chat_media_send_error_generic());
    expect(ctx.conversations.get('key-g-1')!.messages).toHaveLength(0);
  });

  it('bytes that cannot be read queue nothing and are SAID, never an unhandled rejection', async () => {
    const messaging = await freshMessaging();
    const file = take();
    file.arrayBuffer = async () => {
      throw new Error('unreadable');
    };
    const ctx = makeContext();
    expect(await messaging.sendChatReelTakeTo(file, ['key-g-1'], ctx)).toBeNull();
    expect(enqueueTakeMock).not.toHaveBeenCalled();
    expect(ctx.setSendError).toHaveBeenCalledWith(m.chat_media_send_error_generic());
  });

  it('a bubble that cannot be drawn after the write never fails the take: the queue owns the sends', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    (ctx.saveConversation as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('disk'));
    const out = await messaging.sendChatReelTakeTo(take(), ['key-g-1', 'key-g-2'], ctx);
    expect(out?.queued).toBe(2);
    expect(enqueueTakeMock).toHaveBeenCalledTimes(1);
  });
});

describe('sendChatReelTakeTo into salons (RC-8)', () => {
  function salonContext() {
    const ctx = makeContext();
    for (const id of ['channel_s1', 'channel_s2']) {
      ctx.conversations.set(id, {
        id,
        name: id,
        messages: [],
        unreadCount: 0,
        lastMessageAt: 0,
        lifecycle: 'active',
        conversationType: 'channel',
      } as never);
    }
    return ctx;
  }
  const started = () =>
    startSalonMock.mock.calls.map(
      ([input]) =>
        input as {
          messageId: string;
          conversationKey: string;
          file: File;
          media: Record<string, unknown>;
          deps: import('$lib/utils/chat/salonAttachmentSend').SalonAttachmentDeps;
        }
    );

  it('hands the RAW take to each salon as its own attachment, drawn at the tap, and writes no outbox take', async () => {
    const messaging = await freshMessaging();
    const ctx = salonContext();
    const file = take();
    const out = await messaging.sendChatReelTakeTo(file, ['channel_s1', 'channel_s2'], ctx);
    expect(out?.queued).toBe(2);
    expect(enqueueTakeMock).not.toHaveBeenCalled();
    const items = started();
    expect(items.map((i) => i.conversationKey)).toEqual(['channel_s1', 'channel_s2']);
    // The same raw file for both (encoded once for all of them), declared as a reel, still to prepare.
    expect(items.every((i) => i.file === file)).toBe(true);
    expect(items[0].media).toMatchObject({
      intent: 'reel-message',
      prepare: 'chat-reel',
      mimeType: 'video/mp4',
    });
    expect(typeof items[0].media.expiresAtMs).toBe('number');
    // Each salon has its own message id, and its echo is drawn at the tap.
    expect(new Set(items.map((i) => i.messageId)).size).toBe(2);
    expect(ctx.conversations.get('channel_s1')!.messages.map((x) => x.id)).toEqual([
      items[0].messageId,
    ]);
    expect(ctx.conversations.get('channel_s2')!.messages.map((x) => x.id)).toEqual([
      items[1].messageId,
    ]);
    // The echo is drawn as a reel tile from the tap (its declaration is in the placeholder), as a DM's.
    expect(ctx.conversations.get('channel_s1')!.messages[0].content).toContain('reel-message');
    expect(ctx.playSendTone).toHaveBeenCalledTimes(1);
  });

  it('keeps the take (file and ledger entry) BEFORE any bubble is drawn or attachment started (RC-8 step 4)', async () => {
    const messaging = await freshMessaging();
    const ctx = salonContext();
    const order: string[] = [];
    keepTakeMock.mockImplementation(async (input: { conversationKey: string }) => {
      order.push(`keep:${input.conversationKey}`);
      // A kill at this await: nothing is drawn, nothing started, and the tone is not played.
      expect(ctx.conversations.get(input.conversationKey)!.messages).toHaveLength(0);
      // Nothing of THIS salon has started, and the tone waits for the first bubble.
      expect(
        startSalonMock.mock.calls.some(([i]) => i.conversationKey === input.conversationKey)
      ).toBe(false);
      if (order.length === 1) expect(ctx.playSendTone).not.toHaveBeenCalled();
      return 'key-b64';
    });
    startSalonMock.mockImplementation(() => order.push('start'));
    await messaging.sendChatReelTakeTo(take(), ['channel_s1', 'channel_s2'], ctx);
    // Each bubble follows ITS OWN keep: the first tap is answered after one write, not two.
    expect(order).toEqual(['keep:channel_s1', 'start', 'keep:channel_s2', 'start']);
    // The attachment is handed over as already kept: the keep is not done a second time.
    expect(started().every((i) => (i as unknown as { alreadyKept: boolean }).alreadyKept)).toBe(
      true
    );
  });

  it('a take whose echo cannot be drawn is ABANDONED (entry and file dropped), never left to the next salon opening', async () => {
    const messaging = await freshMessaging();
    const ctx = salonContext();
    // The salon leaves the map right after the check, so its echo is never found.
    const real = ctx.conversations.get.bind(ctx.conversations);
    let reads = 0;
    ctx.conversations.get = ((key: string) => {
      if (key === 'channel_s1') reads += 1;
      return reads > 1 && key === 'channel_s1' ? undefined : real(key);
    }) as typeof ctx.conversations.get;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await messaging.sendChatReelTakeTo(take(), ['channel_s1'], ctx);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('reel take NOT queued in salon'),
      expect.any(SalonEchoNotDrawnError)
    );
    expect(startSalonMock).not.toHaveBeenCalled();
    expect(abandonMock).toHaveBeenCalledTimes(1);
    expect(abandonMock.mock.calls[0][1]).toEqual(expect.any(String));
  });

  it('a sign-out after the keep abandons the kept take and starts nothing', async () => {
    const messaging = await freshMessaging();
    keepTakeMock.mockImplementationOnce(async () => {
      signOut.count += 1;
      return 'key-b64';
    });
    const out = await messaging.sendChatReelTakeTo(
      take(),
      ['channel_s1', 'channel_s2'],
      salonContext()
    );
    expect(out).toBeNull();
    expect(startSalonMock).not.toHaveBeenCalled();
    expect(abandonMock).toHaveBeenCalledTimes(1);
    // The second salon is never kept: the loop stops at the sign-out.
    expect(keepTakeMock).toHaveBeenCalledTimes(1);
  });

  it('rewrites the ledger entry with the poster only while the tap still owns it', async () => {
    const messaging = await freshMessaging();
    posterMock.poster = new Blob([new Uint8Array(2)], { type: 'image/jpeg' });
    await messaging.sendChatReelTakeTo(take(), ['channel_s1'], salonContext());
    // Owned: the poster's ThumbHash is written into the entry.
    expect(recordEntryMock).toHaveBeenCalledTimes(1);
    recordEntryMock.mockClear();
    startSalonMock.mockClear();
    keptAtTapMock.mockReturnValue(false);
    await messaging.sendChatReelTakeTo(take(), ['channel_s1'], salonContext());
    expect(recordEntryMock).not.toHaveBeenCalled();
    // The take still goes: the guard only protects the ledger from a rewrite of an entry no longer owned.
    expect(startSalonMock).toHaveBeenCalledTimes(1);
  });

  it('a take the device could not keep goes on in memory: the attachment is NOT marked kept, so it says so', async () => {
    const messaging = await freshMessaging();
    keepTakeMock.mockResolvedValue(null);
    await messaging.sendChatReelTakeTo(take(), ['channel_s1'], salonContext());
    expect(startSalonMock).toHaveBeenCalledTimes(1);
    expect((started()[0] as unknown as { alreadyKept: boolean }).alreadyKept).toBe(false);
  });

  it('gives each salon a preparer, uploads as chat-reel, and declares the uploaded file on the post', async () => {
    const messaging = await freshMessaging();
    await messaging.sendChatReelTakeTo(take(), ['channel_s1'], salonContext());
    const { deps, messageId } = started()[0];
    expect(typeof deps.prepareReel).toBe('function');

    const resume = { persist: vi.fn() };
    const prepared = new File([new Uint8Array(4)], 'p.mp4', { type: 'video/mp4' });
    await deps.upload(prepared, {}, resume);
    expect(uploadQueuedMock).toHaveBeenCalledTimes(1);
    // The class (5th argument) is the reel's: swept by age, counted against the chat-reel budget.
    expect(uploadQueuedMock.mock.calls[0][4]).toBe('chat-reel');

    await deps.deliver(new Uint8Array([1]), 'media-9');
    expect(deliverSalonMock.mock.calls[0][0]).toBe(messageId);
    expect(deliverSalonMock.mock.calls[0][4]).toBe('media-9');
  });

  it('one take to a group AND salons: the outbox take is the one of the group, the salons are attachments, one count', async () => {
    const messaging = await freshMessaging();
    const out = await messaging.sendChatReelTakeTo(
      take(),
      ['key-g-1', 'channel_s1', 'channel_s2'],
      salonContext(),
      { takeId: 'take-x', awaitsPublish: true }
    );
    expect(enqueueTakeMock).toHaveBeenCalledTimes(1);
    const [takeRow, sends] = enqueueTakeMock.mock.calls[0] as [OutboxEntry, unknown[]];
    expect(takeRow.id).toBe('take-x');
    expect(sends).toHaveLength(1);
    expect(startSalonMock).toHaveBeenCalledTimes(2);
    expect(out).toEqual({ takeId: 'take-x', queued: 3 });
  });

  it('skips a salon this device does not hold, and writes nothing when none is', async () => {
    const messaging = await freshMessaging();
    const ctx = salonContext();
    expect(await messaging.sendChatReelTakeTo(take(), ['channel_gone'], ctx)).toBeNull();
    expect(startSalonMock).not.toHaveBeenCalled();
    const out = await messaging.sendChatReelTakeTo(take(), ['channel_gone', 'channel_s2'], ctx);
    expect(out?.queued).toBe(1);
  });

  it('a salon whose echo cannot be drawn is its own failure: said, and the others still go', async () => {
    const messaging = await freshMessaging();
    const ctx = salonContext();
    // The first salon leaves the map right after the check, so its echo is never found.
    const real = ctx.conversations.get.bind(ctx.conversations);
    let reads = 0;
    ctx.conversations.get = ((key: string) => {
      if (key === 'channel_s1') reads += 1;
      return reads > 1 && key === 'channel_s1' ? undefined : real(key);
    }) as typeof ctx.conversations.get;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = await messaging.sendChatReelTakeTo(take(), ['channel_s1', 'channel_s2'], ctx);
    expect(out?.queued).toBe(1);
    expect(started().map((i) => i.conversationKey)).toEqual(['channel_s2']);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('reel take NOT queued in salon'),
      expect.anything()
    );
    error.mockRestore();
  });

  it('a take filmed from the camera of a salon is sent at once to that salon, never staged', async () => {
    const messaging = await freshMessaging();
    // After the fresh modules: the mark lives in the instance the composable reads.
    const { markChatReelTake } = await import('$lib/reels/chatReelWriter');
    const ctx = salonContext();
    (ctx as { selectedContact: string }).selectedContact = 'channel_s2';
    const file = take();
    markChatReelTake(file);
    await messaging.handleFilesSelected([file], ctx);
    expect(started().map((i) => i.conversationKey)).toEqual(['channel_s2']);
    expect(messaging.pendingMediaFilesFor('channel_s2')).toEqual([]);
  });

  it('starts nothing for an account that signed out since the tap', async () => {
    const messaging = await freshMessaging();
    const ctx = salonContext();
    const real = ctx.conversations.get.bind(ctx.conversations);
    ctx.conversations.get = ((key: string) => {
      signOut.count += 1;
      return real(key);
    }) as typeof ctx.conversations.get;
    expect(await messaging.sendChatReelTakeTo(take(), ['channel_s1'], ctx)).toBeNull();
    expect(startSalonMock).not.toHaveBeenCalled();
  });
});
