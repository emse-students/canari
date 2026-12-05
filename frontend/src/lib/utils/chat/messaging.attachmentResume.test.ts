// @vitest-environment happy-dom
/**
 * A KEPT SALON ATTACHMENT LEFT BY A PAST PAGE LIFE IS RESUMED AS A FILE, NEVER SENT AS A TEXT: the
 * ledger entry has an empty `text`, and sending that again would post an empty message.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openSalonSendGate, resetSalonSendGate } from '$lib/utils/graine/salonSendGate';
import { resumeUnsentSalonSends } from './messaging';

const CHANNEL = '9f5c0d0e-0000-0000-0000-000000000000';
const KEY = `channel_${CHANNEL}`;

beforeEach(() => {
  localStorage.clear();
  resetSalonSendGate();
  openSalonSendGate(CHANNEL);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe('resuming a kept salon attachment', () => {
  it('hands the entry to the attachment resume and sends no empty text', async () => {
    // Written by a page life that is gone: no owner, so it is proven orphaned.
    localStorage.setItem(
      'canari.salon-unsent-files.me',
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
    const addMessageToChat = vi.fn();
    const deps = { userId: 'me', log: vi.fn(), addMessageToChat } as never;
    const resume = vi.fn().mockResolvedValue(true);

    const legacy = await resumeUnsentSalonSends('me', () => deps, null, resume);
    await vi.waitFor(() => expect(resume).toHaveBeenCalledTimes(1));

    expect(legacy).toEqual([]);
    expect(resume.mock.calls[0][0]).toMatchObject({ messageId: 'att-1', sentAt: 5 });
    expect(addMessageToChat).not.toHaveBeenCalled();
    // Still in the ledger: only the server's answer, a cancel or a discard clears it.
    expect(JSON.parse(localStorage.getItem('canari.salon-unsent-files.me') ?? '[]')).toHaveLength(
      1
    );
  });
});
