import { Logger } from '@nestjs/common';
import { LydiaCredentialsService } from './lydia-credentials.service';
import type { PaymentService } from './payment.service';
import type { LydiaProbeResult } from './lydia-payment-provider';

const ADMIN = 'admin-user-id-0001';

function make(opts: { publicProbe?: LydiaProbeResult; keyProbe?: LydiaProbeResult } = {}) {
  const vault = {
    storeProvider: jest.fn().mockResolvedValue(undefined),
    seedProviderPair: jest.fn().mockResolvedValue(true),
    holdsBusiness: jest.fn(async (v: string) => v !== 'v-nobody'),
    claimDailyCheck: jest.fn().mockResolvedValue('claim-1'),
    completeDailyCheck: jest.fn().mockResolvedValue(true),
    businessKeyForCheck: jest.fn(async (v: string) =>
      v === 'v-gone' ? null : { key: `key-of-${v}`, keyHash: `hash-of-${v}` }
    ),
    storeBusinessKey: jest.fn().mockResolvedValue(undefined),
    recordProviderCheck: jest.fn().mockResolvedValue(undefined),
    recordBusinessCheck: jest.fn().mockResolvedValue(true),
    providerPair: jest
      .fn()
      .mockResolvedValue({ providerToken: 'stored-pub', providerPrivateToken: null }),
    healedProviderPair: jest
      .fn()
      .mockResolvedValue({ providerToken: 'stored-pub', providerPrivateToken: null }),
    businessTokens: jest.fn().mockResolvedValue(['v-active', 'v-standby', 'v-gone']),
    overview: jest.fn().mockResolvedValue({
      provider: [
        {
          kind: 'provider_public',
          set: true,
          last4: 'ab12',
          changedAt: 't',
          changedBy: ADMIN,
          lastCheckAt: null,
          lastCheckResult: null,
        },
      ],
      businesses: [
        {
          associationId: 'a1',
          associationName: 'BDE',
          vendorToken: 'v-active',
          role: 'active',
          origin: 'canari',
          hasKey: true,
          last4: 'wxyz',
          changedAt: null,
          changedBy: null,
          lastCheckAt: null,
          lastCheckResult: 'refused',
          events: [
            {
              at: 't',
              firstAt: 't',
              count: 1,
              kind: 'manual-validation',
              result: 'admin',
              code: null,
              sentence: null,
              actor: ADMIN,
              last4: null,
            },
          ],
        },
      ],
    }),
  };
  const lydia = {
    environment: () => 'homologation' as const,
    probeProviderPublicToken: jest.fn().mockResolvedValue(opts.publicProbe ?? 'ok'),
    probeBusinessKey: jest.fn().mockResolvedValue(opts.keyProbe ?? 'ok'),
  };
  const payments = {
    vault,
    lydia,
  } as unknown as PaymentService;
  const users = {
    find: jest.fn().mockResolvedValue([{ id: ADMIN, displayName: 'Ada Admin' }]),
  };
  const service = new LydiaCredentialsService(payments, users as never);
  return { service, vault, lydia, payments };
}

beforeEach(() => {
  for (const m of ['log', 'warn', 'error', 'debug'] as const) {
    jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined);
  }
});

describe('LydiaCredentialsService - a value is checked before it is taken', () => {
  it('a Provider public token Lydia does not know is refused and NOTHING is stored', async () => {
    const { service, vault } = make({ publicProbe: 'refused' });
    await expect(service.setProvider('public', 'tok', ADMIN)).rejects.toMatchObject({
      status: 422,
      response: { code: 'LYDIA_CREDENTIAL_REFUSED', reason: 'unknown' },
    });
    expect(vault.storeProvider).not.toHaveBeenCalled();
  });

  it('an unreachable Lydia takes nothing either', async () => {
    const { service, vault } = make({ publicProbe: 'unreachable', keyProbe: 'unreachable' });
    await expect(service.setProvider('public', 'tok', ADMIN)).rejects.toMatchObject({
      response: { reason: 'unreachable' },
    });
    await expect(service.setBusinessKey('v-active', 'k', ADMIN)).rejects.toMatchObject({
      response: { reason: 'unreachable' },
    });
    expect(vault.storeProvider).not.toHaveBeenCalled();
    expect(vault.storeBusinessKey).not.toHaveBeenCalled();
  });

  it('an accepted public token is stored with its check ok; the value never comes back', async () => {
    const { service, vault } = make();
    const view = await service.setProvider('public', '  tok-new  ', ADMIN);
    expect(vault.storeProvider).toHaveBeenCalledWith('provider_public', 'tok-new', ADMIN, 'ok');
    expect(JSON.stringify(view)).not.toContain('tok-new');
    expect(view.changedByName).toBe('Ada Admin');
  });

  it('the PRIVATE token has no side-effect-free check: it is stored unchecked, Lydia not called', async () => {
    const { service, vault, lydia } = make();
    await service.setProvider('private', 'priv', ADMIN);
    expect(lydia.probeProviderPublicToken).not.toHaveBeenCalled();
    expect(vault.storeProvider).toHaveBeenCalledWith('provider_private', 'priv', ADMIN, null);
    const view = (await service.overview()).provider.private;
    expect(view.verifiable).toBe(false);
  });

  it('a Business key that does not pair is refused and the previous one stays', async () => {
    const { service, vault } = make({ keyProbe: 'refused' });
    await expect(service.setBusinessKey('v-active', 'bad', ADMIN)).rejects.toMatchObject({
      response: { reason: 'key-mismatch' },
    });
    expect(vault.storeBusinessKey).not.toHaveBeenCalled();
  });

  it('a vendor token no association holds is a 404 BEFORE Lydia is asked anything', async () => {
    const { service, lydia, vault } = make();
    await expect(service.setBusinessKey('v-nobody', 'k', ADMIN)).rejects.toMatchObject({
      status: 404,
    });
    expect(lydia.probeBusinessKey).not.toHaveBeenCalled();
    expect(vault.storeBusinessKey).not.toHaveBeenCalled();
  });

  it('an empty paste is refused before Lydia is asked', async () => {
    const { service, lydia } = make();
    await expect(service.setProvider('public', '   ', ADMIN)).rejects.toMatchObject({
      response: { reason: 'empty' },
    });
    expect(lydia.probeProviderPublicToken).not.toHaveBeenCalled();
  });

  it('a vault that cannot store (no encryption secret) is the typed refusal, not a 500', async () => {
    const { service, vault } = make();
    vault.storeProvider.mockRejectedValue({ response: { status: 503 } });
    await expect(service.setProvider('public', 'tok', ADMIN)).rejects.toMatchObject({
      response: { reason: 'storage-unavailable' },
    });
  });
});

describe('LydiaCredentialsService - the journal of an account', () => {
  it('names the actor of each fact and never carries an id', async () => {
    const { service } = make();
    const [account] = (await service.overview()).businesses;
    expect(account.events).toEqual([
      expect.objectContaining({ kind: 'manual-validation', actorName: 'Ada Admin' }),
    ]);
    expect(JSON.stringify(account.events)).not.toContain(ADMIN);
  });
});

describe('LydiaCredentialsService - the daily check covers every Business key', () => {
  it('checks the public token and EVERY Business with a key, active or standby, recording each', async () => {
    const { service, vault, lydia } = make();
    lydia.probeBusinessKey.mockImplementation(async (v: string) =>
      v === 'v-standby' ? 'refused' : 'ok'
    );
    const tally = await service.checkAll();
    expect(vault.recordProviderCheck).toHaveBeenCalledWith('provider_public', 'ok');
    // Each verdict goes back with the hash of the key it was run on.
    expect(vault.recordBusinessCheck).toHaveBeenCalledWith('v-active', 'ok', 'hash-of-v-active');
    expect(vault.recordBusinessCheck).toHaveBeenCalledWith(
      'v-standby',
      'refused',
      'hash-of-v-standby'
    );
    // v-gone has no openable key: not concluded, nothing recorded.
    expect(vault.recordBusinessCheck).not.toHaveBeenCalledWith(
      'v-gone',
      expect.anything(),
      expect.anything()
    );
    expect(tally).toEqual({ ok: 2, refused: 1, skipped: 1, superseded: 0 });
  });

  it('a verdict the vault discards as stale (the key was replaced meanwhile) is not counted', async () => {
    const { service, vault } = make();
    vault.recordBusinessCheck.mockResolvedValue(false);
    await expect(service.checkBusiness('v-active')).resolves.toBe('superseded');
    // Counted on its own: it is not Lydia being unreachable.
    await expect(service.checkAll()).resolves.toMatchObject({ skipped: 1, superseded: 2 });
  });

  it('an unreachable Lydia records nothing, so a refusal is never erased by an outage', async () => {
    const { service, vault, lydia } = make();
    lydia.probeBusinessKey.mockResolvedValue('unreachable');
    lydia.probeProviderPublicToken.mockResolvedValue('unreachable');
    await service.checkAll();
    expect(vault.recordBusinessCheck).not.toHaveBeenCalled();
    expect(vault.recordProviderCheck).not.toHaveBeenCalled();
  });

  it('a refusal is an ERROR line that never carries a token', async () => {
    const { service, lydia } = make();
    const err = jest.spyOn(Logger.prototype, 'error');
    lydia.probeBusinessKey.mockResolvedValue('refused');
    await service.checkAll();
    const logged = err.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('refused');
    expect(logged).not.toContain('key-of-');
    expect(logged).not.toContain('stored-pub');
  });
});

describe('LydiaCredentialsService - the env pair seeds an empty vault, once, as a pair', () => {
  const OLD = { ...process.env };
  const EMPTY = { providerToken: null, providerPrivateToken: null };
  afterEach(() => {
    process.env = { ...OLD };
    jest.restoreAllMocks();
  });
  const logs = () => ({
    warn: jest.spyOn(Logger.prototype, 'warn'),
    error: jest.spyOn(Logger.prototype, 'error'),
  });
  const text = (spy: jest.SpyInstance) => spy.mock.calls.map((c) => String(c[0])).join('\n');

  it('asks the vault to heal (one seeding read) when it holds none and the env carries a pair', async () => {
    process.env.LYDIA_PROVIDER_TOKEN = 'env-pub';
    const { service, vault } = make();
    vault.providerPair.mockResolvedValue(EMPTY);
    await service.seedFromEnv();
    expect(vault.healedProviderPair).toHaveBeenCalledTimes(1);
    expect(vault.storeProvider).not.toHaveBeenCalled();
  });

  it('reads the env for nothing once the vault holds the pair, and says the lines can go', async () => {
    process.env.LYDIA_PROVIDER_TOKEN = 'env-pub';
    const { service, vault } = make();
    const { warn } = logs();
    await service.seedFromEnv();
    expect(vault.seedProviderPair).not.toHaveBeenCalled();
    expect(text(warn)).toContain('read by nothing');
  });

  it('a held vault and no env says nothing and seeds nothing', async () => {
    delete process.env.LYDIA_PROVIDER_TOKEN;
    delete process.env.LYDIA_PROVIDER_PRIVATE_TOKEN;
    const { service, vault } = make();
    const { warn, error } = logs();
    await service.seedFromEnv();
    expect(vault.seedProviderPair).not.toHaveBeenCalled();
    expect(text(warn) + text(error)).not.toContain('LYDIA_PROVIDER');
  });

  it('an empty vault and no environment public token is an ERROR: payments are off', async () => {
    delete process.env.LYDIA_PROVIDER_TOKEN;
    process.env.LYDIA_PROVIDER_PRIVATE_TOKEN = 'env-priv';
    const { service, vault } = make();
    vault.providerPair.mockResolvedValue(EMPTY);
    const { error } = logs();
    await service.seedFromEnv();
    expect(vault.seedProviderPair).not.toHaveBeenCalled();
    expect(text(error)).toContain('payments are OFF');
  });

  it('a vault that cannot answer at boot seeds nothing, logged and never thrown (the next read seeds)', async () => {
    process.env.LYDIA_PROVIDER_TOKEN = 'env-pub';
    const { service, vault } = make();
    vault.providerPair.mockRejectedValue(new Error('down'));
    const { warn } = logs();
    await expect(service.seedFromEnv()).resolves.toBeUndefined();
    expect(vault.healedProviderPair).not.toHaveBeenCalled();
    expect(text(warn)).toContain('next read');
  });

  it('a seed that fails is logged, never thrown', async () => {
    process.env.LYDIA_PROVIDER_TOKEN = 'env-pub';
    const { service, vault } = make();
    vault.providerPair.mockResolvedValue(EMPTY);
    vault.healedProviderPair.mockRejectedValue(new Error('down'));
    await expect(service.seedFromEnv()).resolves.toBeUndefined();
  });

  it('the admin screen read heals the vault, and a failing heal does not break the screen', async () => {
    const { service, vault } = make();
    vault.healedProviderPair.mockRejectedValue(new Error('HTTP 404'));
    await expect(service.overview()).resolves.toBeDefined();
    expect(vault.healedProviderPair).toHaveBeenCalledTimes(1);
  });
});

describe('LydiaCredentialsService - the daily check is claimed from durable state', () => {
  it('runs the check and completes the claim when the claim is won', async () => {
    const { service, vault, lydia } = make();
    await service.dailyCheck();
    expect(lydia.probeBusinessKey).toHaveBeenCalled();
    expect(vault.completeDailyCheck).toHaveBeenCalledTimes(1);
  });

  it('completes with its own claim, and adds no second error when it was taken over', async () => {
    const { service, vault } = make();
    const err = jest.spyOn(Logger.prototype, 'error');
    await service.dailyCheck();
    expect(vault.completeDailyCheck).toHaveBeenCalledWith('claim-1');
    vault.completeDailyCheck.mockResolvedValue(false);
    await service.dailyCheck();
    // The vault logs the takeover once; core adds no second ERROR line for the same fact.
    expect(err.mock.calls.map((c) => String(c[0])).join('\n')).not.toContain('took the claim over');
  });

  it('does nothing when a check ran in the last day (the claim is refused)', async () => {
    const { service, vault, lydia } = make();
    vault.claimDailyCheck.mockResolvedValue(null);
    await service.dailyCheck();
    expect(lydia.probeBusinessKey).not.toHaveBeenCalled();
    expect(lydia.probeProviderPublicToken).not.toHaveBeenCalled();
    expect(vault.completeDailyCheck).not.toHaveBeenCalled();
  });

  it('a check that concluded nothing leaves the claim to lapse', async () => {
    const { service, vault, lydia } = make();
    lydia.probeBusinessKey.mockResolvedValue('unreachable');
    lydia.probeProviderPublicToken.mockResolvedValue('unreachable');
    await service.dailyCheck();
    expect(vault.completeDailyCheck).not.toHaveBeenCalled();
  });
});

describe('LydiaCredentialsService - a callback that fails its signature', () => {
  it('re-checks that Business once, not on every forged callback', async () => {
    const { service, lydia } = make();
    await service.recheckAfterBadCallback('v-active');
    await service.recheckAfterBadCallback('v-active');
    expect(lydia.probeBusinessKey).toHaveBeenCalledTimes(1);
  });
});
