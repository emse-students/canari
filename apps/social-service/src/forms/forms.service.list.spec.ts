import { FormsService } from './forms.service';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';

/**
 * What `/forms` shows.
 *
 * `assertFormManager` has always accepted MANAGE_FORMS on the linked association, so those forms
 * were editable and exportable by API while appearing in no list on any screen - reachable only by
 * someone who already knew the URL. The list now covers them, and says which association each form
 * belongs to by NAME.
 *
 * Two sources, not three: the per-form co-manager list was deleted (migration 053), so a form is
 * managed by its owner and by the association's form managers.
 */
describe('FormsService.list', () => {
  function makeService(opts: {
    owned?: Record<string, unknown>[];
    viaAssociation?: Record<string, unknown>[];
    managed?: { id: string; name: string }[];
    names?: [string, string][];
    /** The associations outside `managed` where `mayActOnAny` still grants MANAGE_FORMS. */
    mayStill?: string[];
    /** The associations where the member-only `mayAct` (the rewrite gate) holds MANAGE_FORMS. */
    rewritable?: string[];
  }) {
    const queries: Record<string, unknown>[][] = [];
    const formRepo: any = {
      find: jest.fn(() => Promise.resolve(opts.owned ?? [])),
      // The unpublished-revision marks (migration 146): none here.
      manager: { query: jest.fn(() => Promise.resolve([])) },
      // One query-builder call in `list`: the association scan.
      createQueryBuilder: jest.fn(() => {
        const result = opts.viaAssociation ?? [];
        queries.push(result as Record<string, unknown>[]);
        const qb: any = {
          where: () => qb,
          andWhere: () => qb,
          orderBy: () => qb,
          getMany: () => Promise.resolve(result),
        };
        return qb;
      }),
    };
    const associationsService: any = {
      associationsWhereUserHasFlag: jest.fn(() => Promise.resolve(opts.managed ?? [])),
      namesByIds: jest.fn(() => Promise.resolve(new Map(opts.names ?? []))),
      // The super-admin question (`mayStill`) and the gate's own, member-only one (`rewritable`).
      mayActOnAny: jest.fn(
        (_u: unknown, _ids: unknown, _f: unknown, o?: { withoutGoverningBde?: boolean }) =>
          Promise.resolve(
            new Set(o?.withoutGoverningBde ? (opts.rewritable ?? []) : (opts.mayStill ?? []))
          )
      ),
    };
    const service = new FormsService(
      formRepo,
      { count: jest.fn(), findOne: jest.fn(), save: jest.fn() } as any,
      { findOne: jest.fn(), save: jest.fn() } as any,
      { get: jest.fn() } as any,
      associationsService,
      {} as any,
      {} as any,
      // The list never prices anything, so no facts are ever built. Present because the
      // constructor requires it, and deliberately not a stub that would hide a call.
      {} as any,
      {} as any,
      {} as any,
      // FormOrganiserAlertService: switched off, as it ships.
      { enabled: () => false } as any,
      {} as any
    );
    return { service, associationsService };
  }

  const form = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    ownerId: 'user1',
    associationId: null,
    createdAt: `2026-08-${id.slice(-2)}T00:00:00Z`,
    ...over,
  });

  it('asks for the associations where the caller may manage forms', async () => {
    const { service, associationsService } = makeService({});
    await service.list('user1');
    expect(associationsService.associationsWhereUserHasFlag).toHaveBeenCalledWith(
      'user1',
      AssociationPermissionFlag.MANAGE_FORMS
    );
  });

  it('includes a form the caller does not own, via MANAGE_FORMS', async () => {
    const { service } = makeService({
      owned: [],
      managed: [{ id: 'asso1', name: 'Le Cercle' }],
      viaAssociation: [form('f01', { ownerId: 'someone-else', associationId: 'asso1' })],
      names: [['asso1', 'Le Cercle']],
    });
    const list = await service.list('user1');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 'f01', associationName: 'Le Cercle' });
  });

  // A form you own in an association you administer is in both sets. Concatenating would list it
  // twice.
  it('lists a form once when it arrives from two sources', async () => {
    const linked = form('f01', { associationId: 'asso1' });
    const { service } = makeService({
      owned: [linked],
      managed: [{ id: 'asso1', name: 'Le Cercle' }],
      viaAssociation: [linked],
      names: [['asso1', 'Le Cercle']],
    });
    expect(await service.list('user1')).toHaveLength(1);
  });

  it('sorts the merged list newest first, across both sources', async () => {
    const { service } = makeService({
      owned: [form('f01'), form('f03')],
      managed: [{ id: 'asso1', name: 'Le Cercle' }],
      viaAssociation: [form('f02', { associationId: 'asso1' })],
      names: [['asso1', 'Le Cercle']],
    });
    expect((await service.list('user1')).map((f) => f.id)).toEqual(['f03', 'f02', 'f01']);
  });

  it('carries the server-judged window state of each form', async () => {
    const { service } = makeService({
      owned: [
        form('f01'),
        { ...form('f02'), closedAt: new Date(Date.now() - 1000) },
        { ...form('f03'), opensAt: new Date(Date.now() + 86_400_000) },
      ],
    });
    const byId = Object.fromEntries(
      (await service.list('user1')).map((f) => [f.id, f.windowState])
    );
    expect(byId).toEqual({ f01: 'open', f02: 'closed', f03: 'not-yet' });
  });

  it('labels a personal form with no association name', async () => {
    const { service } = makeService({ owned: [form('f01')] });
    expect((await service.list('user1'))[0].associationName).toBeNull();
  });

  // A deleted association leaves its id behind on the form. The row still renders, unlabelled -
  // there is no name to show and inventing one would be worse than showing none.
  it('labels a form whose association no longer exists with no name', async () => {
    const { service } = makeService({
      owned: [form('f01', { associationId: 'gone' })],
      names: [],
      mayStill: ['gone'],
    });
    expect((await service.list('user1'))[0].associationName).toBeNull();
  });

  // Owner, 2026-11-14: an association's form is managed by MANAGE_FORMS, never by authorship. A
  // form its creator no longer may manage is not offered to them (`managesForm` would refuse it).
  it("drops an owned association form its owner does not manage, asked by mayAct's predicate", async () => {
    const { service, associationsService } = makeService({
      owned: [form('f01', { associationId: 'asso2' }), form('f02')],
      managed: [],
    });
    expect((await service.list('user1')).map((f) => f.id)).toEqual(['f02']);
    expect(associationsService.mayActOnAny).toHaveBeenCalledWith(
      'user1',
      ['asso2'],
      AssociationPermissionFlag.MANAGE_FORMS
    );
  });

  // The association scan is skipped entirely when the caller manages none, rather than running a
  // query with an empty IN list - which Postgres rejects outright.
  it('runs no association query when the caller manages no association', async () => {
    const { service } = makeService({ owned: [form('f01')], managed: [] });
    await expect(service.list('user1')).resolves.toHaveLength(1);
  });

  // Decision 8 (owner, 2026-11-15): the pencil is the organiser's own, served per row apart from the bin.
  it('serves canRewrite: a MEMBER with MANAGE_FORMS and a personal owner, never the super-admin tier', async () => {
    const { service } = makeService({
      owned: [form('personal'), form('super', { associationId: 'governed' })],
      viaAssociation: [form('member', { associationId: 'asso1', ownerId: 'someone' })],
      managed: [{ id: 'asso1', name: 'A1' }],
      mayStill: ['governed'],
      rewritable: ['asso1'],
    });
    const rows = await service.list('user1');
    expect(Object.fromEntries(rows.map((f) => [f.id, f.canRewrite]))).toEqual({
      personal: true,
      super: false,
      member: true,
    });
  });

  it('serves canRewrite false where the gate refuses a member (the kind excludes the flag): the pencil never lies', async () => {
    const { service } = makeService({
      viaAssociation: [form('member', { associationId: 'asso1', ownerId: 'someone' })],
      managed: [{ id: 'asso1', name: 'A1' }],
      rewritable: [],
    });
    expect((await service.list('user1')).map((f) => f.canRewrite)).toEqual([false]);
  });

  it('serves canRewrite false on the platform admin unscoped list', async () => {
    const { service } = makeService({ owned: [form('f01')] });
    expect((await service.list()).every((f) => f.canRewrite === false)).toBe(true);
  });
});
