import { of, throwError } from 'rxjs';
import type { HttpService } from '@nestjs/axios';
import type { DataSource, EntityManager } from 'typeorm';
import { CalendarMonthMedia, calendarSheetBinding, spaceOfBinding } from './calendar-month-media';
import { CALENDAR_MONTH_ERROR } from './calendar-month-rules';

/**
 * The month calendar's media lifetime (review of #4342): a claim is all-or-nothing and never stored
 * on trust; a release re-reads the citations under the object's lock and never throws; the hourly
 * reconciliation releases exactly the claimed objects no row cites - a deleted space's among them.
 */
const LIVING = '11111111-1111-4111-8111-111111111111';
const DELETED = '22222222-2222-4222-8222-222222222222';

function setup(
  opts: {
    cited?: string[];
    listed?: Array<{ mediaId: string; space: string }>;
    emptied?: number;
  } = {}
) {
  const cited = new Set(opts.cited ?? []);
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('pg_advisory_xact_lock')) return [];
    if (sql.startsWith('DELETE FROM calendar_month_projects')) {
      return Array.from({ length: opts.emptied ?? 0 }, (_, i) => ({ id: `empty-${i}` }));
    }
    if (sql.includes('FROM spaces')) {
      return (params[0] as string[]).filter((id) => id === LIVING).map((id) => ({ id }));
    }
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
    of({
      data: {
        sheets: (opts.listed ?? []).map((l) => ({
          mediaId: l.mediaId,
          spaceId: calendarSheetBinding(l.space),
        })),
      },
    })
  );
  const http = { post, get } as unknown as HttpService;
  const media = new CalendarMonthMedia(http, db);
  const logged = { error: jest.fn(), warn: jest.fn(), log: jest.fn() };
  Object.assign((media as unknown as { logger: object }).logger, {
    error: logged.error,
    warn: logged.warn,
    log: logged.log,
    debug: () => {},
  });
  return { media, post, manager, logged, db };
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
    const { media, post } = setup({
      listed: [
        { mediaId: 'cited', space: LIVING },
        { mediaId: 'orphan', space: DELETED },
      ],
      cited: ['cited'],
    });
    expect(await media.reconcileOnce()).toBe(1);
    const released = post.mock.calls.filter((c) => String(c[0]).endsWith('release'));
    expect(released.map((c) => c[1])).toEqual([{ mediaIds: ['orphan'] }]);
  });

  it("tells a deleted space's orphans at info, and accuses one of a living space at WARN", async () => {
    const gone = setup({ listed: [{ mediaId: 'orphan', space: DELETED }] });
    await gone.media.reconcileOnce();
    expect(gone.logged.log).toHaveBeenCalledWith(expect.stringContaining('deleted space'));
    expect(gone.logged.warn).not.toHaveBeenCalled();

    const alive = setup({ listed: [{ mediaId: 'orphan', space: LIVING }] });
    await alive.media.reconcileOnce();
    expect(alive.logged.warn).toHaveBeenCalledWith(expect.stringContaining('living space'));
  });

  it('removes the saved projects covering no space (all deleted) before it lists the orphans, and says so', async () => {
    const { media, db, logged } = setup({ emptied: 2 });
    await media.reconcileOnce();
    const sweep = (db.query as jest.Mock).mock.calls[0][0] as string;
    expect(sweep).toContain('DELETE FROM calendar_month_projects');
    expect(sweep).toContain('NOT EXISTS');
    expect(logged.log).toHaveBeenCalledWith(expect.stringContaining('2 saved project(s)'));
  });

  it('reads a space out of its own binding only', () => {
    expect(spaceOfBinding(calendarSheetBinding(LIVING))).toBe(LIVING);
    expect(spaceOfBinding('poster-space')).toBeNull();
    expect(spaceOfBinding('calendar:not-a-uuid')).toBeNull();
    expect(spaceOfBinding(null)).toBeNull();
  });
});
