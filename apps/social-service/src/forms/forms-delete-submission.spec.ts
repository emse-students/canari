import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { FormsService } from './forms.service';
import { FORM_ANSWER_PAID } from './answer-bounds';
import { PREVIOUS_PAYMENT_OPEN, PREVIOUS_PAYMENT_UNVERIFIED } from './seat-hold';

/**
 * AN ANSWER WHOSE PAYMENT WAS RECEIVED IS NEVER DELETED (owner, 2026-11-14): its manager refunds or
 * cancels it instead, and the refusal is TYPED (`FORM_ANSWER_PAID`), never prose. The status is
 * tested in the DELETE's own WHERE, so a payment confirmed after the read is refused too.
 */
function serviceWith(rows: {
  deleted: unknown[];
  after: { paymentStatus: string } | null;
  before?: string;
  /** What the order_ref read finds on the row: none by default (an answer with nothing unnamed). */
  held?: Record<string, unknown>;
  /** What reading Lydia by that order_ref answers. */
  read?: 'free' | 'paid' | { reason: string; unreadableCause?: string };
  /** Whether the row is still within its seat hold (a payment in progress), not past it. */
  withinHold?: boolean;
}) {
  const service = Object.create(FormsService.prototype) as FormsService;
  // The shape TypeORM's postgres driver answers a DELETE with: the rows, then the count.
  const query = jest.fn(async (_sql: string, _params: unknown[]) => [
    rows.deleted,
    rows.deleted.length,
  ]);
  const findOne = jest
    .fn()
    .mockResolvedValueOnce({ id: 's1', formId: 'f1', paymentStatus: rows.before ?? 'cancelled' })
    .mockResolvedValueOnce({ id: 's1', ...rows.held })
    .mockResolvedValueOnce(rows.after ? { id: 's1', ...rows.after } : null);
  const cancelSubmission = jest.fn(async () => ({ ok: true }));
  const readByOrderRef = jest.fn(async () => rows.read ?? 'free');
  // The delete runs in a transaction under the form's seat lock, which promotes the first in line
  // into the seat it frees: the lock answers nothing, and nobody waits here.
  const manager = {
    query: jest.fn(async (sql: string, params: unknown[]) =>
      sql.startsWith('SELECT 1 FROM forms') ? [] : query(sql, params)
    ),
    count: jest.fn(async () => 0),
  };
  const transaction = jest.fn(async (_level: string, run: (m: unknown) => Promise<unknown>) =>
    run(manager)
  );
  Object.assign(service, {
    submissionRepo: {
      findOne,
      query,
      count: jest.fn(async () => (rows.withinHold ? 1 : 0)),
      manager: { transaction },
    },
    logger: new Logger('test'),
    assertFormManager: jest.fn(async () => ({ id: 'f1' })),
    cancelSubmission,
    readByOrderRef,
  });
  return { service, query, cancelSubmission, readByOrderRef };
}

describe('FormsService.deleteSubmission', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('deletes an unpaid answer, the paid and pending statuses excluded in the statement itself', async () => {
    const { service, query, cancelSubmission } = serviceWith({
      deleted: [{ id: 's1' }],
      after: null,
    });
    await expect(service.deleteSubmission('s1', 'manager', false)).resolves.toBeUndefined();
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain('"paymentStatus" <> ALL');
    expect(params[1]).toEqual(['paid', 'paid_deposit', 'paid_over_capacity', 'pending']);
    expect(cancelSubmission).not.toHaveBeenCalled();
  });

  it('cancels a pending answer first, so its Lydia request is settled before the row goes', async () => {
    const { service, cancelSubmission } = serviceWith({
      before: 'pending',
      deleted: [{ id: 's1' }],
      after: null,
    });
    await expect(service.deleteSubmission('s1', 'manager', false)).resolves.toBeUndefined();
    expect(cancelSubmission).toHaveBeenCalledWith('s1', 'manager', false);
  });

  it('refuses a pending answer whose request is still live (PREVIOUS_PAYMENT_OPEN)', async () => {
    const { service } = serviceWith({
      before: 'pending',
      deleted: [],
      after: { paymentStatus: 'pending' },
    });
    const err = await service.deleteSubmission('s1', 'manager', false).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: PREVIOUS_PAYMENT_OPEN,
    });
  });

  it('refuses a paid answer with the typed 409, whatever the first read saw', async () => {
    const { service } = serviceWith({ deleted: [], after: { paymentStatus: 'paid' } });
    const err = await service.deleteSubmission('s1', 'manager', false).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({ code: FORM_ANSWER_PAID });
  });

  // THE ORDER_REF GOES WITH THE ROW (review of #4272): read at Lydia before the delete.
  const unnamed = { lydiaOrderRef: 'form:s1:0a1b2c3d', lydiaVendorToken: 'vendor' };

  it('reads an unnamed request at Lydia before deleting, and deletes when it is dead', async () => {
    const { service, readByOrderRef } = serviceWith({
      deleted: [{ id: 's1' }],
      after: null,
      held: unnamed,
      read: 'free',
    });
    await expect(service.deleteSubmission('s1', 'manager', false)).resolves.toBeUndefined();
    expect(readByOrderRef).toHaveBeenCalledWith(
      's1',
      'form:s1:0a1b2c3d',
      'vendor',
      'manager delete'
    );
  });

  it('refuses the delete, as a paid answer, when the unnamed request was paid', async () => {
    const { service, query } = serviceWith({
      deleted: [{ id: 's1' }],
      after: null,
      held: unnamed,
      read: 'paid',
    });
    const err = await service.deleteSubmission('s1', 'manager', false).catch((e: unknown) => e);
    expect((err as ConflictException).getResponse()).toMatchObject({ code: FORM_ANSWER_PAID });
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ['still open', { reason: 'open (code 0)' }],
    ['unreadable', { reason: 'unreadable', unreadableCause: 'socket hang up' }],
  ])(
    'refuses the delete, as in progress, while the unnamed request is %s within the hold',
    async (_l, read) => {
      const { service, query } = serviceWith({
        deleted: [{ id: 's1' }],
        after: null,
        held: unnamed,
        read,
        withinHold: true,
      });
      const err = await service.deleteSubmission('s1', 'manager', false).catch((e: unknown) => e);
      expect((err as ConflictException).getResponse()).toMatchObject({
        code: PREVIOUS_PAYMENT_OPEN,
      });
      expect(query).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['still open', { reason: 'open (code 0)' }],
    ['unreadable', { reason: 'unreadable', unreadableCause: 'socket hang up' }],
  ])(
    'refuses the delete as UNVERIFIED, never as a wait, past the hold while %s',
    async (_l, read) => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { service, query } = serviceWith({
        deleted: [{ id: 's1' }],
        after: null,
        held: unnamed,
        read,
      });
      const err = await service.deleteSubmission('s1', 'manager', false).catch((e: unknown) => e);
      expect((err as ConflictException).getResponse()).toMatchObject({
        code: PREVIOUS_PAYMENT_UNVERIFIED,
      });
      expect(query).not.toHaveBeenCalled();
      // The cause of an unreadable read is logged once, here.
      const causes = warn.mock.calls.filter((c) => String(c[0]).includes('socket hang up'));
      expect(causes).toHaveLength('unreadableCause' in read ? 1 : 0);
    }
  );

  it('is a 404 when the answer went meanwhile', async () => {
    const { service } = serviceWith({ deleted: [], after: null });
    await expect(service.deleteSubmission('s1', 'manager', false)).rejects.toBeInstanceOf(
      NotFoundException
    );
  });
});
