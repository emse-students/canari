import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import {
  BIO_NOTICE_ESCALATE_AFTER,
  BioErasureNoticeService,
  internalBioErasedUrl,
} from './bio-erasure-notice.service';

jest.mock('axios');

interface Row {
  id: string;
  targetUserId: string;
  actorUserId: string;
  reason: string;
  reasonShown: boolean;
  placeKind: string | null;
  placeName: string | null;
  attempts: number;
  lastTriedAt: number | null;
  toldAt: Date | null;
}

/**
 * The person whose bio was erased is told (decision 16 -> 14), asked of social-service AFTER the
 * erasure commits and retried from `bio_erasures."toldAt"`. The database is simulated by an array so the
 * durable state (owed = `toldAt` NULL, tried = `attempts`/`lastTriedAt`) is what the specs move.
 */
describe('BioErasureNoticeService', () => {
  const axios = jest.requireMock('axios') as { post: jest.Mock; isAxiosError: jest.Mock };
  const env = { ...process.env };
  let rows: Row[];
  let clock: number;
  let logs: string[];
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  const dataSource = {
    query: jest.fn(async (sql: string, params: unknown[]) => {
      if (sql.startsWith('SELECT')) {
        const target = sql.includes('"targetUserId" = $2') ? params[1] : undefined;
        return rows
          .filter((r) => r.toldAt === null && (!target || r.targetUserId === target))
          .sort((a, b) => (a.lastTriedAt ?? -1) - (b.lastTriedAt ?? -1))
          .slice(0, params[0] as number);
      }
      const row = rows.find((r) => r.id === params[0] && r.toldAt === null);
      if (sql.includes('"toldAt" = now()')) {
        if (row) row.toldAt = new Date();
      } else if (row) {
        row.attempts += 1;
        row.lastTriedAt = ++clock;
      }
      return [[], row ? 1 : 0];
    }),
  };
  const service = () => new BioErasureNoticeService(dataSource as unknown as DataSource);
  const row = (n: number, over: Partial<Row> = {}): Row => ({
    id: `30000000-0000-4000-8000-00000000000${n}`,
    targetUserId: `u${n}`,
    actorUserId: 'secret-mod-id',
    reason: 'insult',
    reasonShown: true,
    placeKind: 'bde',
    placeName: 'BDE SE',
    attempts: 0,
    lastTriedAt: null,
    toldAt: null,
    ...over,
  });
  const refusal = (status: number) =>
    Object.assign(new Error('boom'), { response: { status }, code: 'ERR' });

  beforeEach(() => {
    process.env.INTERNAL_SECRET = 'shared-secret';
    rows = [row(1)];
    clock = 0;
    logs = [];
    axios.post = jest.fn();
    axios.isAxiosError = jest.fn((e: unknown) => !!(e as { response?: unknown })?.response);
    const keep = (m: unknown) => void logs.push(String(m));
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(keep);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(keep);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(keep);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(keep);
  });
  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  it('asks once, keyed on the row id, with the captured place and the reason - and NO actor id', async () => {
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
      reason: 'insult',
      place: { kind: 'bde', name: 'BDE SE' },
    });
    expect(JSON.stringify(body)).not.toContain('secret-mod-id');
    expect(config.headers['X-Internal-Secret']).toBe('shared-secret');
    expect(rows[0].toldAt).not.toBeNull();
    // Not one log line of the whole pass names the actor.
    expect(logs.join('\n')).not.toContain('secret-mod-id');
  });

  it('a reason its author was not told would be read goes out as NO reason: the place is still told', async () => {
    rows = [row(1, { reasonShown: false })];
    axios.post.mockResolvedValue({ status: 200, data: { told: 'told' } });
    await service().tellPending();
    const body = axios.post.mock.calls[0][1] as { reason: unknown; place: unknown };
    expect(body.reason).toBeNull();
    expect(body.place).toEqual({ kind: 'bde', name: 'BDE SE' });
    expect(JSON.stringify(body)).not.toContain('insult');
  });

  it('sends no place when none was captured: social-service then says "moderation"', async () => {
    rows = [row(1, { placeKind: null, placeName: null })];
    axios.post.mockResolvedValue({ status: 200, data: { told: 'told' } });
    await service().tellPending();
    expect((axios.post.mock.calls[0][1] as { place: unknown }).place).toBeNull();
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

  it('closes a self-erasure without asking: nobody to tell', async () => {
    rows = [row(1, { actorUserId: 'u1' })];
    await expect(service().tellPending()).resolves.toBe(1);
    expect(axios.post).not.toHaveBeenCalled();
    expect(rows[0].toldAt).not.toBeNull();
  });

  it('a 5xx leaves it OWED at warn, counted, and the next pass retries it', async () => {
    axios.post.mockRejectedValueOnce(refusal(503));
    await expect(service().tellPending('u1')).resolves.toBe(0);
    expect(rows[0]).toMatchObject({ toldAt: null, attempts: 1 });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('will retry'));
    expect(error).not.toHaveBeenCalled();
    axios.post.mockResolvedValue({ status: 200, data: { told: 'told' } });
    await expect(service().tellPending()).resolves.toBe(1);
    expect(rows[0].toldAt).not.toBeNull();
  });

  it('a 4xx from social-service is a contract break: ERROR at the first attempt, still owed', async () => {
    axios.post.mockRejectedValueOnce(refusal(400));
    await expect(service().tellPending()).resolves.toBe(0);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('contract break'));
    expect(rows[0].toldAt).toBeNull();
  });

  it('a 404 is deploy skew like a 5xx: warn and retry, not an immediate ERROR', async () => {
    axios.post.mockRejectedValueOnce(refusal(404));
    await service().tellPending();
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('will retry'));
    for (const status of [401, 403]) {
      axios.post.mockRejectedValueOnce(refusal(status));
      await service().tellPending();
      expect(error).toHaveBeenCalledWith(expect.stringContaining('contract break'));
      error.mockClear();
    }
  });

  it('escalates a row that keeps failing to ERROR after the threshold', async () => {
    axios.post.mockRejectedValue(refusal(503));
    for (let i = 1; i < BIO_NOTICE_ESCALATE_AFTER; i += 1) await service().tellPending();
    expect(error).not.toHaveBeenCalled();
    await service().tellPending();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('a human must look'));
  });

  it('an answer that is no verdict, or a 2xx that is not 200, stays owed and accuses at ERROR', async () => {
    for (const res of [
      { status: 200, data: {} },
      { status: 202, data: { told: 'told' } },
    ]) {
      error.mockClear();
      axios.post.mockResolvedValueOnce(res);
      await expect(service().tellPending()).resolves.toBe(0);
      expect(rows[0].toldAt).toBeNull();
      expect(error).toHaveBeenCalled();
    }
  });

  it('a row that always fails cannot starve a newer one: the least recently tried goes first', async () => {
    rows = [row(1), row(2)];
    axios.post.mockRejectedValueOnce(refusal(503));
    // Only u1 is tried, and fails: it is now the more recently tried.
    await service().tellPending('u1');
    axios.post.mockResolvedValue({ status: 200, data: { told: 'told' } });
    await service().tellPending();
    // u2 (never tried) was asked before u1 (tried and failed).
    expect(axios.post.mock.calls[1][0]).toBe(internalBioErasedUrl('u2'));
    expect(axios.post.mock.calls[2][0]).toBe(internalBioErasedUrl('u1'));
  });

  it('one failing row never stops the others', async () => {
    rows = [row(1), row(2)];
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
