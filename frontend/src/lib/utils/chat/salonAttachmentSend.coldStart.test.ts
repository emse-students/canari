// @vitest-environment happy-dom
/**
 * COLD START OF A KEPT SALON TAKE (RC-8 step 4, Mi 9T, 2027-01-01): a force-stop 0.3 s, 0.9 s and 3 s
 * after the tap lost the take while a kill at 12 s kept it - the `localStorage` ledger commits
 * asynchronously (seconds) and the kill discards the write. The entry is therefore ALSO committed with
 * the blob in one strict IndexedDB transaction, and the next boot puts it back BEFORE the resume.
 * REAL blob store (fake-indexeddb) and REAL ledger here: only the process kill is simulated, by
 * wiping `localStorage` and the page life's memory.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { OutboxBlobStore } from '$lib/db/outboxBlob';
import {
  forgetSalonAttachments,
  keepSalonTakeAtTap,
  restoreSalonTakesFromBlobStore,
  type SalonTakeEntryInput,
} from './salonAttachmentSend';
import { dropSalonAttachment } from './salonAttachmentBlob';
import { takeOrphanedSalonTexts } from './salonUnsent';

const USER = 'cold-user';
const KEY = 'channel_c1';
const file = new File([new Uint8Array([1, 2, 3, 4])], 'take.mp4', { type: 'video/mp4' });
const media = {
  kind: 1,
  mimeType: 'video/mp4',
  size: 4,
  fileName: 'take.mp4',
  prepare: 'chat-reel',
} as unknown as SalonTakeEntryInput['media'];

const ledger = () =>
  JSON.parse(localStorage.getItem(ACCOUNT_KEY.salonUnsentFiles(USER)) ?? '[]') as Array<{
    messageId: string;
    attachment?: { blobId?: string };
  }>;

const take = (id: string) => ({
  userId: USER,
  messageId: id,
  conversationKey: KEY,
  sentAt: 9,
  file,
  media,
  log: vi.fn(),
});

/** A process kill: the ledger's `localStorage` write never reached disk, and the page life is gone. */
function kill(): void {
  localStorage.clear();
  forgetSalonAttachments();
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  const store = new OutboxBlobStore(USER);
  await store.clear();
  await store.close();
  vi.restoreAllMocks();
});

describe('a kept take after a kill that lost the localStorage ledger', () => {
  it('is restored from the blob store and taken by the resume exactly once', async () => {
    expect(await keepSalonTakeAtTap(take('cold-1'))).not.toBeNull();
    kill();
    expect(ledger()).toEqual([]);

    expect(await restoreSalonTakesFromBlobStore(USER, vi.fn())).toBe(1);
    expect(ledger().map((e) => e.messageId)).toEqual(['cold-1']);
    // A second boot step changes nothing (idempotent): the ledger already owns it.
    expect(await restoreSalonTakesFromBlobStore(USER, vi.fn())).toBe(0);

    // The resume's own read: the writer (a past page life, nothing live now) is dead, so it is taken...
    const first = await takeOrphanedSalonTexts(USER, null, new Set());
    expect(first.map((e) => e.messageId)).toEqual(['cold-1']);
    // ...and only once.
    expect(await takeOrphanedSalonTexts(USER, null, new Set())).toEqual([]);
  });

  it('puts the PREPARED file back, not the raw take, when both are kept', async () => {
    await keepSalonTakeAtTap(take('cold-2'));
    // The prepared file, kept under the fresh id the ledger entry then names.
    const { keepSalonAttachment } = await import('./salonAttachmentBlob');
    const { salonTakeEntryOf } = await import('./salonAttachmentSend');
    const input = { ...take('cold-2'), blobId: 'cold-2:p', media: { ...media, size: 2 } };
    await keepSalonAttachment(USER, 'cold-2:p', file, (k) =>
      JSON.stringify(salonTakeEntryOf(input, k))
    );
    kill();
    expect(await restoreSalonTakesFromBlobStore(USER, vi.fn())).toBe(1);
    expect(ledger()[0].attachment?.blobId).toBe('cold-2:p');
  });

  it('is NOT restored once its file was dropped (sent, cancelled, abandoned)', async () => {
    await keepSalonTakeAtTap(take('cold-3'));
    await dropSalonAttachment(USER, 'cold-3');
    kill();
    expect(await restoreSalonTakesFromBlobStore(USER, vi.fn())).toBe(0);
    expect(ledger()).toEqual([]);
  });

  it('leaves an entry the ledger already holds, and a take this page life owns, alone', async () => {
    await keepSalonTakeAtTap(take('cold-4'));
    // Still in memory (live) and in the ledger: nothing to restore.
    expect(await restoreSalonTakesFromBlobStore(USER, vi.fn())).toBe(0);
    localStorage.clear();
    // Live in this page life (kept at the tap, not yet registered): not restored either.
    expect(await restoreSalonTakesFromBlobStore(USER, vi.fn())).toBe(0);
    expect(ledger()).toEqual([]);
  });
});
