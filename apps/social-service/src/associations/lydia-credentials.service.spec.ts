import { Logger } from '@nestjs/common';
import { LydiaCredentialsService, lastFour } from './lydia-credentials.service';
import { lydiaBusinessKeyContext } from './associations.service';
import { LYDIA_BUSINESS_KEY_PURPOSE } from './associations.service';
import { openSecret, sealSecret, SECRET_BOX_ENV, SecretBoxOpenError } from '../common/secret-box';

/**
 * THE VAULT OF THE PLATFORM'S LYDIA CREDENTIALS: sealed at rest, shown masked, written where each
 * Business key lives. Every value below is a throwaway string made up for the test.
 */
const SECRET = 'throwaway-encryption-secret-0123456789abcdef';
const ASSO = '0b7e1c52-6a0e-4a43-9a43-111111111111';
const ACTIVE = 'vendor-active';
const STANDBY = 'vendor-standby';

type Fake = {
  creds: Map<string, { ciphertext: string; changedBy: string; lastCheckResult: string | null }>;
  assoKey: string | null;
  standbyKey: string | null;
  status: Map<string, { changedBy?: string; lastCheckResult: string | null }>;
  holders: Array<{ id: string; vendorToken: string; role: 'active' | 'pending' | 'retired' }>;
  bridgeStandby: string | null;
  events: Array<Record<string, unknown>>;
  enrolling: string | null;
  /** Global admins the bell row is addressed to. */
  admins: string[];
  /** Bell rows the service asked to write. */
  bell: Array<Record<string, unknown>>;
};

function make(fake: Fake) {
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('pg_advisory_xact_lock')) return [];
    if (sql.startsWith('DELETE FROM post_notifications')) return [];
    if (sql.startsWith('SELECT id FROM users WHERE admin = true')) {
      return fake.admins.map((id) => ({ id }));
    }
    if (sql.includes('"lastCheckResult" AS previous FROM lydia_platform_credentials')) {
      const row = fake.creds.get(params[0] as string);
      return row ? [{ previous: row.lastCheckResult }] : [];
    }
    if (sql.includes('"lastCheckResult" AS previous FROM lydia_business_key_status')) {
      const row = fake.status.get(params[0] as string);
      return row ? [{ previous: row.lastCheckResult }] : [];
    }
    if (sql.startsWith('SELECT h."associationId" AS id FROM')) {
      return fake.holders.filter((h) => h.vendorToken === params[0]).map((h) => ({ id: h.id }));
    }
    if (sql.startsWith('SELECT id FROM associations WHERE id = $1 FOR SHARE')) return [];
    if (sql.startsWith('WITH written AS')) {
      const [vendorToken, result] = params as [string, string];
      fake.status.set(vendorToken, { lastCheckResult: result });
      return [{ vendorToken }];
    }
    if (
      sql.includes('FROM lydia_platform_credentials') ||
      sql.includes('SELECT kind, ciphertext')
    ) {
      return [...fake.creds].map(([kind, v]) => ({
        kind,
        ...v,
        changedAt: new Date(),
        lastCheckAt: null,
      }));
    }
    if (sql.startsWith('INSERT INTO lydia_platform_credentials') && !sql.includes("VALUES ('")) {
      const [kind, ciphertext, changedBy, check] = params as [
        string,
        string,
        string,
        string | null,
      ];
      fake.creds.set(kind, { ciphertext, changedBy, lastCheckResult: check });
      return [{ kind }];
    }
    if (sql.startsWith('LOCK TABLE')) return [];
    if (sql.startsWith('SELECT 1 FROM lydia_platform_credentials')) {
      return fake.creds.size > 0 ? [{}] : [];
    }
    if (sql.includes('INSERT INTO lydia_platform_credentials') && sql.includes("VALUES ('")) {
      const kind = /VALUES \('(\w+)'/.exec(sql)![1];
      fake.creds.set(kind, {
        ciphertext: params[0] as string,
        changedBy: params[1] as string,
        lastCheckResult: null,
      });
      return [];
    }
    if (sql.startsWith('UPDATE lydia_platform_credentials')) {
      const [kind, result] = params as [string, string];
      const row = fake.creds.get(kind);
      if (row) row.lastCheckResult = result;
      return [];
    }
    if (sql.includes('h."vendorToken" = $1') && sql.includes('h.role')) {
      return fake.holders
        .filter((h) => h.vendorToken === params[0])
        .map((h) => ({ id: h.id, role: h.role }));
    }
    if (sql.includes('FOR UPDATE') && sql.includes('FROM associations')) return [{ id: ASSO }];
    if (sql.includes('FROM lydia_account_bridges WHERE "associationId"')) {
      return fake.bridgeStandby
        ? [
            {
              associationId: ASSO,
              state: 'historical',
              enrolledVendorToken: fake.bridgeStandby,
              historicalVendorToken: ACTIVE,
            },
          ]
        : [];
    }
    if (sql.startsWith('UPDATE lydia_account_bridges')) {
      fake.standbyKey = params[1] as string;
      return [];
    }
    if (sql.startsWith('UPDATE associations')) {
      fake.assoKey = params[2] as string;
      return [{ id: ASSO }];
    }
    if (sql.startsWith('INSERT INTO lydia_account_events')) {
      const [vendorToken, associationId, kind, result, code, sentence, actor, last4] = params;
      fake.events.push({ vendorToken, associationId, kind, result, code, sentence, actor, last4 });
      return [];
    }
    if (sql.includes('UNION ALL SELECT 1 FROM associations')) {
      const t = params[0];
      return fake.holders.some((h) => h.vendorToken === t) || fake.enrolling === t ? [{}] : [];
    }
    if (sql.startsWith('INSERT INTO lydia_business_key_status')) {
      fake.status.set(params[0] as string, {
        changedBy: params[1] as string,
        lastCheckResult: 'ok',
      });
      return [];
    }
    throw new Error(`unexpected sql: ${sql.slice(0, 60)}`);
  });
  const repo = {
    query,
    manager: {
      query,
      transaction: async (cb: (m: { query: typeof query }) => unknown) => cb({ query }),
    },
  };
  const notifications = {
    createNotificationRows: jest.fn(
      async (input: { rows: unknown[] } & Record<string, unknown>) => {
        fake.bell.push(input);
        return input.rows.length;
      }
    ),
  };
  return {
    service: new LydiaCredentialsService(repo as never, notifications as never),
    query,
    notifications,
  };
}

const fresh = (): Fake => ({
  creds: new Map(),
  assoKey: null,
  standbyKey: null,
  status: new Map(),
  holders: [
    { id: ASSO, vendorToken: ACTIVE, role: 'active' },
    { id: ASSO, vendorToken: STANDBY, role: 'pending' },
  ],
  bridgeStandby: null,
  events: [],
  enrolling: null,
  admins: ['admin-a', 'admin-b'],
  bell: [],
});

beforeEach(() => {
  process.env[SECRET_BOX_ENV] = SECRET;
  for (const m of ['log', 'warn', 'error', 'debug'] as const) {
    jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined);
  }
});

describe('LydiaCredentialsService - the Provider pair', () => {
  it('is sealed at rest and opens back for core, each part bound to its kind', async () => {
    const fake = fresh();
    const { service } = make(fake);
    await service.setProvider('provider_public', 'pub-value-1234', 'admin-1', 'ok');
    await service.setProvider('provider_private', 'priv-value-5678', 'admin-1', null);
    expect(fake.creds.get('provider_public')?.ciphertext).not.toContain('pub-value');
    await expect(service.providerPair()).resolves.toEqual({
      providerToken: 'pub-value-1234',
      providerPrivateToken: 'priv-value-5678',
    });
    // A ciphertext moved to the other kind does not open: the kind is its additional data.
    const swapped = fresh();
    swapped.creds.set('provider_private', {
      ciphertext: fake.creds.get('provider_public')!.ciphertext,
      changedBy: 'x',
      lastCheckResult: null,
    });
    await expect(make(swapped).service.providerPair()).resolves.toEqual({
      providerToken: null,
      providerPrivateToken: null,
    });
  });

  // The real proof (a second seed against Postgres) is lydia-credentials.integration.spec.ts.
  it('the seed writes the pair together, and nothing once any Provider row exists', async () => {
    const fake = fresh();
    const { service } = make(fake);
    await expect(service.seedProviderPair('env-public', 'env-private', 'seed')).resolves.toBe(true);
    await expect(service.providerPair()).resolves.toEqual({
      providerToken: 'env-public',
      providerPrivateToken: 'env-private',
    });
    await expect(service.seedProviderPair('other-public', 'other-private', 'seed')).resolves.toBe(
      false
    );
    const pasted = fresh();
    const second = make(pasted).service;
    await second.setProvider('provider_public', 'admin-value', 'admin-1', 'ok');
    // A pasted public token is never paired with the env private token.
    await expect(second.seedProviderPair('env-public', 'env-private', 'seed')).resolves.toBe(false);
    await expect(second.providerPair()).resolves.toEqual({
      providerToken: 'admin-value',
      providerPrivateToken: null,
    });
  });

  it('shows the last four characters only, never the value', async () => {
    const fake = fresh();
    const { service } = make(fake);
    await service.setProvider('provider_public', 'pub-value-1234', 'admin-1', 'ok');
    const rows = await service.providerStatuses();
    expect(rows.find((r) => r.kind === 'provider_public')).toMatchObject({
      set: true,
      last4: '1234',
    });
    expect(JSON.stringify(rows)).not.toContain('pub-value');
    expect(lastFour('abc')).toBe('');
  });

  it('refuses to store, with a 503, when the server has no encryption secret', async () => {
    delete process.env[SECRET_BOX_ENV];
    const { service } = make(fresh());
    await expect(service.setProvider('provider_public', 'v', 'a', 'ok')).rejects.toMatchObject({
      status: 503,
    });
  });
});

describe('LydiaCredentialsService - a Business key goes where it lives', () => {
  it('an ACTIVE Business key replaces the association column, sealed for that association and token', async () => {
    const fake = fresh();
    const { service } = make(fake);
    await service.setBusinessKey(ACTIVE, 'new-active-key', 'admin-1');
    expect(fake.assoKey).not.toBeNull();
    expect(
      openSecret(LYDIA_BUSINESS_KEY_PURPOSE, lydiaBusinessKeyContext(ASSO, ACTIVE), fake.assoKey!)
    ).toBe('new-active-key');
    expect(fake.standbyKey).toBeNull();
    expect(fake.status.get(ACTIVE)).toMatchObject({ changedBy: 'admin-1', lastCheckResult: 'ok' });
  });

  it('a bridge STANDBY Business key replaces the bridge column, not the association one', async () => {
    const fake = fresh();
    fake.bridgeStandby = STANDBY;
    const { service } = make(fake);
    await service.setBusinessKey(STANDBY, 'new-standby-key', 'admin-1');
    expect(fake.assoKey).toBeNull();
    expect(
      openSecret(
        LYDIA_BUSINESS_KEY_PURPOSE,
        lydiaBusinessKeyContext(ASSO, STANDBY),
        fake.standbyKey!
      )
    ).toBe('new-standby-key');
  });

  it('a vendor token no single association holds is a 404 and writes nothing', async () => {
    const fake = fresh();
    const { service } = make(fake);
    await expect(service.setBusinessKey('nobody', 'k', 'admin-1')).rejects.toMatchObject({
      status: 404,
    });
    expect(fake.assoKey).toBeNull();
    // The seal used for a key is not interchangeable with another token's.
    const sealed = sealSecret(
      LYDIA_BUSINESS_KEY_PURPOSE,
      lydiaBusinessKeyContext(ASSO, ACTIVE),
      'k'
    );
    expect(() =>
      openSecret(LYDIA_BUSINESS_KEY_PURPOSE, lydiaBusinessKeyContext(ASSO, STANDBY), sealed)
    ).toThrow(SecretBoxOpenError);
  });
});

describe('LydiaCredentialsService - the journal of an account', () => {
  it('a key change is journaled with its actor and last four characters, never the key', async () => {
    const fake = fresh();
    const { service } = make(fake);
    await service.setBusinessKey(ACTIVE, 'new-active-key', 'admin-1');
    expect(fake.events).toEqual([
      expect.objectContaining({
        vendorToken: ACTIVE,
        kind: 'key-changed',
        actor: 'admin-1',
        last4: '-key',
      }),
    ]);
    expect(JSON.stringify(fake.events)).not.toContain('new-active-key');
  });

  it('a webhook is journaled for a held account or an enrolment in flight, never for a stranger', async () => {
    const fake = fresh();
    fake.enrolling = 'vendor-enrolling';
    const { service } = make(fake);
    await expect(service.recordWebhook(ACTIVE, 'BUSINESS_VALIDATED')).resolves.toBe(true);
    await expect(service.recordWebhook('vendor-enrolling', 'BUSINESS_VALIDATED')).resolves.toBe(
      true
    );
    await expect(service.recordWebhook('a-forger', 'BUSINESS_VALIDATED')).resolves.toBe(false);
    expect(fake.events.map((e) => e.vendorToken)).toEqual([ACTIVE, 'vendor-enrolling']);
  });
});

describe('LydiaCredentialsService - the global admins are told when a check turns refused', () => {
  const told = (fake: Fake) => fake.bell.length;

  it('a Provider token: told once on ok -> refused, not again on refused -> refused, again after a recovery', async () => {
    const fake = fresh();
    const { service } = make(fake);
    await service.setProvider('provider_public', 'pub-value-1234', 'admin-1', 'ok');

    await service.recordProviderCheck('provider_public', 'ok');
    expect(told(fake)).toBe(0);

    await service.recordProviderCheck('provider_public', 'refused');
    expect(told(fake)).toBe(1);
    expect(fake.bell[0]).toMatchObject({
      type: 'admin_lydia_credential_refused',
      postId: 'provider_public',
      rows: [
        { recipientId: 'admin-a', meta: { subject: 'provider_public' } },
        { recipientId: 'admin-b', meta: { subject: 'provider_public' } },
      ],
    });

    // The daily check finds it refused again: nobody is told a second time.
    await service.recordProviderCheck('provider_public', 'refused');
    expect(told(fake)).toBe(1);

    // A recovery, then a new refusal: a new failure, a new notice.
    await service.recordProviderCheck('provider_public', 'ok');
    await service.recordProviderCheck('provider_public', 'refused');
    expect(told(fake)).toBe(2);
  });

  it('a Provider token never checked before and found refused is told once', async () => {
    const fake = fresh();
    const { service } = make(fake);
    fake.creds.set('provider_public', {
      ciphertext: 'x',
      changedBy: 'seed',
      lastCheckResult: null,
    });
    await service.recordProviderCheck('provider_public', 'refused');
    await service.recordProviderCheck('provider_public', 'refused');
    expect(told(fake)).toBe(1);
  });

  it('a Business key: told once per transition, keyed on the vendor token, postId the association', async () => {
    const fake = fresh();
    const { service } = make(fake);
    const hash = 'hash-1';
    await service.recordBusinessCheck(ACTIVE, 'ok', hash);
    await service.recordBusinessCheck(ACTIVE, 'refused', hash);
    expect(told(fake)).toBe(1);
    expect(fake.bell[0]).toMatchObject({
      type: 'admin_lydia_credential_refused',
      postId: ASSO,
      rows: [{ meta: { subject: ACTIVE } }, { meta: { subject: ACTIVE } }],
    });
    await service.recordBusinessCheck(ACTIVE, 'refused', hash);
    expect(told(fake)).toBe(1);
    await service.recordBusinessCheck(ACTIVE, 'ok', hash);
    await service.recordBusinessCheck(ACTIVE, 'refused', hash);
    expect(told(fake)).toBe(2);
  });

  it('with no global admin it tells nobody and says so', async () => {
    const fake = fresh();
    fake.admins = [];
    const { service, notifications } = make(fake);
    await service.recordBusinessCheck(ACTIVE, 'ok', 'h');
    await service.recordBusinessCheck(ACTIVE, 'refused', 'h');
    expect(notifications.createNotificationRows).not.toHaveBeenCalled();
  });
});
