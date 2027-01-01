// @vitest-environment happy-dom
/**
 * A SALON ATTACHMENT THAT OUTGREW ONE REQUEST RESUMES: the session its upload opens is recorded in
 * the ledger entry before the first part leaves, the next attempt hands it back, the bar never goes
 * back, and a cancel releases the session instead of leaving it to the server's 24 h sweep.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ generation: { now: 1 } }));

vi.mock('./salonAttachmentBlob', () => ({
  keepSalonAttachment: vi.fn().mockResolvedValue('key-b64'),
  dropSalonAttachment: vi.fn().mockResolvedValue(undefined),
  cancelKeptSalonFile: vi.fn().mockResolvedValue(undefined),
  endSalonAttachmentWrite: vi.fn(),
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
import { UploadNetworkError } from '$lib/utils/uploadXhr';
import type { OutboxResumableUpload } from '$lib/db/types';
import {
  cancelSalonAttachment,
  forgetSalonAttachments,
  retrySalonAttachment,
  startSalonAttachment,
  type SalonAttachmentDeps,
} from './salonAttachmentSend';
import { patchUpload } from './uploadProgress.svelte';

const USER = 'member-1';
const KEY = 'channel_c1';
const file = { size: 3, name: 'a.mp4', type: 'video/mp4' } as unknown as File;
const media = { kind: 1, mimeType: 'video/mp4', size: 3, fileName: 'a.mp4' };
const session: OutboxResumableUpload = {
  keyHex: 'aa',
  ivHex: 'bb',
  plaintextSha256: 'cc',
  plaintextBytes: 3,
  uploadId: 'upload-1234',
  partBytes: 4,
};

const ledger = () =>
  JSON.parse(localStorage.getItem(ACCOUNT_KEY.salonUnsentFiles(USER)) ?? '[]') as Array<{
    attachment: { media: { upload?: OutboxResumableUpload } };
  }>;

function deps(over: Partial<SalonAttachmentDeps> = {}): SalonAttachmentDeps {
  return {
    gate: async () => ({ kind: 'ready' }) as never,
    upload: vi.fn(),
    release: vi.fn().mockResolvedValue(undefined),
    showContent: vi.fn(),
    deliver: vi.fn().mockResolvedValue(null),
    withdraw: vi.fn(),
    refused: vi.fn(),
    notKept: vi.fn(),
    isOffline: () => false,
    describe: () => 'refused',
    log: vi.fn(),
    ...over,
  };
}

const start = (id: string, d: SalonAttachmentDeps, extra: object = {}) =>
  startSalonAttachment({
    generation: 1,
    messageId: id,
    conversationKey: KEY,
    sentAt: 77,
    file,
    media,
    deps: d,
    userId: USER,
    ...extra,
  });

beforeEach(() => {
  localStorage.clear();
  h.generation.now = 1;
  vi.mocked(patchUpload).mockClear();
  for (const m of ['log', 'debug', 'warn'] as const)
    vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => {
  forgetSalonAttachments();
  vi.restoreAllMocks();
});

describe('a salon attachment resumes its upload session', () => {
  it('records the session in the ledger entry before the first part leaves', async () => {
    let recordedWhenPartLeft: unknown;
    const d = deps({
      upload: vi.fn(async (_f, _t, resume) => {
        await resume.persist(session);
        recordedWhenPartLeft = ledger()[0]?.attachment.media.upload;
        throw new UploadNetworkError('cut');
      }),
    });
    start('att-1', d);
    await vi.waitFor(() => expect(recordedWhenPartLeft).toEqual(session));
  });

  it('hands the recorded session back to the next attempt, and one from a past life to the first', async () => {
    const calls: Array<OutboxResumableUpload | undefined> = [];
    const d = deps({
      upload: vi.fn(async (_f, _t, resume) => {
        calls.push(resume.state);
        await resume.persist(session);
        throw new UploadNetworkError('cut');
      }),
    });
    start('att-2', d);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await vi.waitFor(() =>
      expect(d.log).toHaveBeenCalledWith(expect.stringContaining('upload got no answer'))
    );
    retrySalonAttachment('att-2');
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[0]).toBeUndefined();
    expect(calls[1]).toEqual(session);

    const seen: Array<OutboxResumableUpload | undefined> = [];
    const d2 = deps({
      upload: vi.fn(async (_f, _t, resume) => {
        seen.push(resume.state);
        throw new UploadNetworkError('cut');
      }),
    });
    start('att-3', d2, { media: { ...media, upload: session }, alreadyKept: true });
    await vi.waitFor(() => expect(seen).toEqual([session]));
  });

  it('never draws the bar going back once a session holds bytes', async () => {
    let attempt = 0;
    const d = deps({
      upload: vi.fn(async (_f, t, resume) => {
        await resume.persist(session);
        attempt += 1;
        t.onProgress?.({ loaded: attempt === 1 ? 900 : 400, total: 1000 });
        throw new UploadNetworkError('cut');
      }),
    });
    start('att-4', d);
    await vi.waitFor(() => expect(attempt).toBe(1));
    await vi.waitFor(() =>
      expect(d.log).toHaveBeenCalledWith(expect.stringContaining('upload got no answer'))
    );
    retrySalonAttachment('att-4');
    await vi.waitFor(() => expect(attempt).toBe(2));
    const loadedOfUploading = vi
      .mocked(patchUpload)
      .mock.calls.filter(([, p]) => p.phase === 'uploading')
      .map(([, p]) => p.loaded);
    expect(loadedOfUploading).toEqual([900, 900]);
  });

  it('releases the session when the member cancels', async () => {
    const d = deps({
      upload: vi.fn(async (_f, _t, resume) => {
        await resume.persist(session);
        throw new UploadNetworkError('cut');
      }),
    });
    start('att-5', d);
    await vi.waitFor(() =>
      expect(d.log).toHaveBeenCalledWith(expect.stringContaining('upload got no answer'))
    );
    cancelSalonAttachment('att-5');
    expect(d.release).toHaveBeenCalledWith('upload-1234', expect.any(String));
  });

  it('releases a session that opened after the member cancelled', async () => {
    let persist!: (s: OutboxResumableUpload) => Promise<void>;
    const d = deps({
      upload: vi.fn(
        (_f, _t, resume) =>
          new Promise<never>(() => {
            persist = resume.persist;
          })
      ),
    });
    start('att-6', d);
    await vi.waitFor(() => expect(persist).toBeDefined());
    cancelSalonAttachment('att-6');
    expect(d.release).not.toHaveBeenCalled();
    await persist(session);
    expect(d.release).toHaveBeenCalledWith('upload-1234', expect.any(String));
  });
});
