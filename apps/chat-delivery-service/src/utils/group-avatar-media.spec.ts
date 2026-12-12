import { ServiceUnavailableException } from '@nestjs/common';
import { queueAvatarRelease, uploadedByCaller } from './group-avatar-media';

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

  describe('uploadedByCaller', () => {
    it('is true only when media-service lists the id as the caller own', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ owned: ['m1'], refused: [] }),
      }) as never;
      expect(await uploadedByCaller('u1', 'm1')).toBe(true);
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ owned: [], refused: ['m1'] }),
      }) as never;
      expect(await uploadedByCaller('u1', 'm1')).toBe(false);
    });

    it('an answer that is not an answer is a 503, never a yes', async () => {
      global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 500 }) as never;
      await expect(uploadedByCaller('u1', 'm1')).rejects.toBeInstanceOf(
        ServiceUnavailableException
      );
    });
  });
});
