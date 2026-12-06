import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { BioErasureNoticeService, internalBioErasedUrl } from './bio-erasure-notice.service';

jest.mock('axios');

/**
 * The person whose bio was erased is told (decision 16 -> 14), asked of social-service AFTER the
 * erasure commits and retried from `bio_erasures."toldAt"`. The database is simulated by an array so the
 * durable state (owed = `toldAt` NULL) is what the specs move.
 */
describe('BioErasureNoticeService', () => {
  const axios = jest.requireMock('axios') as { post: jest.Mock; isAxiosError: jest.Mock };
  const env = { ...process.env };
  let rows: {
    id: string;
    targetUserId: string;
    actorUserId: string;
    actorRole: string;
    reason: string;
    toldAt: Date | null;
  }[];
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  const dataSource = {
    query: jest.fn(async (sql: string, params: unknown[]) => {
      if (sql.startsWith('SELECT')) {
        const target = sql.includes('"targetUserId" = $2') ? params[1] : undefined;
        return rows.filter((r) => r.toldAt === null && (!target || r.targetUserId === target));
      }
      const row = rows.find((r) => r.id === params[0] && r.toldAt === null);
      if (row) row.toldAt = new Date();
      return [[], row ? 1 : 0];
    }),
  };
  const service = () => new BioErasureNoticeService(dataSource as unknown as DataSource);

  beforeEach(() => {
    process.env.INTERNAL_SECRET = 'shared-secret';
    rows = [
      {
        id: '30000000-0000-4000-8000-000000000001',
        targetUserId: 'u1',
        actorUserId: 'mod-id',
        actorRole: 'bde-moderator',
        reason: 'insult',
        toldAt: null,
      },
    ];
    axios.post = jest.fn();
    axios.isAxiosError = jest.fn(() => true);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  it('asks once, keyed on the erasure row id, with the role and the reason, and marks it told', async () => {
    axios.post.mockResolvedValue({ status: 200, data: { told: 'told' } });
    await expect(service().tellPending('u1')).resolves.toBe(1);
    const [url, body, config] = axios.post.mock.calls[0] as [
      string,
      Record<string, unknown>,
      { headers: Record<string, string> },
    ];
    expect(url).toBe(internalBioErasedUrl('u1'));
    expect(url).toContain('/api/internal/moderation/users/u1/bio-erased');
    expect(body).toEqual({
      erasureId: rows[0].id,
      actorId: 'mod-id',
      actorRole: 'bde-moderator',
      reason: 'insult',
    });
    expect(config.headers['X-Internal-Secret']).toBe('shared-secret');
    expect(rows[0].toldAt).not.toBeNull();
  });

  it('sends no id for a moderator whose account was deleted: the placeholder names nobody', async () => {
    rows[0].actorUserId = '[deleted]';
    axios.post.mockResolvedValue({ status: 200, data: { told: 'told' } });
    await service().tellPending();
    expect((axios.post.mock.calls[0][1] as { actorId: string }).actorId).toBe('');
  });

  it('asks for nothing once told: a repeat pass writes no second notice', async () => {
    axios.post.mockResolvedValue({ status: 200, data: { told: 'told' } });
    await service().tellPending();
    await expect(service().tellPending()).resolves.toBe(0);
    await expect(service().tellPending('u1')).resolves.toBe(0);
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  it('closes the question on `already` and `skipped` too: social-service has spoken', async () => {
    for (const answer of ['already', 'skipped']) {
      rows[0].toldAt = null;
      axios.post.mockResolvedValue({ status: 200, data: { told: answer } });
      await expect(service().tellPending()).resolves.toBe(1);
      expect(rows[0].toldAt).not.toBeNull();
    }
  });

  it('a social-service failure leaves it OWED at warn, and the next pass retries it', async () => {
    axios.post.mockRejectedValueOnce(
      Object.assign(new Error('boom'), { response: { status: 503 }, code: 'ERR_BAD_RESPONSE' })
    );
    await expect(service().tellPending('u1')).resolves.toBe(0);
    expect(rows[0].toldAt).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('will retry'));
    axios.post.mockResolvedValue({ status: 200, data: { told: 'told' } });
    await expect(service().tellPending()).resolves.toBe(1);
    expect(rows[0].toldAt).not.toBeNull();
    expect(axios.post).toHaveBeenCalledTimes(2);
  });

  it('an answer that is no verdict is not "told": it stays owed and accuses at ERROR', async () => {
    axios.post.mockResolvedValue({ status: 200, data: {} });
    await expect(service().tellPending()).resolves.toBe(0);
    expect(rows[0].toldAt).toBeNull();
    expect(error).toHaveBeenCalled();
  });

  it('one failing row never stops the others', async () => {
    rows.push({ ...rows[0], id: '30000000-0000-4000-8000-000000000002', targetUserId: 'u2' });
    axios.post
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ status: 200, data: { told: 'told' } });
    await expect(service().tellPending()).resolves.toBe(1);
    expect(rows.map((r) => r.toldAt !== null)).toEqual([false, true]);
  });

  it('never throws when the owed rows cannot be read', async () => {
    dataSource.query.mockRejectedValueOnce(new Error('db down'));
    await expect(service().tellPending()).resolves.toBe(0);
    expect(error).toHaveBeenCalled();
  });
});
