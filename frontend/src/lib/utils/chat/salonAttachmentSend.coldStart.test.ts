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
import { BLOB_SWEEP_GRACE_MS, OutboxBlobStore } from '$lib/db/outboxBlob';
import {
  cancelSalonAttachment,
  forgetSalonAttachments,
  keepSalonTakeAtTap,
  startSalonAttachment,
  type SalonAttachmentDeps,
  type SalonTakeEntryInput,
} from './salonAttachmentSend';
import { forgetSalonTakeRestore, restoreSalonTakesFromBlobStore } from './salonTakeRestore';
import { dropSalonAttachment } from './salonAttachmentBlob';
import {
  clearUnsentSalonText,
  heldSalonAttachmentIds,
  takeOrphanedSalonTexts,
} from './salonUnsent';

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
    // A later look changes nothing (idempotent): the ledger already owns it.
    forgetSalonTakeRestore();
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
    const { keepSalonAttachment, endSalonAttachmentWrite } = await import('./salonAttachmentBlob');
    const { salonTakeEntryOf } = await import('./salonAttachmentSend');
    const input = { ...take('cold-2'), blobId: 'cold-2:p', media: { ...media, size: 2 } };
    await keepSalonAttachment(USER, 'cold-2:p', file, (k) =>
      JSON.stringify(salonTakeEntryOf(input, k))
    );
    endSalonAttachmentWrite(USER, 'cold-2:p');
    kill();
    expect(await restoreSalonTakesFromBlobStore(USER, vi.fn())).toBe(1);
    expect(ledger()[0].attachment?.blobId).toBe('cold-2:p');
    // Once the server has it, BOTH files go: the raw take cannot come back.
    clearUnsentSalonText(USER, 'cold-2');
    await vi.waitFor(async () => {
      const store = new OutboxBlobStore(USER);
      expect(await store.list()).toEqual([]);
      await store.close();
    });
  });

  it('rewrites a ledger entry still naming the raw take once that file is gone', async () => {
    await keepSalonTakeAtTap(take('cold-5'));
    const rawLedger = localStorage.getItem(ACCOUNT_KEY.salonUnsentFiles(USER))!;
    const { keepSalonAttachment, endSalonAttachmentWrite } = await import('./salonAttachmentBlob');
    const { salonTakeEntryOf } = await import('./salonAttachmentSend');
    await keepSalonAttachment(USER, 'cold-5:p', file, (k) =>
      JSON.stringify(salonTakeEntryOf({ ...take('cold-5'), blobId: 'cold-5:p' }, k))
    );
    endSalonAttachmentWrite(USER, 'cold-5:p');
    await dropSalonAttachment(USER, 'cold-5');
    // The kill lost the ledger REWRITE, not the first write.
    kill();
    localStorage.setItem(ACCOUNT_KEY.salonUnsentFiles(USER), rawLedger);
    expect(await restoreSalonTakesFromBlobStore(USER, vi.fn())).toBe(1);
    expect(ledger()).toHaveLength(1);
    expect(ledger()[0].attachment?.blobId).toBe('cold-5:p');
  });

  it('is neither restored nor sent when cancelled while its file was being kept', async () => {
    const deps = {
      log: vi.fn(),
      withdraw: vi.fn(),
      gate: vi.fn(),
      upload: vi.fn(),
      deliver: vi.fn(),
      notKept: vi.fn(),
      release: vi.fn(),
    } as unknown as SalonAttachmentDeps;
    startSalonAttachment({ ...take('cold-6'), generation: 0, deps });
    cancelSalonAttachment('cold-6');
    await vi.waitFor(() =>
      expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('file dropped'))
    );
    await vi.waitFor(async () => {
      const store = new OutboxBlobStore(USER);
      expect(await store.list()).toEqual([]);
      await store.close();
    });
    kill();
    expect(await restoreSalonTakesFromBlobStore(USER, vi.fn())).toBe(0);
    expect(ledger()).toEqual([]);
    expect(deps.upload).not.toHaveBeenCalled();
    expect(deps.deliver).not.toHaveBeenCalled();
  });

  it('survives the orphan sweep of a start long after the kill, once restored', async () => {
    await keepSalonTakeAtTap(take('cold-7'));
    kill();
    await restoreSalonTakesFromBlobStore(USER, vi.fn());
    const store = new OutboxBlobStore(USER);
    const removed = await store.sweep(
      async () => [],
      Date.now() + BLOB_SWEEP_GRACE_MS + 1,
      () => heldSalonAttachmentIds(USER)
    );
    expect(removed).toEqual([]);
    expect((await store.list()).map((b) => b.id)).toEqual(['cold-7']);
    await store.close();
  });

  it('is not restored between the sent entry leaving the ledger and its file delete', async () => {
    await keepSalonTakeAtTap(take('cold-8'));
    forgetSalonAttachments();
    // The delete has not landed: the entry is hidden so the clear cannot start one, the record stays.
    localStorage.clear();
    clearUnsentSalonText(USER, 'cold-8');
    expect(await restoreSalonTakesFromBlobStore(USER, vi.fn())).toBe(0);
    expect(ledger()).toEqual([]);
  });

  it('is NOT restored once its file was dropped (sent, cancelled, abandoned)', async () => {
    await keepSalonTakeAtTap(take('cold-3'));
    await dropSalonAttachment(USER, 'cold-3');
    kill();
    expect(await restoreSalonTakesFromBlobStore(USER, vi.fn())).toBe(0);
    expect(ledger()).toEqual([]);
  });

  it('leaves alone a take the ledger holds, and one whose file is still being kept', async () => {
    await keepSalonTakeAtTap(take('cold-4'));
    expect(await restoreSalonTakesFromBlobStore(USER, vi.fn())).toBe(0);
    const { keepSalonAttachment, endSalonAttachmentWrite } = await import('./salonAttachmentBlob');
    const { salonTakeEntryOf } = await import('./salonAttachmentSend');
    // Committed, its ledger entry not yet written: the write window is still open.
    await keepSalonAttachment(USER, 'cold-9', file, (k) =>
      JSON.stringify(salonTakeEntryOf(take('cold-9'), k))
    );
    forgetSalonTakeRestore();
    expect(await restoreSalonTakesFromBlobStore(USER, vi.fn())).toBe(0);
    endSalonAttachmentWrite(USER, 'cold-9');
  });

  // LAST in the file: it resets the module registry to get a new page life.
  it.each(['while its file is being kept', 'once it is recorded'])(
    'cancelled %s with a delete that fails: a cold start uploads and delivers nothing',
    async (when) => {
      const id = `cold-${when.length}`;
      const deps = {
        log: vi.fn(),
        withdraw: vi.fn(),
        gate: vi.fn(() => new Promise(() => {})),
        upload: vi.fn(),
        deliver: vi.fn(),
        notKept: vi.fn(),
        release: vi.fn(),
      } as unknown as SalonAttachmentDeps;
      const broken = vi
        .spyOn(OutboxBlobStore.prototype, 'delete')
        .mockRejectedValue(new Error('delete refused'));
      startSalonAttachment({ ...take(id), generation: 0, deps });
      if (when === 'once it is recorded') await vi.waitFor(() => expect(ledger()).toHaveLength(1));
      const beforeCancel = localStorage.getItem(ACCOUNT_KEY.salonUnsentFiles(USER));
      cancelSalonAttachment(id);
      await vi.waitFor(async () => {
        const store = new OutboxBlobStore(USER);
        const records = await store.listMeta();
        await store.close();
        expect(records.map((r) => JSON.parse(r.meta).cancelled)).toEqual([true]);
      });
      kill();
      // The kill may lose the ledger REMOVAL as well.
      if (beforeCancel) localStorage.setItem(ACCOUNT_KEY.salonUnsentFiles(USER), beforeCancel);

      // A NEW page life: nothing in memory remembers the cancel, only the record does.
      vi.resetModules();
      const restarted = await import('./salonTakeRestore');
      const ledgerAfter = await import('./salonUnsent');
      expect(await restarted.restoreSalonTakesFromBlobStore(USER, vi.fn())).toBe(0);
      expect(await ledgerAfter.takeOrphanedSalonTexts(USER, null, new Set())).toEqual([]);
      expect(deps.upload).not.toHaveBeenCalled();
      expect(deps.deliver).not.toHaveBeenCalled();
      broken.mockRestore();
    }
  );
});
