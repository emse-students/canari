import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import {
  FORM_ORGANISER_ALERT_ENABLED,
  FORM_PAID_OVER_CAPACITY_REFUND_TYPE,
  FORM_PAID_OVER_CAPACITY_TYPE,
  FormOrganiserAlertService,
  REFUNDER_FLAGS,
} from './organiser-alert.service';

/**
 * WHO the organiser alert tells and WHAT it says. The AT MOST ONCE around it is `markPaid`'s, in
 * `forms.service.seat-hold.spec.ts`; the same against a real database is
 * `organiser-alert.integration.spec.ts`.
 */
describe('FormOrganiserAlertService', () => {
  /**
   * `refunders` are the rows `refundersOfBusiness` reads: each association holding the Business that
   * took the payment, with a member holding both refund rights (or none). `receiverId` is the form's
   * association's payment delegation receiver.
   */
  function make(
    holders: string[] = [],
    refunders: { associationId: string; userId: string | null }[] = [],
    receiverId: string | null = null
  ) {
    const associationsService = { listFlagHolders: jest.fn(async () => holders) };
    const notifications = {
      createNotificationRows: jest.fn(
        async (d: { rows: { recipientId: string }[] }) => d.rows.length
      ),
    };
    const push = { notifyContent: jest.fn(async () => undefined) };
    const manager = { transaction: 'the alert transaction' };
    const dataSource = {
      query: jest.fn(async (sql: string) =>
        sql.includes('paymentParentAssociationId') ? [{ receiverId }] : refunders
      ),
      transaction: jest.fn(async (fn: (m: unknown) => Promise<unknown>) => fn(manager)),
    };
    const service = new FormOrganiserAlertService(
      associationsService as any,
      notifications as any,
      push as any,
      dataSource as any
    );
    return { service, associationsService, notifications, push, dataSource, manager };
  }
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  /** The rows written for `type`, as `[postId, recipientId, meta]`, over every insert of it. */
  const rowsFor = (notifications: ReturnType<typeof make>['notifications'], type: string) =>
    (
      notifications.createNotificationRows.mock.calls as unknown as [
        { type: string; postId: string; rows: { recipientId: string; meta: unknown }[] },
      ][]
    )
      .filter(([d]) => d.type === type)
      .flatMap(([d]) => d.rows.map((r) => [d.postId, r.recipientId, r.meta]));

  // The kill switch is a deliberate pull request, not a forgotten constant: it flipped on with the
  // 1.7.0 floor (#2228 shipped in v1.4.0), and turning it off again must change this too.
  it('ships switched on, the 1.7.0 floor covering #2228', () => {
    expect(FORM_ORGANISER_ALERT_ENABLED).toBe(true);
    expect(make().service.enabled()).toBe(true);
  });

  it("tells a personal form's owner alone, and asks no association", async () => {
    const { service, associationsService, notifications } = make();
    await service.tell({ id: 'f1', title: 'Gala', ownerId: 'owner', associationId: null as any });
    expect(associationsService.listFlagHolders).not.toHaveBeenCalled();
    expect(rowsFor(notifications, FORM_PAID_OVER_CAPACITY_TYPE)).toEqual([['f1', 'owner', null]]);
  });

  it("tells the owner and the association's MANAGE_FORMS holders, each once", async () => {
    const { service, associationsService, notifications } = make(['m1', 'owner', 'm2']);
    await service.tell({ id: 'f1', title: 'Gala', ownerId: 'owner', associationId: 'a1' });
    expect(associationsService.listFlagHolders).toHaveBeenCalledWith(
      'a1',
      AssociationPermissionFlag.MANAGE_FORMS
    );
    expect(
      rowsFor(notifications, FORM_PAID_OVER_CAPACITY_TYPE).map(([, recipient]) => recipient)
    ).toEqual(['owner', 'm1', 'm2']);
  });

  it('a payer on the waiting list: the row says so in its meta, and the push carries its own key', async () => {
    const { service, notifications, push } = make();
    await service.tell(
      { id: 'f1', title: 'Gala', ownerId: 'owner', associationId: null as any },
      { payerInLine: true }
    );
    await flush();
    expect(rowsFor(notifications, FORM_PAID_OVER_CAPACITY_TYPE)).toEqual([
      ['f1', 'owner', { payerInLine: true }],
    ]);
    expect(push.notifyContent).toHaveBeenCalledWith(
      'owner',
      expect.objectContaining({ key: 'form_paid_over_capacity_waitlisted', arg: 'Gala' }),
      expect.anything()
    );
  });

  it('writes a row naming the form by its title only, with no person as its actor', async () => {
    const { service, notifications, manager } = make();
    await service.tell({ id: 'f1', title: 'Gala', ownerId: 'owner', associationId: null as any });
    expect(notifications.createNotificationRows).toHaveBeenCalledWith({
      rows: [{ recipientId: 'owner', meta: null }],
      type: FORM_PAID_OVER_CAPACITY_TYPE,
      postId: 'f1',
      actorId: 'system',
      actorName: 'Canari',
      text: 'Gala',
      // Written in the alert's own transaction: a throw leaves no row of either notice.
      manager,
    });
  });

  it("pushes the title only, opening that form's responses", async () => {
    const { service, push } = make(['m1']);
    await service.tell({ id: 'f1', title: 'Gala', ownerId: 'owner', associationId: 'a1' });
    await flush();
    expect(push.notifyContent).toHaveBeenCalledTimes(2);
    for (const [, content, data] of push.notifyContent.mock.calls as unknown as [
      string,
      { key: string; arg: string; actorName: string; icon?: unknown },
      Record<string, string>,
    ][]) {
      expect(content).toMatchObject({ key: 'form_paid_over_capacity', arg: 'Gala', actorName: '' });
      expect(content.icon).toBeUndefined();
      expect(data).toEqual({ type: 'social', target: 'form-responses', formId: 'f1' });
    }
  });

  // The caller releases its claim on a throw: a lost row must not be marked as told.
  it('throws when the rows could not be written, and pushes nothing', async () => {
    const { service, notifications, push } = make();
    notifications.createNotificationRows.mockRejectedValueOnce(new Error('insert failed'));
    await expect(
      service.tell({ id: 'f1', title: 'Gala', ownerId: 'owner', associationId: null as any })
    ).rejects.toThrow('insert failed');
    await flush();
    expect(push.notifyContent).not.toHaveBeenCalled();
  });

  it('logs a failed push per recipient and does not throw', async () => {
    const { service, push } = make(['m1']);
    push.notifyContent.mockRejectedValueOnce(new Error('delivery down'));
    const warn = jest.spyOn((service as any).logger, 'warn');
    await service.tell({ id: 'f1', title: 'Gala', ownerId: 'owner', associationId: 'a1' });
    await flush();
    await flush();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('delivery down'));
  });

  describe('who can refund (owner, 2026-12-01)', () => {
    const PAID = { submissionId: 's1', vendorToken: ' vendor-a ' };

    it('reads who holds the Business that took the payment, with both refund rights', async () => {
      const { service, dataSource } = make();
      await service.tell({ id: 'f1', title: 'Gala', ownerId: 'owner', associationId: 'a1' }, PAID);
      expect(dataSource.query).toHaveBeenCalledWith(expect.stringContaining('vendorToken'), [
        'vendor-a',
        REFUNDER_FLAGS,
      ]);
      expect(REFUNDER_FLAGS).toBe(
        AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT | AssociationPermissionFlag.MANAGE_PRODUCTS
      );
    });

    it('tells the refunders a refund notice on the taker, and EVERY manager the other one', async () => {
      const { service, notifications } = make(
        ['m1'],
        [
          { associationId: 'a1', userId: 'treasurer' },
          { associationId: 'a1', userId: 'm1' },
        ]
      );
      await service.tell({ id: 'f1', title: 'Gala', ownerId: 'owner', associationId: 'a1' }, PAID);
      const refundMeta = { formId: 'f1', submissionId: 's1', delegated: false };
      expect(rowsFor(notifications, FORM_PAID_OVER_CAPACITY_REFUND_TYPE)).toEqual([
        ['a1', 'treasurer', refundMeta],
        ['a1', 'm1', refundMeta],
      ]);
      // `m1` manages the form AND can refund: both rows, naming the payment - a 1.8.5 build draws
      // only the refund row (`supersededManagerRows`), an older one still has the managers' row.
      expect(rowsFor(notifications, FORM_PAID_OVER_CAPACITY_TYPE)).toEqual([
        ['f1', 'owner', { submissionId: 's1' }],
        ['f1', 'm1', { submissionId: 's1' }],
      ]);
    });

    it('pushes a person in both sets ONCE, to the notifications list', async () => {
      const { service, push } = make(['m1'], [{ associationId: 'a1', userId: 'm1' }]);
      await service.tell({ id: 'f1', title: 'Gala', ownerId: 'owner', associationId: 'a1' }, PAID);
      await flush();
      const to = (push.notifyContent.mock.calls as unknown as [string, unknown, unknown][]).map(
        ([recipient, , data]) => [recipient, data]
      );
      expect(to).toEqual([
        ['m1', { type: 'social', target: 'notifications' }],
        ['owner', { type: 'social', target: 'form-responses', formId: 'f1' }],
      ]);
    });

    it('one refund row per person and payment when two associations answer for the Business', async () => {
      const { service, notifications } = make(
        [],
        [
          { associationId: 'a1', userId: 'treasurer' },
          { associationId: 'a2', userId: 'treasurer' },
          { associationId: 'a2', userId: 'other' },
        ]
      );
      const warn = jest.spyOn((service as any).logger, 'warn');
      await service.tell({ id: 'f1', title: 'Gala', ownerId: 'owner', associationId: 'a1' }, PAID);
      expect(
        rowsFor(notifications, FORM_PAID_OVER_CAPACITY_REFUND_TYPE).map(([post, who]) => [
          post,
          who,
        ])
      ).toEqual([
        ['a1', 'treasurer'],
        ['a2', 'other'],
      ]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('2 associations hold'));
    });

    it("under a delegation the taker is the RECEIVER, and the row says it is a delegate's payment", async () => {
      const { service, notifications } = make(
        ['m1'],
        [{ associationId: 'receiver', userId: 'treasurer' }],
        'receiver'
      );
      await service.tell(
        { id: 'f1', title: 'Gala', ownerId: 'owner', associationId: 'list' },
        PAID
      );
      expect(rowsFor(notifications, FORM_PAID_OVER_CAPACITY_REFUND_TYPE)).toEqual([
        ['receiver', 'treasurer', { formId: 'f1', submissionId: 's1', delegated: true }],
      ]);
      expect(
        rowsFor(notifications, FORM_PAID_OVER_CAPACITY_TYPE).map(([, recipient]) => recipient)
      ).toEqual(['owner', 'm1']);
    });

    it('another holder of the Business that is not the delegation receiver is not a delegation', async () => {
      const { service, notifications } = make(
        [],
        [{ associationId: 'elsewhere', userId: 't' }],
        null
      );
      await service.tell({ id: 'f1', title: 'Gala', ownerId: 'owner', associationId: 'a1' }, PAID);
      expect(rowsFor(notifications, FORM_PAID_OVER_CAPACITY_REFUND_TYPE)).toEqual([
        ['elsewhere', 't', { formId: 'f1', submissionId: 's1', delegated: false }],
      ]);
    });

    it('a payer in line: the refund row says so too', async () => {
      const { service, notifications } = make([], [{ associationId: 'a1', userId: 'treasurer' }]);
      await service.tell(
        { id: 'f1', title: 'Gala', ownerId: 'owner', associationId: 'a1' },
        { ...PAID, payerInLine: true }
      );
      expect(rowsFor(notifications, FORM_PAID_OVER_CAPACITY_REFUND_TYPE)).toEqual([
        [
          'a1',
          'treasurer',
          { payerInLine: true, formId: 'f1', submissionId: 's1', delegated: false },
        ],
      ]);
    });

    it("pushes a refunder to the notifications list, never to the form's responses", async () => {
      const { service, push } = make([], [{ associationId: 'a1', userId: 'treasurer' }]);
      await service.tell({ id: 'f1', title: 'Gala', ownerId: 'owner', associationId: 'a1' }, PAID);
      await flush();
      expect(push.notifyContent).toHaveBeenCalledWith(
        'treasurer',
        expect.objectContaining({ key: 'form_paid_over_capacity', arg: 'Gala' }),
        { type: 'social', target: 'notifications' }
      );
      expect(push.notifyContent).toHaveBeenCalledWith('owner', expect.anything(), {
        type: 'social',
        target: 'form-responses',
        formId: 'f1',
      });
    });

    it('an answer with no Business tells no refunder and reads nothing', async () => {
      const { service, notifications, dataSource } = make();
      await service.tell(
        { id: 'f1', title: 'Gala', ownerId: 'owner', associationId: null as any },
        { submissionId: 's1', vendorToken: null }
      );
      expect(dataSource.query).not.toHaveBeenCalled();
      expect(rowsFor(notifications, FORM_PAID_OVER_CAPACITY_REFUND_TYPE)).toEqual([]);
    });

    it('a taker with nobody holding both rights is said at WARN, and the managers are still told', async () => {
      const { service, notifications } = make([], [{ associationId: 'a1', userId: null }]);
      const warn = jest.spyOn((service as any).logger, 'warn');
      await service.tell({ id: 'f1', title: 'Gala', ownerId: 'owner', associationId: 'a1' }, PAID);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('nobody there can refund it'));
      expect(rowsFor(notifications, FORM_PAID_OVER_CAPACITY_TYPE)).toEqual([
        ['f1', 'owner', { submissionId: 's1' }],
      ]);
    });

    it('a Business nobody holds is said at WARN', async () => {
      const { service } = make();
      const warn = jest.spyOn((service as any).logger, 'warn');
      await service.tell({ id: 'f1', title: 'Gala', ownerId: 'owner', associationId: 'a1' }, PAID);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('no association holds'));
    });
  });
});
