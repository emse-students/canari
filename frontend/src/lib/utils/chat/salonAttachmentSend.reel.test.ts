// @vitest-environment happy-dom
/**
 * A CANAREEL SENT TO A SALON (reels-in-chat RC-8): its RAW take is encoded before the first byte
 * leaves, the PREPARED file replaces the raw one on the device, the message declares the uploaded
 * file for a moderator's purge, and a take that cannot be prepared is parked - never uploaded raw.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  generation: { now: 1 },
  keep: vi.fn(),
  end: vi.fn(),
  drop: vi.fn(),
}));

vi.mock('./salonAttachmentBlob', () => ({
  keepSalonAttachment: h.keep,
  dropSalonAttachment: h.drop,
  cancelKeptSalonFile: h.drop,
  endSalonAttachmentWrite: h.end,
  readSalonAttachment: vi.fn(),
}));
vi.mock('$lib/stores/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/auth')>()),
  signOutGeneration: () => h.generation.now,
}));
const view = vi.hoisted(() => ({ inView: true, edge: null as null | ((inView: boolean) => void) }));
vi.mock('$lib/utils/appForeground', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/appForeground')>()),
  isAppInView: () => view.inView,
  onAppViewChange: (cb: (inView: boolean) => void) => {
    view.edge = cb;
    return () => {
      view.edge = null;
    };
  },
}));
vi.mock('./uploadProgress.svelte', () => ({
  patchUpload: vi.fn(),
  clearUpload: vi.fn(),
  setUploadOwner: vi.fn(),
}));

import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { UploadAbortedError } from '$lib/utils/uploadXhr';
import {
  cancelSalonAttachment,
  forgetSalonAttachments,
  retrySalonAttachment,
  startSalonAttachment,
  type SalonAttachmentDeps,
} from './salonAttachmentSend';
import { OutboxPrepareInterruptedError, OutboxPrepareRefusedError } from './outbox';
import { patchUpload } from './uploadProgress.svelte';

const USER = 'member-1';
const KEY = 'channel_c1';
const raw = { size: 900, name: 'take.webm', type: 'video/webm' } as unknown as File;
const prepared = { size: 300, name: 'take.mp4', type: 'video/mp4' } as unknown as File;
const reelMedia = {
  kind: 2,
  mimeType: 'video/webm',
  size: 900,
  fileName: 'take.webm',
  prepare: 'chat-reel' as const,
  intent: 'reel-message' as const,
  expiresAtMs: 5000,
};
const ref = { mediaId: 'media-1', key: 'aabb', iv: 'ccdd', type: 'video' } as never;

const ledger = () =>
  JSON.parse(localStorage.getItem(ACCOUNT_KEY.salonUnsentFiles(USER)) ?? '[]') as Array<{
    attachment: { blobKeyB64: string; media: Record<string, unknown> };
  }>;

function deps(over: Partial<SalonAttachmentDeps> = {}): SalonAttachmentDeps {
  return {
    gate: async () => ({ kind: 'ready' }) as never,
    upload: vi.fn().mockResolvedValue(ref),
    release: vi.fn().mockResolvedValue(undefined),
    showContent: vi.fn(),
    deliver: vi.fn().mockResolvedValue(null),
    withdraw: vi.fn(),
    refused: vi.fn(),
    notKept: vi.fn(),
    isOffline: () => false,
    describe: () => 'refused',
    log: vi.fn(),
    prepareReel: vi.fn().mockResolvedValue({
      file: prepared,
      width: 540,
      height: 960,
      durationMs: 12_000,
    }),
    ...over,
  };
}

/** Lets every queued microtask and zero-delay task run: whatever a stale edge would have started has started. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
}

const start = (id: string, d: SalonAttachmentDeps, extra: object = {}) =>
  startSalonAttachment({
    generation: 1,
    messageId: id,
    conversationKey: KEY,
    sentAt: 77,
    file: raw,
    media: reelMedia,
    deps: d,
    userId: USER,
    ...extra,
  });

const realSetItem = localStorage.setItem.bind(localStorage);
let ledgerSpy: ReturnType<typeof vi.spyOn> | undefined;
/** Makes the device refuse every ledger write while `when()` holds (a full localStorage). */
function refuseLedger(when: () => boolean): void {
  ledgerSpy = vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
    if (k.includes('salon-unsent') && when()) throw new Error('quota');
    realSetItem(k, v);
  });
}

beforeEach(() => {
  localStorage.clear();
  view.inView = true;
  view.edge = null;
  h.generation.now = 1;
  h.keep.mockReset().mockResolvedValueOnce('raw-key').mockResolvedValue('prepared-key');
  h.drop.mockReset().mockResolvedValue(undefined);
  vi.mocked(patchUpload).mockClear();
  for (const m of ['log', 'debug', 'warn', 'error'] as const)
    vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => {
  ledgerSpy?.mockRestore();
  ledgerSpy = undefined;
  forgetSalonAttachments();
  vi.restoreAllMocks();
});

describe('a CanaReel sent to a salon', () => {
  it('prepares the raw take, uploads the PREPARED file, and declares it beside the message', async () => {
    const d = deps();
    start('reel-1', d);
    await vi.waitFor(() => expect(d.deliver).toHaveBeenCalled());
    // The encoder ran once, on the raw take, BEFORE the upload.
    expect(d.prepareReel).toHaveBeenCalledTimes(1);
    expect(vi.mocked(d.prepareReel!).mock.calls[0][0]).toBe(raw);
    expect(vi.mocked(d.upload).mock.calls[0][0]).toBe(prepared);
    // The file the message names is the declared one, so a salon moderator's delete can purge it.
    expect(vi.mocked(d.deliver).mock.calls[0][1]).toBe('media-1');
  });

  it('keeps the PREPARED file and its ledger entry in place of the raw take, so a kill resumes from it', async () => {
    const d = deps();
    start('reel-2', d);
    await vi.waitFor(() => expect(d.deliver).toHaveBeenCalled());
    expect(h.keep).toHaveBeenCalledTimes(2);
    expect(h.keep.mock.calls[0][2]).toBe(raw);
    expect(h.keep.mock.calls[1][2]).toBe(prepared);
    // The prepared bytes live under a FRESH id, and the raw blob is dropped only afterwards.
    expect(h.keep.mock.calls[1][1]).toBe('reel-2:p');
    await vi.waitFor(() => expect(h.drop).toHaveBeenCalledWith(USER, 'reel-2'));
    const entry = ledger()[0].attachment as {
      blobKeyB64: string;
      blobId?: string;
      media: Record<string, unknown>;
    };
    expect(entry.blobKeyB64).toBe('prepared-key');
    expect(entry.blobId).toBe('reel-2:p');
    // Prepared: no preparation is owed any more, and the message knows its length.
    expect(entry.media.prepare).toBeUndefined();
    expect(entry.media).toMatchObject({
      mimeType: 'video/mp4',
      size: 300,
      durationMs: 12_000,
      width: 540,
      height: 960,
      intent: 'reel-message',
    });
  });

  it('leaves the raw take and its entry in place when the prepared file cannot be kept', async () => {
    h.keep.mockReset().mockResolvedValueOnce('raw-key').mockRejectedValueOnce(new Error('full'));
    const d = deps();
    start('reel-3', d);
    await vi.waitFor(() => expect(d.deliver).toHaveBeenCalled());
    const entry = ledger()[0].attachment;
    expect(entry.blobKeyB64).toBe('raw-key');
    expect(entry.media.prepare).toBe('chat-reel');
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('prepared file was NOT recorded')
    );
    expect(h.drop).not.toHaveBeenCalled();
  });

  it('keeps the old entry resolving when the prepared blob is written but the ledger write throws', async () => {
    const d = deps();
    let armed = false;
    h.keep
      .mockReset()
      .mockResolvedValueOnce('raw-key')
      .mockImplementationOnce(async () => {
        armed = true;
        return 'prepared-key';
      });
    refuseLedger(() => armed);
    start('reel-3b', d);
    await vi.waitFor(() => expect(d.deliver).toHaveBeenCalled());
    const entry = ledger()[0].attachment as {
      blobKeyB64: string;
      blobId?: string;
      media: Record<string, unknown>;
    };
    // The entry still names the RAW blob (its own id, its own key), so a restart prepares it again.
    expect(entry.blobKeyB64).toBe('raw-key');
    expect(entry.blobId).toBeUndefined();
    expect(entry.media.prepare).toBe('chat-reel');
    expect(h.drop).toHaveBeenCalledWith(USER, 'reel-3b:p');
    expect(h.drop).not.toHaveBeenCalledWith(USER, 'reel-3b');
  });

  it('does not record an upload session against an entry that still names the raw take', async () => {
    let armed = false;
    h.keep
      .mockReset()
      .mockResolvedValueOnce('raw-key')
      .mockImplementationOnce(async () => {
        armed = true;
        return 'prepared-key';
      });
    // Only the replacement entry is refused: the later session write would succeed, were it tried.
    let refused = false;
    refuseLedger(() => {
      if (!armed || refused) return false;
      refused = true;
      return true;
    });
    const d = deps({
      upload: vi.fn(
        async (_f: File, _o: unknown, resumable?: { persist: (s: unknown) => Promise<void> }) => {
          await resumable?.persist({
            uploadId: 'session-1',
            mediaId: 'm',
            chunkSize: 1,
            uploaded: 0,
          });
          return ref;
        }
      ) as never,
    });
    start('reel-3d', d);
    await vi.waitFor(() => expect(d.deliver).toHaveBeenCalled());
    const entry = ledger()[0].attachment as { media: Record<string, unknown> };
    // The entry names the raw bytes: a session of the PREPARED ones must not sit beside it.
    expect(entry.media.upload).toBeUndefined();
  });

  it('drops the prepared blob when the member cancels while it is being kept', async () => {
    let release: (key: string) => void = () => {};
    h.keep
      .mockReset()
      .mockResolvedValueOnce('raw-key')
      .mockImplementationOnce(() => new Promise<string>((resolve) => (release = resolve)));
    const d = deps();
    start('reel-3c', d);
    await vi.waitFor(() => expect(h.keep).toHaveBeenCalledTimes(2));
    cancelSalonAttachment('reel-3c');
    release('prepared-key');
    await vi.waitFor(() => expect(h.drop).toHaveBeenCalledWith(USER, 'reel-3c:p'));
    expect(d.upload).not.toHaveBeenCalled();
  });

  it('a take a past page life left already prepared is not encoded again', async () => {
    const d = deps();
    const { prepare: _owed, ...done } = reelMedia;
    start('reel-4', d, { media: { ...done, durationMs: 9000 }, alreadyKept: true });
    await vi.waitFor(() => expect(d.deliver).toHaveBeenCalled());
    expect(d.prepareReel).not.toHaveBeenCalled();
    expect(vi.mocked(d.deliver).mock.calls[0][1]).toBe('media-1');
  });

  it('parks a take its preparer refuses for good, with the preparer`s own sentence, and uploads nothing', async () => {
    const d = deps({
      prepareReel: vi
        .fn()
        .mockRejectedValue(new OutboxPrepareRefusedError('Cette video est trop longue')),
    });
    start('reel-5', d);
    await vi.waitFor(() => expect(d.refused).toHaveBeenCalledWith('Cette video est trop longue'));
    expect(d.upload).not.toHaveBeenCalled();
    expect(d.deliver).not.toHaveBeenCalled();
    expect(patchUpload).toHaveBeenCalledWith('reel-5', { phase: 'error' });
  });

  it('a preparation stopped while the app is out of view waits, and is prepared again ONCE when it is back', async () => {
    view.inView = false;
    const prepareReel = vi
      .fn()
      .mockRejectedValueOnce(new OutboxPrepareInterruptedError())
      .mockResolvedValue({ file: prepared, durationMs: 1000 });
    const d = deps({ prepareReel });
    start('reel-6', d);
    await vi.waitFor(() => expect(view.edge).not.toBeNull());
    // Held: queued, no Retry phase, no failure, no second encode out of view.
    expect(patchUpload).toHaveBeenCalledWith('reel-6', { phase: 'queued' });
    expect(patchUpload).not.toHaveBeenCalledWith('reel-6', { phase: 'stalled' });
    expect(prepareReel).toHaveBeenCalledTimes(1);
    expect(d.refused).not.toHaveBeenCalled();
    view.inView = true;
    view.edge!(true);
    await vi.waitFor(() => expect(d.deliver).toHaveBeenCalled());
    expect(prepareReel).toHaveBeenCalledTimes(2);
    expect(view.edge).toBeNull();
  });

  it('a preparation stopped when the app is already back in view is prepared again at once', async () => {
    view.inView = true;
    const prepareReel = vi
      .fn()
      .mockRejectedValueOnce(new OutboxPrepareInterruptedError())
      .mockResolvedValue({ file: prepared, durationMs: 1000 });
    const d = deps({ prepareReel });
    start('reel-6b', d);
    await vi.waitFor(() => expect(d.deliver).toHaveBeenCalled());
    expect(prepareReel).toHaveBeenCalledTimes(2);
  });

  it('a Retry during the hold prepares at once, and the return to the view prepares it no second time', async () => {
    view.inView = false;
    // The Retry's own preparation parks the row (an ordinary failure): it stays registered, so a stale
    // hold would be prepared AGAIN by the next in-view edge.
    const prepareReel = vi
      .fn()
      .mockRejectedValueOnce(new OutboxPrepareInterruptedError())
      .mockRejectedValue(new Error('encoder broke'));
    const d = deps({ prepareReel });
    start('reel-6d', d);
    await vi.waitFor(() => expect(view.edge).not.toBeNull());
    retrySalonAttachment('reel-6d');
    await vi.waitFor(() => expect(prepareReel).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(d.refused).toHaveBeenCalled());
    // The hold ended with the Retry: the subscription is gone.
    expect(view.edge).toBeNull();
    view.inView = true;
    view.edge?.(true);
    await settle();
    expect(prepareReel).toHaveBeenCalledTimes(2);
  });

  it('a cancel while the take waits for the view drops it: the edge prepares nothing', async () => {
    view.inView = false;
    const prepareReel = vi.fn().mockRejectedValue(new OutboxPrepareInterruptedError());
    const d = deps({ prepareReel });
    start('reel-6c', d);
    await vi.waitFor(() => expect(view.edge).not.toBeNull());
    cancelSalonAttachment('reel-6c');
    // The last held take is gone: the subscription ended with it.
    expect(view.edge).toBeNull();
    await settle();
    expect(prepareReel).toHaveBeenCalledTimes(1);
    expect(d.upload).not.toHaveBeenCalled();
  });

  it('an ordinary failure of the preparation (the cap unreadable) parks it with the generic sentence', async () => {
    const d = deps({ prepareReel: vi.fn().mockRejectedValue(new Error('offline')) });
    start('reel-7', d);
    await vi.waitFor(() => expect(d.refused).toHaveBeenCalledWith('refused'));
    expect(d.upload).not.toHaveBeenCalled();
  });

  it('a cancel during the preparation is the member`s act: nothing is parked, uploaded or refused', async () => {
    const d = deps({
      prepareReel: vi.fn(
        (_f: File, o: { signal: AbortSignal }) =>
          new Promise<never>((_, reject) =>
            o.signal.addEventListener('abort', () => reject(new UploadAbortedError('cancel')))
          )
      ),
    });
    start('reel-8', d);
    await vi.waitFor(() => expect(d.prepareReel).toHaveBeenCalled());
    cancelSalonAttachment('reel-8');
    await new Promise((r) => setTimeout(r, 0));
    expect(patchUpload).not.toHaveBeenCalledWith('reel-8', { phase: 'stalled' });
    expect(patchUpload).not.toHaveBeenCalledWith('reel-8', { phase: 'error' });
    expect(d.upload).not.toHaveBeenCalled();
    expect(d.refused).not.toHaveBeenCalled();
  });

  it('parks, for a Retry, a salon whose shared encode was stopped by another salon cancel (never stuck preparing)', async () => {
    const d = deps({ prepareReel: vi.fn().mockRejectedValue(new UploadAbortedError('cancel')) });
    start('reel-8b', d);
    await vi.waitFor(() =>
      expect(patchUpload).toHaveBeenCalledWith('reel-8b', { phase: 'stalled' })
    );
    expect(d.upload).not.toHaveBeenCalled();
    expect(d.refused).not.toHaveBeenCalled();
  });

  it('NEVER uploads a raw take when there is no preparer: parked with an error, and said', async () => {
    const d = deps({ prepareReel: undefined });
    start('reel-9', d);
    await vi.waitFor(() => expect(d.refused).toHaveBeenCalled());
    expect(d.upload).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('no preparer'));
  });
});

describe('an attachment the ledger refuses to record', () => {
  it('is NOT kept for a restart: the blob is dropped, the member is told, and it is still sent from memory', async () => {
    refuseLedger(() => true);
    const d = deps();
    start('plain-1', d, { media: { ...reelMedia, prepare: undefined, intent: undefined } });
    await vi.waitFor(() => expect(d.deliver).toHaveBeenCalled());
    expect(d.notKept).toHaveBeenCalledWith(true);
    expect(h.drop).toHaveBeenCalledWith(USER, 'plain-1');
    expect(ledger()).toHaveLength(0);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('ledger refused the entry'));
  });
});

describe('an ordinary salon attachment is untouched by the reel path', () => {
  it('is never prepared and declares no file', async () => {
    const d = deps();
    start('plain-1', d, {
      media: { kind: 1, mimeType: 'image/png', size: 3, fileName: 'a.png' },
    });
    await vi.waitFor(() => expect(d.deliver).toHaveBeenCalled());
    expect(d.prepareReel).not.toHaveBeenCalled();
    expect(vi.mocked(d.deliver).mock.calls[0][1]).toBeUndefined();
    expect(h.keep).toHaveBeenCalledTimes(1);
  });
});
