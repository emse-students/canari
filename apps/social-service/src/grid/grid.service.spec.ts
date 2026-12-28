import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { RedisService } from '../common/redis/redis.service';
import { GRID_ERROR, GRID_MAX_CAMPUSES, GRID_MAX_FORMATIONS, GridService } from './grid.service';
import type { GridPublisher } from './grid-publisher';

/**
 * The grid service's own rules, with a fake database: the LOCK that orders pushes into MiConnect, the caps
 * core-service's push enforces, and the labels MiConnect's write policy accepts. (`loadGrid` is answered
 * by grid.jest-setup.ts.)
 */
function setup(
  opts: { campuses?: number; formations?: number; publish?: () => Promise<unknown> } = {}
) {
  const events: string[] = [];
  const manager = {
    query: jest.fn(async (sql: string) => {
      if (/pg_advisory_xact_lock/.test(sql)) events.push('lock');
      if (/count\(\*\)::int AS n FROM campuses/.test(sql)) return [{ n: opts.campuses ?? 2 }];
      if (/count\(\*\)::int AS n FROM formations/.test(sql)) return [{ n: opts.formations ?? 5 }];
      if (/INSERT INTO (campuses|formations)/.test(sql)) events.push('insert');
      if (/INSERT INTO grid_journal/.test(sql)) events.push('journal');
      return [];
    }),
  };
  const dataSource = {
    transaction: jest.fn(async (fn: (m: typeof manager) => unknown) => {
      events.push('begin');
      try {
        return await fn(manager);
      } finally {
        events.push('end');
      }
    }),
    query: jest.fn(async (sql: string) => {
      if (/INSERT INTO grid_journal/.test(sql)) events.push('journal');
      return [];
    }),
  };
  const publisher = {
    publish: jest.fn(
      opts.publish ??
        (async () => {
          events.push('publish');
          return { pushed: true };
        })
    ),
  };
  const service = new GridService(
    dataSource as unknown as DataSource,
    {} as RedisService,
    publisher as unknown as GridPublisher
  );
  return { service, events, publisher, dataSource, manager };
}

const lastQuery = (fn: jest.Mock): [string, unknown[]] => {
  const calls = fn.mock.calls as [string, unknown[]][];
  return calls[calls.length - 1];
};

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (e) {
    return (e as { getResponse(): { code: string } }).getResponse().code;
  }
};

describe('GridService', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  describe('the push into MiConnect', () => {
    it('reads and publishes UNDER the advisory lock, and journals after the lock is gone', async () => {
      const { service, events } = setup();
      await service.republish('admin-1');
      expect(events).toEqual(['begin', 'lock', 'publish', 'end', 'journal']);
    });

    it('two pushes never overlap: the second reads the grid only once the first is done', async () => {
      // The fake lock is a mutex held from `lock` to the end of the transaction, as pg_advisory_xact_lock.
      let held: Promise<void> = Promise.resolve();
      let running = 0;
      let overlapped = false;
      const { service, publisher, dataSource } = setup({
        publish: async () => {
          running++;
          if (running > 1) overlapped = true;
          await new Promise((r) => setTimeout(r, 5));
          running--;
          return { pushed: true };
        },
      });
      dataSource.transaction.mockImplementation(async (fn) => {
        const previous = held;
        let release!: () => void;
        held = new Promise((r) => (release = r));
        await previous;
        try {
          return await fn({ query: async () => [] } as never);
        } finally {
          release();
        }
      });
      await Promise.all([service.republish('a'), service.republish('b'), service.republish('c')]);
      expect(publisher.publish).toHaveBeenCalledTimes(3);
      expect(overlapped).toBe(false);
    });

    it('a refused push is journaled with its reason and rethrown', async () => {
      const failure = { getResponse: () => ({ reason: 'refused' }) };
      const { service, dataSource } = setup({
        publish: async () => {
          throw failure;
        },
      });
      await expect(service.republish('a')).rejects.toBe(failure);
      const [, params] = lastQuery(dataSource.query);
      expect(params[2]).toBe('miconnect_push_failed');
      expect(params[3]).toContain('refused');
    });

    it('the deploy push is journaled with no actor and the source "deploy"', async () => {
      const { service, dataSource } = setup();
      await service.republish('ignored', 'deploy');
      const [, params] = lastQuery(dataSource.query);
      expect(params.slice(0, 3)).toEqual([null, 'deploy', 'miconnect_pushed']);
    });
  });

  describe('the caps core-service enforces', () => {
    it('refuses a 13th campus and a 25th formation, with a typed 409 and no insert', async () => {
      const full = setup({ campuses: GRID_MAX_CAMPUSES, formations: GRID_MAX_FORMATIONS });
      expect(await codeOf(full.service.upsertCampus('lyon', 'Lyon', 'a'))).toBe(
        GRID_ERROR.LIMIT_REACHED
      );
      expect(await codeOf(full.service.upsertFormation('NEW', 'New', 'a'))).toBe(
        GRID_ERROR.LIMIT_REACHED
      );
      expect(full.events).not.toContain('insert');
      expect(full.publisher.publish).not.toHaveBeenCalled();
    });

    it('accepts the 12th campus and the 24th formation', async () => {
      const room = setup({ campuses: GRID_MAX_CAMPUSES - 1, formations: GRID_MAX_FORMATIONS - 1 });
      await room.service.upsertCampus('lyon', 'Lyon', 'a');
      await room.service.upsertFormation('NEW', 'New', 'a');
      expect(room.events.filter((e) => e === 'insert')).toHaveLength(2);
    });
  });

  describe('a label is what MiConnect accepts', () => {
    it.each([
      ['an inner tab', 'Saint\tEtienne'],
      ['a control character', 'Saint\u0007Etienne'],
      ['a C1 control character', 'Saint\u0085Etienne'],
      ['a line separator', 'Saint\u2028Etienne'],
      ['a paragraph separator', 'Saint\u2029Etienne'],
      ['an empty label', '   '],
      ['65 characters', 'x'.repeat(65)],
    ])('refuses %s', async (_what, label) => {
      const { service, publisher } = setup();
      expect(await codeOf(service.upsertCampus('lyon', label, 'a'))).toBe(GRID_ERROR.LABEL_INVALID);
      expect(publisher.publish).not.toHaveBeenCalled();
    });

    it('trims the ends and keeps accents', async () => {
      const { service, manager } = setup();
      await service.upsertCampus('lyon', '  Saint-Étienne  ', 'a');
      const calls = manager.query.mock.calls as unknown as [string, unknown[]][];
      const insert = calls.find(([sql]) => /INSERT INTO campuses/.test(sql));
      expect(insert?.[1]).toEqual(['lyon', 'Saint-Étienne']);
    });
  });
});
