import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '$lib/types';

/**
 * An ENCRYPTED group picture reaches the notification path as DECRYPTED BYTES the page hands over
 * (owner, 2026-12-30): the server serves it to nobody and the push path holds no key.
 */
const invoke = vi.fn<(cmd: string, args?: unknown) => Promise<unknown>>();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: unknown) => invoke(cmd, args),
}));
let platform = 'android' as 'android' | 'ios' | null;
vi.mock('$lib/utils/appVersion', () => ({
  isAndroidTauriRuntime: () => platform === 'android',
  isIosTauriRuntime: () => platform === 'ios',
  isMobileTauriRuntime: () => platform !== null,
}));
vi.mock('$lib/utils/apiUrl', () => ({ mediaUrl: () => 'https://media.example' }));
const acquire = vi.fn<(...a: unknown[]) => Promise<string>>();
const release = vi.fn();
vi.mock('$lib/utils/mediaBlobCache', () => ({
  acquireDecryptedMediaBlobUrl: (...a: unknown[]) => acquire(...a),
  releaseDecryptedMediaBlobUrl: (...a: unknown[]) => release(...a),
}));

const { sealedGroupPictures, cacheSealedGroupPictures, resetGroupPicturesStateForTests } =
  await import('./groupPicturesNative');

const REF = { key: 'a'.repeat(64), iv: 'b'.repeat(24), mimeType: 'image/jpeg', size: 3 };
const CACHE = 'plugin:gallery|cache_group_picture';

function row(id: string, extra: Partial<Conversation> = {}): Conversation {
  return { id, name: id, messages: [], conversationType: 'group', ...extra } as Conversation;
}

beforeEach(() => {
  platform = 'android';
  invoke.mockReset();
  invoke.mockResolvedValue(1);
  acquire.mockReset();
  acquire.mockResolvedValue('blob:pic');
  release.mockReset();
  resetGroupPicturesStateForTests();
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({ arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer })
  );
});

describe('sealedGroupPictures', () => {
  it('keeps only the group rows that hold key material, by media id', () => {
    const sealed = sealedGroupPictures([
      ['g1', row('g1', { imageMediaId: 'm1', imageRef: REF })],
      ['g2', row('g2', { imageMediaId: 'm2' })],
      ['d1', row('d1', { conversationType: 'direct', imageMediaId: 'm3', imageRef: REF })],
      ['g3', row('g3', { imageMediaId: '../x', imageRef: REF })],
    ]);
    expect(Object.keys(sealed)).toEqual(['m1']);
  });
});

describe('cacheSealedGroupPictures', () => {
  it('decrypts the picture and hands native its bytes, once per process', async () => {
    await cacheSealedGroupPictures({ m1: REF });
    await cacheSealedGroupPictures({ m1: REF });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(CACHE, { mediaId: 'm1', data: 'AQID' });
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('a picture that fails to decrypt is left for the next change and stops no other', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    acquire.mockRejectedValueOnce(new Error('boom'));
    await cacheSealedGroupPictures({ m1: REF, m2: REF });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({ mediaId: 'm2' });
    expect(release).toHaveBeenCalledTimes(1);
    await cacheSealedGroupPictures({ m1: REF, m2: REF });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[1]?.[1]).toMatchObject({ mediaId: 'm1' });
    err.mockRestore();
  });

  it('says nothing to native on iOS, which draws no group image in a notification', async () => {
    platform = 'ios';
    await cacheSealedGroupPictures({ m1: REF });
    expect(acquire).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });
});
