import { ServiceUnavailableException } from '@nestjs/common';
import {
  pinGroupAvatar,
  queueAvatarRelease,
  reapAvatarPins,
  releaseAvatarPin,
} from './group-avatar-media';

const OLD = 'old-avatar-id';

describe('group avatar media', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  describe('queueAvatarRelease: this service never deletes', () => {
    it('queues the replaced id with social-service and calls no media route', async () => {
      const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200 });
      global.fetch = fetchMock as never;
      expect(await queueAvatarRelease(OLD, 'new')).toBe('queued');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(String(url)).toContain('internal/media/queue-delete');
      expect(String(url)).not.toContain('public-asset-delete');
      expect(JSON.parse(init.body)).toMatchObject({ mediaIds: [OLD] });
    });

    it('skips an unchanged, absent or malformed id', async () => {
      const fetchMock = jest.fn();
      global.fetch = fetchMock as never;
      expect(await queueAvatarRelease(OLD, OLD)).toBe('skipped');
      expect(await queueAvatarRelease(null, 'new')).toBe('skipped');
      expect(await queueAvatarRelease('../x', 'new')).toBe('skipped');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('reports a failed hand-off instead of throwing (the daily reclaim is the net)', async () => {
      global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 503 }) as never;
      expect(await queueAvatarRelease(OLD, 'new')).toBe('failed');
    });
  });

  describe('pinGroupAvatar and releaseAvatarPin', () => {
    it('pins only when media-service lists the id as pinned, over the pin route', async () => {
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ pinned: ['m1'], refused: [] }),
      });
      global.fetch = fetchMock as never;
      expect(await pinGroupAvatar('u1', 'm1', 'token-0001')).toBe(true);
      const [url, init] = fetchMock.mock.calls[0];
      expect(String(url)).toContain('media/internal/citation-pin');
      expect(JSON.parse(init.body)).toMatchObject({
        action: 'pin',
        holder: 'group-avatar',
        mediaIds: ['m1'],
        ownerId: 'u1',
        token: 'token-0001',
      });
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ pinned: [], refused: ['m1'] }),
      }) as never;
      expect(await pinGroupAvatar('u1', 'm1', 'token-0001')).toBe(false);
    });

    it('an answer that is not an answer is a 503, never a yes', async () => {
      global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 500 }) as never;
      await expect(pinGroupAvatar('u1', 'm1', 'token-0001')).rejects.toBeInstanceOf(
        ServiceUnavailableException
      );
      await expect(releaseAvatarPin('m1', 'token-0001')).rejects.toBeInstanceOf(
        ServiceUnavailableException
      );
    });

    it('a release says whether the pin was really held', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ released: ['m1'] }),
      }) as never;
      expect(await releaseAvatarPin('m1', 'token-0001')).toBe(true);
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ released: [] }),
      }) as never;
      expect(await releaseAvatarPin('m1', 'token-0001')).toBe(false);
    });
  });

  describe('reapAvatarPins: decided from the group rows, not from the age', () => {
    const answers = (pins: unknown[]) =>
      jest.fn().mockImplementation(async (_url: string, init: { body: string }) => {
        const body = JSON.parse(init.body);
        return {
          ok: true,
          json: async () => (body.action === 'list' ? { pins } : { released: body.mediaIds }),
        };
      });

    it('releases a cited id as committed and an uncited one as abandoned', async () => {
      const fetchMock = answers([
        { mediaId: 'm-cited', token: 'token-0001', at: 1 },
        { mediaId: 'm-lost', token: 'token-0002', at: 1 },
      ]);
      global.fetch = fetchMock as never;
      const out = await reapAvatarPins(async () => new Set(['m-cited']));
      expect(out).toEqual({ committed: 1, abandoned: 1, failed: 0 });
      const released = fetchMock.mock.calls
        .map(([, init]) => JSON.parse(init.body))
        .filter((b) => b.action === 'release')
        .map((b) => b.mediaIds[0]);
      expect(released).toEqual(['m-cited', 'm-lost']);
    });

    it('asks the rows nothing when no pin is old enough', async () => {
      global.fetch = answers([]) as never;
      const cited = jest.fn();
      expect(await reapAvatarPins(cited)).toEqual({ committed: 0, abandoned: 0, failed: 0 });
      expect(cited).not.toHaveBeenCalled();
    });

    it('never throws: a media-service failure is counted and the next run lists it again', async () => {
      global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 503 }) as never;
      expect(await reapAvatarPins(async () => new Set())).toEqual({
        committed: 0,
        abandoned: 0,
        failed: 1,
      });
    });
  });
});
