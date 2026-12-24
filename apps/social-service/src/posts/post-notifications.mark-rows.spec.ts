/// <reference types="jest" />

import { PostNotificationsService } from './post-notifications.service';

/** THE GUARD OF `markRowsRead`: ids and/or a bound, the bound clamped to now, nothing otherwise. */
describe('PostNotificationsService.markRowsRead', () => {
  const sent: { sql: string; params: unknown[] }[] = [];

  function service(): PostNotificationsService {
    const notifRepo = {
      manager: {
        transaction: (work: (tx: { query: (sql: string, p?: unknown[]) => unknown }) => unknown) =>
          work({
            query: (sql: string, params: unknown[] = []) => {
              sent.push({ sql, params });
              return Promise.resolve([]);
            },
          }),
      },
    };
    return new PostNotificationsService(notifRepo as never, {} as never, {} as never, {} as never);
  }
  const dateUpdates = () => sent.filter((s) => s.sql.includes('"createdAt" <'));

  beforeEach(() => {
    sent.length = 0;
  });

  it('reads the rows at or before a bound when the ids are empty', async () => {
    const upTo = new Date('2026-12-01T10:00:00.123Z');
    await service().markRowsRead('reader', [], upTo);
    expect(dateUpdates()).toHaveLength(1);
    expect(dateUpdates()[0].params).toEqual(['reader', upTo]);
  });

  it('is a no-op with no ids and no bound', async () => {
    expect(await service().markRowsRead('reader', [])).toEqual({ ok: true });
    expect(sent).toHaveLength(0);
  });

  it('clamps a bound in the future to now, so it marks only rows that already exist', async () => {
    const before = Date.now();
    await service().markRowsRead('reader', [], new Date(before + 86_400_000));
    const bound = dateUpdates()[0].params[1] as Date;
    expect(bound.getTime()).toBeGreaterThanOrEqual(before);
    expect(bound.getTime()).toBeLessThanOrEqual(Date.now());
  });
});
