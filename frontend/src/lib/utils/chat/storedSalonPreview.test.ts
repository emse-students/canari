import { describe, expect, it, vi } from 'vitest';
import { readStoredSalonPreview } from './storedSalonPreview';
import type { StoredMessage } from '$lib/db';

const row = (id: string, content: string, at: number): StoredMessage =>
  ({
    id,
    conversationId: 'channel_x',
    senderId: 'other',
    content,
    timestamp: at,
    serverTimestamp: at,
  }) as StoredMessage;

const read = (pages: StoredMessage[] | Error, serverLastMessageAt?: number) =>
  readStoredSalonPreview({
    storage: {
      getMessagesPage: vi.fn(async () => {
        if (pages instanceof Error) throw pages;
        return pages;
      }),
    },
    deviceKeyB64: 'k',
    userId: 'me',
    salonId: 'channel_x',
    serverLastMessageAt,
    log: () => {},
  });

describe('readStoredSalonPreview', () => {
  it('gives the newest stored row when it is as new as the salon', async () => {
    expect(await read([row('a', 'old', 1), row('b', 'latest', 5)], 5)).toBe('latest');
  });
  it('gives it when the server time is unknown', async () => {
    expect(await read([row('b', 'latest', 5)])).toBe('latest');
  });
  it('gives nothing when the copy is older than the salon', async () => {
    expect(await read([row('b', 'latest', 5)], 9)).toBeUndefined();
  });
  it('gives nothing for an empty copy', async () => {
    expect(await read([], 9)).toBeUndefined();
  });
  it('gives nothing, and does not throw, when the store cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await read(new Error('boom'))).toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
