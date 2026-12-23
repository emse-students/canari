import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { AvatarAccessTally, utcDay } from './avatar-access-tally';
import { recordAvatarAccess, unsignedProvenanceOf } from './avatar-access';
import { AvatarAccessDailyService, flushAvatarCountOnSigterm } from './avatar-access-daily.service';

const key = (access: string, via = '-', origin = '-', day = '2026-12-23') => ({
  day,
  access,
  via,
  origin,
});

describe('avatar access daily count', () => {
  let errorLog: jest.SpyInstance;
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  describe('AvatarAccessTally', () => {
    it('sums one class and keeps the days apart', () => {
      const t = new AvatarAccessTally();
      t.record(key('signed'));
      t.record(key('signed'));
      t.record(key('signed', '-', '-', '2026-12-24'));
      const rows = t.drain();
      expect(rows).toHaveLength(2);
      expect(rows.find((r) => r.day === '2026-12-23')?.count).toBe(2);
      expect(t.pending).toBe(0);
    });

    it('restore puts a failed flush back, summed with what arrived meanwhile', () => {
      const t = new AvatarAccessTally();
      t.record(key('signed'));
      const rows = t.drain();
      t.record(key('signed'));
      t.restore(rows);
      expect(t.drain()).toEqual([{ ...key('signed'), count: 2 }]);
    });

    it('the day is the UTC day of the request instant', () => {
      expect(utcDay(new Date('2026-12-23T23:59:59Z'))).toBe('2026-12-23');
      expect(utcDay(new Date('2026-12-24T00:00:00Z'))).toBe('2026-12-24');
    });
  });

  describe('recordAvatarAccess', () => {
    const now = new Date('2026-12-23T10:00:00Z');
    it('an unsigned request carries via and origin, any other carries none', () => {
      const t = new AvatarAccessTally();
      const req = { headers: { 'x-real-ip': '1.2.3.4', origin: 'https://x.example' } };
      recordAvatarAccess({ kind: 'unsigned' }, req, now, t);
      recordAvatarAccess({ kind: 'signed' }, req, now, t);
      recordAvatarAccess({ kind: 'refused', reason: 'stale' }, req, now, t);
      recordAvatarAccess({ kind: 'internal' }, { headers: {} }, now, t);
      expect(
        t
          .drain()
          .map((r) => `${r.access}/${r.via}/${r.origin}`)
          .sort()
      ).toEqual(['internal/-/-', 'refused/-/-', 'signed/-/-', 'unsigned/nginx/web']);
    });

    it('via=direct is a request nginx did not stamp', () => {
      expect(unsignedProvenanceOf({ headers: {} })).toEqual({ via: 'direct', origin: 'none' });
      expect(
        unsignedProvenanceOf({ headers: { 'x-real-ip': '1', origin: 'tauri://localhost' } })
      ).toEqual({ via: 'nginx', origin: 'native' });
    });
  });

  describe('AvatarAccessDailyService', () => {
    function make(query: jest.Mock) {
      const tally = new AvatarAccessTally();
      const svc = new AvatarAccessDailyService({ query } as unknown as DataSource, tally);
      return { tally, svc };
    }

    it('writes the tally as ONE additive upsert and empties it', async () => {
      const query = jest.fn(async () => undefined);
      const { tally, svc } = make(query);
      tally.record(key('signed'), 3);
      tally.record(key('unsigned', 'nginx', 'web'));
      expect(await svc.flush()).toBe(2);
      expect(query).toHaveBeenCalledTimes(1);
      const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
      expect(sql).toMatch(/ON CONFLICT \(day, access, via, origin\)/);
      expect(sql).toMatch(/count = avatar_access_daily\.count \+ EXCLUDED\.count/);
      expect(params).toEqual([
        '2026-12-23',
        'signed',
        '-',
        '-',
        3,
        '2026-12-23',
        'unsigned',
        'nginx',
        'web',
        1,
      ]);
      expect(tally.pending).toBe(0);
    });

    it('an empty tally writes nothing', async () => {
      const query = jest.fn();
      const { svc } = make(query);
      expect(await svc.flush()).toBe(0);
      expect(query).not.toHaveBeenCalled();
    });

    it('a failed write keeps its rows: they go back and the next flush writes them', async () => {
      const query = jest
        .fn()
        .mockRejectedValueOnce(new Error('db down'))
        .mockResolvedValue(undefined);
      const { tally, svc } = make(query);
      tally.record(key('signed'), 5);
      expect(await svc.flush()).toBe(0);
      expect(errorLog).toHaveBeenCalled();
      expect(tally.pending).toBe(1);
      expect(await svc.flush()).toBe(1);
      expect((query.mock.calls[1] as unknown[][])[1]).toContain(5);
    });

    it('a flush joining one in flight also writes what arrived after its drain', async () => {
      const releases: (() => void)[] = [];
      const query = jest.fn(() => new Promise<void>((r) => releases.push(r)));
      const { tally, svc } = make(query);
      tally.record(key('signed'));
      const first = svc.flush();
      tally.record(key('signed', '-', '-', '2026-12-24')); // after the first drain
      const second = svc.flush(); // SIGTERM's flush
      releases[0]();
      await new Promise((r) => setImmediate(r));
      releases[1]();
      await Promise.all([first, second]);
      expect(query).toHaveBeenCalledTimes(2);
      expect(tally.pending).toBe(0);
    });

    it('SHUTDOWN WIRING: SIGTERM flushes the tally once the listener has drained', async () => {
      const flush = jest.fn(async () => 1);
      const handlers: Record<string, () => void> = {};
      const signals = { once: (e: string, h: () => void) => ((handlers[e] = h), signals) };
      const exit = jest.fn();
      const server = { close: (cb: (e?: Error) => void) => cb() };
      flushAvatarCountOnSigterm(server as never, () => ({ flush }), exit, signals as never);
      handlers.SIGTERM();
      await new Promise((r) => setImmediate(r));
      expect(flush).toHaveBeenCalledTimes(1);
      expect(exit).toHaveBeenCalledWith(0);
    });

    it('main.ts bootstraps the shutdown wiring (source read: bootstrap needs a database)', () => {
      const main = readFileSync(join(__dirname, '..', 'main.ts'), 'utf8');
      expect(main).toMatch(/flushAvatarCountOnSigterm\(\s*app\.getHttpServer\(\)/);
    });

    it('two flushes at once share one write', async () => {
      let release!: () => void;
      const query = jest.fn(() => new Promise<void>((r) => (release = r)));
      const { tally, svc } = make(query);
      tally.record(key('signed'));
      const a = svc.flush();
      const b = svc.flush();
      release();
      await Promise.all([a, b]);
      expect(query).toHaveBeenCalledTimes(1);
    });
  });
});
