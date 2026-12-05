// @vitest-environment happy-dom
/**
 * THE KEPT FILE OF A SALON ATTACHMENT, against a real (fake) IndexedDB: it round-trips under the key
 * the ledger entry keeps, the blob sweep leaves a file the ledger names alone and removes one it does
 * not, and clearing the entry deletes the file with it.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BLOB_SWEEP_GRACE_MS, OutboxBlobStore } from '$lib/db/outboxBlob';
import {
  dropSalonAttachment,
  endSalonAttachmentWrite,
  keepSalonAttachment,
  readSalonAttachment,
} from './salonAttachmentBlob';
import { clearUnsentSalonText, heldSalonAttachmentIds, recordUnsentSalonText } from './salonUnsent';

const USER = 'blob-user';

const png = () => new File([new Uint8Array([1, 2, 3, 4])], 'a.png', { type: 'image/png' });

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe('the kept file of a salon attachment', () => {
  it('round-trips under the key the ledger entry keeps', async () => {
    const key = await keepSalonAttachment(USER, 'm-roundtrip', png());
    const back = await readSalonAttachment(USER, 'm-roundtrip', key, {
      fileName: 'a.png',
      mimeType: 'image/png',
    });
    expect(back.name).toBe('a.png');
    expect(back.type).toBe('image/png');
    expect([...new Uint8Array(await back.arrayBuffer())]).toEqual([1, 2, 3, 4]);
  });

  it('refuses an empty file rather than keeping nothing', async () => {
    await expect(
      keepSalonAttachment(USER, 'm-empty', new File([], 'e.png', { type: 'image/png' }))
    ).rejects.toThrow(/empty/);
  });

  it('the blob sweep keeps a file the ledger names and removes one nothing owns', async () => {
    await keepSalonAttachment(USER, 'm-owned', png());
    await keepSalonAttachment(USER, 'm-garbage', png());
    recordUnsentSalonText(USER, {
      messageId: 'm-owned',
      conversationKey: 'channel_c',
      text: '',
      sentAt: 1,
      attachment: { media: { kind: 1, mimeType: 'image/png', size: 4 }, blobKeyB64: 'k' },
    });
    expect(heldSalonAttachmentIds(USER)).toEqual(['m-owned']);
    // Apart from the texts, under a key an older build never reads.
    expect(localStorage.getItem('canari.salon-unsent.' + USER)).toBeNull();
    expect(localStorage.getItem('canari.salon-unsent-files.' + USER)).not.toBeNull();

    const store = new OutboxBlobStore(USER);
    const later = Date.now() + BLOB_SWEEP_GRACE_MS + 1;
    // A write still open is protected BY STATE (the shared in-flight set), whatever the grace says.
    const during = await store.sweep(
      async () => [],
      later,
      () => heldSalonAttachmentIds(USER)
    );
    expect(during).not.toContain('m-garbage');
    endSalonAttachmentWrite(USER, 'm-garbage');
    endSalonAttachmentWrite(USER, 'm-owned');
    const removed = await store.sweep(
      async () => [],
      Date.now() + BLOB_SWEEP_GRACE_MS + 1,
      () => heldSalonAttachmentIds(USER)
    );
    await store.close();
    expect(removed).toContain('m-garbage');
    expect(removed).not.toContain('m-owned');
  });

  it('clearing the entry deletes its file; a text entry deletes nothing', async () => {
    const key = await keepSalonAttachment(USER, 'm-clear', png());
    recordUnsentSalonText(USER, {
      messageId: 'm-clear',
      conversationKey: 'channel_c',
      text: '',
      sentAt: 1,
      attachment: { media: { kind: 1, mimeType: 'image/png', size: 4 }, blobKeyB64: key },
    });
    clearUnsentSalonText(USER, 'm-clear');
    await vi.waitFor(async () => {
      await expect(
        readSalonAttachment(USER, 'm-clear', key, { mimeType: 'image/png' })
      ).rejects.toThrow(/no longer stored/);
    });
    await dropSalonAttachment(USER, 'never-kept');
  });
});
