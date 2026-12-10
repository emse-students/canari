import { describe, expect, it, vi } from 'vitest';
import { readStoredSalonPreviewLines } from './storedSalonPreview';
import type { StoredMessage } from '$lib/db';

const row = (id: string, content: string, extra: Partial<StoredMessage> = {}): StoredMessage =>
  ({
    id,
    conversationId: 'channel_x',
    senderId: 'other',
    content,
    timestamp: 1,
    serverTimestamp: 1,
    ...extra,
  }) as StoredMessage;

const read = (pages: StoredMessage[] | Error) =>
  readStoredSalonPreviewLines({
    storage: {
      getMessagesPage: vi.fn(async () => {
        if (pages instanceof Error) throw pages;
        return pages;
      }),
    },
    deviceKeyB64: 'k',
    userId: 'me',
    salonId: 'channel_x',
    log: () => {},
  });

describe('readStoredSalonPreviewLines', () => {
  it('names every stored row by id, so the caller can pick the proven last one', async () => {
    const lines = await read([row('a', 'old'), row('b', 'latest')]);
    expect(lines.get('b')).toBe('latest');
    expect(lines.get('a')).toBe('old');
  });
  it('never offers a stored tombstone', async () => {
    const lines = await read([row('a', 'secret', { isDeleted: true }), row('b', 'kept')]);
    expect(lines.has('a')).toBe(false);
    expect(lines.get('b')).toBe('kept');
  });
  it('offers nothing for an empty copy', async () => {
    expect((await read([])).size).toBe(0);
  });
  it('offers nothing, and does not throw, when the store cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await read(new Error('boom'))).size).toBe(0);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
