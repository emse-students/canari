import { AssociationsService } from './associations.service';
import { LOCK_ASSOCIATIONS_REACHED_BY_COORGANISATION_SQL } from './association-delete-lock';
import { Association } from './entities/association.entity';
import { AssociationCalendarEvent } from './entities/association-calendar-event.entity';
import { AssociationMember } from './entities/association-member.entity';
import { of } from 'rxjs';
import { retireForms } from '../forms/retire-forms';
import { DEPENDENCY_DELETE_ADMIN_ONLY } from '../spaces/dependency-rules';
import { Logger } from '@nestjs/common';
import { LYDIA_CASHIERS_LIVE, LYDIA_CASHIER_IN_FLIGHT } from './lydia-cashier-claim';

jest.mock('../forms/retire-forms', () => ({
  retireForms: jest.fn(() => Promise.resolve({ archived: 1, deleted: 0 })),
}));

/**
 * Deleting an association deletes its forms IN THE SAME TRANSACTION. Found on dev 2026-10-07: the
 * paid form of a deleted institution stayed alive and was shown as "Personnel", because
 * `forms.associationId` carries no foreign key and `remove` never touched the table.
 */
/** What the dependency axis holds about the association being deleted (WP-D1). */
interface Dependents {
  governs: number;
  children: string[];
  spaces: string[];
  labelled: string[];
}
const NONE: Dependents = { governs: 0, children: [], spaces: [], labelled: [] };

function makeService(
  posters: { id: string }[] = [],
  stillCited: string[] = [],
  dependents: Dependents = NONE,
  cashiers: Array<{ vendorToken: string; owed: boolean; untried?: boolean }> = [],
  claimed = false
) {
  const rows = (ids: string[]) => [ids.map((id) => ({ id })), ids.length];
  // The release re-reads, per poster and under its lock, whether a surviving space cites it.
  const manager = {
    delete: jest.fn(() => Promise.resolve({ affected: 1 })),
    query: jest.fn((sql: string, params: unknown[]) =>
      Promise.resolve(
        // An UPDATE ... RETURNING answers [rows, count] through TypeORM (the dependents release).
        sql.startsWith('UPDATE associations SET "parentAssociationId"')
          ? rows(dependents.children)
          : sql.startsWith('UPDATE spaces')
            ? rows(dependents.spaces)
            : sql.startsWith('UPDATE associations SET "displayParentAssociationId"')
              ? rows(dependents.labelled)
              : sql.includes('FROM lydia_cashiers')
                ? cashiers
                : sql.includes('AS claimed FROM associations')
                  ? [{ claimed }]
                  : sql.includes('AS governs')
                    ? [{ governs: dependents.governs, children: dependents.children.length }]
                    : sql.includes('LIMIT 1') && stillCited.includes(params[0] as string)
                      ? [1]
                      : []
      )
    ),
  };
  const assoRepo = {
    manager: {
      transaction: jest.fn((work: (m: typeof manager) => unknown) => work(manager)),
      // The association's posters, read before its delete.
      query: jest.fn(() => Promise.resolve(posters)),
    },
  };
  const count = jest.fn(() => Promise.resolve(2));
  const redis = { scan: jest.fn(), del: jest.fn() };
  const httpService = {
    post: jest.fn((_url: string, body: { mediaIds: string[] }) =>
      of({ data: { released: body.mediaIds, refused: [] } })
    ),
  };
  const service = new AssociationsService(
    assoRepo as never, // assoRepo
    { count } as never, // memberRepo
    { count } as never, // calendarRepo
    undefined as never, // coOwnerRepo
    undefined as never, // docRepo
    undefined as never, // reviewerGrantRepo
    undefined as never, // postRepo
    { count } as never, // formRepo
    undefined as never, // productRepo
    redis as never, // redis
    httpService as never, // httpService
    undefined as never, // notifications
    undefined as never, // userTagService
    { enabled: () => false, tell: async () => 0 } as never // lydiaNotifier
  );
  jest
    .spyOn(
      service as unknown as { invalidatePostListCaches: () => Promise<void> },
      'invalidatePostListCaches'
    )
    .mockResolvedValue(undefined);
  return { service, manager, assoRepo, httpService };
}

describe('AssociationsService.remove - the forms go with the association', () => {
  it('deletes events, forms, members and the association through ONE transaction', async () => {
    const { service, manager, assoRepo } = makeService();

    await expect(service.remove('asso-1', 'admin-1', true)).resolves.toEqual({ ok: true });

    expect(assoRepo.manager.transaction).toHaveBeenCalledTimes(1);
    expect(manager.delete.mock.calls).toEqual([
      [AssociationCalendarEvent, { associationId: 'asso-1' }],
      [AssociationMember, { associationId: 'asso-1' }],
      [Association, 'asso-1'],
    ]);
    // Forms go through `retireForms`: archived when they hold submissions (`submissions_form_fk`),
    // deleted otherwise - never a bare `manager.delete(Form, ...)`, which the key would refuse.
    expect(retireForms).toHaveBeenCalledWith(manager, { associationId: 'asso-1' });
  });

  it('locks the association and every one its co-organisation reaches FOR UPDATE, in id order, before it deletes anything', async () => {
    const { service, manager } = makeService();

    await service.remove('asso-1', 'admin-1', true);

    const lock = manager.query.mock.calls.findIndex(
      ([sql]) => sql === LOCK_ASSOCIATIONS_REACHED_BY_COORGANISATION_SQL
    );
    expect(lock).toBeGreaterThan(-1);
    expect(manager.query.mock.calls[lock][1]).toEqual(['asso-1']);
    // Before the event delete, whose 074 trigger takes co-organisation proposals.
    expect(manager.query.mock.invocationCallOrder[lock]).toBeLessThan(
      manager.delete.mock.invocationCallOrder[0]
    );
  });
});

describe('AssociationsService.remove - a Lydia Business with cashiers to remove refuses the delete', () => {
  it('a live Tresorier, Vendeur or Responsable other number: the typed 409, nothing deleted', async () => {
    const { service, manager } = makeService([], [], NONE, [
      { vendorToken: 'vendor-1', owed: false },
      { vendorToken: 'vendor-1', owed: true },
    ]);
    await expect(service.remove('asso-1', 'admin-1', true)).rejects.toMatchObject({
      status: 409,
      response: { code: LYDIA_CASHIERS_LIVE },
    });
    expect(manager.delete).not.toHaveBeenCalled();
  });

  it('a platform admin deletes past owed numbers ALL flagged not confirmed: one AUDIT ERROR per number left at Lydia', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service, manager } = makeService([], [], NONE, [
      { vendorToken: 'vendor-1', owed: true, untried: false },
      { vendorToken: 'vendor-1', owed: true, untried: false },
      { vendorToken: 'vendor-1', owed: false, untried: false },
    ]);
    await expect(service.remove('asso-1', 'admin-1', true, true)).resolves.toEqual({ ok: true });
    expect(manager.delete).toHaveBeenCalled();
    const lines = error.mock.calls.map((call) => String(call[0]));
    expect(lines.filter((line) => line.includes('PAST an owed cashier number'))).toHaveLength(2);
    expect(lines.some((line) => line.includes('platform admin admin-1'))).toBe(true);
    error.mockRestore();
  });

  it('the override keeps the refusal while ONE owed number was never tried (no proof the removal was attempted)', async () => {
    const { service, manager } = makeService([], [], NONE, [
      { vendorToken: 'vendor-1', owed: true, untried: false },
      { vendorToken: 'vendor-1', owed: true, untried: true },
    ]);
    await expect(service.remove('asso-1', 'admin-1', true, true)).rejects.toMatchObject({
      status: 409,
      response: { code: LYDIA_CASHIERS_LIVE },
    });
    expect(manager.delete).not.toHaveBeenCalled();
  });

  it("the override is a platform admin's: asked by anyone else it is ignored and the refusal stands", async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, manager } = makeService([], [], NONE, [
      { vendorToken: 'vendor-1', owed: true, untried: false },
    ]);
    await expect(service.remove('asso-1', 'bde-1', false, true)).rejects.toMatchObject({
      status: 409,
      response: { code: LYDIA_CASHIERS_LIVE },
    });
    expect(manager.delete).not.toHaveBeenCalled();
    expect(String(warn.mock.calls)).toContain('the cashier override is a platform admin');
    warn.mockRestore();
  });

  it('a cashier step in flight: the typed 409, nothing deleted - its record would land on a row the delete took', async () => {
    const { service, manager } = makeService([], [], NONE, [], true);
    await expect(service.remove('asso-1', 'admin-1', true)).rejects.toMatchObject({
      status: 409,
      response: { code: LYDIA_CASHIER_IN_FLIGHT },
    });
    expect(manager.delete).not.toHaveBeenCalled();
  });

  it('the Responsable current number alone: the delete goes on, the kept cashier said at ERROR', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service } = makeService([], [], NONE, [{ vendorToken: 'vendor-1', owed: false }]);
    await expect(service.remove('asso-1', 'admin-1', true)).resolves.toEqual({ ok: true });
    expect(String(error.mock.calls)).toContain('deleted with a LIVE cashier row');
    error.mockRestore();
  });
});

describe('AssociationsService.remove - its booking spaces go, and their posters are released', () => {
  it('releases every poster of its spaces to the idle sweep once the association is gone', async () => {
    const { service, assoRepo, httpService } = makeService([
      { id: 'poster-1' },
      { id: 'poster-2' },
    ]);

    await expect(service.remove('asso-1', 'admin-1', true)).resolves.toEqual({ ok: true });

    expect(assoRepo.manager.query).toHaveBeenCalledWith(
      expect.stringContaining('FROM booking_spaces'),
      ['asso-1']
    );
    expect(httpService.post.mock.calls).toEqual([
      [
        expect.stringContaining('media/internal/poster-release'),
        { mediaIds: ['poster-1'] },
        expect.anything(),
      ],
      [
        expect.stringContaining('media/internal/poster-release'),
        { mediaIds: ['poster-2'] },
        expect.anything(),
      ],
    ]);
  });

  it('keeps a poster another space still cites (review of #2045)', async () => {
    const { service, httpService } = makeService(
      [{ id: 'poster-1' }, { id: 'poster-2' }],
      ['poster-2']
    );

    await service.remove('asso-1', 'admin-1', true);

    expect(httpService.post.mock.calls.map((c) => c[1])).toEqual([{ mediaIds: ['poster-1'] }]);
  });

  it('asks the media service nothing when no space had a poster', async () => {
    const { service, httpService } = makeService();
    await service.remove('asso-1', 'admin-1', true);
    expect(httpService.post).not.toHaveBeenCalled();
  });
});

/**
 * A DELETE CHANGES DEPENDENCIES, AND ONLY THE PLATFORM ADMIN CHANGES ONE (owner A4; WP-D1 review F7):
 * an association that governs a space or has children is deleted by the platform admin alone, and
 * every release - a child's parent, a space's governor, a list's label - is journaled.
 */
describe('AssociationsService.remove - the dependency axis', () => {
  const journalLines = (manager: { query: jest.Mock }) =>
    manager.query.mock.calls
      .filter(([sql]) => String(sql).includes('INSERT INTO dependency_journal'))
      .map(([, params]) => params);

  it('refuses a non-admin the delete of a BDE with children, typed, and deletes nothing', async () => {
    const { service, manager } = makeService([], [], { ...NONE, governs: 2, children: ['c1'] });

    const refusal = await service.remove('bde-1', 'star-1', false).catch((e: unknown) => e);

    expect((refusal as { getStatus(): number }).getStatus()).toBe(403);
    expect((refusal as { getResponse(): { code: string } }).getResponse().code).toBe(
      DEPENDENCY_DELETE_ADMIN_ONLY
    );
    expect(manager.delete).not.toHaveBeenCalled();
  });

  it('refuses a non-admin an association with children only, and lets a lone one go', async () => {
    const parent = makeService([], [], { ...NONE, children: ['c1'] });
    await expect(parent.service.remove('a-1', 'star-1', false)).rejects.toMatchObject({
      response: { code: DEPENDENCY_DELETE_ADMIN_ONLY },
    });
    const lone = makeService();
    await expect(lone.service.remove('a-2', 'star-1', false)).resolves.toEqual({ ok: true });
  });

  it('lets the platform admin delete it, journaling every child, space and label released', async () => {
    const { service, manager } = makeService([], [], {
      governs: 1,
      children: ['c1'],
      spaces: ['s1'],
      labelled: ['l1'],
    });

    await expect(service.remove('bde-1', 'admin-1', true)).resolves.toEqual({ ok: true });

    expect(journalLines(manager)).toEqual([
      ['entity', 'c1', 'bde-1', null, 'admin-1', 'admin'],
      ['space', 's1', 'bde-1', null, 'admin-1', 'admin'],
      ['label', 'l1', 'bde-1', null, 'admin-1', 'admin'],
    ]);
    expect(manager.query).not.toHaveBeenCalledWith(expect.stringContaining('AS governs'), [
      'bde-1',
    ]);
  });
});
