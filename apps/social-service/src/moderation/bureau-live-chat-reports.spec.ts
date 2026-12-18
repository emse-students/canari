import { Logger } from '@nestjs/common';
import { ModerationController } from './moderation.controller';
import { ModerationService } from './moderation.service';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';

/**
 * THE BUREAU'S QUEUE OF REPORTED LIVE CHAT LINES. A holder of `POST_AS_ASSO` reads the reports on the
 * lives of ITS association only; a holder of another association reads none of them; nothing carries
 * the reporter. The predicate is the one `LivesService.speaksFor` asks (`mayActOnAny`).
 */
const ASSO_A = '00000000-0000-4000-8000-00000000000a';
const ASSO_B = '00000000-0000-4000-8000-00000000000b';

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('ModerationController.bureauLiveChatReports', () => {
  function make(holds: Record<string, string[]>) {
    const service = {
      associationsWithReportedLiveChat: jest.fn(async () => [ASSO_A, ASSO_B]),
      listLiveChatReportsOfAssociations: jest.fn(async () => []),
    };
    const assoc = {
      mayActOnAny: jest.fn(
        async (userId: string, ids: string[]) =>
          new Set(ids.filter((id) => (holds[userId] ?? []).includes(id)))
      ),
    };
    const controller = new ModerationController(service as never, assoc as never, {} as never);
    return { controller, service, assoc };
  }

  it("asks POST_AS_ASSO and hands the service the caller's associations only", async () => {
    const { controller, service, assoc } = make({ holderA: [ASSO_A] });
    await controller.bureauLiveChatReports('holderA');
    expect(assoc.mayActOnAny).toHaveBeenCalledWith(
      'holderA',
      [ASSO_A, ASSO_B],
      AssociationPermissionFlag.POST_AS_ASSO
    );
    expect(service.listLiveChatReportsOfAssociations).toHaveBeenCalledWith([ASSO_A], 50, 0);
  });

  it("gives another association's holder nothing of association A's lives", async () => {
    const { controller, service } = make({ holderA: [ASSO_A], holderB: [ASSO_B] });
    await controller.bureauLiveChatReports('holderB');
    expect(service.listLiveChatReportsOfAssociations).toHaveBeenCalledWith([ASSO_B], 50, 0);
    await controller.bureauLiveChatReports('nobody');
    expect(service.listLiveChatReportsOfAssociations).toHaveBeenLastCalledWith([], 50, 0);
  });
});

describe('ModerationService.listLiveChatReportsOfAssociations', () => {
  function make() {
    const query = jest.fn(async () => [{ id: 'r1', associationId: ASSO_A }]);
    const report = {
      id: 'r1',
      status: 'pending',
      reason: 'harassment',
      createdAt: new Date('2026-12-01T00:00:00Z'),
      reporterId: 'the-reporter',
      details: 'the reporter words',
      reviewedBy: 'someone',
    };
    const service = Object.assign(Object.create(ModerationService.prototype) as object, {
      logger: new Logger('ModerationService'),
      reportRepo: {
        manager: { query },
        find: jest.fn(async () => [report]),
      },
      chatLineStates: jest.fn(
        async () =>
          new Map([
            [
              'r1',
              {
                text: 'line',
                messageCreatedAt: new Date('2026-12-01T10:11:12.345Z'),
                keptAt: new Date('2026-12-01T10:12:13.456Z'),
                keptUntil: new Date('2027-03-01T10:12:13.456Z'),
              },
            ],
          ])
      ),
    }) as unknown as ModerationService;
    return { service, query };
  }

  it('reads nothing for no association', async () => {
    const { service, query } = make();
    await expect(service.listLiveChatReportsOfAssociations([])).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('filters the SQL by the given associations and the live, and shows no reporter', async () => {
    const { service, query } = make();
    const rows = await service.listLiveChatReportsOfAssociations([ASSO_A]);
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain(`r."contentType" = 'live_chat'`);
    expect(sql).toContain('JOIN lives l');
    expect(sql).toContain(`l."associationId"::text = ANY($1::text[])`);
    // Waiting = a reported line still visible, one row per LINE, never per report.
    expect(sql).toContain(`m."hiddenAt" IS NULL`);
    expect(sql).toContain(`DISTINCT ON (k."messageId")`);
    expect(params[0]).toEqual([ASSO_A]);
    expect(rows).toHaveLength(1);
    const serialised = JSON.stringify(rows);
    expect(serialised).not.toContain('the-reporter');
    expect(serialised).not.toContain('reporter words');
    expect(serialised).not.toContain('someone');
    expect(rows[0]).toMatchObject({ id: 'r1', associationId: ASSO_A, liveChat: { text: 'line' } });
  });

  it('gives a line at day precision only, and no report time or status', async () => {
    const { service } = make();
    const [row] = await service.listLiveChatReportsOfAssociations([ASSO_A]);
    expect(row).not.toHaveProperty('createdAt');
    expect(row).not.toHaveProperty('status');
    expect(JSON.stringify(row)).not.toMatch(/T10:1[12]:/);
    expect(row.liveChat?.messageCreatedAt).toEqual(new Date('2026-12-01T00:00:00.000Z'));
  });

  it('clamps a negative limit and offset instead of passing them to PostgreSQL', async () => {
    const { service, query } = make();
    await service.listLiveChatReportsOfAssociations([ASSO_A], -5, -3);
    const [, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(params.slice(1)).toEqual([1, 0]);
  });
});
