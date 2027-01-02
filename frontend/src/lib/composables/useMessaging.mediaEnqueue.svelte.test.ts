/**
 * A DM/GROUP FILE IS QUEUED AT THE TAP, LIKE A TEXT (2026-11-01; `docs/wiki/frontend/modules/chat.md`,
 * "A file is queued at the tap, like a text").
 *
 * `handleSendChat` used to wait for the inbound queue and a membership round trip BEFORE it wrote
 * anything - 18 s on a stalled link with no bubble on screen. The outbox flush already asks both
 * questions before every send, so the file is now read, its placeholder and its outbox entry written
 * together, with no MLS or membership question in between. These cases pin the send side: no
 * barrier, the entry durable at the tap, the order against texts, and what a refused write gives
 * back. What the outbox does with the entry afterwards - the held group, the upload, its failure
 * and its retry, the resume after a kill - is `outbox.test.ts` ("a file queued at the tap").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SvelteMap } from 'svelte/reactivity';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  appendLog: () => {},
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
}));

// The sign-out counter, moved by hand: a sign-out begins by bumping it (`clearAuthCounted`).
const signOut = vi.hoisted(() => ({ count: 0 }));
vi.mock('$lib/stores/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/auth')>()),
  signOutGeneration: () => signOut.count,
}));

const enqueueMock = vi.fn();
/** The queue's own status pass (`applyOutboxPendingStatuses`): what it marks pending is up to a test. */
const applyStatusesMock = vi.fn(async () => {});
vi.mock('$lib/utils/chat/outbox', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/chat/outbox')>();
  return {
    ...actual,
    enqueueOutboxMessage: (...args: unknown[]) => enqueueMock(...args),
    applyOutboxPendingStatuses: () => applyStatusesMock(),
  };
});

await import('./useMessaging.svelte');

type MessagingContext = import('./useMessaging.svelte').MessagingContext;
import type { Conversation } from '$lib/types';
import type { PendingMediaFile } from '$lib/media';
import type { OutboxEntry, StoredMessage } from '$lib/db';
import { parseEnvelope } from '$lib/envelope';
import { OutboxEnqueueError } from '$lib/utils/chat/outbox';
import { OutboxBlobWriteError } from '$lib/db/outboxBlob';
import { IdbConnectionClosedError } from '$lib/db/idbConnection';
import { m } from '$lib/paraglide/messages';
import { flushMacrotask } from '../../test/flush';

const CONVO = 'conversation-key';

function makeContext() {
  const conversations = new SvelteMap<string, Conversation>([
    [
      CONVO,
      {
        id: CONVO,
        name: CONVO,
        messages: [],
        unreadCount: 0,
        lastMessageAt: 0,
        lifecycle: 'active',
      } as never,
    ],
  ]);
  return {
    conversations,
    userId: 'me',
    selectedContact: CONVO,
    // Live, like the page's: a test that moves the selection moves what is on screen.
    selectedNow(this: { selectedContact: string | null }) {
      return this.selectedContact;
    },
    getSendError: vi.fn(() => ''),
    setSendError: vi.fn(),
    log: vi.fn(),
    // NOT ASKED ON THE SEND PATH ANY MORE: a send that reaches it throws, and the case fails.
    ensureMls: vi.fn(() => {
      throw new Error('the send path asked the MLS service');
    }),
  } as unknown as MessagingContext;
}

/** A context whose storage records the pair write of a placeholder and its entry. */
function withStorage(ctx: MessagingContext, pair: (row: StoredMessage, e: OutboxEntry) => void) {
  const saveMessage = vi.fn().mockResolvedValue(undefined);
  Object.assign(ctx, {
    deviceKeyB64: 'device-key',
    saveConversation: vi.fn().mockResolvedValue(undefined),
    storage: {
      saveMessage,
      // An arriving row is written only where none stands; it lands in `saveMessage` here.
      saveMessagesIfAbsent: vi.fn(async (rows: StoredMessage[], key: string) => {
        for (const row of rows) await saveMessage(row, key);
        return new Set(rows.map((row) => row.id));
      }),
      getMessagesByIds: vi.fn(async () => ({ rows: new Map(), unreadable: new Set() })),
      getPendingMutations: vi.fn(async () => ({ entries: [], unreadable: 0 })),
      saveMessageWithOutboxEntry: vi.fn(async (row: StoredMessage, e: OutboxEntry) => pair(row, e)),
      deleteMessage: vi.fn().mockResolvedValue(undefined),
    },
  });
  return ctx;
}

const entryOf = (arrayBuffer: () => Promise<ArrayBuffer>): PendingMediaFile =>
  ({
    file: { name: 'a.pdf', type: 'application/pdf', size: 3, arrayBuffer },
    width: undefined,
    height: undefined,
  }) as unknown as PendingMediaFile;

const pdf = (name: string) => new File(['%PDF'], name, { type: 'application/pdf' });

async function freshMessaging() {
  vi.resetModules();
  const { useMessaging } = await import('./useMessaging.svelte');
  return useMessaging();
}

/** The media enqueues held open until the test settles them; a text enqueue resolves at once. */
function holdMediaEnqueues() {
  const held: { resolve: () => void; reject: (e: unknown) => void }[] = [];
  enqueueMock.mockImplementation((entry?: OutboxEntry) =>
    entry?.kind === 'media'
      ? new Promise<void>((resolve, reject) => held.push({ resolve, reject }))
      : Promise.resolve()
  );
  return held;
}

const queued = () => enqueueMock.mock.calls.map(([e]) => e as OutboxEntry);
const logLines = (ctx: MessagingContext) => vi.mocked(ctx.log).mock.calls.map(([l]) => String(l));

beforeEach(() => {
  enqueueMock.mockReset();
  enqueueMock.mockResolvedValue(undefined);
  // The upload ceiling: asked once when a file is staged, answered generously.
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        ({
          ok: true,
          status: 200,
          json: async () => ({ maxBytes: 50 * 1024 * 1024 }),
        }) as Response
    )
  );
});
afterEach(() => vi.restoreAllMocks());

describe('a file is queued at the tap - no barrier before it', () => {
  it('writes the bubble and the entry without asking the MLS service or the membership', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    await messaging.handleSendChat(ctx, '', { files: [entryOf(async () => new ArrayBuffer(3))] });

    expect(ctx.ensureMls).not.toHaveBeenCalled();
    expect(queued().map((e) => e.kind)).toEqual(['media']);
    expect(ctx.conversations.get(CONVO)!.messages).toHaveLength(1);
    expect(ctx.conversations.get(CONVO)!.messages[0].status).toBe('pending');
    expect(logLines(ctx).some((l) => l.includes('barrier'))).toBe(false);
  });

  it('the bubble is on screen before the queue has answered', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    const held = holdMediaEnqueues();
    const sending = messaging.handleSendChat(ctx, '', {
      files: [entryOf(async () => new ArrayBuffer(3))],
    });
    await vi.waitFor(() => expect(held).toHaveLength(1));

    expect(ctx.conversations.get(CONVO)!.messages).toHaveLength(1);
    held[0].resolve();
    await sending;
  });

  it('a row awaiting re-admission takes the file: the outbox holds it, nothing is refused', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    ctx.conversations.set(CONVO, { ...ctx.conversations.get(CONVO)!, lifecycle: 'pending' });
    await messaging.handleSendChat(ctx, '', { files: [entryOf(async () => new ArrayBuffer(3))] });

    expect(queued().map((e) => e.kind)).toEqual(['media']);
    expect(ctx.conversations.get(CONVO)!.messages).toHaveLength(1);
    expect(vi.mocked(ctx.setSendError).mock.calls.every(([v]) => v === '')).toBe(true);
  });

  it('TAP THEN KILL: the entry is durable beside its placeholder before any upload, bytes and all', async () => {
    const messaging = await freshMessaging();
    const pairs: { row: StoredMessage; entry: OutboxEntry }[] = [];
    const ctx = withStorage(makeContext(), (row, entry) => pairs.push({ row, entry }));
    // The kill: the live queue never answers. What the next launch finds is what was written.
    enqueueMock.mockImplementation(() => new Promise(() => {}));
    void messaging.handleSendChat(ctx, '', {
      files: [entryOf(async () => new Uint8Array([7, 8, 9]).buffer)],
    });
    await vi.waitFor(() => expect(enqueueMock).toHaveBeenCalledOnce());

    expect(pairs).toHaveLength(1);
    const { row, entry } = pairs[0];
    expect(row.id).toBe(entry.id);
    expect(entry.kind).toBe('media');
    expect([...entry.media!.fileBytes!]).toEqual([7, 8, 9]);
    // NO KEY YET: the CEK is generated by the upload (`encryptAndUpload`), on the outbox side.
    expect(entry.media!.uploadedRef).toBeUndefined();
    const placeholder = parseEnvelope(row.content);
    expect(placeholder.kind === 'media' && placeholder.media.mediaId).toBe('');
    // Told it is already on disk, so the queue does not write it twice.
    expect(enqueueMock.mock.calls[0][1]).toEqual({ alreadyDurable: true });
  });

  it('a pair write that failed lets the outbox write its own row, and the bubble stays', async () => {
    const messaging = await freshMessaging();
    const ctx = withStorage(makeContext(), () => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await messaging.handleSendChat(ctx, '', { files: [entryOf(async () => new ArrayBuffer(3))] });

    expect(enqueueMock).toHaveBeenCalledOnce();
    expect(enqueueMock.mock.calls[0][1]).toBeUndefined();
    expect(ctx.conversations.get(CONVO)!.messages).toHaveLength(1);
    expect(logLines(ctx).some((l) => l.includes('NOT written together'))).toBe(true);
  });

  it("a row written beside its placeholder is the queue's even when the live queue refuses it", async () => {
    const messaging = await freshMessaging();
    const ctx = withStorage(makeContext(), () => {});
    await messaging.handleFilesSelected([pdf('a.pdf')], ctx);
    const accused = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The class of the module graph `freshMessaging` just loaded: `instanceof` is the classification.
    const { MessageWrittenError } = await import('$lib/utils/chat/messageWrittenError');
    enqueueMock.mockImplementation(async (e: OutboxEntry) => {
      throw new MessageWrittenError(e.id, new OutboxEnqueueError('no active outbox controller'));
    });
    await messaging.handleSendChat(ctx, '');

    // Neither withdrawn nor re-staged: a second Send would post it twice.
    expect(ctx.conversations.get(CONVO)!.messages).toHaveLength(1);
    expect(messaging.pendingMediaFilesFor(CONVO)).toEqual([]);
    expect(ctx.setSendError).not.toHaveBeenCalledWith(m.chat_media_send_error_generic());
    expect(accused).toHaveBeenCalled();
    // And the in-app log says it too, where a member's report is read.
    expect(logLines(ctx).some((l) => l.includes('durable, the live queue refused it'))).toBe(true);
  });

  it("an entry SQLite wrote without its placeholder row is the queue's: told durable, never given back", async () => {
    const messaging = await freshMessaging();
    // The class of the module graph `freshMessaging` just loaded: `instanceof` is the classification.
    const { OutboxEntryWrittenAloneError } = await import('$lib/utils/chat/messageWrittenError');
    const ctx = withStorage(makeContext(), (row) => {
      throw new OutboxEntryWrittenAloneError(row.id, new Error('disk full on the messages table'));
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await messaging.handleFilesSelected([pdf('a.pdf')], ctx);
    await messaging.handleSendChat(ctx, '');

    // Not written a second time (a second blob in its slot), not re-staged (a duplicate).
    expect(enqueueMock).toHaveBeenCalledOnce();
    expect(enqueueMock.mock.calls[0][1]).toEqual({ alreadyDurable: true });
    expect(messaging.pendingMediaFilesFor(CONVO)).toEqual([]);
    expect(logLines(ctx).some((l) => l.includes('written WITHOUT its placeholder row'))).toBe(true);
  });

  it('a deleted conversation refuses the file, gives it back and says why', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    ctx.conversations.set(CONVO, { ...ctx.conversations.get(CONVO)!, lifecycle: 'removed' });
    await messaging.handleFilesSelected([pdf('a.pdf')], ctx);

    // FALSE: the composer gives back the caption it cleared at the tap (MainChatPage).
    expect(await messaging.handleSendChat(ctx, 'the caption')).toBe(false);

    expect(enqueueMock).not.toHaveBeenCalled();
    expect(ctx.conversations.get(CONVO)!.messages).toHaveLength(0);
    expect(messaging.pendingMediaFilesFor(CONVO).map((e) => e.file.name)).toEqual(['a.pdf']);
    expect(ctx.setSendError).toHaveBeenCalledWith(m.chat_conversation_deleted_message());
  });

  it('a voice note into a deleted conversation is not re-staged, and the log says so', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    ctx.conversations.set(CONVO, { ...ctx.conversations.get(CONVO)!, lifecycle: 'removed' });

    expect(
      await messaging.handleSendChat(ctx, '', { files: [entryOf(async () => new ArrayBuffer(3))] })
    ).toBe(false);

    expect(messaging.pendingMediaFilesFor(CONVO)).toEqual([]);
    expect(ctx.setSendError).toHaveBeenCalledWith(m.chat_conversation_deleted_message());
    expect(logLines(ctx).some((l) => l.includes('NOT re-staged (a voice note'))).toBe(true);
  });
});

describe('a file keeps its place among the texts sent around it', () => {
  // A clock that only moves forward, a second per reading: the order is the taps', never a race of
  // two readings inside one millisecond.
  beforeEach(() => {
    let now = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000));
  });

  it('a text before the file and a text after it are dated around it, in tap order', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    await messaging.handleSendChat(ctx, 'before');
    await messaging.handleFilesSelected([pdf('a.pdf')], ctx);
    await messaging.handleSendChat(ctx, '');
    await messaging.handleSendChat(ctx, 'after');

    const order = [...queued()].sort((a, b) => a.sentAt - b.sentAt);
    expect(order.map((e) => e.text ?? e.kind)).toEqual(['before', 'media', 'after']);
  });

  it('a text typed while the file is still being written is dated after EVERY file of the tap', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    const held = holdMediaEnqueues();
    await messaging.handleFilesSelected([pdf('one.pdf'), pdf('two.pdf')], ctx);

    const sending = messaging.handleSendChat(ctx, '');
    await vi.waitFor(() => expect(held).toHaveLength(1));
    // The first file's write is still running; the member sends a text.
    await messaging.handleSendChat(ctx, 'typed meanwhile');
    held[0].resolve();
    await vi.waitFor(() => expect(held).toHaveLength(2));
    held[1].resolve();
    await sending;

    const order = [...queued()].sort((a, b) => a.sentAt - b.sentAt);
    expect(order.map((e) => e.text ?? e.media?.fileName)).toEqual([
      'one.pdf',
      'two.pdf',
      'typed meanwhile',
    ]);
  });
});

describe('an attachment the queue cannot take', () => {
  it('a file that cannot be read writes no placeholder and is re-staged', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    const file = entryOf(async () => {
      throw new DOMException('gone', 'NotReadableError');
    });
    await messaging.handleSendChat(ctx, '', { files: [file] });
    expect(ctx.conversations.get(CONVO)!.messages).toHaveLength(0);
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(messaging.pendingMediaFilesFor(CONVO)).toEqual([file]);
  });

  it('a refused enqueue withdraws the placeholder, re-stages the file and says so', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    enqueueMock.mockImplementation(async (entry?: { kind: string }) => {
      if (entry?.kind !== 'media') return;
      throw new OutboxEnqueueError('the durable write failed');
    });
    const file = entryOf(async () => new ArrayBuffer(3));
    await messaging.handleSendChat(ctx, '', { files: [file] });
    expect(enqueueMock).toHaveBeenCalledOnce();
    expect(ctx.conversations.get(CONVO)!.messages).toHaveLength(0);
    expect(messaging.pendingMediaFilesFor(CONVO)).toEqual([file]);
    expect(ctx.setSendError).toHaveBeenCalledWith(m.chat_media_send_error_generic());
    expect(logLines(ctx).some((l) => l.includes('not queued, withdrawing its placeholder'))).toBe(
      true
    );
  });

  it('a refusal caused by a closed storage connection says the storage is the fault', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    enqueueMock.mockImplementation(async (entry?: { kind: string }) => {
      if (entry?.kind !== 'media') return;
      throw new OutboxEnqueueError(
        'the durable write failed',
        new OutboxBlobWriteError(
          'm1',
          new IdbConnectionClosedError('canari-outbox', 'closed-again', null)
        )
      );
    });
    const file = entryOf(async () => new ArrayBuffer(3));
    await messaging.handleSendChat(ctx, '', { files: [file] });
    expect(messaging.pendingMediaFilesFor(CONVO)).toEqual([file]);
    expect(ctx.setSendError).toHaveBeenCalledWith(m.chat_media_send_error_storage_closed());
    expect(ctx.setSendError).not.toHaveBeenCalledWith(m.chat_media_send_error_generic());
  });

  it('a storage server lost during the write says to try again, not to restart', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    enqueueMock.mockImplementation(async (entry?: { kind: string }) => {
      if (entry?.kind !== 'media') return;
      throw new OutboxEnqueueError(
        'the durable write failed',
        new OutboxBlobWriteError(
          'm1',
          new IdbConnectionClosedError('canari-outbox', 'server-lost', null)
        )
      );
    });
    const file = entryOf(async () => new ArrayBuffer(3));
    await messaging.handleSendChat(ctx, '', { files: [file] });
    expect(messaging.pendingMediaFilesFor(CONVO)).toEqual([file]);
    expect(ctx.setSendError).toHaveBeenCalledWith(m.chat_media_send_error_storage_lost());
    expect(ctx.setSendError).not.toHaveBeenCalledWith(m.chat_media_send_error_storage_closed());
  });

  it('a queued attachment keeps its placeholder', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    await messaging.handleSendChat(ctx, '', {
      files: [entryOf(async () => new ArrayBuffer(3))],
    });
    expect(ctx.conversations.get(CONVO)!.messages).toHaveLength(1);
  });
});

/**
 * P1 of 1.8.1: every in-app pick on one Android phone was queued with ZERO bytes - the picker's
 * `File` is a view of another app's `content://` URI, read only at the Send tap - while the share
 * sheet, which copies its files at once, sent the same day. The bytes are read AT THE PICK now
 * (`ownPickedFile`), a file with none is refused there and said, and the send proves the bytes are
 * there before anything is written.
 */
describe('a picked file is read at the pick, and one with no byte is never queued', () => {
  /** A picker's view: reports `reported` bytes, reads back what `read` answers, call after call. */
  const view = (reported: number, read: () => Promise<ArrayBuffer>, name = 'IMG.pdf') => {
    const file = new File([new Uint8Array(reported)], name, { type: 'application/pdf' });
    Object.defineProperty(file, 'arrayBuffer', { value: read });
    return file;
  };

  it('the staged file owns the bytes read at the pick: a view that reads empty at the Send no longer matters', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    let reads = 0;
    const picked = view(4, async () => {
      reads += 1;
      return reads === 1 ? new Uint8Array([1, 2, 3, 4]).buffer : new ArrayBuffer(0);
    });
    await messaging.handleFilesSelected([picked], ctx);
    const staged = messaging.pendingMediaFilesFor(CONVO);
    expect(staged).toHaveLength(1);
    expect(staged[0].file).not.toBe(picked);
    await messaging.handleSendChat(ctx, '');
    expect(reads).toBe(1);
    const entry = queued().find((e) => e.kind === 'media')!;
    expect(Array.from(entry.media!.fileBytes!)).toEqual([1, 2, 3, 4]);
  });

  it('a pick that reads EMPTY is refused at the pick, said, and never staged nor queued', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await messaging.handleFilesSelected([view(305207, async () => new ArrayBuffer(0))], ctx);
    expect(messaging.pendingMediaFilesFor(CONVO)).toEqual([]);
    expect(ctx.setSendError).toHaveBeenCalledWith(m.chat_media_unreadable());
    expect(logLines(ctx).some((l) => l.includes('refused a picked') && l.includes('empty'))).toBe(
      true
    );
    expect(enqueueMock).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('a pick the Android copy refused for its SIZE is said as too large, not as unreadable', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    // Imported AFTER freshMessaging: the registry was reset, so this is the module the code reads.
    const { pickCopy } = await import('$lib/utils/chat/pickCopyState.svelte');
    pickCopy.apply({ phase: 'refused', reason: 'too-large', name: 'BIG.pdf', limitMb: 200 });
    await messaging.handleFilesSelected([view(0, async () => new ArrayBuffer(0), 'BIG.pdf')], ctx);
    expect(messaging.pendingMediaFilesFor(CONVO)).toEqual([]);
    expect(ctx.setSendError).toHaveBeenCalledWith(m.chat_media_pick_too_large({ limit: 200 }));
    expect(ctx.setSendError).not.toHaveBeenCalledWith(m.chat_media_unreadable());
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it('a successful pick clears the previous refusal notice, but a refusal of the same pick stays', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    vi.mocked(ctx.getSendError).mockReturnValue(m.image_not_cleanable());
    await messaging.handleFilesSelected([view(3, async () => new ArrayBuffer(3), 'a.png')], ctx);
    expect(ctx.setSendError).toHaveBeenCalledWith('');

    const ctx2 = makeContext();
    vi.mocked(ctx2.getSendError).mockReturnValue(m.image_not_cleanable());
    await messaging.handleFilesSelected(
      [
        view(3, async () => new ArrayBuffer(3), 'b.png'),
        view(0, async () => new ArrayBuffer(0), 'c.png'),
      ],
      ctx2
    );
    expect(ctx2.setSendError).toHaveBeenCalledWith(m.chat_media_unreadable());
    expect(ctx2.setSendError).not.toHaveBeenCalledWith('');
  });

  it('a pick whose read THROWS is refused the same way, and the others of the pick are staged', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const denied = view(10, () => Promise.reject(new DOMException('lapsed', 'NotReadableError')));
    await messaging.handleFilesSelected([denied, pdf('ok.pdf')], ctx);
    const staged = messaging.pendingMediaFilesFor(CONVO);
    expect(staged.map((p) => p.file.name)).toEqual(['ok.pdf']);
    expect(ctx.setSendError).toHaveBeenCalledWith(m.chat_media_unreadable());
    errorSpy.mockRestore();
  });

  it('a staged file that reads EMPTY at the send writes nothing, is NOT given back, and is said', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await messaging.handleSendChat(ctx, '', { files: [entryOf(async () => new ArrayBuffer(0))] });
    expect(ctx.conversations.get(CONVO)!.messages).toHaveLength(0);
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(messaging.pendingMediaFilesFor(CONVO)).toEqual([]);
    expect(ctx.setSendError).toHaveBeenCalledWith(m.chat_media_unreadable());
    errorSpy.mockRestore();
  });
});

describe('the staging belongs to ONE conversation and ONE account', () => {
  it('a sign-out DURING the preparation stages nothing (a shared file never reaches the next account)', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    let signedIn = true;
    // The preparation is where the seconds go; the member signs out inside it.
    const stillWanted = vi.fn(() => signedIn);
    const staging = messaging.handleFilesSelected([pdf('a.pdf')], ctx, { stillWanted });
    signedIn = false;
    await staging;
    expect(stillWanted).toHaveBeenCalled();
    expect(messaging.pendingMediaFilesFor(CONVO)).toHaveLength(0);
  });

  it('a photo staged in A, Send in B posts nothing of A', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    await messaging.handleFilesSelected([pdf('a.pdf')], ctx);
    expect(messaging.pendingMediaFilesFor(CONVO)).toHaveLength(1);

    (ctx as { selectedContact: string | null }).selectedContact = 'conversation-b';
    await messaging.handleSendChat(ctx, 'hello B');

    const sendLine = logLines(ctx).find((l) => l.startsWith('[SEND] handleSendChat'));
    expect(sendLine).toMatch(/files=0$/);
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(messaging.pendingMediaFilesFor(CONVO)).toHaveLength(1);
  });

  it('a file staged in the same conversation DURING a send stays for the next one', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    const held = holdMediaEnqueues();
    await messaging.handleFilesSelected([pdf('first.pdf')], ctx);

    const sending = messaging.handleSendChat(ctx, '');
    await vi.waitFor(() => expect(held).toHaveLength(1));
    await messaging.handleFilesSelected([pdf('second.pdf')], ctx);
    held[0].resolve();
    await sending;

    expect(messaging.pendingMediaFilesFor(CONVO).map((e) => e.file.name)).toEqual(['second.pdf']);
  });

  // REPRO 2026-10-31: one staged video, Send tapped 13 times while the first tap was held for 18 s,
  // and 13 copies went out, each under a new message id.
  it('Send tapped again while the first send writes queues the staged file ONCE', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    const held = holdMediaEnqueues();
    await messaging.handleFilesSelected([pdf('a.pdf')], ctx);

    const taps = [1, 2, 3].map(() => messaging.handleSendChat(ctx, ''));
    await flushMacrotask();
    expect(messaging.pendingMediaFilesFor(CONVO)).toHaveLength(0);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    held[0].resolve();
    await Promise.all(taps);

    expect(queued().filter((e) => e.kind === 'media')).toHaveLength(1);
    expect(ctx.conversations.get(CONVO)!.messages).toHaveLength(1);
    expect(logLines(ctx).filter((l) => l === '[SEND] Abort: no text and no file')).toHaveLength(2);
  });

  it('a refused file goes back to ITS place: before a file staged during its write', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    const held = holdMediaEnqueues();
    await messaging.handleFilesSelected([pdf('first.pdf')], ctx);

    const sending = messaging.handleSendChat(ctx, '');
    await vi.waitFor(() => expect(held).toHaveLength(1));
    await messaging.handleFilesSelected([pdf('second.pdf')], ctx);
    held[0].reject(new OutboxEnqueueError('the durable write failed'));
    await sending;

    expect(messaging.pendingMediaFilesFor(CONVO).map((e) => e.file.name)).toEqual([
      'first.pdf',
      'second.pdf',
    ]);
  });

  it('two refused sends leave the staging in staging order', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    const held = holdMediaEnqueues();
    await messaging.handleFilesSelected([pdf('first.pdf')], ctx);
    const one = messaging.handleSendChat(ctx, '');
    await vi.waitFor(() => expect(held).toHaveLength(1));
    await messaging.handleFilesSelected([pdf('second.pdf')], ctx);
    const two = messaging.handleSendChat(ctx, '');
    await vi.waitFor(() => expect(held).toHaveLength(2));

    // The first send's refusal lands first, so the second send's file returns to a staging that
    // already holds an OLDER file: prepending it would put second.pdf ahead of first.pdf.
    held[0].reject(new OutboxEnqueueError('the durable write failed'));
    await one;
    held[1].reject(new OutboxEnqueueError('the durable write failed'));
    await two;

    expect(messaging.pendingMediaFilesFor(CONVO).map((e) => e.file.name)).toEqual([
      'first.pdf',
      'second.pdf',
    ]);
  });

  it('a refusal after the member moved on is said there as dropped', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    const held = holdMediaEnqueues();
    await messaging.handleFilesSelected([pdf('a.pdf')], ctx);

    const sending = messaging.handleSendChat(ctx, '');
    await vi.waitFor(() => expect(held).toHaveLength(1));
    (ctx as { selectedContact: string | null }).selectedContact = 'conversation-b';
    held[0].reject(new OutboxEnqueueError('the durable write failed'));
    await sending;

    expect(ctx.setSendError).toHaveBeenCalledWith(
      m.chat_media_dropped_other_conversation({ cause: m.chat_media_send_error_generic() })
    );
    expect(messaging.pendingMediaFilesFor(CONVO)).toEqual([]);
  });

  it('a sign-out during the write neither re-stages nor says anything', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    const held = holdMediaEnqueues();
    await messaging.handleFilesSelected([pdf('a.pdf')], ctx);

    const sending = messaging.handleSendChat(ctx, 'caption');
    await vi.waitFor(() => expect(held).toHaveLength(1));
    signOut.count++;
    messaging.forgetAccount(vi.fn());
    held[0].reject(new OutboxEnqueueError('the durable write failed'));
    await sending;

    expect(messaging.pendingMediaFilesFor(CONVO)).toEqual([]);
    expect(ctx.setSendError).not.toHaveBeenCalledWith(m.chat_media_send_error_generic());
    // The caption is not sealed for whoever signs in next either.
    expect(queued().some((e) => e.kind === 'text')).toBe(false);
    expect(logLines(ctx).some((l) => l.includes('signed out since the tap'))).toBe(true);
  });

  // A SIGN-OUT INSIDE THE READ OR THE PAIR WRITE: `enqueueOutboxMessage` reaches the module's ACTIVE
  // controller, which by then is the NEXT account's - and it would send this file as itself.
  it('a sign-out during the file read hands nothing to the next account', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    let read!: (b: ArrayBuffer) => void;
    const sending = messaging.handleSendChat(ctx, '', {
      files: [entryOf(() => new Promise<ArrayBuffer>((r) => (read = r)))],
    });
    await vi.waitFor(() => expect(read).toBeTypeOf('function'));
    signOut.count++;
    messaging.forgetAccount(vi.fn());
    read(new ArrayBuffer(3));
    await sending;

    expect(enqueueMock).not.toHaveBeenCalled();
    expect(ctx.conversations.get(CONVO)!.messages).toHaveLength(0);
    expect(logLines(ctx).some((l) => l.includes('dropped before its write: signed out'))).toBe(
      true
    );
  });

  it('a sign-out during the pair write hands nothing to the next account', async () => {
    const messaging = await freshMessaging();
    let written!: () => void;
    const ctx = withStorage(makeContext(), () => {});
    (
      ctx.storage as unknown as { saveMessageWithOutboxEntry: () => Promise<void> }
    ).saveMessageWithOutboxEntry = () => new Promise<void>((r) => (written = r));
    const sending = messaging.handleSendChat(ctx, 'caption', {
      files: [entryOf(async () => new ArrayBuffer(3))],
    });
    await vi.waitFor(() => expect(written).toBeTypeOf('function'));
    signOut.count++;
    messaging.forgetAccount(vi.fn());
    written();
    await sending;

    // Neither the file nor its caption reaches the queue the next account now owns.
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(logLines(ctx).some((l) => l.includes('not handed to the queue: signed out'))).toBe(true);
  });

  it('a refused file takes its caption back with it: no caption is sent alone', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    enqueueMock.mockImplementation(async (entry?: { kind: string }) => {
      if (entry?.kind === 'media') throw new OutboxEnqueueError('the durable write failed');
    });
    await messaging.handleFilesSelected([pdf('a.pdf')], ctx);

    // FALSE: the composer gives the caption back to the draft, beside the re-staged file.
    expect(await messaging.handleSendChat(ctx, 'the caption')).toBe(false);

    expect(queued().some((e) => e.kind === 'text')).toBe(false);
    expect(messaging.pendingMediaFilesFor(CONVO).map((e) => e.file.name)).toEqual(['a.pdf']);
  });

  it('a sign-out forgets every staged file and armed reply', async () => {
    const messaging = await freshMessaging();
    const ctx = makeContext();
    await messaging.handleFilesSelected([pdf('a.pdf')], ctx);
    messaging.handleReply(CONVO, { id: 'm1' } as never);

    messaging.forgetAccount(vi.fn());

    expect(messaging.pendingMediaFilesFor(CONVO)).toEqual([]);
    expect(messaging.replyFor(CONVO)).toBeNull();
  });
});

/**
 * A CONVERSATION THAT LEFT THE MAP IS NOT AN ORPHAN TO BUFFER A SEND FOR (re-review of #2874). The
 * orphan buffer replays through `addMessageToChat`: a send buffered there with its outbox entry was
 * written - and SENT - a second time at the replay, and the buffer outlived a sign-out.
 */
describe('a send whose conversation left the map, and the orphan buffer', () => {
  const ownEntry = (id: string): OutboxEntry =>
    ({
      id,
      conversationId: CONVO,
      sentAt: 1,
      kind: 'text',
      content: 'x',
      status: 'pending',
      attempts: 0,
      createdAt: 1,
    }) as unknown as OutboxEntry;

  it('a conversation gone during the file read: the file is dropped and the MEMBER is told', async () => {
    const messaging = await freshMessaging();
    const pair = vi.fn();
    const ctx = withStorage(makeContext(), pair);
    let read!: (b: ArrayBuffer) => void;
    const sending = messaging.handleSendChat(ctx, 'caption', {
      files: [entryOf(() => new Promise<ArrayBuffer>((r) => (read = r)))],
    });
    await vi.waitFor(() => expect(read).toBeTypeOf('function'));
    ctx.conversations.delete(CONVO);
    read(new ArrayBuffer(3));

    // FALSE: nothing went out, so the composer gives the caption back - neither is lost silently.
    expect(await sending).toBe(false);
    expect(ctx.setSendError).toHaveBeenCalledWith(m.chat_media_conversation_gone());
    expect(pair).not.toHaveBeenCalled();
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(logLines(ctx).some((l) => l.includes('left the conversation list since the tap'))).toBe(
      true
    );
    expect(logLines(ctx).some((l) => l.includes('caption not sent: the conversation left'))).toBe(
      true
    );
  });

  // Review of #3992: gone AFTER the caller's check, at the write itself - the refusal is its own type,
  // and the caller must not hand the file to the queue the way it does a failed pair write.
  it('a conversation gone at the pair write: nothing queued, and the MEMBER is told', async () => {
    const messaging = await freshMessaging();
    const pair = vi.fn();
    const ctx = withStorage(makeContext(), pair);
    // The echo's render sets the row; the removal lands right after it, before the write.
    const set = ctx.conversations.set.bind(ctx.conversations);
    vi.spyOn(ctx.conversations, 'set').mockImplementationOnce((key, value) => {
      const out = set(key, value);
      ctx.conversations.delete(CONVO);
      return out;
    });

    expect(
      await messaging.handleSendChat(ctx, 'caption', {
        files: [entryOf(async () => new ArrayBuffer(3))],
      })
    ).toBe(false);

    expect(pair).not.toHaveBeenCalled();
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(ctx.setSendError).toHaveBeenCalledWith(m.chat_media_conversation_gone());
    expect(logLines(ctx).some((l) => l.includes('refused at its write'))).toBe(true);
  });

  it('a DM re-keyed by a duplicate-group merge during the file read: the file follows it', async () => {
    const messaging = await freshMessaging();
    const pairs: Array<{ row: StoredMessage; entry: OutboxEntry }> = [];
    const ctx = withStorage(makeContext(), (row, entry) => pairs.push({ row, entry }));
    const tapped = ctx.conversations.get(CONVO)!;
    ctx.conversations.set(CONVO, {
      ...tapped,
      conversationType: 'direct',
      directPeerId: 'peer',
    } as never);
    let read!: (b: ArrayBuffer) => void;
    const sending = messaging.handleSendChat(ctx, '', {
      files: [entryOf(() => new Promise<ArrayBuffer>((r) => (read = r)))],
    });
    await vi.waitFor(() => expect(read).toBeTypeOf('function'));
    // What `setupMessageHandler` does on the Welcome of a duplicate DM group: the row MOVES.
    const moved = { ...ctx.conversations.get(CONVO)!, id: 'joined-group' };
    ctx.conversations.delete(CONVO);
    ctx.conversations.set('joined-group', moved);
    read(new ArrayBuffer(3));
    await sending;

    expect(pairs).toHaveLength(1);
    expect(pairs[0].row.conversationId).toBe('joined-group');
    expect(pairs[0].entry.conversationId).toBe('joined-group');
    expect(queued().map((e) => e.conversationId)).toEqual(['joined-group']);
    expect(ctx.conversations.get('joined-group')!.messages).toHaveLength(1);
    expect(ctx.setSendError).not.toHaveBeenCalledWith(m.chat_media_conversation_gone());
    expect(logLines(ctx).some((l) => l.includes('the file follows it'))).toBe(true);
  });

  it('an own send buffered as an orphan is replayed WITHOUT its outbox entry', async () => {
    const messaging = await freshMessaging();
    const pair = vi.fn();
    const ctx = withStorage(makeContext(), pair);
    const conversation = ctx.conversations.get(CONVO)!;
    ctx.conversations.delete(CONVO);
    const onPairWritten = vi.fn();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warns = vi.spyOn(console, 'warn').mockImplementation(() => {});

    applyStatusesMock.mockClear();
    await messaging.addMessageToChat('me', 'x', CONVO, ctx, {
      messageId: 'own-1',
      status: 'pending',
      outboxEntry: ownEntry('own-1'),
      onPairWritten,
    });
    ctx.conversations.set(CONVO, conversation);
    messaging.drainOrphanMessages(CONVO, ctx);
    await flushMacrotask();

    // THE TAP'S `pending` IS NOT REPLAYED: the queue's own pass sets it, from the durable queue,
    // once the row is back - the queue already sent this one, so it is not marked.
    expect(ctx.conversations.get(CONVO)!.messages[0].status).toBeUndefined();
    expect(applyStatusesMock).toHaveBeenCalledTimes(1);

    // The replay keeps the message, as a plain row; the queue alone owns the send.
    expect(pair).not.toHaveBeenCalled();
    expect(onPairWritten).not.toHaveBeenCalled();
    expect(ctx.storage!.saveMessage).toHaveBeenCalledTimes(1);
    expect(ctx.conversations.get(CONVO)!.messages.map((x) => x.id)).toEqual(['own-1']);
    expect(errors.mock.calls.some(([l]) => String(l).includes('WITHOUT its outbox entry'))).toBe(
      true
    );
    errors.mockRestore();
    warns.mockRestore();
  });

  it('a sign-out forgets the orphan buffer: nothing is replayed under the next account', async () => {
    const messaging = await freshMessaging();
    const ctx = withStorage(makeContext(), vi.fn());
    const conversation = ctx.conversations.get(CONVO)!;
    ctx.conversations.delete(CONVO);
    const warns = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await messaging.addMessageToChat('peer', 'hello', CONVO, ctx, { messageId: 'in-1' });
    signOut.count++;
    messaging.forgetAccount(vi.fn());
    ctx.conversations.set(CONVO, conversation);
    messaging.drainOrphanMessages(CONVO, ctx);
    await flushMacrotask();

    expect(ctx.storage!.saveMessage).not.toHaveBeenCalled();
    expect(ctx.conversations.get(CONVO)!.messages).toHaveLength(0);
    warns.mockRestore();
  });
});

describe('a send into a row typed "Mes notes" needs its MLS tree to say so', () => {
  function selfContext(tree: { leaves: string[]; held: boolean; unreadable?: boolean }) {
    const ctx = withStorage(makeContext(), () => {});
    ctx.conversations.set(CONVO, {
      ...ctx.conversations.get(CONVO)!,
      conversationType: 'self',
    } as never);
    (ctx as never as { storage: Record<string, unknown> }).storage.saveConversation = vi.fn(
      async () => {}
    );
    const mls = {
      getLocalGroups: () => (tree.held ? [CONVO] : []),
      getGroupMemberIdentities: vi.fn(async () => {
        if (tree.unreadable) throw new Error('state not loaded');
        return tree.leaves;
      }),
    };
    (ctx as unknown as { ensureMls: () => unknown }).ensureMls = () => mls;
    return ctx;
  }
  const quiet = () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  };

  it('refuses a text and a file when the tree holds anyone else, writes nothing, and saves the demotion', async () => {
    quiet();
    const messaging = await freshMessaging();
    for (const files of [undefined, [entryOf(async () => new ArrayBuffer(3))]]) {
      enqueueMock.mockClear();
      const ctx = selfContext({ leaves: ['me:a', 'other:b'], held: true });
      await messaging.handleSendChat(
        ctx,
        files ? '' : 'private words',
        files ? { files } : undefined
      );
      expect(enqueueMock).not.toHaveBeenCalled();
      expect(vi.mocked(ctx.setSendError)).toHaveBeenCalledWith(m.chat_send_error_generic());
      expect(ctx.conversations.get(CONVO)!.messages).toHaveLength(0);
      expect(ctx.conversations.get(CONVO)!.conversationType).toBe('group');
      expect(
        vi.mocked(
          (ctx as never as { storage: { saveConversation: () => void } }).storage.saveConversation
        )
      ).toHaveBeenCalled();
    }
  });

  it('refuses a text and a file into a group this device does not hold yet, without demoting it', async () => {
    quiet();
    const messaging = await freshMessaging();
    for (const files of [undefined, [entryOf(async () => new ArrayBuffer(3))]]) {
      enqueueMock.mockClear();
      const ctx = selfContext({ leaves: ['me:a'], held: false });
      await messaging.handleSendChat(
        ctx,
        files ? '' : 'private words',
        files ? { files } : undefined
      );
      expect(enqueueMock).not.toHaveBeenCalled();
      // Not a failure: the group is still arriving from the other device, and the screen says so.
      expect(vi.mocked(ctx.setSendError)).toHaveBeenCalledWith(m.conversation_self_arriving());
      expect(ctx.conversations.get(CONVO)!.messages).toHaveLength(0);
      expect(ctx.conversations.get(CONVO)!.conversationType).toBe('self');
    }
  });

  it('refuses a send while the tree cannot be read, without demoting or saving the row', async () => {
    quiet();
    const messaging = await freshMessaging();
    enqueueMock.mockClear();
    const ctx = selfContext({ leaves: [], held: true, unreadable: true });
    await messaging.handleSendChat(ctx, 'private words');
    expect(enqueueMock).not.toHaveBeenCalled();
    // Held but its tree throws: the screen says it cannot be read now, not that it is arriving.
    expect(vi.mocked(ctx.setSendError)).toHaveBeenCalledWith(m.conversation_self_unreadable());
    expect(ctx.conversations.get(CONVO)!.conversationType).toBe('self');
    expect(
      vi.mocked(
        (ctx as never as { storage: { saveConversation: () => void } }).storage.saveConversation
      )
    ).not.toHaveBeenCalled();
  });
});
