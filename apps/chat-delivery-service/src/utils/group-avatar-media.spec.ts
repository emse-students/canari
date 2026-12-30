import { ServiceUnavailableException } from '@nestjs/common';
import {
  AVATAR_CALL_TIMEOUT_MS,
  AVATAR_PIN_REAP_AFTER_MS,
  AVATAR_PIN_REAP_MARGIN_MS,
  AVATAR_WRITE_STATEMENTS,
  AVATAR_WRITER_MAX_LIFETIME_MS,
  AVATAR_WRITE_START_BUDGET_MS,
  AVATAR_WRITE_STATEMENT_TIMEOUT_MS,
  pinGroupAvatar,
  queueAvatarRelease,
  reapAvatarPins,
  releaseAvatarPin,
  writeGroupImageBounded,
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

    it('a release says whether the pin was held, the object tombstoned, or the pin lost', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ released: ['m1'] }),
      }) as never;
      expect(await releaseAvatarPin('m1', 'token-0001')).toBe('held');
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ released: [], tombstoned: ['m1'] }),
      }) as never;
      expect(await releaseAvatarPin('m1', 'token-0001')).toBe('tombstoned');
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ released: [], tombstoned: [] }),
      }) as never;
      expect(await releaseAvatarPin('m1', 'token-0001')).toBe('lost');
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

  describe('the pin lifetime is a proof, not a guess', () => {
    it('every call this service makes is bounded by the timeout the lifetime is derived from', async () => {
      const spy = jest.spyOn(AbortSignal, 'timeout');
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ pinned: ['m1'], released: ['m1'], pins: [] }),
      }) as never;
      await pinGroupAvatar('u1', 'm1', 'token-0001');
      await releaseAvatarPin('m1', 'token-0001');
      await queueAvatarRelease('old', 'new');
      await reapAvatarPins(async () => new Set());
      const used = spy.mock.calls.map(([ms]) => ms);
      spy.mockRestore();
      expect(used.length).toBeGreaterThanOrEqual(4);
      // A timeout raised past the constant makes the derived lifetime a lie: fail here instead.
      expect(Math.max(...used)).toBeLessThanOrEqual(AVATAR_CALL_TIMEOUT_MS);
    });

    it('the reaper threshold exceeds the designed writer lifetime by the margin', () => {
      expect(AVATAR_WRITER_MAX_LIFETIME_MS).toBe(
        AVATAR_WRITE_START_BUDGET_MS +
          AVATAR_WRITE_STATEMENTS * AVATAR_WRITE_STATEMENT_TIMEOUT_MS +
          AVATAR_CALL_TIMEOUT_MS
      );
      expect(AVATAR_PIN_REAP_AFTER_MS).toBe(
        AVATAR_WRITER_MAX_LIFETIME_MS + AVATAR_PIN_REAP_MARGIN_MS
      );
      expect(AVATAR_PIN_REAP_MARGIN_MS).toBeGreaterThan(0);
      // The pin call itself must fit inside the start budget.
      expect(AVATAR_CALL_TIMEOUT_MS).toBeLessThan(AVATAR_WRITE_START_BUDGET_MS);
    });
  });

  describe('writeGroupImageBounded', () => {
    const manager = () => {
      const calls: string[] = [];
      const tx = {
        query: jest.fn(async (sql: string) => void calls.push(sql)),
        update: jest.fn(async () => void calls.push('update')),
      };
      return {
        calls,
        tx,
        manager: { transaction: async (cb: (t: unknown) => unknown) => cb(tx) } as never,
      };
    };

    it('sets the statement timeout, reads the row under its lock, then writes', async () => {
      const m = manager();
      await writeGroupImageBounded(m.manager, 'g1', 'm1', performance.now());
      expect(m.calls).toEqual([
        `SET LOCAL statement_timeout = ${AVATAR_WRITE_STATEMENT_TIMEOUT_MS}`,
        expect.stringContaining('FOR UPDATE'),
        'update',
      ]);
    });

    it('refuses to start a write later than the budget after the pin, writing nothing', async () => {
      const m = manager();
      await expect(
        writeGroupImageBounded(
          m.manager,
          'g1',
          'm1',
          performance.now() - AVATAR_WRITE_START_BUDGET_MS - 1
        )
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(m.tx.update).not.toHaveBeenCalled();
    });
  });
});
