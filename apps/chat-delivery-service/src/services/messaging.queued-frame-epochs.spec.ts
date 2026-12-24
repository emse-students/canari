/// <reference types="jest" />

import { MessagingService } from './messaging.service';
import { mlsFrame } from '../testing/mlsFrameFixture';
import { QUEUED_FRAME_EPOCHS_ROW_CAP } from '../utils/mls-frame-epoch';

const GROUP = '68227a77-0515-43d7-b7ee-2943bfa78f1f';

/**
 * `queuedFrameEpochsOf` - the epochs of the frames still queued for ONE device of ONE group, the
 * fact a background Add's bound is derived from. The query is faked; what is pinned is what it asks
 * (this device, this group, no commit, no Welcome) and what is made of the headers it returns.
 */
describe('MessagingService.queuedFrameEpochsOf', () => {
  const build = (heads: Array<string | null>) => {
    const wheres: Array<[string, unknown]> = [];
    const qb: Record<string, jest.Mock> = {};
    for (const m of ['leftJoin', 'select', 'addSelect', 'orderBy', 'limit'])
      qb[m] = jest.fn().mockReturnValue(qb);
    qb.where = jest.fn().mockImplementation((sql: string, p: unknown) => {
      wheres.push([sql, p]);
      return qb;
    });
    qb.andWhere = jest.fn().mockImplementation((sql: string, p?: unknown) => {
      wheres.push([sql, p]);
      return qb;
    });
    qb.getRawMany = jest.fn().mockResolvedValue(heads.map((head, i) => ({ id: `row-${i}`, head })));
    const warn = jest.fn();
    const service = Object.create(MessagingService.prototype) as MessagingService;
    Object.assign(service, {
      queuedMessageRepo: { createQueryBuilder: () => qb },
      logger: { debug: jest.fn(), warn },
    });
    return { service, wheres, warn, limit: qb.limit };
  };

  it('names the distinct epochs of the queued application frames of this device and group', async () => {
    const { service, wheres } = build([
      mlsFrame(2, GROUP, 4n).slice(0, 128),
      mlsFrame(2, GROUP, 3n).slice(0, 128),
      mlsFrame(2, GROUP, 4n).slice(0, 128),
    ]);
    await expect(service.queuedFrameEpochsOf(GROUP, 'u1', 'd1')).resolves.toEqual({
      count: 3,
      epochs: [3, 4],
      unreadable: 0,
    });
    const sql = wheres.map(([s]) => s).join(' | ');
    expect(sql).toContain('q.recipientId');
    expect(sql).toContain('q.deviceId');
    expect(sql).toContain('q.groupId');
    expect(sql).toContain('q.isCommit IS NOT TRUE');
    expect(sql).toContain('q.isWelcome IS NOT TRUE');
  });

  it('reports a frame it cannot read as unknown, naming the row on the server', async () => {
    const { service, warn } = build([mlsFrame(2, GROUP, 3n).slice(0, 128), 'AAAA']);
    await expect(service.queuedFrameEpochsOf(GROUP, 'u1', 'd1')).resolves.toMatchObject({
      unreadable: 1,
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('row-1'));
  });

  it('reports a queue over the row cap as unknown, never as a short one', async () => {
    const head = mlsFrame(2, GROUP, 3n).slice(0, 128);
    const { service, limit } = build(
      Array.from({ length: QUEUED_FRAME_EPOCHS_ROW_CAP + 1 }, () => head)
    );
    const read = await service.queuedFrameEpochsOf(GROUP, 'u1', 'd1');
    expect(read.unreadable).toBeGreaterThan(0);
    expect(read.epochs).toEqual([]);
    expect(limit).toHaveBeenCalledWith(QUEUED_FRAME_EPOCHS_ROW_CAP + 1);
  });

  it('reads through the given transaction manager, never the repository, when one is passed', async () => {
    const { service } = build([]);
    const fromManager = jest.fn(() => {
      throw new Error('stop here');
    });
    const manager = { getRepository: () => ({ createQueryBuilder: fromManager }) };
    await expect(service.queuedFrameEpochsOf(GROUP, 'u1', 'd1', manager as never)).rejects.toThrow(
      'stop here'
    );
    expect(fromManager).toHaveBeenCalled();
  });

  it('answers none for an empty queue', async () => {
    const { service } = build([]);
    await expect(service.queuedFrameEpochsOf(GROUP, 'u1', 'd1')).resolves.toEqual({
      count: 0,
      epochs: [],
      unreadable: 0,
    });
  });

  it('never reads a group id that is not a uuid, and says the bound is unknown rather than none', async () => {
    const { service, wheres } = build([]);
    await expect(service.queuedFrameEpochsOf('not-a-uuid', 'u1', 'd1')).resolves.toEqual({
      count: 0,
      epochs: [],
      unreadable: 1,
    });
    expect(wheres).toHaveLength(0);
  });
});
