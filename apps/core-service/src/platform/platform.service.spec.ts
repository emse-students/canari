import { BadGatewayException, BadRequestException, Logger } from '@nestjs/common';
import { PlatformService, PLATFORM_ERROR_CODES, diffConfigChanges } from './platform.service';
import type { PlatformConfig } from './entities/platform-config.entity';
import type { DataSource, Repository } from 'typeorm';
import { PlatformConfigChange } from './entities/platform-config-change.entity';
import { deployedVersion } from './deployed-version';
import axios from 'axios';
import { notifyMediaRetentionChanged, readMediaRetentionHeld } from './retention-notice';

jest.mock('axios');
const mockedAxios = axios as unknown as { post: jest.Mock };

// The bound reads the build's OWN version off disk, which a unit test has no business depending on.
jest.mock('./deployed-version', () => ({ deployedVersion: jest.fn() }));
jest.mock('./retention-notice', () => ({
  ...jest.requireActual<object>('./retention-notice'),
  notifyMediaRetentionChanged: jest.fn().mockResolvedValue(true),
  readMediaRetentionHeld: jest.fn(),
}));
const mockDeployed = deployedVersion as jest.MockedFunction<typeof deployedVersion>;
/** The acting administrator: a uuid whose first 8 characters are what the audit lines print. */
const ADMIN = 'aaaaaaaa-1111-4111-8111-111111111111';

describe('PlatformService', () => {
  let service: PlatformService;
  let inserted: jest.Mock;
  let repo: jest.Mocked<
    Pick<Repository<PlatformConfig>, 'findOne' | 'findOneOrFail' | 'save' | 'update'>
  >;

  beforeEach(() => {
    mockedAxios.post.mockReset();
    mockedAxios.post.mockResolvedValue({ data: { released: 0, failed: 0 } });
    repo = {
      findOne: jest.fn(),
      findOneOrFail: jest.fn(),
      save: jest.fn(),
      // A config write is ONE column update of the row: applied to the row the reads answer.
      update: jest.fn(async (_where: unknown, patch: unknown) => {
        const row = await repo.findOneOrFail({ where: { id: 1 } });
        Object.assign(row, patch);
        return { affected: 1, raw: [], generatedMaps: [] };
      }) as never,
    };
    inserted = jest.fn().mockResolvedValue(undefined);
    // The write runs in a transaction whose manager acts on the same fake row as the repo.
    const manager = {
      findOneOrFail: jest.fn(async (_entity: unknown, opts: unknown) => {
        const row = await repo.findOneOrFail(opts as never);
        // A snapshot: the update below mutates the row the reads answer.
        return { ...row };
      }),
      update: jest.fn((_entity: unknown, where: unknown, patch: unknown) =>
        repo.update(where as never, patch as never)
      ),
      insert: inserted,
    };
    const dataSource = {
      transaction: jest.fn(async (work: (m: unknown) => Promise<unknown>) => work(manager)),
    };
    service = new PlatformService(
      repo as unknown as Repository<PlatformConfig>,
      dataSource as unknown as DataSource
    );
  });

  it('isAccessBlockedByMaintenance blocks non-admins when enabled', () => {
    const config = {
      maintenanceEnabled: true,
      maintenanceMessage: 'Pause',
      minClientVersion: '1.0.0',
      paymentProvider: 'lydia' as const,
      callsMode: 'off' as const,
      livesMode: 'off' as const,
      pushMode: 'full' as const,
      checkpointSkipMode: 'off' as const,
      callAnswerUnlockMode: 'off' as const,
      liveReplaysMode: 'off' as const,
      mailMode: 'off' as const,
      groupCallsMode: 'off' as const,
      callRelay: 'none' as const,
      retentionReelDays: 365,
      retentionLiveReplayDays: 3,
      retentionChatReelDays: 30,
      retentionIdleFileDays: 90,
      mediaMaxMb: 200,
    };
    expect(service.isAccessBlockedByMaintenance(config, false)).toBe(true);
    expect(service.isAccessBlockedByMaintenance(config, true)).toBe(false);
  });

  it('isAccessBlockedByMaintenance allows everyone when disabled', () => {
    const config = {
      maintenanceEnabled: false,
      maintenanceMessage: null,
      minClientVersion: '0.0.0',
      paymentProvider: 'lydia' as const,
      callsMode: 'off' as const,
      livesMode: 'off' as const,
      pushMode: 'full' as const,
      checkpointSkipMode: 'off' as const,
      callAnswerUnlockMode: 'off' as const,
      liveReplaysMode: 'off' as const,
      mailMode: 'off' as const,
      groupCallsMode: 'off' as const,
      callRelay: 'none' as const,
      retentionReelDays: 365,
      retentionLiveReplayDays: 3,
      retentionChatReelDays: 30,
      retentionIdleFileDays: 90,
      mediaMaxMb: 200,
    };
    expect(service.isAccessBlockedByMaintenance(config, false)).toBe(false);
    expect(service.isAccessBlockedByMaintenance(config, true)).toBe(false);
  });

  it('ensureDefaults creates row when missing', async () => {
    repo.findOne.mockResolvedValue(null);
    repo.save.mockResolvedValue({
      id: 1,
      maintenanceEnabled: false,
      maintenanceMessage: null,
      minClientVersion: '0.0.0',
      paymentProvider: 'lydia',
      callsMode: 'off',
      livesMode: 'off',
      pushMode: 'full',
      checkpointSkipMode: 'off',
      callAnswerUnlockMode: 'off',
      liveReplaysMode: 'off',
      mailMode: 'off',
      groupCallsMode: 'off',
      callRelay: 'none',
      lydiaContractAnniversary: null,
      lydiaContract: null,
      retentionReelDays: 365,
      retentionLiveReplayDays: 3,
      retentionChatReelDays: 30,
      retentionIdleFileDays: 90,
      mediaMaxMb: 200,
    });

    await service.ensureDefaults();

    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, maintenanceEnabled: false })
    );
  });

  it('ensureDefaults creates the row with calls OFF - a fresh estate never opens calls by itself', async () => {
    repo.findOne.mockResolvedValue(null);
    repo.save.mockImplementation(async (row) => row as PlatformConfig);

    await service.ensureDefaults();

    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ callsMode: 'off' }));
  });

  it('ensureDefaults creates the row with lives OFF - a fresh estate never opens lives by itself', async () => {
    repo.findOne.mockResolvedValue(null);
    repo.save.mockImplementation(async (row) => row as PlatformConfig);

    await service.ensureDefaults();

    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ livesMode: 'off' }));
  });

  it('ensureDefaults creates the row with the checkpoint skip OFF - every drain checkpoints until an admin says otherwise', async () => {
    repo.findOne.mockResolvedValue(null);
    repo.save.mockImplementation(async (row) => row as PlatformConfig);

    await service.ensureDefaults();

    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ checkpointSkipMode: 'off' }));
  });

  it('ensureDefaults creates the row with live replays OFF - every live is deleted at its end until an admin says otherwise', async () => {
    repo.findOne.mockResolvedValue(null);
    repo.save.mockImplementation(async (row) => row as PlatformConfig);

    await service.ensureDefaults();

    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ liveReplaysMode: 'off' }));
  });

  it('ensureDefaults creates the row with group calls OFF - no group call may start until an admin says otherwise', async () => {
    repo.findOne.mockResolvedValue(null);
    repo.save.mockImplementation(async (row) => row as PlatformConfig);

    await service.ensureDefaults();

    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ groupCallsMode: 'off' }));
  });

  it('ensureDefaults creates the row with NO relay - a group call stays a mesh until an admin says otherwise', async () => {
    repo.findOne.mockResolvedValue(null);
    repo.save.mockImplementation(async (row) => row as PlatformConfig);

    await service.ensureDefaults();

    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ callRelay: 'none' }));
  });

  /** A config row with `minClientVersion` at `min`, wired into the repo mock. */
  const rowWithMin = (min: string): PlatformConfig => {
    const existing: PlatformConfig = {
      id: 1,
      maintenanceEnabled: false,
      maintenanceMessage: null,
      minClientVersion: min,
      paymentProvider: 'lydia',
      callsMode: 'off',
      livesMode: 'off',
      pushMode: 'full',
      checkpointSkipMode: 'off',
      callAnswerUnlockMode: 'off',
      liveReplaysMode: 'off',
      mailMode: 'off',
      groupCallsMode: 'off',
      callRelay: 'none',
      lydiaContractAnniversary: null,
      lydiaContract: null,
      retentionReelDays: 365,
      retentionLiveReplayDays: 3,
      retentionChatReelDays: 30,
      retentionIdleFileDays: 90,
      mediaMaxMb: 200,
    };
    repo.findOne.mockResolvedValue(existing);
    repo.findOneOrFail.mockResolvedValue(existing);
    repo.save.mockImplementation(async (row) => row as PlatformConfig);
    return existing;
  };

  it('updateConfig refuses a minClientVersion above the deployed version', async () => {
    rowWithMin('0.14.0');
    mockDeployed.mockReturnValue('0.14.1');

    // One keystroke from `0.14.1`, well-formed, and satisfiable by no client that exists.
    await expect(service.updateConfig({ minClientVersion: '1.14.1' }, ADMIN)).rejects.toThrow(
      /above this server's own version 0\.14\.1/
    );
    expect(repo.save).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('updateConfig accepts a minClientVersion equal to the deployed version', async () => {
    rowWithMin('0.14.0');
    mockDeployed.mockReturnValue('0.14.1');

    const result = await service.updateConfig({ minClientVersion: '0.14.1' }, ADMIN);

    expect(result.minClientVersion).toBe('0.14.1');
  });

  it('updateConfig accepts a pre-release floor at or below a pre-release deployed version', async () => {
    rowWithMin('0.0.0');
    // Dev serves 1.8.3-alpha.5: its own floor of 1.8.3-alpha.1 is satisfiable, while the bare
    // 1.8.3 orders ABOVE it and is refused - the lockout the pre-release floor exists to avoid.
    mockDeployed.mockReturnValue('1.8.3-alpha.5');

    const result = await service.updateConfig({ minClientVersion: '1.8.3-alpha.1' }, ADMIN);
    expect(result.minClientVersion).toBe('1.8.3-alpha.1');

    await expect(service.updateConfig({ minClientVersion: '1.8.3' }, ADMIN)).rejects.toThrow(
      /above this server's own version 1\.8\.3-alpha\.5/
    );
  });

  it('updateConfig allows the raise when the deployed version is UNKNOWN', async () => {
    rowWithMin('0.14.0');
    // Not `'0.0.0'` - null is the failed read, and refusing every raise because a file could not be
    // read would be a read failure masquerading as a policy.
    mockDeployed.mockReturnValue(null);

    const result = await service.updateConfig({ minClientVersion: '9.9.9' }, ADMIN);

    expect(result.minClientVersion).toBe('9.9.9');
  });

  describe('turning payments on releases the withheld products', () => {
    const rowWith = (provider: 'lydia' | 'disabled') => {
      const existing: PlatformConfig = {
        id: 1,
        maintenanceEnabled: false,
        maintenanceMessage: null,
        minClientVersion: '0.13.0',
        paymentProvider: provider,
        callsMode: 'off',
        livesMode: 'off',
        pushMode: 'full',
        checkpointSkipMode: 'off',
        callAnswerUnlockMode: 'off',
        liveReplaysMode: 'off',
        mailMode: 'off',
        groupCallsMode: 'off',
        callRelay: 'none',
        lydiaContractAnniversary: null,
        lydiaContract: null,
        retentionReelDays: 365,
        retentionLiveReplayDays: 3,
        retentionChatReelDays: 30,
        retentionIdleFileDays: 90,
        mediaMaxMb: 200,
      };
      repo.findOne.mockResolvedValue(existing);
      repo.findOneOrFail.mockResolvedValue(existing);
      repo.save.mockImplementation(async (row) => row as PlatformConfig);
    };

    it('asks social-service to release once the provider is saved as active', async () => {
      rowWith('disabled');
      await service.updateConfig({ paymentProvider: 'lydia' }, ADMIN);
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
      expect(mockedAxios.post.mock.calls[0][0]).toMatch(/internal\/payments\/provider-activated$/);
      // The release reads the provider back from core, so it must come after the save.
      expect((repo.update as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
        mockedAxios.post.mock.invocationCallOrder[0]
      );
    });

    it('CONTROL: switching to disabled, or not touching the provider, releases nothing', async () => {
      rowWith('lydia');
      await service.updateConfig({ paymentProvider: 'disabled' }, ADMIN);
      await service.updateConfig({ maintenanceEnabled: true }, ADMIN);
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('bounds the call to social-service with a timeout', async () => {
      rowWith('disabled');
      await service.updateConfig({ paymentProvider: 'lydia' }, ADMIN);
      expect(mockedAxios.post.mock.calls[0][2]).toEqual(
        expect.objectContaining({ timeout: 15_000 })
      );
    });

    /** The 502 body, read the way Nest serialises it. */
    async function refusalOf(p: Promise<unknown>): Promise<Record<string, unknown>> {
      const err = await p.then(
        () => {
          throw new Error('expected a refusal');
        },
        (e: unknown) => e
      );
      expect(err).toBeInstanceOf(BadGatewayException);
      return (err as BadGatewayException).getResponse() as Record<string, unknown>;
    }

    it('answers a failed release with the TYPED code and the saved config, not a generic failure', async () => {
      rowWith('disabled');
      mockedAxios.post.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
      const body = await refusalOf(service.updateConfig({ paymentProvider: 'lydia' }, ADMIN));
      expect(body.code).toBe(PLATFORM_ERROR_CODES.WITHHELD_RELEASE_INCOMPLETE);
      // The provider IS saved, and the body says so.
      expect((body.config as { paymentProvider: string }).paymentProvider).toBe('lydia');
    });

    it('surfaces a partial sweep (failed > 0) with the same code', async () => {
      rowWith('disabled');
      mockedAxios.post.mockResolvedValueOnce({ data: { released: 1, failed: 1 } });
      const body = await refusalOf(service.updateConfig({ paymentProvider: 'lydia' }, ADMIN));
      expect(body.code).toBe(PLATFORM_ERROR_CODES.WITHHELD_RELEASE_INCOMPLETE);
    });
  });

  describe('the explicit release action (the retry that does not depend on the form diff)', () => {
    const rowWith = (provider: 'lydia' | 'disabled') => {
      const existing: PlatformConfig = {
        id: 1,
        maintenanceEnabled: false,
        maintenanceMessage: null,
        minClientVersion: '0.13.0',
        paymentProvider: provider,
        callsMode: 'off',
        livesMode: 'off',
        pushMode: 'full',
        checkpointSkipMode: 'off',
        callAnswerUnlockMode: 'off',
        liveReplaysMode: 'off',
        mailMode: 'off',
        groupCallsMode: 'off',
        callRelay: 'none',
        lydiaContractAnniversary: null,
        lydiaContract: null,
        retentionReelDays: 365,
        retentionLiveReplayDays: 3,
        retentionChatReelDays: 30,
        retentionIdleFileDays: 90,
        mediaMaxMb: 200,
      };
      repo.findOne.mockResolvedValue(existing);
      repo.findOneOrFail.mockResolvedValue(existing);
    };

    it('runs the sweep when a provider is active, and answers its counts', async () => {
      rowWith('lydia');
      mockedAxios.post.mockResolvedValueOnce({ data: { released: 4, failed: 0 } });
      await expect(service.releaseWithheldProducts(ADMIN)).resolves.toEqual({
        released: 4,
        failed: 0,
      });
      expect(mockedAxios.post.mock.calls[0][0]).toMatch(/internal\/payments\/provider-activated$/);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('CONTROL: refuses with PAYMENTS_DISABLED and calls nothing while payments are off', async () => {
      rowWith('disabled');
      const err = await service.releaseWithheldProducts(ADMIN).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(((err as BadRequestException).getResponse() as { code: string }).code).toBe(
        PLATFORM_ERROR_CODES.PAYMENTS_DISABLED
      );
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('answers WITHHELD_RELEASE_INCOMPLETE when the sweep misses some again', async () => {
      rowWith('lydia');
      mockedAxios.post.mockResolvedValueOnce({ data: { released: 0, failed: 2 } });
      const err = await service.releaseWithheldProducts(ADMIN).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BadGatewayException);
      expect(((err as BadGatewayException).getResponse() as { code: string }).code).toBe(
        PLATFORM_ERROR_CODES.WITHHELD_RELEASE_INCOMPLETE
      );
    });
  });

  it('updateConfig writes only the columns it names, never a save of the row read', async () => {
    rowWithMin('0.13.0');
    await service.updateConfig({ callsMode: 'audio', maintenanceEnabled: true }, ADMIN);
    expect(repo.update).toHaveBeenCalledWith(
      { id: 1 },
      { callsMode: 'audio', maintenanceEnabled: true }
    );
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('updateConfig switches paymentProvider and leaves other fields untouched', async () => {
    const existing: PlatformConfig = {
      id: 1,
      maintenanceEnabled: false,
      maintenanceMessage: null,
      minClientVersion: '0.13.0',
      paymentProvider: 'lydia',
      callsMode: 'off',
      livesMode: 'off',
      pushMode: 'full',
      checkpointSkipMode: 'off',
      callAnswerUnlockMode: 'off',
      liveReplaysMode: 'off',
      mailMode: 'off',
      groupCallsMode: 'off',
      callRelay: 'none',
      lydiaContractAnniversary: null,
      lydiaContract: null,
      retentionReelDays: 365,
      retentionLiveReplayDays: 3,
      retentionChatReelDays: 30,
      retentionIdleFileDays: 90,
      mediaMaxMb: 200,
    };
    repo.findOne.mockResolvedValue(existing);
    repo.findOneOrFail.mockResolvedValue(existing);
    repo.save.mockImplementation(async (row) => row as PlatformConfig);

    const result = await service.updateConfig({ paymentProvider: 'lydia' }, ADMIN);

    expect(result.paymentProvider).toBe('lydia');
    expect(result.minClientVersion).toBe('0.13.0');
  });

  it('updateConfig stores the third value, disabled, without touching other fields', async () => {
    const existing: PlatformConfig = {
      id: 1,
      maintenanceEnabled: false,
      maintenanceMessage: null,
      minClientVersion: '0.13.0',
      paymentProvider: 'lydia',
      callsMode: 'off',
      livesMode: 'off',
      pushMode: 'full',
      checkpointSkipMode: 'off',
      callAnswerUnlockMode: 'off',
      liveReplaysMode: 'off',
      mailMode: 'off',
      groupCallsMode: 'off',
      callRelay: 'none',
      lydiaContractAnniversary: null,
      lydiaContract: null,
      retentionReelDays: 365,
      retentionLiveReplayDays: 3,
      retentionChatReelDays: 30,
      retentionIdleFileDays: 90,
      mediaMaxMb: 200,
    };
    repo.findOne.mockResolvedValue(existing);
    repo.findOneOrFail.mockResolvedValue(existing);
    repo.save.mockImplementation(async (row) => row as PlatformConfig);

    const result = await service.updateConfig({ paymentProvider: 'disabled' }, ADMIN);

    expect(result.paymentProvider).toBe('disabled');
    expect(result.minClientVersion).toBe('0.13.0');
  });

  it('updateConfig moves the calls kill switch, logs it at warn, and touches nothing else', async () => {
    const existing = rowWithMin('0.13.0');
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const result = await service.updateConfig({ callsMode: 'audio' }, ADMIN);

    expect(result.callsMode).toBe('audio');
    expect(result.minClientVersion).toBe('0.13.0');
    expect(result.paymentProvider).toBe(existing.paymentProvider);
    expect(warn.mock.calls.map((c) => String(c[0]))).toContain(
      'callsMode off -> audio by=aaaaaaaa'
    );
    warn.mockRestore();
  });

  it('updateConfig leaves the calls mode alone when the update does not name it', async () => {
    const existing = rowWithMin('0.13.0');
    existing.callsMode = 'audio_video';

    const result = await service.updateConfig({ maintenanceEnabled: true }, ADMIN);

    expect(result.callsMode).toBe('audio_video');
  });

  it('updateConfig moves the lives kill switch, logs it at warn with the actor, and touches nothing else', async () => {
    const existing = rowWithMin('0.13.0');
    existing.callsMode = 'audio';
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const result = await service.updateConfig({ livesMode: 'on' }, ADMIN);

    expect(result.livesMode).toBe('on');
    expect(result.callsMode).toBe('audio');
    expect(result.minClientVersion).toBe('0.13.0');
    expect(warn.mock.calls.map((c) => String(c[0]))).toContain('livesMode off -> on by=aaaaaaaa');
    warn.mockRestore();
  });

  it('updateConfig moves the push switch, logs it at warn with the actor, and touches nothing else', async () => {
    const existing = rowWithMin('0.13.0');
    existing.livesMode = 'on';
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const result = await service.updateConfig({ pushMode: 'wake' }, ADMIN);

    expect(result.pushMode).toBe('wake');
    expect(result.livesMode).toBe('on');
    expect(warn.mock.calls.map((c) => String(c[0]))).toContain('pushMode full -> wake by=aaaaaaaa');
    warn.mockRestore();
  });

  it('updateConfig moves the checkpoint-skip switch, logs it at warn with the actor, and touches nothing else', async () => {
    const existing = rowWithMin('0.13.0');
    existing.pushMode = 'wake';
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const result = await service.updateConfig({ checkpointSkipMode: 'on' }, ADMIN);

    expect(result.checkpointSkipMode).toBe('on');
    expect(result.pushMode).toBe('wake');
    expect(repo.update).toHaveBeenCalledWith({ id: 1 }, { checkpointSkipMode: 'on' });
    expect(warn.mock.calls.map((c) => String(c[0]))).toContain(
      'checkpointSkipMode off -> on by=aaaaaaaa'
    );
    warn.mockRestore();
  });

  it('updateConfig moves the call-answer switch, logs it at warn with the actor, and touches nothing else', async () => {
    const existing = rowWithMin('0.13.0');
    existing.pushMode = 'wake';
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const result = await service.updateConfig({ callAnswerUnlockMode: 'on' }, ADMIN);

    expect(result.callAnswerUnlockMode).toBe('on');
    expect(result.pushMode).toBe('wake');
    expect(repo.update).toHaveBeenCalledWith({ id: 1 }, { callAnswerUnlockMode: 'on' });
    expect(warn.mock.calls.map((c) => String(c[0]))).toContain(
      'callAnswerUnlockMode off -> on by=aaaaaaaa'
    );
    warn.mockRestore();
  });

  it('updateConfig moves the mail switch, logs it at warn with the actor, and touches nothing else', async () => {
    const existing = rowWithMin('0.13.0');
    existing.livesMode = 'on';
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const result = await service.updateConfig({ mailMode: 'on' }, ADMIN);

    expect(result.mailMode).toBe('on');
    expect(result.livesMode).toBe('on');
    expect(repo.update).toHaveBeenCalledWith({ id: 1 }, { mailMode: 'on' });
    expect(warn.mock.calls.map((c) => String(c[0]))).toContain('mailMode off -> on by=aaaaaaaa');
    warn.mockRestore();
  });

  it('updateConfig moves the live replays switch, logs it at warn with the actor, and touches nothing else', async () => {
    const existing = rowWithMin('0.13.0');
    existing.livesMode = 'on';
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const result = await service.updateConfig({ liveReplaysMode: 'on' }, ADMIN);

    expect(result.liveReplaysMode).toBe('on');
    expect(result.livesMode).toBe('on');
    expect(repo.update).toHaveBeenCalledWith({ id: 1 }, { liveReplaysMode: 'on' });
    expect(warn.mock.calls.map((c) => String(c[0]))).toContain(
      'liveReplaysMode off -> on by=aaaaaaaa'
    );
    warn.mockRestore();
  });

  it('updateConfig moves the group calls switch, logs it at warn with the actor, and touches nothing else', async () => {
    const existing = rowWithMin('0.13.0');
    existing.callsMode = 'audio_video';
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const result = await service.updateConfig({ groupCallsMode: 'mesh' }, ADMIN);

    expect(result.groupCallsMode).toBe('mesh');
    expect(result.callsMode).toBe('audio_video');
    expect(repo.update).toHaveBeenCalledWith({ id: 1 }, { groupCallsMode: 'mesh' });
    expect(warn.mock.calls.map((c) => String(c[0]))).toContain(
      'groupCallsMode off -> mesh by=aaaaaaaa'
    );
    warn.mockRestore();
  });

  it('updateConfig moves the call relay, logs it at warn with the actor, and touches nothing else', async () => {
    const existing = rowWithMin('0.13.0');
    existing.groupCallsMode = 'mesh';
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const result = await service.updateConfig({ callRelay: 'call-service' }, ADMIN);

    expect(result.callRelay).toBe('call-service');
    expect(result.groupCallsMode).toBe('mesh');
    expect(repo.update).toHaveBeenCalledWith({ id: 1 }, { callRelay: 'call-service' });
    expect(warn.mock.calls.map((c) => String(c[0]))).toContain(
      'callRelay none -> call-service by=aaaaaaaa'
    );
    warn.mockRestore();
  });

  it('updateConfig moves a retention duration, logs it at warn with the actor, and touches nothing else', async () => {
    rowWithMin('0.13.0');
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await service.updateConfig({ retentionReelDays: 180 }, ADMIN);

    expect(repo.update).toHaveBeenCalledWith({ id: 1 }, { retentionReelDays: 180 });
    expect(warn.mock.calls.map((c) => String(c[0]))).toContain(
      'retentionReelDays 365 -> 180 days by=aaaaaaaa'
    );
    warn.mockRestore();
  });

  it('tells media-service when a duration MOVES, and not when the save repeats the value', async () => {
    const notify = jest.mocked(notifyMediaRetentionChanged);
    notify.mockClear();
    rowWithMin('0.13.0');
    await service.updateConfig({ retentionChatReelDays: 30 }, ADMIN);
    expect(notify).not.toHaveBeenCalled();
    await service.updateConfig({ retentionChatReelDays: 7 }, ADMIN);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('a lost notice is SEEN: behind while media-service holds the old value, applied once re-sent', async () => {
    const row = rowWithMin('0.13.0');
    row.retentionChatReelDays = 7;
    repo.findOneOrFail.mockResolvedValue(row);
    const held = jest.mocked(readMediaRetentionHeld);
    const behind = {
      kind: 'held',
      held: { chatReelDays: 30, idleFileDays: 90 },
      readAt: '2026-11-14T12:00:00.000Z',
    } as const;
    held.mockResolvedValueOnce(behind).mockResolvedValueOnce(behind);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await expect(service.retentionApplied()).resolves.toMatchObject({
      state: 'behind',
      refusal: null,
      configured: { chatReelDays: 7, idleFileDays: 90 },
      media: { chatReelDays: 30, idleFileDays: 90 },
    });
    // A second page view in the same state logs nothing more: one WARN per CHANGE.
    await service.retentionApplied();
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('retention applied'))).toHaveLength(
      1
    );

    const notify = jest.mocked(notifyMediaRetentionChanged);
    notify.mockClear();
    held.mockResolvedValueOnce({
      kind: 'held',
      held: { chatReelDays: 7, idleFileDays: 90 },
      readAt: '2026-11-14T12:05:00.000Z',
    });
    await expect(service.resendRetentionNotice(ADMIN)).resolves.toMatchObject({
      state: 'applied',
    });
    expect(notify).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('a refusal by media-service is reported as an answer, with its status and reason', async () => {
    const row = rowWithMin('0.13.0');
    repo.findOneOrFail.mockResolvedValue(row);
    jest
      .mocked(readMediaRetentionHeld)
      .mockResolvedValueOnce({ kind: 'refused', status: 404, reason: 'route' });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(service.retentionApplied()).resolves.toMatchObject({
      state: 'refused',
      refusal: { status: 404, reason: 'route' },
      media: null,
    });
    warn.mockRestore();
  });

  it('getConfig publishes every retention duration the row holds', async () => {
    const row = rowWithMin('0.13.0');
    row.retentionChatReelDays = 14;
    const config = await service.getConfig();
    expect(config).toMatchObject({
      retentionReelDays: 365,
      retentionLiveReplayDays: 3,
      retentionChatReelDays: 14,
      retentionIdleFileDays: 90,
      mediaMaxMb: 200,
    });
  });

  it('updateConfig leaves the lives mode alone when the update does not name it', async () => {
    const existing = rowWithMin('0.13.0');
    existing.livesMode = 'on';

    const result = await service.updateConfig({ callsMode: 'off' }, ADMIN);

    expect(result.livesMode).toBe('on');
  });

  describe('getConfig - one query, one read in flight', () => {
    it('reads the existing row with ONE query, never ensureDefaults first', async () => {
      rowWithMin('1.6.6');
      const config = await service.getConfig();
      expect(config.minClientVersion).toBe('1.6.6');
      expect(repo.findOne).toHaveBeenCalledTimes(1);
      expect(repo.findOneOrFail).not.toHaveBeenCalled();
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('writes the defaults only when no row exists yet', async () => {
      const row = rowWithMin('0.0.0');
      repo.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      const config = await service.getConfig();
      expect(repo.save).toHaveBeenCalledTimes(1);
      expect(config.minClientVersion).toBe(row.minClientVersion);
    });

    it('concurrent callers share one read, and a later caller reads afresh', async () => {
      rowWithMin('1.6.6');
      const [a, b] = await Promise.all([service.getConfig(), service.getConfig()]);
      expect(a).toEqual(b);
      expect(repo.findOne).toHaveBeenCalledTimes(1);
      await service.getConfig();
      expect(repo.findOne).toHaveBeenCalledTimes(2);
    });

    it('a write drops the read in flight: a caller after the write never joins the older read', async () => {
      const row = rowWithMin('1.6.6');
      // The first read is HELD OPEN across the whole write, so only the write's clear can stop the
      // caller after it from joining that read.
      let releaseFirst: (value: typeof row) => void = () => undefined;
      repo.findOne.mockImplementationOnce(
        () => new Promise((resolve) => (releaseFirst = resolve)) as never
      );
      const before = service.getConfig();
      mockDeployed.mockReturnValue('1.6.9');
      await service.updateConfig({ minClientVersion: '1.6.8' }, ADMIN);

      const readsBefore = repo.findOne.mock.calls.length;
      const after = service.getConfig();
      expect(repo.findOne.mock.calls.length).toBe(readsBefore + 1);
      expect(after).not.toBe(before);
      expect((await after).minClientVersion).toBe('1.6.8');

      releaseFirst(row);
      await before;
    });

    it('a failed read fails every caller that joined it, and the next call reads again', async () => {
      const row = rowWithMin('1.6.6');
      repo.findOne.mockRejectedValueOnce(new Error('connection reset'));
      const results = await Promise.allSettled([service.getConfig(), service.getConfig()]);
      expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
      expect(repo.findOne).toHaveBeenCalledTimes(1);

      // Dropped on the failure too, not only on a success: the next caller is not handed it.
      await expect(service.getConfig()).resolves.toMatchObject({
        minClientVersion: row.minClientVersion,
      });
      expect(repo.findOne).toHaveBeenCalledTimes(2);
    });
  });

  describe('the journal of setting changes', () => {
    it('writes one row per field that changed, with the actor and both values', async () => {
      const existing = rowWithMin('0.13.0');
      existing.pushMode = 'full';
      existing.retentionReelDays = 365;

      await service.updateConfig({ pushMode: 'wake', retentionReelDays: 180 }, ADMIN);

      expect(inserted).toHaveBeenCalledTimes(1);
      expect(inserted).toHaveBeenCalledWith(PlatformConfigChange, [
        { actorId: ADMIN, field: 'pushMode', oldValue: 'full', newValue: 'wake' },
        { actorId: ADMIN, field: 'retentionReelDays', oldValue: '365', newValue: '180' },
      ]);
    });

    it('journals the upload ceiling (mediaMaxMb) with both values and logs it at warn', async () => {
      const existing = rowWithMin('0.13.0');
      existing.mediaMaxMb = 200;
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      const result = await service.updateConfig({ mediaMaxMb: 300 }, ADMIN);

      expect(result.mediaMaxMb).toBe(300);
      expect(repo.update).toHaveBeenCalledWith({ id: 1 }, { mediaMaxMb: 300 });
      expect(inserted).toHaveBeenCalledWith(PlatformConfigChange, [
        { actorId: ADMIN, field: 'mediaMaxMb', oldValue: '200', newValue: '300' },
      ]);
      expect(warn.mock.calls.map((c) => String(c[0]))).toContain(
        'mediaMaxMb 200 -> 300 by=aaaaaaaa'
      );
      warn.mockRestore();
    });

    it('keeps a cleared message as null, not as the text "null"', async () => {
      const existing = rowWithMin('0.13.0');
      existing.maintenanceMessage = 'Back soon';

      await service.updateConfig({ maintenanceMessage: '   ' }, ADMIN);

      expect(inserted).toHaveBeenCalledWith(PlatformConfigChange, [
        { actorId: ADMIN, field: 'maintenanceMessage', oldValue: 'Back soon', newValue: null },
      ]);
    });

    it('a PATCH that changes nothing writes no journal row', async () => {
      const existing = rowWithMin('0.13.0');
      existing.pushMode = 'wake';

      await service.updateConfig({ pushMode: 'wake', minClientVersion: '0.13.0' }, ADMIN);

      expect(inserted).not.toHaveBeenCalled();
    });

    it('a journal write that fails fails the update, inside the one transaction', async () => {
      rowWithMin('0.13.0');
      inserted.mockRejectedValueOnce(new Error('journal down'));

      await expect(service.updateConfig({ mailMode: 'on' }, ADMIN)).rejects.toThrow('journal down');
    });
  });

  describe('diffConfigChanges', () => {
    it('lists only the fields whose value differs, as text', () => {
      const before = { pushMode: 'full', retentionReelDays: 365, maintenanceMessage: null };
      expect(
        diffConfigChanges(before as unknown as PlatformConfig, {
          pushMode: 'full',
          retentionReelDays: 30,
          maintenanceMessage: 'x',
        })
      ).toEqual([
        { field: 'retentionReelDays', oldValue: '365', newValue: '30' },
        { field: 'maintenanceMessage', oldValue: null, newValue: 'x' },
      ]);
    });
  });
});
