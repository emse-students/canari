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
  endSalonAttachmentWrite: h.end,
  readSalonAttachment: vi.fn(),
}));
vi.mock('$lib/stores/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/auth')>()),
  signOutGeneration: () => h.generation.now,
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

beforeEach(() => {
  localStorage.clear();
  h.generation.now = 1;
  h.keep.mockReset().mockResolvedValueOnce('raw-key').mockResolvedValue('prepared-key');
  h.drop.mockReset().mockResolvedValue(undefined);
  vi.mocked(patchUpload).mockClear();
  for (const m of ['log', 'debug', 'warn', 'error'] as const)
    vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => {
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
    const real = localStorage.setItem.bind(localStorage);
    let armed = false;
    h.keep
      .mockReset()
      .mockResolvedValueOnce('raw-key')
      .mockImplementationOnce(async () => {
        armed = true;
        return 'prepared-key';
      });
    vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (armed) throw new Error('quota');
      return real(k, v);
    });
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

  it('parks a preparation the app leaving the view stopped, for a Retry, and says no failure', async () => {
    const d = deps({ prepareReel: vi.fn().mockRejectedValue(new OutboxPrepareInterruptedError()) });
    start('reel-6', d);
    await vi.waitFor(() =>
      expect(patchUpload).toHaveBeenCalledWith('reel-6', { phase: 'stalled' })
    );
    expect(d.upload).not.toHaveBeenCalled();
    expect(d.refused).not.toHaveBeenCalled();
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
