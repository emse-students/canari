import { of, throwError } from 'rxjs';
import type { HttpService } from '@nestjs/axios';
import type { DataSource, EntityManager } from 'typeorm';
import { CalendarMonthMedia, calendarSheetBinding } from './calendar-month-media';
import { CALENDAR_MONTH_ERROR } from './calendar-month-rules';

/**
 * The month calendar's media lifetime (review of #4342): a claim is all-or-nothing and never stored
 * on trust; a release re-reads the citations under the object's lock and never throws; the hourly
 * reconciliation releases exactly the claimed objects no row cites - a deleted space's among them.
 */
function setup(opts: { cited?: string[]; listed?: string[] } = {}) {
  const cited = new Set(opts.cited ?? []);
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('pg_advisory_xact_lock')) return [];
    if (sql.includes('UNION ALL')) return cited.has(params[0] as string) ? [{}] : [];
    if (sql.includes('= ANY($1)')) {
      return (params[0] as string[]).filter((id) => cited.has(id)).map((id) => ({ id }));
    }
    throw new Error(`unexpected SQL: ${sql.slice(0, 60)}`);
  });
  const manager = { query } as unknown as Pick<EntityManager, 'query'>;
  const db = {
    query,
    transaction: async <T>(fn: (m: typeof manager) => Promise<T>) => fn(manager),
  } as unknown as DataSource;
  const post = jest.fn((url: string, body: { mediaIds: string[] }) =>
    of({
      data: url.endsWith('claim')
        ? { claimed: body.mediaIds, refused: [] }
        : { released: body.mediaIds, refused: [] },
    })
  );
  const get = jest.fn(() =>
    of({ data: { sheets: (opts.listed ?? []).map((mediaId) => ({ mediaId, spaceId: 's' })) } })
  );
  const http = { post, get } as unknown as HttpService;
  const media = new CalendarMonthMedia(http, db);
  const logged = { error: jest.fn(), warn: jest.fn() };
  Object.assign((media as unknown as { logger: object }).logger, {
    error: logged.error,
    warn: logged.warn,
    log: () => {},
    debug: () => {},
  });
  return { media, post, manager, logged };
}

describe('CalendarMonthMedia', () => {
  it('claims every id for the space, bound to the space', async () => {
    const { media, post, manager } = setup();
    await media.claim(manager, ['b', 'a', 'a'], 'user', 'space-1');
    expect(post).toHaveBeenCalledWith(
      expect.stringContaining('calendar-sheet-claim'),
      { mediaIds: ['b', 'a'], ownerId: 'user', spaceId: calendarSheetBinding('space-1') },
      expect.anything()
    );
  });

  it('refuses the write when one id is refused, and when nobody answers', async () => {
    const { media, post, manager } = setup();
    post.mockReturnValueOnce(of({ data: { claimed: ['a'], refused: ['b'] } }));
    await expect(media.claim(manager, ['a', 'b'], 'user', 's')).rejects.toMatchObject({
      response: { code: CALENDAR_MONTH_ERROR.MEDIA_NOT_YOURS },
    });
    post.mockReturnValueOnce(throwError(() => new Error('down')));
    await expect(media.claim(manager, ['a'], 'user', 's')).rejects.toMatchObject({
      response: { code: CALENDAR_MONTH_ERROR.TRY_AGAIN },
    });
  });

  it('releases only what no row cites, and logs a failed release at ERROR without throwing', async () => {
    const { media, post, logged } = setup({ cited: ['kept'] });
    await media.releaseUncited(['kept', 'gone'], 'test');
    const released = post.mock.calls.filter((c) => String(c[0]).endsWith('release'));
    expect(released.map((c) => c[1])).toEqual([{ mediaIds: ['gone'] }]);
    post.mockReturnValueOnce(throwError(() => new Error('down')));
    await expect(media.releaseUncited(['gone'], 'test')).resolves.toBeUndefined();
    expect(logged.error).toHaveBeenCalled();
  });

  it("reconciles: releases the claimed objects no row cites - a deleted space's", async () => {
    const { media, post } = setup({ listed: ['cited', 'orphan'], cited: ['cited'] });
    expect(await media.reconcileOnce()).toBe(1);
    const released = post.mock.calls.filter((c) => String(c[0]).endsWith('release'));
    expect(released.map((c) => c[1])).toEqual([{ mediaIds: ['orphan'] }]);
  });
});
