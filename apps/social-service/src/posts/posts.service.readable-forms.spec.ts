import { PostsService } from './posts.service';

/**
 * A served post names only the forms its reader may read (`PostsService.serveReadableForms`): the
 * rule of `FormsService.readVerdict`, so a card is never asked to draw a form the summaries refuse.
 */
describe('PostsService.serveReadableForms', () => {
  const reachableIds = new Set<string>();
  const formRows = new Map<string, { id: string; associationId: string | null; ownerId: string }>();
  const mayAct = jest.fn();

  const formRepo = {
    find: jest.fn(async (opts: { select: Record<string, boolean>; where: unknown }) => {
      if (Array.isArray(opts.where)) {
        return (opts.where as { id: string }[]).filter((w) => reachableIds.has(w.id));
      }
      const wanted = (opts.where as { id: { _value: string[] } }).id._value;
      return wanted.flatMap((id) => (formRows.has(id) ? [formRows.get(id)!] : []));
    }),
  };
  const service = new PostsService(
    { manager: { getRepository: () => formRepo } } as never,
    {} as never,
    {} as never,
    { mayAct } as never,
    {} as never,
    {} as never
  );
  const serve = (
    rows: { forms?: { id: string }[]; attachedFormId?: string | null }[],
    viewer: { userId?: string; isGlobalAdmin: boolean }
  ) =>
    (service as unknown as { serveReadableForms: typeof serve }).serveReadableForms(rows, viewer);

  beforeEach(() => {
    reachableIds.clear();
    formRows.clear();
    mayAct.mockReset();
    formRepo.find.mockClear();
  });

  it('keeps a published form, drops a draft or deleted one the reader does not manage', async () => {
    reachableIds.add('pub');
    formRows.set('draft', { id: 'draft', associationId: 'assoc', ownerId: 'someone' });
    mayAct.mockResolvedValue(false);
    const row = {
      forms: [{ id: 'pub' }, { id: 'draft' }, { id: 'gone' }],
      attachedFormId: 'draft',
    };
    await serve([row], { userId: 'reader', isGlobalAdmin: false });
    expect(row.forms).toEqual([{ id: 'pub' }]);
    expect(row.attachedFormId).toBeNull();
  });

  it('keeps an unreachable form for the reader who manages it, and for a platform admin', async () => {
    formRows.set('draft', { id: 'draft', associationId: 'assoc', ownerId: 'someone' });
    mayAct.mockResolvedValue(true);
    const mine = { forms: [{ id: 'draft' }] };
    await serve([mine], { userId: 'manager', isGlobalAdmin: false });
    expect(mine.forms).toEqual([{ id: 'draft' }]);

    mayAct.mockResolvedValue(false);
    const admin = { forms: [{ id: 'draft' }] };
    await serve([admin], { userId: 'admin', isGlobalAdmin: true });
    expect(admin.forms).toEqual([{ id: 'draft' }]);
  });

  it('asks once per page: a form named by many posts is read once, and a page with no form reads nothing', async () => {
    reachableIds.add('pub');
    await serve(
      [{ forms: [{ id: 'pub' }] }, { forms: [{ id: 'pub' }] }, { attachedFormId: 'pub' }],
      {
        userId: 'r',
        isGlobalAdmin: false,
      }
    );
    expect(formRepo.find).toHaveBeenCalledTimes(1);
    formRepo.find.mockClear();
    await serve([{}, { forms: [] }], { userId: 'r', isGlobalAdmin: false });
    expect(formRepo.find).not.toHaveBeenCalled();
  });

  it('an anonymous reader never manages anything', async () => {
    formRows.set('draft', { id: 'draft', associationId: null, ownerId: 'owner' });
    const row = { forms: [{ id: 'draft' }] };
    await serve([row], { isGlobalAdmin: false });
    expect(row.forms).toEqual([]);
    expect(mayAct).not.toHaveBeenCalled();
  });
});
