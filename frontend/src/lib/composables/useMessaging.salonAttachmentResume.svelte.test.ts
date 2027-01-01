// @vitest-environment happy-dom
/**
 * A KEPT SALON ATTACHMENT IS DROPPED ONLY WHEN ITS FILE IS PROVEN GONE: a file missing or corrupt
 * cannot be sent (the entry goes, the member is told); any other read failure (the store busy, a
 * transient IndexedDB error) says nothing about the bytes, so the entry stays for the next opening.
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

const h = vi.hoisted(() => ({ read: vi.fn(), toast: vi.fn(), kept: vi.fn() }));
vi.mock('$lib/utils/chat/salonAttachmentBlob', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/chat/salonAttachmentBlob')>()),
  readSalonAttachment: h.read,
  readSalonTakeEntries: h.kept,
}));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: h.toast }));

const { useMessaging } = await import('./useMessaging.svelte');
const { forgetSalonTakeRestore } = await import('$lib/utils/chat/salonTakeRestore');
type MessagingContext = import('./useMessaging.svelte').MessagingContext;
import type { Conversation } from '$lib/types';
import { openSalonSendGate, resetSalonSendGate } from '$lib/utils/graine/salonSendGate';
import { OutboxBlobCorruptError, OutboxBlobMissingError } from '$lib/db/outboxBlob';

const CHANNEL_ID = '12cf41f3-0000-0000-0000-000000000000';
const KEY = `channel_${CHANNEL_ID}`;
const LEDGER = 'canari.salon-unsent-files.me';

function context(): MessagingContext {
  return {
    conversations: new SvelteMap<string, Conversation>([
      [KEY, { id: KEY, name: KEY, messages: [], unreadCount: 0, lastMessageAt: 0 } as never],
    ]),
    userId: 'me',
    selectedContact: KEY,
    selectedNow: () => KEY,
    setSendError: vi.fn(),
    log: vi.fn(),
  } as unknown as MessagingContext;
}

const entries = () => JSON.parse(localStorage.getItem(LEDGER) ?? '[]') as unknown[];

beforeEach(() => {
  localStorage.clear();
  h.read.mockReset();
  h.toast.mockReset();
  h.kept.mockReset().mockResolvedValue([]);
  forgetSalonTakeRestore();
  resetSalonSendGate();
  openSalonSendGate(CHANNEL_ID);
  // Left by a past page life: no owner, so it is proven orphaned.
  localStorage.setItem(
    LEDGER,
    JSON.stringify([
      {
        messageId: 'att-1',
        conversationKey: KEY,
        text: '',
        sentAt: 5,
        attachment: { media: { kind: 1, mimeType: 'image/png', size: 4 }, blobKeyB64: 'k' },
      },
    ])
  );
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe('resuming a kept salon attachment whose file cannot be read', () => {
  it.each([
    ['missing', () => new OutboxBlobMissingError('att-1')],
    ['corrupt', () => new OutboxBlobCorruptError('att-1', new Error('bad tag'))],
  ])('a file %s is dropped, and the member is told', async (_n, make) => {
    h.read.mockRejectedValue(make());
    await useMessaging().resumeUnsentSends(context(), null);
    await vi.waitFor(() => expect(h.toast).toHaveBeenCalledTimes(1));
    expect(entries()).toEqual([]);
  });

  it('any other read failure keeps the entry for the next opening', async () => {
    h.read.mockRejectedValue(new Error('the database is busy'));
    await useMessaging().resumeUnsentSends(context(), null);
    await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(entries()).toHaveLength(1);
    expect(h.toast).not.toHaveBeenCalled();
  });
});

describe('resuming after a kill that lost the ledger', () => {
  it('waits for the blob store restore BEFORE reading the ledger', async () => {
    localStorage.clear();
    const entry = {
      messageId: 'lost-1',
      conversationKey: KEY,
      text: '',
      sentAt: 5,
      attachment: { media: { kind: 1, mimeType: 'image/png', size: 4 }, blobKeyB64: 'k' },
    };
    // A real IndexedDB read answers a task later, never within the caller's own microtasks.
    h.kept.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve([{ id: 'lost-1', meta: JSON.stringify(entry) }]))
        )
    );
    h.read.mockRejectedValue(new Error('the database is busy'));
    await useMessaging().resumeUnsentSends(context(), null);
    await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(1));
    expect(h.read.mock.calls[0][1]).toBe('lost-1');
  });
});
