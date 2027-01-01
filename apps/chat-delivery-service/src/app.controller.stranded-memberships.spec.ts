/// <reference types="jest" />

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Logger } from '@nestjs/common';
import { AppController, STRANDED_SIBLING_CHUNK } from './app.controller';
import { QueuedMessage } from './entities/queued-message.entity';
import { KeyPackage } from './entities/key-package.entity';
import { OneTimeKeyPackage } from './entities/one-time-key-package.entity';
import { Group } from './entities/group.entity';
import { GroupMember } from './entities/group-member.entity';
import { DeviceGroupMembership } from './entities/device-group-membership.entity';
import { RevokedDevice } from './entities/revoked-device.entity';
import { PushToken } from './entities/push-token.entity';
import { MlsGroupInfo } from './entities/mls-group-info.entity';
import { MlsCommitLog } from './entities/mls-commit-log.entity';
import { MessagingService } from './services/messaging.service';
import {
  memoryAccusationLedger,
  type MemoryAccusationLedger,
} from './testing/memoryAccusationLedger';

/**
 * `reportStrandedDeviceMemberships` is the platform's only witness that a device holds a group
 * roster seat it was never given the keys for.
 *
 * The state it names cost a real conversation its notifications on 2026-09-01: a phone was
 * registered into a brand-new DM at 20:45:47, never received a Welcome, and sat there looking like
 * a member - receiving nothing, notifying nothing - for 3 h 41. Nothing anywhere said so; it was
 * found by reading the tables by hand.
 *
 * WHAT IS PINNED HERE IS THE PARTITION, not the SQL. A mocked repository never parses a query, so
 * the builder's output is only ever verified by a real Postgres. What a mock CAN prove, and what
 * would silently regress, is that a `pending` row awaiting a QUEUED Welcome is read as healthy
 * while one with no Welcome at all is named - because that single fact is the entire difference
 * between an offline device and a broken add, and the row itself cannot carry it.
 */
describe('AppController - reportStrandedDeviceMemberships', () => {
  let controller: AppController;
  /** The report's ledger; fresh per test, shared by every run within one. */
  let ledger: MemoryAccusationLedger;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;
  let log: jest.SpyInstance;

  const welcomeBuilder = {
    select: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    groupBy: jest.fn().mockReturnThis(),
    addGroupBy: jest.fn().mockReturnThis(),
    getRawMany: jest.fn(),
  };
  const queuedMessageRepo = {
    count: jest.fn(),
    delete: jest.fn(),
    createQueryBuilder: jest.fn(() => welcomeBuilder),
  };
  const deviceGroupRepo = {
    find: jest.fn(),
    delete: jest.fn(),
    createQueryBuilder: jest.fn(),
  };

  const emptyRepo = () => ({
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn(),
    save: jest.fn(),
    delete: jest.fn(),
    create: jest.fn(),
    query: jest.fn(),
    createQueryBuilder: jest.fn(),
    metadata: { tableName: 'stub' },
  });

  /**
   * A `pending` device membership older than the report window.
   *
   * `kickedAt` defaults to `null`, which is what every row written before that column existed says
   * and what a device registered-but-never-added says: no kick promised this row an Add.
   */
  const pending = (
    deviceId: string,
    groupId: string,
    updatedAt: Date,
    kickedAt: Date | null = null,
    furtherDeviceAskedAt: Date | null = null
  ) => ({
    userId: 'u1',
    deviceId,
    groupId,
    status: 'pending' as const,
    updatedAt,
    kickedAt,
    furtherDeviceAskedAt,
  });

  /** Invoke the private cron body the same way the scheduler does. */
  const run = () =>
    (
      controller as unknown as { reportStrandedDeviceMemberships(): Promise<void> }
    ).reportStrandedDeviceMemberships();

  beforeEach(async () => {
    ledger = memoryAccusationLedger();
    jest.clearAllMocks();
    welcomeBuilder.getRawMany.mockResolvedValue([]);
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        { provide: getRepositoryToken(QueuedMessage), useValue: queuedMessageRepo },
        { provide: getRepositoryToken(KeyPackage), useValue: emptyRepo() },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: emptyRepo() },
        { provide: getRepositoryToken(Group), useValue: { ...emptyRepo(), manager: ledger } },
        { provide: getRepositoryToken(GroupMember), useValue: emptyRepo() },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: deviceGroupRepo },
        { provide: getRepositoryToken(RevokedDevice), useValue: emptyRepo() },
        { provide: getRepositoryToken(PushToken), useValue: emptyRepo() },
        { provide: getRepositoryToken(MlsGroupInfo), useValue: emptyRepo() },
        { provide: getRepositoryToken(MlsCommitLog), useValue: emptyRepo() },
        { provide: 'REDIS_CLIENT', useValue: { srem: jest.fn(), keys: jest.fn() } },
        {
          provide: MessagingService,
          useValue: { purgeDeviceFootprintRows: jest.fn(), retireOwedRoutes: jest.fn() },
        },
      ],
    }).compile();

    controller = module.get(AppController);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
    error.mockRestore();
    log.mockRestore();
  });

  it('says so and stops when nothing is pending, without querying the queue over nothing', async () => {
    deviceGroupRepo.find.mockResolvedValue([]);

    await run();

    expect(queuedMessageRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('no pending membership'));
    expect(warn).not.toHaveBeenCalled();
  });

  it('reads a pending row whose Welcome is queued as healthy, and warns about nothing', async () => {
    deviceGroupRepo.find.mockResolvedValue([pending('web-offline', 'g1', new Date())]);
    welcomeBuilder.getRawMany.mockResolvedValue([{ deviceId: 'web-offline', groupId: 'g1' }]);

    await run();

    expect(log).toHaveBeenCalledWith(expect.stringContaining('1 awaiting a queued Welcome'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('0 never added'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('0 kicked with no re-add'));
    // An offline device is not a defect, and a report that cried about one would be skipped.
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('names a device that was registered and never added', async () => {
    deviceGroupRepo.find.mockResolvedValue([pending('tauri-stranded', 'g1', new Date())]);
    welcomeBuilder.getRawMany.mockResolvedValue([]);

    await run();

    expect(warn).toHaveBeenCalledTimes(1);
    const line = warn.mock.calls[0][0] as string;
    expect(line).toContain('tauri-stranded@g1');
    expect(line).toContain('no Welcome ever queued');
  });

  /** The pending query answers `rows`; the sibling query (`status: 'active'`) answers `active`. */
  const answerWith = (rows: unknown[], active: unknown[] = []) =>
    deviceGroupRepo.find.mockImplementation((opts: { where: unknown }) =>
      Promise.resolve(Array.isArray(opts.where) ? active : rows)
    );
  const activeSeat = (deviceId: string, groupId: string) => ({
    userId: 'u1',
    deviceId,
    groupId,
    status: 'active' as const,
  });

  it('counts a further device that asked apart, and names only the seats no ask explains', async () => {
    answerWith(
      [
        pending('further-waiting', 'g1', new Date(), null, new Date()),
        pending('tauri-stranded', 'g2', new Date()),
      ],
      [activeSeat('sibling-phone', 'g1')]
    );
    welcomeBuilder.getRawMany.mockResolvedValue([]);

    await run();

    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("1 further device(s) awaiting a member's device")
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining('1 never added'));
    expect(warn).toHaveBeenCalledTimes(1);
    const line = warn.mock.calls[0][0] as string;
    expect(line).toContain('tauri-stranded@g2');
    expect(line).not.toContain('further-waiting');
  });

  it('does not trust the ask alone: no other ACTIVE seat of the member in the group leaves it stranded', async () => {
    // Asked as a further device, but the member has no active seat here (the ask is the device's word).
    answerWith([pending('liar', 'g1', new Date(), null, new Date())], [activeSeat('liar', 'g1')]);
    welcomeBuilder.getRawMany.mockResolvedValue([]);

    await run();

    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("0 further device(s) awaiting a member's device")
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining('1 never added'));
    expect(warn.mock.calls.some((c) => String(c[0]).includes('liar@g1'))).toBe(true);
  });

  it('looks the sibling seats up in bounded chunks, never one statement for every asker', async () => {
    const askers = Array.from({ length: STRANDED_SIBLING_CHUNK * 2 + 1 }, (_, i) =>
      pending(`asker-${i}`, `g${i}`, new Date(), null, new Date())
    );
    answerWith(askers, []);
    welcomeBuilder.getRawMany.mockResolvedValue([]);

    await run();

    const siblingCalls = deviceGroupRepo.find.mock.calls.filter(([opts]) =>
      Array.isArray(opts.where)
    );
    expect(siblingCalls).toHaveLength(3);
    for (const [opts] of siblingCalls) {
      expect(opts.where.length).toBeLessThanOrEqual(STRANDED_SIBLING_CHUNK);
    }
  });

  it('never counts a KICKED seat apart, whatever it asked since: the Add that threw is a defect', async () => {
    deviceGroupRepo.find.mockResolvedValue([
      pending('kicked-asker', 'g1', new Date(), new Date(), new Date()),
    ]);
    welcomeBuilder.getRawMany.mockResolvedValue([]);

    await run();

    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("0 further device(s) awaiting a member's device")
    );
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toContain('kicked-asker@g1');
  });

  it('counts a seat awaiting a member answer to an invitation link apart, and names it nowhere as stranded', async () => {
    deviceGroupRepo.find.mockResolvedValue([
      pending('link-joiner', 'g-link', new Date()),
      pending('tauri-stranded', 'g2', new Date()),
    ]);
    welcomeBuilder.getRawMany.mockResolvedValue([]);
    const groupMemberRepo = (controller as unknown as { groupMemberRepo: { find: jest.Mock } })
      .groupMemberRepo;
    groupMemberRepo.find.mockResolvedValue([{ groupId: 'g-link', userId: 'u1' }]);

    await run();

    expect(groupMemberRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.arrayContaining([
          { groupId: 'g-link', userId: 'u1', awaitingAdmission: true },
        ]),
      })
    );
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("1 awaiting a member's answer to an invitation link")
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining('1 never added'));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('tauri-stranded@g2');
    expect(warn.mock.calls[0][0]).not.toContain('link-joiner');
  });

  it('matches the Welcome on the GROUP too, not on the device alone', async () => {
    // The same device legitimately holds a queued Welcome for another group. Keying the exclusion
    // on the deviceId alone would read this device as healthy everywhere it appears, which is how
    // a per-group defect hides behind an unrelated healthy row.
    deviceGroupRepo.find.mockResolvedValue([pending('tauri-a', 'g-broken', new Date())]);
    welcomeBuilder.getRawMany.mockResolvedValue([{ deviceId: 'tauri-a', groupId: 'g-other' }]);

    await run();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('tauri-a@g-broken'));
  });

  it('prints both halves of the partition, so the threshold can be re-measured from the log', async () => {
    deviceGroupRepo.find.mockResolvedValue([
      pending('web-offline', 'g1', new Date()),
      pending('tauri-stranded', 'g2', new Date()),
    ]);
    welcomeBuilder.getRawMany.mockResolvedValue([{ deviceId: 'web-offline', groupId: 'g1' }]);

    await run();

    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('2 pending membership(s) past the window')
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining('1 awaiting a queued Welcome'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('1 never added'));
  });

  it('names the OLDEST stranded rows, which is the axis that separates a defect from a blip', async () => {
    const old = new Date('2026-09-01T20:45:47Z');
    const recent = new Date('2026-09-02T09:00:00Z');
    deviceGroupRepo.find.mockResolvedValue([
      pending('recent-device', 'g2', recent),
      pending('oldest-device', 'g1', old),
    ]);

    await run();

    const line = warn.mock.calls[0][0] as string;
    expect(line.indexOf('oldest-device')).toBeLessThan(line.indexOf('recent-device'));
    expect(line).toContain(old.toISOString());
  });

  /**
   * THE SECOND HALF OF THE PARTITION, AND THE ONLY PLACE A FAILING ADD IS EVER REPORTED.
   *
   * A member that finds a stale leaf removes it and undertakes to put the device back. When that Add
   * throws, the failure is swallowed on the answering device - a phone, whose log nobody reads - and
   * server-side the row it leaves is byte-identical to one belonging to a device that was never
   * added at all. Same footprint, opposite fixes: one sends its reader to the inviter's KeyPackage
   * handling, the other to whatever made the Add throw.
   *
   * `kickedAt` is the discriminator, written by the kick and cleared by the Welcome that proves the
   * Add landed. These cases pin that the two halves are counted apart, accused apart, and dated by
   * the clock that belongs to each.
   */
  describe('the kicked half', () => {
    const kickedAt = new Date('2026-09-01T10:18:38Z');

    it('accuses a kicked row at ERROR, and does not call it never-added', async () => {
      deviceGroupRepo.find.mockResolvedValue([pending('tauri-kicked', 'g1', new Date(), kickedAt)]);

      await run();

      expect(warn).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledTimes(1);
      const line = error.mock.calls[0][0] as string;
      expect(line).toContain('tauri-kicked@g1');
      expect(line).toContain('KICKED and never');
      // Dated by the kick: the age that matters is how long the promise has been outstanding.
      expect(line).toContain(kickedAt.toISOString());
    });

    it('reports the two causes separately when both are present', async () => {
      deviceGroupRepo.find.mockResolvedValue([
        pending('tauri-never', 'g1', new Date()),
        pending('tauri-kicked', 'g2', new Date(), kickedAt),
      ]);

      await run();

      expect(log).toHaveBeenCalledWith(expect.stringContaining('1 never added'));
      expect(log).toHaveBeenCalledWith(expect.stringContaining('1 kicked with no re-add'));
      expect(warn.mock.calls[0][0] as string).toContain('tauri-never@g1');
      expect(warn.mock.calls[0][0] as string).not.toContain('tauri-kicked');
      expect(error.mock.calls[0][0] as string).toContain('tauri-kicked@g2');
      expect(error.mock.calls[0][0] as string).not.toContain('tauri-never');
    });

    it('says nothing about a kicked row whose Welcome IS queued - the re-add landed', async () => {
      // The queued Welcome is the proof, and it outranks the marker: a successful kick-and-re-add
      // must not be reported as a failed one for as long as the row stays pending. The clearing
      // write lives in `queueWelcome`; this pins that the report does not accuse it in the window
      // before that write is visible either.
      deviceGroupRepo.find.mockResolvedValue([pending('tauri-kicked', 'g1', new Date(), kickedAt)]);
      welcomeBuilder.getRawMany.mockResolvedValue([{ deviceId: 'tauri-kicked', groupId: 'g1' }]);

      await run();

      expect(error).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(expect.stringContaining('1 awaiting a queued Welcome'));
    });

    it('names the oldest KICKS first, by the kick clock and not by the row clock', async () => {
      // The two clocks disagree on purpose here: the row touched most recently carries the OLDEST
      // outstanding promise. Sorting by `updatedAt` would put them the wrong way round.
      const oldKick = new Date('2026-08-30T01:00:00Z');
      const newKick = new Date('2026-09-01T01:00:00Z');
      deviceGroupRepo.find.mockResolvedValue([
        pending('recent-kick', 'g1', new Date('2026-08-30T02:00:00Z'), newKick),
        pending('oldest-kick', 'g2', new Date('2026-09-01T02:00:00Z'), oldKick),
      ]);

      await run();

      const line = error.mock.calls[0][0] as string;
      expect(line.indexOf('oldest-kick')).toBeLessThan(line.indexOf('recent-kick'));
    });
  });

  it('deletes nothing - the fourteen-day purge owns that, and this only witnesses it', async () => {
    deviceGroupRepo.find.mockResolvedValue([pending('tauri-stranded', 'g1', new Date())]);

    await run();

    expect(deviceGroupRepo.delete).not.toHaveBeenCalled();
    expect(queuedMessageRepo.delete).not.toHaveBeenCalled();
  });

  describe('each stranded device is accused ONCE per set of seats (report_accusations)', () => {
    const at = new Date('2026-11-01T00:00:00Z');

    it('does not re-accuse a device whose seats are unchanged, and still prints the partition', async () => {
      deviceGroupRepo.find.mockResolvedValue([pending('tauri-s', 'g1', at)]);
      welcomeBuilder.getRawMany.mockResolvedValue([]);
      await run();
      await run();

      expect(warn).toHaveBeenCalledTimes(1);
      // The partition is a measurement, not an accusation: it is printed every run.
      expect(log.mock.calls.filter((c) => String(c[0]).includes('1 never added'))).toHaveLength(2);
    });

    it('accuses a device again when its seats change, with every seat it holds', async () => {
      welcomeBuilder.getRawMany.mockResolvedValue([]);
      deviceGroupRepo.find.mockResolvedValue([pending('tauri-s', 'g1', at)]);
      await run();

      deviceGroupRepo.find.mockResolvedValue([
        pending('tauri-s', 'g1', at),
        pending('tauri-s', 'g2', at),
      ]);
      await run();

      expect(warn).toHaveBeenCalledTimes(2);
      const line = String(warn.mock.calls[1][0]);
      expect(line).toContain('tauri-s@g1');
      expect(line).toContain('tauri-s@g2');
    });

    it('accuses a seat that turns from never-added to kicked, at ERROR', async () => {
      welcomeBuilder.getRawMany.mockResolvedValue([]);
      deviceGroupRepo.find.mockResolvedValue([pending('tauri-s', 'g1', at)]);
      await run();

      deviceGroupRepo.find.mockResolvedValue([pending('tauri-s', 'g1', at, at)]);
      await run();

      expect(error).toHaveBeenCalledTimes(1);
      expect(String(error.mock.calls[0][0])).toContain('tauri-s@g1');
    });

    it('names only the new device, and says how many are known', async () => {
      welcomeBuilder.getRawMany.mockResolvedValue([]);
      deviceGroupRepo.find.mockResolvedValue([pending('tauri-old', 'g1', at)]);
      await run();

      deviceGroupRepo.find.mockResolvedValue([
        pending('tauri-old', 'g1', at),
        pending('tauri-new', 'g2', at),
      ]);
      await run();

      const line = String(warn.mock.calls[1][0]);
      expect(line).toContain('1 device(s) hold a roster seat');
      expect(line).toContain('tauri-new@g2');
      expect(line).not.toContain('tauri-old');
      expect(line).toContain('1 device(s) accused earlier, unchanged');
    });

    it('logs a device that left the report once at LOG, even when nothing is pending any more', async () => {
      welcomeBuilder.getRawMany.mockResolvedValue([]);
      deviceGroupRepo.find.mockResolvedValue([pending('tauri-s', 'g1', at)]);
      await run();

      deviceGroupRepo.find.mockResolvedValue([]);
      await run();
      await run();

      const left = log.mock.calls
        .map((c) => String(c[0]))
        .filter((l) => l.includes('no longer reported'));
      expect(left).toHaveLength(1);
      expect(left[0]).toContain('tauri-s(g1:never, accused ');
      expect(ledger.rows.get('stranded_device')?.size).toBe(0);
    });
  });
});
