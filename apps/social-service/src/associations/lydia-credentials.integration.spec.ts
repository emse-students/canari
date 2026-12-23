/**
 * THE LYDIA CREDENTIALS VAULT AGAINST A REAL POSTGRESQL (migration 244).
 *
 * What the SQL-text fake of `lydia-credentials.service.spec.ts` cannot prove: that a second seed
 * replaces no row (and that four simultaneous seeds write once), that webhooks and checks are FOLDED
 * (N identical messages leave ONE row with a count, so a repeated message neither grows the table
 * nor pushes the manual validation off the account's screen), that the per-kind read is bounded, that
 * a verdict is bound to the key it ran on, and that the daily check is claimed once per period from
 * durable state. Migration 244 runs twice: CD may replay it.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- lydia-credentials.integration
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { Association } from './entities/association.entity';
import { LydiaCredentialsService } from './lydia-credentials.service';
import { appendLydiaAccountEvent } from './lydia-account-events';
import { SECRET_BOX_ENV, sealSecret } from '../common/secret-box';
import { LYDIA_BUSINESS_KEY_PURPOSE, lydiaBusinessKeyContext } from './associations.service';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const ASSO = '00000000-0000-4000-8000-0000000002a1';
const VENDOR = 'vendor-token-of-the-vault-it';
const migration = (name: string) => readFileSync(join(__dirname, '../migrations', name), 'utf8');

maybe('Lydia credentials vault: folded journal, one seed, one claim (PostgreSQL)', () => {
  const schema = `lydia_vault_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let vault: LydiaCredentialsService;
  let savedSecret: string | undefined;

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'debug', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.query(`SET search_path TO ${schema},public`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [Association],
      synchronize: true,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema},public`, application_name: schema },
    });
    await ds.initialize();
    await admin.query(migration('167_lydia_account_bridge.sql'));
    // The refusal notice reads the platform admins (`users`): one admin, so the notice has a reader.
    await admin.query(
      `CREATE TABLE IF NOT EXISTS users (id varchar(255) PRIMARY KEY, admin boolean NOT NULL DEFAULT false)`
    );
    await admin.query(`INSERT INTO users (id, admin) VALUES ('it-admin', true)`);
    // The notice writer's table (a refusal retires the credential's earlier notices).
    await admin.query(`CREATE TABLE IF NOT EXISTS post_notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "recipientId" varchar NOT NULL, type varchar NOT NULL, "postId" varchar NOT NULL, meta jsonb)`);
    await admin.query(migration('244_lydia_credentials_vault.sql'));
    await admin.query(migration('244_lydia_credentials_vault.sql'));
    await admin.query('RESET lock_timeout');
    savedSecret = process.env[SECRET_BOX_ENV];
    process.env[SECRET_BOX_ENV] = 'throwaway-encryption-secret-0123456789abcdef';
    await ds.query(
      `INSERT INTO associations (id, name, slug, "createdBy", "lydiaAccountId") VALUES ($1, 'Vault asso', 'vault-asso', 'it', $2)`,
      [ASSO, VENDOR]
    );
    const repo = ds.getRepository(Association);
    vault = new LydiaCredentialsService(repo, { createNotificationRows: async () => 0 } as never);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (savedSecret === undefined) delete process.env[SECRET_BOX_ENV];
    else process.env[SECRET_BOX_ENV] = savedSecret;
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  /** A check as core runs it: read the key and its hash, ask Lydia (here: `result`), record. */
  const check = async (result: 'ok' | 'refused'): Promise<boolean> => {
    const found = await vault.businessKeyForCheck(VENDOR);
    return vault.recordBusinessCheck(VENDOR, result, found!.keyHash);
  };

  const count = async (sql: string): Promise<number> => Number((await ds.query(sql))[0].n);

  it('a second seed replaces no row, and four simultaneous seeds write once', async () => {
    await ds.query(`DELETE FROM lydia_platform_credentials`);
    const results = await Promise.all(
      [1, 2, 3, 4].map((i) => vault.seedProviderPair(`env-public-${i}`, `env-private-${i}`, 'seed'))
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    const first = await vault.providerPair();
    await expect(vault.seedProviderPair('later-public', 'later-private', 'seed')).resolves.toBe(
      false
    );
    await expect(vault.providerPair()).resolves.toEqual(first);
    expect(await count(`SELECT count(*) AS n FROM lydia_platform_credentials`)).toBe(2);
  });

  it('a pasted public token is never paired with the env private token', async () => {
    await ds.query(`DELETE FROM lydia_platform_credentials`);
    await vault.setProvider('provider_public', 'pasted-public', 'admin-1', 'ok');
    await expect(vault.seedProviderPair('env-public', 'env-private', 'seed')).resolves.toBe(false);
    await expect(vault.providerPair()).resolves.toEqual({
      providerToken: 'pasted-public',
      providerPrivateToken: null,
    });
  });

  it('N identical webhooks leave ONE row per event, and the manual validation stays on screen', async () => {
    await appendLydiaAccountEvent(ds.manager, {
      vendorToken: VENDOR,
      associationId: ASSO,
      kind: 'manual-validation',
      actor: 'admin-1',
    });
    for (let i = 0; i < 60; i++) {
      await expect(vault.recordWebhook(VENDOR, 'BUSINESS_VALIDATED')).resolves.toBe(true);
    }
    await vault.recordWebhook(VENDOR, 'BUSINESS_REFUSED');
    expect(
      await count(`SELECT count(*) AS n FROM lydia_account_events WHERE kind = 'webhook'`)
    ).toBe(2);
    const journal = (await vault.journalsByToken()).get(VENDOR) ?? [];
    expect(journal.some((e) => e.kind === 'manual-validation' && e.actor === 'admin-1')).toBe(true);
    expect(journal.find((e) => e.result === 'BUSINESS_VALIDATED')).toMatchObject({ count: 60 });
  });

  it('a stranger vendor token journals nothing, however often it is sent', async () => {
    for (let i = 0; i < 5; i++)
      await vault.recordWebhook('nobody-holds-this', 'BUSINESS_VALIDATED');
    expect(
      await count(
        `SELECT count(*) AS n FROM lydia_account_events WHERE "vendorToken" = 'nobody-holds-this'`
      )
    ).toBe(0);
  });

  it('repeated checks fold into one row per result, bounded whatever the table holds', async () => {
    await vault.setBusinessKey(VENDOR, 'a-business-key', 'admin-1');
    for (let i = 0; i < 12; i++) await check('ok');
    expect(await count(`SELECT count(*) AS n FROM lydia_account_events WHERE kind = 'check'`)).toBe(
      1
    );
    // Far more rows of one plain kind than the screen shows: the others are still all there.
    for (let i = 0; i < 20; i++) {
      await appendLydiaAccountEvent(ds.manager, {
        vendorToken: VENDOR,
        kind: 'readiness-refused',
        code: '5',
      });
    }
    const journal = (await vault.journalsByToken()).get(VENDOR) ?? [];
    expect(journal.filter((e) => e.kind === 'readiness-refused')).toHaveLength(5);
    for (const kind of ['webhook', 'manual-validation', 'check', 'key-changed']) {
      expect(journal.some((e) => e.kind === kind)).toBe(true);
    }
  });

  it('a verdict speaks for the key it ran on only: a later key write voids it', async () => {
    await check('refused');
    takeLogged('error', /^\[LYDIA-CREDENTIALS\] Lydia REFUSES the key of a Business/);
    const shown = async () =>
      (await vault.businessStatuses()).find((b) => b.vendorToken === VENDOR)!.lastCheckResult;
    expect(await shown()).toBe('refused');
    await ds.query(
      `UPDATE associations SET "lydiaBusinessKeyCiphertext" = "lydiaBusinessKeyCiphertext" || 'x' WHERE id = $1`,
      [ASSO]
    );
    expect(await shown()).toBeNull();
  });

  it('a verdict is recorded for the key that was CHECKED: one that outlived a key replace is discarded', async () => {
    await vault.setBusinessKey(VENDOR, 'key-one', 'admin-1');
    const k1 = await vault.businessKeyForCheck(VENDOR);
    // The check of K1 is in flight at Lydia while an admin pastes a good K2.
    await vault.setBusinessKey(VENDOR, 'key-two', 'admin-2');
    const status = async () =>
      (await vault.businessStatuses()).find((b) => b.vendorToken === VENDOR)!;
    const before = await status();
    expect(before.lastCheckResult).toBe('ok');
    await expect(vault.recordBusinessCheck(VENDOR, 'refused', k1!.keyHash)).resolves.toBe(false);
    takeLogged('error', /^\[LYDIA-CREDENTIALS\] a check verdict was discarded/);
    // K2's status is untouched: not refused, same check time, no journal row added.
    expect(await status()).toMatchObject({
      lastCheckResult: 'ok',
      lastCheckAt: before.lastCheckAt,
    });
    // The reverse order cannot hide a refusal either: a K1 'ok' never marks K2 checked.
    await expect(vault.recordBusinessCheck(VENDOR, 'ok', k1!.keyHash)).resolves.toBe(false);
    takeLogged('error', /^\[LYDIA-CREDENTIALS\] a check verdict was discarded/);
    // The verdict of the key that is there is taken.
    await expect(check('refused')).resolves.toBe(true);
    takeLogged('error', /^\[LYDIA-CREDENTIALS\] Lydia REFUSES the key of a Business/);
    expect((await status()).lastCheckResult).toBe('refused');
  });

  it('a verdict is not written over a key replace that has not committed yet', async () => {
    await vault.setBusinessKey(VENDOR, 'key-one', 'admin-1');
    const k1 = await vault.businessKeyForCheck(VENDOR);
    await ds.query(`DELETE FROM lydia_account_events WHERE kind = 'check'`);
    const sealed2 = sealSecret(
      LYDIA_BUSINESS_KEY_PURPOSE,
      lydiaBusinessKeyContext(ASSO, VENDOR),
      'key-two'
    );
    const hash2 = createHash('sha256').update(sealed2, 'utf8').digest('hex');
    // Connection A: an admin's key replace in flight, in setBusinessKey's order (association row
    // first, then the key, then its status), and NOT committed.
    const a = new Client({ connectionString: URL });
    await a.connect();
    try {
      await a.query(`SET search_path TO ${schema},public`);
      await a.query('BEGIN');
      await a.query(`SELECT id FROM associations WHERE id = $1 FOR UPDATE`, [ASSO]);
      await a.query(`UPDATE associations SET "lydiaBusinessKeyCiphertext" = $2 WHERE id = $1`, [
        ASSO,
        sealed2,
      ]);
      await a.query(
        `INSERT INTO lydia_business_key_status ("vendorToken", "changedAt", "changedBy", "lastCheckAt", "lastCheckResult", "checkedKeyHash")
         VALUES ($1, now(), 'admin-2', now(), 'ok', $2)
         ON CONFLICT ("vendorToken") DO UPDATE SET "lastCheckResult" = 'ok', "checkedKeyHash" = EXCLUDED."checkedKeyHash"`,
        [VENDOR, hash2]
      );
      // Connection B: the verdict of the check that ran on K1 arrives while A holds.
      const late = vault.recordBusinessCheck(VENDOR, 'refused', k1!.keyHash);
      // Wait until B is really queued behind A (a lock wait), never a clock.
      for (let i = 0; i < 200; i++) {
        const waiting = await admin.query(
          `SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'`,
          [schema]
        );
        if (waiting.rowCount) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      await a.query('COMMIT');
      await expect(late).resolves.toBe(false);
    } finally {
      await a.end();
    }
    takeLogged('error', /^\[LYDIA-CREDENTIALS\] a check verdict was discarded/);
    const row = (
      await ds.query(
        `SELECT "lastCheckResult", "checkedKeyHash" FROM lydia_business_key_status WHERE "vendorToken" = $1`,
        [VENDOR]
      )
    )[0];
    expect(row).toEqual({ lastCheckResult: 'ok', checkedKeyHash: hash2 });
    expect(await count(`SELECT count(*) AS n FROM lydia_account_events WHERE kind = 'check'`)).toBe(
      0
    );
  });

  it('the daily check is claimed once per period, from the durable row', async () => {
    await ds.query(`DELETE FROM lydia_check_runs`);
    const claims = await Promise.all([1, 2, 3].map(() => vault.claimDailyCheck()));
    const won = claims.filter((c): c is string => c !== null);
    expect(won).toHaveLength(1);
    // Claimed and not completed: refused while the lease is fresh.
    await expect(vault.claimDailyCheck()).resolves.toBeNull();
    await expect(vault.completeDailyCheck(won[0])).resolves.toBe(true);
    await expect(vault.claimDailyCheck()).resolves.toBeNull();
    await ds.query(
      `UPDATE lydia_check_runs SET "claimedAt" = now() - interval '26 hours', "completedAt" = now() - interval '25 hours'`
    );
    const second = await vault.claimDailyCheck();
    expect(second).not.toBeNull();
    // A run that died holds the claim only for its lease.
    await ds.query(
      `UPDATE lydia_check_runs SET "claimedAt" = now() - interval '2 hours', "completedAt" = now() - interval '30 hours'`
    );
    const taker = await vault.claimDailyCheck();
    expect(taker).not.toBeNull();
    // The first run outlived its lease: its completion is refused loudly, the taker's one counts.
    await expect(vault.completeDailyCheck(second!)).resolves.toBe(false);
    takeLogged('error', /^\[LYDIA-CREDENTIALS\] the daily check outlived its lease/);
    await expect(vault.completeDailyCheck(taker!)).resolves.toBe(true);
  });

  it('a recovery then a new refusal leaves ONE notice of the credential, not the old one beside the new', async () => {
    await ds.query(
      `INSERT INTO users (id, admin) VALUES ('it-admin', true) ON CONFLICT (id) DO NOTHING`
    );
    // Writes the rows the way the bell writer does, on the caller's transaction.
    const writing = new LydiaCredentialsService(ds.getRepository(Association), {
      createNotificationRows: async (input: {
        manager: { query: (sql: string, p: unknown[]) => Promise<unknown> };
        type: string;
        postId: string;
        rows: Array<{ recipientId: string; meta: unknown }>;
      }) => {
        for (const r of input.rows) {
          await input.manager.query(
            `INSERT INTO post_notifications ("recipientId", type, "postId", meta) VALUES ($1, $2, $3, $4)`,
            [r.recipientId, input.type, input.postId, JSON.stringify(r.meta)]
          );
        }
        return input.rows.length;
      },
    } as never);
    const run = async (result: 'ok' | 'refused') => {
      const found = await writing.businessKeyForCheck(VENDOR);
      await writing.recordBusinessCheck(VENDOR, result, found!.keyHash);
    };
    const rows = () =>
      count(
        `SELECT count(*) AS n FROM post_notifications WHERE type = 'admin_lydia_credential_refused' AND meta->>'subject' = '${VENDOR}'`
      );
    await ds.query(`DELETE FROM post_notifications`);
    await run('ok');
    await run('refused');
    expect(await rows()).toBe(1);
    await run('refused');
    expect(await rows()).toBe(1);
    await run('ok');
    await run('refused');
    // R1 was retired by R2: exactly one row per admin.
    expect(await rows()).toBe(1);
    takeLogged('error', /^\[LYDIA-CREDENTIALS\] Lydia REFUSES the key of a Business/, 3);
  });
});
