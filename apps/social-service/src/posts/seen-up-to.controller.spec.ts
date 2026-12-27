/// <reference types="jest" />

import { Logger } from '@nestjs/common';
import { SEEN_UP_TO_WRITE_SQL, SeenUpToService } from './seen-up-to.controller';
import { seenUpToSql } from './for-you-feed';

/**
 * "Seen up to" (owner, 2026-11-10, decision B): one date per account, written monotone and clamped,
 * read through THE scalar Pour toi's band asks. The monotone write itself is proven on PostgreSQL
 * (`for-you-feed.integration.spec.ts`); here the statement's shape and the service's decisions.
 */
describe('SeenUpToService', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const service = (rows: unknown[]) => {
    const query = jest.fn().mockResolvedValue(rows);
    return { query, svc: new SeenUpToService({ query } as never) };
  };

  it('reads through the one scalar the band asks, null when the feed never recorded one', async () => {
    const { query, svc } = service([{ seenUpTo: null }]);
    expect(await svc.read('u1')).toEqual({ seenUpTo: null });
    expect(query.mock.calls[0][0]).toContain(seenUpToSql('$1::varchar'));
    expect(await service([]).svc.read('u1')).toEqual({ seenUpTo: null });
    expect(await service([{ seenUpTo: 1700000000000 }]).svc.read('u1')).toEqual({
      seenUpTo: 1700000000000,
    });
  });

  it('writes monotone (GREATEST) and clamped to the database clock (LEAST ... now())', () => {
    expect(SEEN_UP_TO_WRITE_SQL).toContain(
      'GREATEST(user_seen_up_to."seenUpTo", EXCLUDED."seenUpTo")'
    );
    expect(SEEN_UP_TO_WRITE_SQL).toMatch(/LEAST\(.*now\(\)\)/);
  });

  it('answers the stored date, which may be newer than the one asked', async () => {
    const { query, svc } = service([{ seenUpTo: 2000 }]);
    expect(await svc.advance('u1', 1000)).toEqual({ seenUpTo: 2000 });
    expect(query).toHaveBeenCalledWith(SEEN_UP_TO_WRITE_SQL, ['u1', 1000]);
  });

  it('names each outcome on its own debug line and logs none at info (one PUT per scroll pause)', async () => {
    const log = jest.spyOn(Logger.prototype, 'log');
    const debug = jest.spyOn(Logger.prototype, 'debug');
    await service([{ seenUpTo: 1000 }]).svc.advance('u1', 1000);
    await service([{ seenUpTo: 2000 }]).svc.advance('u1', 1000);
    await service([{ seenUpTo: 900 }]).svc.advance('u1', 1000);
    expect(log).not.toHaveBeenCalled();
    const lines = debug.mock.calls.map((c) => String(c[0]));
    expect(lines[0]).toContain('advanced to 1000');
    expect(lines[1]).toContain('kept 2000');
    expect(lines[2]).toContain('clamped 1000 to 900');
  });
});
