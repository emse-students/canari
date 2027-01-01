/**
 * LYDIA CASHIERS AGAINST A REAL POSTGRESQL (enrolment lot 3, migration 119).
 *
 * What a mocked manager cannot prove: that migration 119 runs twice, that a confirmed removal
 * closes the row and clears every number while an unconfirmed one keeps it live and flagged, that a
 * Responsable number change keeps BOTH numbers tracked until the old one's removal is confirmed,
 * and - under concurrency (`Promise.all`, the pool's connections) - that two adds of the same member
 * give ONE claim and ONE typed refusal, two records of the same member ONE row (the unique index),
 * and an add racing a removal ONE winner.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; CI's
 * `test-social-integration` sets it. Locally, against a throwaway PostgreSQL:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- lydia-cashiers.integration
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpException, Logger } from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import { AssociationProduct } from './entities/association-product.entity';
import { Association } from './entities/association.entity';
import { AssociationMember } from './entities/association-member.entity';
import { AssociationAudience } from '../spaces/association-audience.entity';
import { Space } from '../spaces/space.entity';
import { PurchaseRecord } from '../users/entities/purchase-record.entity';
import { UserTag } from '../users/entities/user-tag.entity';
import { PostNotification } from '../posts/entities/post-notification.entity';
import { SECRET_BOX_ENV, openSecret, sealSecret } from '../common/secret-box';
import {
  AssociationsService,
  LYDIA_CASHIER_PHONE_PURPOSE,
  LYDIA_RESPONSABLE_PHONE_LOCKED,
} from './associations.service';
import {
  LYDIA_RESPONSABLE_HANDOVER_CASHIER_NUMBER,
  LYDIA_RESPONSABLE_HANDOVER_DISABLED,
  LYDIA_RESPONSABLE_HANDOVER_FORBIDDEN,
  LYDIA_RESPONSABLE_HANDOVER_HEIR_NOT_PAYOUT_MANAGER,
  LYDIA_RESPONSABLE_MUST_HAND_OVER,
} from './lydia-responsable-handover';
import {
  DETACHED_CASHIER_RETENTION_DAYS,
  LYDIA_CASHIER_IN_FLIGHT,
  LydiaCashiersService,
} from './lydia-cashiers.service';
import { CASHIER_DEPARTED_SQL, listLydiaCashiers } from './lydia-cashiers-list';
import {
  DELETED_ACCOUNT,
  ERASURE_ROW_STATEMENTS,
  erasureParams,
} from '../internal/account-erasure';
import {
  LYDIA_CASHIERS_LIVE,
  LYDIA_CASHIER_CLAIM_LOST,
  assertNoCashierOwed,
  LYDIA_CASHIER_NUMBER_CHANGED,
  LYDIA_CASHIER_PHONE_IN_USE,
} from './lydia-cashier-claim';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const ASSO = '00000000-0000-4000-8000-0000000003c1';
const VENDOR = 'vendor-token-of-the-cashiers-it';
const HOLDER_PHONE = '+33698765432';
const migration = (name: string) => readFileSync(join(__dirname, '../migrations', name), 'utf8');

maybe('Lydia cashiers: rows, numbers and one claim (PostgreSQL)', () => {
  const schema = `lydia_cash_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let associations: AssociationsService;
  let cashiers: LydiaCashiersService;
  const tellAdded = jest.fn(async () => 1);
  const tellResponsable = jest.fn(async () => 1);
  let savedSecret: string | undefined;

  const options = (synchronize: boolean, entities: Function[]) => ({
    type: 'postgres' as const,
    url: URL,
    entities,
    synchronize,
    uuidExtension: 'pgcrypto' as const,
    installExtensions: false,
    extra: { options: `-c search_path=${schema},public`, application_name: schema },
  });

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'debug', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.query(`SET search_path TO ${schema},public`);
    const entities = [
      PurchaseRecord,
      AssociationProduct,
      UserTag,
      Association,
      // The departure debt (`CASHIER_DEPARTED_SQL`) reads the memberships.
      AssociationMember,
      AssociationAudience,
      Space,
      PostNotification,
    ];
    ds = new DataSource(options(true, entities));
    await ds.initialize();
    await admin.query(migration('118_lydia_cashiers_and_readiness.sql'));
    // TWICE each: CD may replay them, and every statement is IF NOT EXISTS.
    await admin.query(migration('119_lydia_cashiers_lot3.sql'));
    await admin.query(migration('119_lydia_cashiers_lot3.sql'));
    // Migration 260 (a cashier row that outlives its person's erasure): twice, idempotent.
    await admin.query(migration('260_lydia_cashier_detached_on_erasure.sql'));
    await admin.query(migration('260_lydia_cashier_detached_on_erasure.sql'));
    // Migration 277 (the trace of an add sent and never recorded): twice, idempotent.
    await admin.query(migration('277_lydia_cashier_add_attempts.sql'));
    await admin.query(migration('277_lydia_cashier_add_attempts.sql'));
    // The bridge's table (lydia-account-bridge.ts), read by every Lydia path: twice, idempotent.
    await admin.query(migration('167_lydia_account_bridge.sql'));
    await admin.query(migration('167_lydia_account_bridge.sql'));
    await admin.query('RESET lock_timeout');
    await admin.query(
      `CREATE TABLE users (id varchar(255) PRIMARY KEY, "firstName" text, "lastName" text,
         "displayName" text, admin boolean NOT NULL DEFAULT false, posts text[] NOT NULL DEFAULT '{}')`
    );
    await admin.query(
      `INSERT INTO users (id, "firstName") VALUES ('holder', 'Ada'), ('member-2', 'Bob'),
         ('member-3', 'Cy'), ('treasurer', 'Tess')`
    );
    savedSecret = process.env[SECRET_BOX_ENV];
    process.env[SECRET_BOX_ENV] = 'throwaway-encryption-secret-0123456789abcdef';

    const assoRepo = ds.getRepository(Association);
    await assoRepo.save(
      assoRepo.create({
        id: ASSO,
        name: 'Asso cashiers',
        slug: 'asso-cashiers',
        createdBy: 'it',
        lydiaAccountId: VENDOR,
      } as Partial<Association>)
    );
    associations = Object.assign(Object.create(AssociationsService.prototype) as object, {
      assoRepo,
      logger: new Logger('AssociationsService'),
      isMember: async () => true,
    }) as unknown as AssociationsService;
    cashiers = new LydiaCashiersService(
      assoRepo,
      associations,
      { tellAdded, tellResponsable } as never,
      {} as never
    );
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (savedSecret === undefined) delete process.env[SECRET_BOX_ENV];
    else process.env[SECRET_BOX_ENV] = savedSecret;
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  /** A clean association: no cashier, no claim, and a CONFIRMED Responsable. */
  const reset = async () => {
    await ds.query(`DELETE FROM lydia_cashiers`);
    await ds.query(`DELETE FROM lydia_cashier_add_attempts`);
    await ds.query(
      `UPDATE associations SET "lydiaResponsableStartedAt" = NULL, "lydiaCashierClaimToken" = NULL
        WHERE id = $1`,
      [ASSO]
    );
    await ds.query(
      `INSERT INTO lydia_cashiers ("associationId", "vendorToken", "userId", "phoneSealed",
         "phoneEnd", role, "addedByUserId", "confirmedAt")
       VALUES ($1, $2, 'holder', $3, '32', 'responsable', 'treasurer', now())`,
      [ASSO, VENDOR, sealSecret(LYDIA_CASHIER_PHONE_PURPOSE, ASSO, HOLDER_PHONE)]
    );
  };
  const recordUnder = (claimToken: string, userId: string, phone: string, confirmed = true) =>
    cashiers.record(ASSO, {
      vendorToken: VENDOR,
      userId,
      phone,
      role: 'vendeur',
      addedByUserId: 'treasurer',
      confirmed,
      claimToken,
    });
  /** An add as core-service runs it: the claim, then the record carrying its token. */
  const record = async (userId: string, phone: string, confirmed = true) => {
    const { claimToken } = await cashiers.claimAdd(ASSO, { userId, phone, role: 'vendeur' });
    return recordUnder(claimToken, userId, phone, confirmed);
  };
  /** A removal as core-service runs it: the claim, then the record of what Lydia's re-read showed. */
  const revoke = async (cashierId: string, number: 'current' | 'previous', verified: boolean) => {
    const target = await cashiers.claimRevoke(ASSO, { cashierId, number });
    await cashiers.recordRevoke(ASSO, {
      cashierId,
      number,
      verified,
      actorId: 'treasurer',
      cashierPhone: target.cashierPhone,
      claimToken: target.claimToken,
    });
    return target;
  };
  /** The Responsable asking for `phone`, as core-service runs it: the claim, then the record. */
  const responsableTo = async (phone: string, confirmed: boolean) => {
    const claim = await associations.claimLydiaResponsable(ASSO, 'holder', phone, {
      mode: 'add',
      allowNumberChange: true,
    });
    expect(claim.claimed).toBe(true);
    return associations.recordLydiaResponsable(ASSO, {
      vendorToken: VENDOR,
      userId: 'holder',
      phone,
      addedByUserId: 'treasurer',
      confirmed,
      claimToken: claim.claimToken,
    });
  };
  const responsableNumbers = async () => {
    const [row] = await ds.query(
      `SELECT id, "phoneSealed", "previousPhoneSealed" FROM lydia_cashiers
        WHERE role = 'responsable' AND "removedAt" IS NULL`
    );
    const open = (sealed: string | null) =>
      sealed && openSecret(LYDIA_CASHIER_PHONE_PURPOSE, ASSO, sealed);
    return {
      id: row.id as string,
      current: open(row.phoneSealed),
      other: open(row.previousPhoneSealed),
    };
  };
  const claimHeld = async () =>
    (
      await ds.query(`SELECT "lydiaResponsableStartedAt" AS at FROM associations WHERE id = $1`, [
        ASSO,
      ])
    )[0].at !== null;

  it('migration 119 ran twice and made what it says', async () => {
    const [cols] = await ds.query(
      `SELECT count(*)::int AS n FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'lydia_cashiers'
          AND column_name IN ('revokeUnconfirmedAt', 'previousPhoneSealed', 'previousPhoneEnd',
                              'previousRevokeUnconfirmedAt')`,
      [schema]
    );
    expect(cols.n).toBe(4);
    const [token] = await ds.query(
      `SELECT count(*)::int AS n FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'associations'
          AND column_name = 'lydiaCashierClaimToken'`,
      [schema]
    );
    expect(token.n).toBe(1);
    const [idx] = await ds.query(
      `SELECT count(*)::int AS n FROM pg_indexes
        WHERE schemaname = $1 AND indexname = 'lydia_cashiers_one_live_member'`,
      [schema]
    );
    expect(idx.n).toBe(1);
  });

  it('an add is recorded with the number sealed, listed confirmed, and the member told', async () => {
    await reset();
    tellAdded.mockClear();
    const view = await record('member-2', '+33600000002');
    expect(view).toMatchObject({ role: 'vendeur', phoneEnd: '02', state: 'confirmed' });
    expect(view.addedByName).toBe('Tess');
    expect(await claimHeld()).toBe(false);
    expect(tellAdded).toHaveBeenCalledTimes(1);
  });

  it('the claim is cleared only by its token: a stale release or record never clears a claim taken since', async () => {
    await reset();
    const first = await cashiers.claimAdd(ASSO, {
      userId: 'member-2',
      phone: '+33600000002',
      role: 'vendeur',
    });
    // A global admin clears it; another operation claims; the first operation's late answers arrive.
    await ds.query(
      `UPDATE associations SET "lydiaResponsableStartedAt" = NULL, "lydiaCashierClaimToken" = NULL
        WHERE id = $1`,
      [ASSO]
    );
    const second = await cashiers.claimAdd(ASSO, {
      userId: 'member-3',
      phone: '+33600000003',
      role: 'vendeur',
    });
    await expect(cashiers.release(ASSO, first.claimToken)).resolves.toBe(false);
    await expect(recordUnder(first.claimToken, 'member-2', '+33600000002')).rejects.toMatchObject({
      response: { code: LYDIA_CASHIER_CLAIM_LOST },
    });
    expect(await claimHeld()).toBe(true);
    expect(
      await ds.query(`SELECT count(*)::int AS n FROM lydia_cashiers WHERE "userId" = 'member-2'`)
    ).toEqual([{ n: 0 }]);
    await expect(cashiers.release(ASSO, second.claimToken)).resolves.toBe(true);
    expect(await claimHeld()).toBe(false);

    takeLogged(
      'warn',
      /^\[LYDIA-CASHIER\] release on association [0-9a-f-]{36} ignored: the claim no longer carries that token$/,
      2
    );
    takeLogged(
      'error',
      /^\[LYDIA-CASHIER\] record refused on [0-9a-f-]{36}: the claim no longer carries its token - Lydia's answer is not recorded$/
    );
  });

  it('a role change clears the removal flag; one recorded against a number the row no longer holds writes nothing', async () => {
    await reset();
    const view = await record('member-2', '+33600000002');
    await revoke(view.id, 'current', false);
    const change = await cashiers.claimRoleChange(ASSO, { cashierId: view.id, role: 'tresorier' });
    const after = await cashiers.record(ASSO, {
      vendorToken: VENDOR,
      userId: 'member-2',
      phone: change.phone,
      role: 'tresorier',
      addedByUserId: 'treasurer',
      confirmed: true,
      cashierId: view.id,
      claimToken: change.claimToken,
    });
    expect(after).toMatchObject({ role: 'tresorier', state: 'confirmed' });
    const again = await cashiers.claimRoleChange(ASSO, { cashierId: view.id, role: 'vendeur' });
    await expect(
      cashiers.record(ASSO, {
        vendorToken: VENDOR,
        userId: 'member-2',
        phone: '+33600000077',
        role: 'vendeur',
        addedByUserId: 'treasurer',
        confirmed: true,
        cashierId: view.id,
        claimToken: again.claimToken,
      })
    ).rejects.toMatchObject({ response: { code: LYDIA_CASHIER_NUMBER_CHANGED } });
    const [row] = await listLydiaCashiers((s, p) => ds.query(s, p), ASSO, VENDOR).then((l) =>
      l.filter((c) => c.id === view.id)
    );
    expect(row.role).toBe('tresorier');
    expect(await claimHeld()).toBe(false);

    takeLogged(
      'error',
      /^\[AUDIT\] Lydia cashier removal on association [0-9a-f-]{36}: row [0-9a-f]{6,8} \(current number\), by treasure - NOT confirmed by Lydia: the row stays live, flagged; Lydia may still list that number$/
    );
    takeLogged(
      'error',
      /^\[LYDIA-CASHIER\] role change on [0-9a-f-]{36} NOT recorded: the row no longer holds the number Lydia was asked about$/
    );
  });

  it('a traced add is a retry after its claim is gone, and its record ends the trace (real SQL)', async () => {
    await reset();
    const ask = { userId: 'member-2', phone: '+33600000002', role: 'vendeur' };
    const first = await cashiers.claimAdd(ASSO, ask);
    await cashiers.recordAddAttempt(ASSO, {
      ...ask,
      vendorToken: VENDOR,
      claimToken: first.claimToken,
      readDone: true,
    });
    await cashiers.release(ASSO, first.claimToken);
    const retry = await cashiers.claimAdd(ASSO, ask);
    expect(retry.attempted).toBe(true);
    await recordUnder(retry.claimToken, ask.userId, ask.phone);
    await expect(ds.query(`SELECT 1 FROM lydia_cashier_add_attempts`)).resolves.toHaveLength(0);
  });

  it('the claim check reads the real column and the uuid cast: held under its token, not under another, not once released', async () => {
    await reset();
    const { claimToken } = await cashiers.claimAdd(ASSO, {
      userId: 'member-2',
      phone: '+33600000002',
      role: 'vendeur',
    });
    await expect(cashiers.claimIsHeld(ASSO, claimToken)).resolves.toBe(true);
    await expect(cashiers.claimIsHeld(ASSO, randomUUID())).resolves.toBe(false);
    await expect(cashiers.release(ASSO, claimToken)).resolves.toBe(true);
    // The claim is cleared: the very token that was held answers false (the fence refuses the removal).
    await expect(cashiers.claimIsHeld(ASSO, claimToken)).resolves.toBe(false);
  });

  it('the "tried" proof is never stale: a number re-opened by a role change, or a new previous number, is untried again', async () => {
    await reset();
    const override = () =>
      ds.transaction((manager) => assertNoCashierOwed(manager, ASSO, VENDOR, true));
    const view = await record('member-2', '+33600000002');
    // Never tried: the override is refused.
    await expect(override()).rejects.toMatchObject({ response: { code: LYDIA_CASHIERS_LIVE } });
    // Tried and NOT confirmed (flagged): the override passes and names the owed Business.
    await revoke(view.id, 'current', false);
    expect(await override()).toContainEqual({ vendorToken: VENDOR, owed: true });
    // A role change re-adds the number (the flag is cleared): it was not tried since, so refused again.
    const change = await cashiers.claimRoleChange(ASSO, { cashierId: view.id, role: 'tresorier' });
    await cashiers.record(ASSO, {
      vendorToken: VENDOR,
      userId: 'member-2',
      phone: change.phone,
      role: 'tresorier',
      addedByUserId: 'treasurer',
      confirmed: true,
      cashierId: view.id,
      claimToken: change.claimToken,
    });
    await expect(override()).rejects.toMatchObject({ response: { code: LYDIA_CASHIERS_LIVE } });
    takeLogged(
      'error',
      /^\[AUDIT\] Lydia cashier removal on association [0-9a-f-]{36}: row [0-9a-f]{6,8} \(current number\), by treasure - NOT confirmed by Lydia: the row stays live, flagged; Lydia may still list that number$/
    );
    // Close that row, then a Responsable number change: the OLD number is owed and untried.
    await revoke(view.id, 'current', true);
    await responsableTo('+33611111111', true);
    const numbers = await responsableNumbers();
    await expect(override()).rejects.toMatchObject({ response: { code: LYDIA_CASHIERS_LIVE } });
    await revoke(numbers.id, 'previous', false);
    expect(await override()).toContainEqual({ vendorToken: VENDOR, owed: true });
    takeLogged(
      'error',
      /^\[AUDIT\] Lydia cashier removal on association [0-9a-f-]{36}: row [0-9a-f]{6,8} \(previous number\), by treasure - NOT confirmed by Lydia: the row stays live, flagged; Lydia may still list that number$/
    );
  });

  it('a removal Lydia confirmed closes the row and clears every number; an unconfirmed one keeps it live, flagged', async () => {
    await reset();
    const view = await record('member-2', '+33600000002');
    await revoke(view.id, 'current', false);
    let list = await listLydiaCashiers((s, p) => ds.query(s, p), ASSO, VENDOR);
    expect(list.find((c) => c.id === view.id)?.state).toBe('revoke-unconfirmed');
    expect(await claimHeld()).toBe(false);

    await revoke(view.id, 'current', true);
    list = await listLydiaCashiers((s, p) => ds.query(s, p), ASSO, VENDOR);
    expect(list.map((c) => c.id)).not.toContain(view.id);
    const [closed] = await ds.query(
      `SELECT "removedAt", "phoneSealed", "phoneEnd", "revokeUnconfirmedAt" FROM lydia_cashiers WHERE id = $1`,
      [view.id]
    );
    expect(closed.removedAt).not.toBeNull();
    expect(closed).toMatchObject({ phoneSealed: null, phoneEnd: null, revokeUnconfirmedAt: null });

    takeLogged(
      'error',
      /^\[AUDIT\] Lydia cashier removal on association [0-9a-f-]{36}: row [0-9a-f]{6,8} \(current number\), by treasure - NOT confirmed by Lydia: the row stays live, flagged; Lydia may still list that number$/
    );
  });

  it('a Responsable number change keeps BOTH numbers until the old one is confirmed removed; halfway nothing is lost', async () => {
    await reset();
    await expect(responsableTo('+33611111111', true)).resolves.toMatchObject({
      removeOther: true,
    });
    const numbers = await responsableNumbers();
    expect(numbers).toMatchObject({ current: '+33611111111', other: HOLDER_PHONE });
    // The removal of the old number.
    const target = await revoke(numbers.id, 'previous', false);
    expect(target).toMatchObject({ cashierPhone: HOLDER_PHONE, contextPhone: '+33611111111' });
    // Halfway: Lydia did not confirm - the old number stays, listed, flagged.
    let [responsable] = await listLydiaCashiers((s, p) => ds.query(s, p), ASSO, VENDOR);
    expect(responsable).toMatchObject({ phoneEnd: '11', previousPhoneEnd: '32' });
    // The retry is confirmed: the old number is gone, the new one stays.
    await revoke(numbers.id, 'previous', true);
    [responsable] = await listLydiaCashiers((s, p) => ds.query(s, p), ASSO, VENDOR);
    expect(responsable).toMatchObject({
      phoneEnd: '11',
      previousPhoneEnd: null,
      state: 'confirmed',
    });

    takeLogged(
      'error',
      /^\[AUDIT\] Lydia cashier removal on association [0-9a-f-]{36}: row [0-9a-f]{6,8} \(previous number\), by treasure - NOT confirmed by Lydia: the row stays live, flagged; Lydia may still list that number$/
    );
  });

  it('a new Responsable number Lydia did NOT confirm: the old number stays the live one, the removal step acts only on the new one', async () => {
    await reset();
    await expect(responsableTo('+33611111111', false)).resolves.toMatchObject({
      view: { phoneEnd: '32', confirmed: true },
      removeOther: false,
    });
    const numbers = await responsableNumbers();
    expect(numbers).toMatchObject({ current: HOLDER_PHONE, other: '+33611111111' });
    // Removing "the other number" now removes the unproven new one, never the live one.
    const target = await revoke(numbers.id, 'previous', true);
    expect(target).toMatchObject({ cashierPhone: '+33611111111', contextPhone: HOLDER_PHONE });
    expect(await responsableNumbers()).toMatchObject({ current: HOLDER_PHONE, other: null });

    takeLogged(
      'error',
      /^\[AUDIT\] Lydia Responsable recorded on association [0-9a-f-]{36}: user holder, phone ending 11, by treasure - live: the number ending 32 \(the one ending 11 unconfirmed\) - UNCONFIRMED: added at Lydia, rights not read back$/
    );
  });

  it('going BACK to the old number while it is tracked: re-confirmed, then the new one is the one to remove', async () => {
    await reset();
    await responsableTo('+33611111111', true);
    // A third number is not a change while the old one is tracked.
    await expect(
      associations.claimLydiaResponsable(ASSO, 'holder', '+33622222222', {
        mode: 'add',
        allowNumberChange: true,
      })
    ).resolves.toMatchObject({ claimed: false, numberChange: false });
    await expect(responsableTo(HOLDER_PHONE, true)).resolves.toMatchObject({ removeOther: true });
    const numbers = await responsableNumbers();
    expect(numbers).toMatchObject({ current: HOLDER_PHONE, other: '+33611111111' });
    const target = await revoke(numbers.id, 'previous', true);
    expect(target).toMatchObject({ cashierPhone: '+33611111111', contextPhone: HOLDER_PHONE });
    expect(await responsableNumbers()).toMatchObject({ current: HOLDER_PHONE, other: null });
  });

  it('the Responsable never takes a number another live cashier holds, and a role change never re-adds a Responsable number', async () => {
    await reset();
    const vendeur = await record('member-2', '+33600000002');
    // A number change onto the Vendeur's number: refused, nothing claimed or written.
    await expect(
      associations.claimLydiaResponsable(ASSO, 'holder', '+33600000002', {
        mode: 'add',
        allowNumberChange: true,
      })
    ).rejects.toMatchObject({ response: { code: LYDIA_CASHIER_PHONE_IN_USE } });
    expect(await claimHeld()).toBe(false);
    expect(await responsableNumbers()).toMatchObject({ current: HOLDER_PHONE, other: null });
    // A row left on the Responsable's number (an older state): its role change is refused.
    await ds.query(`UPDATE lydia_cashiers SET "phoneSealed" = $2 WHERE id = $1`, [
      vendeur.id,
      sealSecret(LYDIA_CASHIER_PHONE_PURPOSE, ASSO, HOLDER_PHONE),
    ]);
    await expect(
      cashiers.claimRoleChange(ASSO, { cashierId: vendeur.id, role: 'tresorier' })
    ).rejects.toMatchObject({ response: { code: LYDIA_CASHIER_PHONE_IN_USE } });
    expect(await claimHeld()).toBe(false);
    // The Responsable erased: a new Responsable on a live Vendeur's number is refused too.
    await ds.query(`DELETE FROM lydia_cashiers WHERE role = 'responsable'`);
    await expect(
      associations.claimLydiaResponsable(ASSO, 'member-3', HOLDER_PHONE, { mode: 'add' })
    ).rejects.toMatchObject({ response: { code: LYDIA_CASHIER_PHONE_IN_USE } });
    expect(await claimHeld()).toBe(false);

    takeLogged(
      'warn',
      /^\[LYDIA\] Responsable claim refused on [0-9a-f-]{36}: the number is another cashier's$/,
      2
    );
    takeLogged(
      'error',
      /^\[LYDIA-CASHIER\] role change refused on [0-9a-f-]{36}: the row's number is the Responsable's$/
    );
  });

  describe('a membership that ended owes its Lydia rights (the real SQL)', () => {
    /** A service whose core answers every removal with `answer` (what `getpermission` re-read). */
    const withCore = (answer: { verified: boolean; held: number }) => {
      const post = jest.fn(() => of({ data: answer }));
      return {
        post,
        service: new LydiaCashiersService(
          ds.getRepository(Association),
          associations,
          { tellAdded, tellResponsable } as never,
          { post } as never
        ),
      };
    };
    const member = (userId: string) =>
      ds.query(
        `INSERT INTO association_members ("associationId", "userId", permissions) VALUES ($1, $2, 0)`,
        [ASSO, userId]
      );

    it('the departed Vendeur is listed departed, removed through core, closed; a member stays untouched', async () => {
      await reset();
      await ds.query(`DELETE FROM association_members`);
      await member('holder');
      await member('member-3');
      const gone = await record('member-2', '+33600000002');
      const kept = await record('member-3', '+33600000003');
      const listed = await listLydiaCashiers((s, p) => ds.query(s, p), ASSO, VENDOR);
      expect(listed.find((c) => c.id === gone.id)?.departed).toBe(true);
      expect(listed.find((c) => c.id === kept.id)?.departed).toBe(false);
      const { service, post } = withCore({ verified: true, held: 0 });
      await service.settleDepartures(ASSO, 'departure', 'member-2');
      expect(post).toHaveBeenCalledTimes(1);
      const live = await ds.query(
        `SELECT id FROM lydia_cashiers WHERE "associationId" = $1 AND "removedAt" IS NULL`,
        [ASSO]
      );
      expect(live.map((r: { id: string }) => r.id).sort()).toEqual(
        [kept.id, (await responsableNumbers()).id].sort()
      );
      expect(await claimHeld()).toBe(false);
    });

    it('the delete and the unlink guard read the real rows: owed, in flight, then clear', async () => {
      await reset();
      await ds.query(`DELETE FROM association_members`);
      await member('holder');
      await member('member-2');
      const view = await record('member-2', '+33600000002');
      const guard = () => ds.transaction((manager) => assertNoCashierOwed(manager, ASSO, VENDOR));
      await expect(guard()).rejects.toMatchObject({ response: { code: LYDIA_CASHIERS_LIVE } });
      await expect(
        ds.transaction((manager) => assertNoCashierOwed(manager, ASSO, 'another-business'))
      ).resolves.toEqual([]);
      const target = await cashiers.claimRevoke(ASSO, { cashierId: view.id, number: 'current' });
      await expect(guard()).rejects.toMatchObject({ response: { code: LYDIA_CASHIER_IN_FLIGHT } });
      await cashiers.recordRevoke(ASSO, {
        cashierId: view.id,
        number: 'current',
        verified: true,
        actorId: 'treasurer',
        cashierPhone: target.cashierPhone,
        claimToken: target.claimToken,
      });
      await expect(
        ds.transaction((manager) => assertNoCashierOwed(manager, ASSO))
      ).resolves.toEqual([{ vendorToken: VENDOR }]);
    });
  });

  describe('an account erasure DETACHES an unconfirmed cashier row (migration 260, owner 2026-12-28)', () => {
    /** The three cashier statements of the erasure, in the order `ERASURE_ROW_STATEMENTS` runs them. */
    const erase = async (userId: string) => {
      for (const label of [
        'lydia_cashiers_detached',
        'lydia_cashiers',
        'lydia_cashiers_added_by',
      ]) {
        const stmt = ERASURE_ROW_STATEMENTS.find((s) => s.label === label)!;
        await ds.query(stmt.sql, erasureParams(stmt, userId));
      }
    };
    const rowOf = async (id: string) =>
      (await ds.query(`SELECT * FROM lydia_cashiers WHERE id = $1`, [id]))[0] as
        | Record<string, unknown>
        | undefined;
    /** A service whose core answers every removal with `verified`. */
    const withCore = (verified: boolean) => {
      const post = jest.fn(() => of({ data: { verified, held: verified ? 0 : 13 } }));
      return {
        post,
        service: new LydiaCashiersService(
          ds.getRepository(Association),
          associations,
          { tellAdded, tellResponsable } as never,
          { post } as never
        ),
      };
    };
    afterEach(() => jest.restoreAllMocks());

    it('migration 260 ran twice: the person is nullable and detachedAt exists', async () => {
      const cols = await ds.query(
        `SELECT column_name, is_nullable FROM information_schema.columns
          WHERE table_schema = $1 AND table_name = 'lydia_cashiers'
            AND column_name IN ('userId', 'detachedAt')`,
        [schema]
      );
      expect(
        Object.fromEntries(cols.map((c: Record<string, string>) => [c.column_name, c.is_nullable]))
      ).toEqual({
        userId: 'YES',
        detachedAt: 'YES',
      });
    });

    it('a live row loses its person, its name and its phone digits and keeps the sealed number; a Responsable and a closed row are deleted', async () => {
      await reset();
      const live = await record('member-2', '+33600000002');
      const closed = await record('member-3', '+33600000003');
      await revoke(closed.id, 'current', true);
      const respId = (await responsableNumbers()).id;
      const sealedBefore = (await rowOf(live.id))!.phoneSealed;

      await erase('member-2');
      await erase('member-3');
      await erase('holder');
      await erase('treasurer');

      const kept = (await rowOf(live.id))!;
      expect(kept).toMatchObject({
        userId: null,
        phoneEnd: null,
        previousPhoneEnd: null,
        removedAt: null,
        addedByUserId: DELETED_ACCOUNT,
      });
      expect(kept.detachedAt).toBeInstanceOf(Date);
      // The number is still sealed, and still opens: removing it at Lydia stays possible.
      expect(kept.phoneSealed).toBe(sealedBefore);
      expect(openSecret(LYDIA_CASHIER_PHONE_PURPOSE, ASSO, String(kept.phoneSealed))).toBe(
        '+33600000002'
      );
      expect(await rowOf(closed.id)).toBeUndefined();
      expect(await rowOf(respId)).toBeUndefined();
      expect(JSON.stringify(kept)).not.toMatch(/member-2|treasurer|holder/);
    });

    it('a detached row never satisfies a member check, never blocks a re-add, and is drawn with no name', async () => {
      await reset();
      await ds.query(`DELETE FROM association_members`);
      await ds.query(
        `INSERT INTO association_members ("associationId", "userId", permissions) VALUES ($1, 'holder', 0)`,
        [ASSO]
      );
      const first = await record('member-2', '+33600000002');
      const second = await record('member-3', '+33600000003');
      await erase('member-2');
      await erase('member-3');
      // Two detached rows of one association coexist under lydia_cashiers_one_live_member.
      expect((await rowOf(first.id))!.userId).toBeNull();
      expect((await rowOf(second.id))!.userId).toBeNull();
      // The departed predicate (the one definition) holds for both, whatever the roster says.
      const departed = await ds.query(
        `SELECT c.id FROM lydia_cashiers c WHERE c."associationId" = $1 AND c."removedAt" IS NULL
            AND ${CASHIER_DEPARTED_SQL} AND c."detachedAt" IS NOT NULL`,
        [ASSO]
      );
      expect(departed.map((r: { id: string }) => r.id).sort()).toEqual(
        [first.id, second.id].sort()
      );
      // A person added again (a new account row would carry a new id; even the same id) is a new row.
      const again = await record('member-2', '+33600000004');
      expect(again.id).not.toBe(first.id);
      const listed = await listLydiaCashiers((s, p) => ds.query(s, p), ASSO, VENDOR);
      const gone = listed.find((c) => c.id === first.id)!;
      expect(gone).toMatchObject({
        detached: true,
        userId: null,
        name: '',
        phoneEnd: '',
        departed: true,
      });
      expect(listed.find((c) => c.id === again.id)).toMatchObject({
        detached: false,
        userId: 'member-2',
        departed: true,
      });
    });

    it('Lydia confirming the removal deletes the detached row; a refusal keeps it, flagged', async () => {
      await reset();
      const refused = await record('member-2', '+33600000002');
      const confirmed = await record('member-3', '+33600000003');
      await erase('member-2');
      await erase('member-3');
      await revoke(refused.id, 'current', false);
      takeLogged('error', /NOT confirmed by Lydia: the row stays live, flagged/);
      expect(await rowOf(refused.id)).toMatchObject({ revokeUnconfirmedAt: expect.any(Date) });
      await revoke(confirmed.id, 'current', true);
      expect(await rowOf(confirmed.id)).toBeUndefined();
    });

    describe('the daily sweep', () => {
      it('asks again even a row Lydia already refused, deletes it on confirmation', async () => {
        await reset();
        const row = await record('member-2', '+33600000002');
        await erase('member-2');
        const refusing = withCore(false);
        await expect(refusing.service.sweepDetached()).resolves.toMatchObject({
          retried: 1,
          expired: 0,
        });
        expect(refusing.post).toHaveBeenCalledTimes(1);
        takeLogged('error', /NOT confirmed by Lydia/);
        // A second day asks again: a flagged detached row is not "tried" for good.
        await refusing.service.sweepDetached();
        expect(refusing.post).toHaveBeenCalledTimes(2);
        takeLogged('error', /NOT confirmed by Lydia/);
        expect(await rowOf(row.id)).toBeDefined();
        const confirming = withCore(true);
        await confirming.service.sweepDetached();
        expect(confirming.post).toHaveBeenCalledTimes(1);
        expect(await rowOf(row.id)).toBeUndefined();
      });

      it('never asks Lydia about an ordinary departed member: only detached rows', async () => {
        await reset();
        await ds.query(`DELETE FROM association_members`);
        await record('member-2', '+33600000002');
        const { service, post } = withCore(true);
        await service.sweepDetached();
        expect(post).not.toHaveBeenCalled();
      });

      it(`deletes a row detached more than ${DETACHED_CASHIER_RETENTION_DAYS} days ago, naming the association and no person`, async () => {
        await reset();
        const old = await record('member-2', '+33600000002');
        const fresh = await record('member-3', '+33600000003');
        await erase('member-2');
        await erase('member-3');
        await ds.query(
          `UPDATE lydia_cashiers SET "detachedAt" = now() - interval '31 days' WHERE id = $1`,
          [old.id]
        );
        await ds.query(
          `UPDATE lydia_cashiers SET "detachedAt" = now() - interval '29 days' WHERE id = $1`,
          [fresh.id]
        );
        const { service } = withCore(false);
        await expect(service.sweepDetached()).resolves.toMatchObject({ expired: 1 });
        expect(await rowOf(old.id)).toBeUndefined();
        expect(await rowOf(fresh.id)).toBeDefined();
        takeLogged('error', /NOT confirmed by Lydia/, 2);
        takeLogged(
          'error',
          new RegExp(
            `^\\[AUDIT\\] \\[LYDIA\\] a detached cashier row of association ${ASSO} expired after 30 days ` +
              `without Lydia confirming the removal \\(1 row\\(s\\) deleted, sealed number included\\): .*Lydia console$`
          )
        );
      });

      it('deletes a detached row that was closed (an unlink) without noise', async () => {
        await reset();
        const row = await record('member-2', '+33600000002');
        await erase('member-2');
        await ds.query(
          `UPDATE lydia_cashiers SET "removedAt" = now(), "phoneSealed" = NULL WHERE id = $1`,
          [row.id]
        );
        const { service, post } = withCore(true);
        await expect(service.sweepDetached()).resolves.toMatchObject({ closed: 1, expired: 0 });
        expect(post).not.toHaveBeenCalled();
        expect(await rowOf(row.id)).toBeUndefined();
      });
    });
  });

  describe('handing the Responsable over (owner, 2026-11-19) - the real SQL', () => {
    const HEIR = '+33611112222';
    /** MANAGE_PAYOUT_ACCOUNT: the only heirs the hand-over accepts (owner, 2026-11-20). */
    const PAYOUT = 1 << 9;
    /** The roster: every one a payout manager, as an heir must be. */
    const members = async (...userIds: string[]) => {
      await ds.query(`DELETE FROM association_members`);
      for (const userId of userIds) {
        await ds.query(
          `INSERT INTO association_members ("associationId", "userId", permissions) VALUES ($1, $2, $3)`,
          [ASSO, userId, PAYOUT]
        );
      }
    };
    // The hand-over ships OFF; these specs run the path a flip opens. The departure rule reads its
    // own switch on AssociationsService.
    beforeEach(() => {
      jest.spyOn(cashiers, 'handoverEnabled').mockReturnValue(true);
      jest.spyOn(associations, 'responsableHandoverEnabled').mockReturnValue(true);
      tellResponsable.mockClear();
    });
    afterEach(() => jest.restoreAllMocks());
    const claim = (actorId = 'holder', phone = HEIR) =>
      cashiers.claimHandover(ASSO, { actorId, globalAdmin: false, userId: 'member-2', phone });
    /** The record core sends once Lydia answered the add (`confirmed`: the 13 read back). */
    const recordAfter = (
      pre: { claimToken: string; previousResponsableId: string },
      confirmed: boolean,
      phone = HEIR
    ) =>
      cashiers.recordHandover(ASSO, {
        vendorToken: VENDOR,
        userId: 'member-2',
        phone,
        previousResponsableId: pre.previousResponsableId,
        actorId: 'holder',
        confirmed,
        claimToken: pre.claimToken,
      });
    const liveRows = () =>
      ds.query(
        `SELECT id, "userId", role, "confirmedAt" IS NOT NULL AS confirmed FROM lydia_cashiers
          WHERE "associationId" = $1 AND "removedAt" IS NULL ORDER BY role`,
        [ASSO]
      ) as Promise<Array<{ id: string; userId: string; role: string; confirmed: boolean }>>;

    it('confirmed: the heir is the ONE live Responsable, the old number its other number, the claim released', async () => {
      await reset();
      await members('holder', 'member-2');
      const pre = await claim();
      expect(await claimHeld()).toBe(true);
      const done = await recordAfter(pre, true);
      expect(done).toMatchObject({ outcome: 'handed-over', remove: 'previous' });
      // The heir alone is told, by a bell row (no acceptance step, owner, 2026-11-20).
      expect(tellResponsable).toHaveBeenCalledTimes(1);
      expect(tellResponsable).toHaveBeenCalledWith({ id: ASSO, name: 'Asso cashiers' }, 'member-2');
      expect(await claimHeld()).toBe(false);
      expect(await liveRows()).toEqual([
        { id: done.cashierId, userId: 'member-2', role: 'responsable', confirmed: true },
      ]);
      expect(await responsableNumbers()).toEqual({
        id: done.cashierId,
        current: HEIR,
        other: HOLDER_PHONE,
      });
      // Step d: the old number goes through the SAME verified removal as "Retirer cet autre numero",
      // with the heir's number as the confirmed context.
      const target = await revoke(done.cashierId, 'previous', true);
      expect(target).toMatchObject({ cashierPhone: HOLDER_PHONE, contextPhone: HEIR });
      expect((await responsableNumbers()).other).toBeNull();
      // The old holder has no live row any more: they may be re-added as a cashier.
      const back = await record('holder', '+33600000009');
      expect(back).toMatchObject({ role: 'vendeur', state: 'confirmed' });
    });

    it('crash after the record, before the removal: the old number stays on the card, removable, and a new hand-over waits for it', async () => {
      await reset();
      await members('holder', 'member-2', 'member-3');
      const done = await recordAfter(await claim(), true);
      // Nobody removed the old number (core died): it is the heir's OTHER number, listed for removal.
      const listed = await listLydiaCashiers((s, p) => ds.query(s, p), ASSO, VENDOR);
      expect(listed[0]).toMatchObject({ role: 'responsable', previousPhoneEnd: '32' });
      // The heir handing over again is refused until that number is removed.
      await expect(
        cashiers.claimHandover(ASSO, {
          actorId: 'member-2',
          globalAdmin: false,
          userId: 'member-3',
          phone: '+33633334444',
        })
      ).rejects.toMatchObject({ response: { code: LYDIA_RESPONSABLE_PHONE_LOCKED } });
      await revoke(done.cashierId, 'previous', true);
      await expect(
        cashiers.claimHandover(ASSO, {
          actorId: 'member-2',
          globalAdmin: false,
          userId: 'member-3',
          phone: '+33633334444',
        })
      ).resolves.toMatchObject({ retry: false });

      takeLogged(
        'warn',
        /^\[LYDIA-CASHIER\] hand-over refused on [0-9a-f-]{36}: LYDIA_RESPONSABLE_PHONE_LOCKED$/
      );
    });

    it('Lydia did not confirm: the old Responsable stays, the asked number is tracked; the retry hands over', async () => {
      await reset();
      await members('holder', 'member-2');
      const first = await recordAfter(await claim(), false);
      expect(first).toMatchObject({ outcome: 'unconfirmed', remove: null });
      expect(tellResponsable).not.toHaveBeenCalled();
      expect(await claimHeld()).toBe(false);
      expect(await responsableNumbers()).toMatchObject({ current: HOLDER_PHONE, other: HEIR });
      expect((await liveRows()).map((r) => r.userId)).toEqual(['holder']);
      // The retry with the SAME number is planned as one; another number is locked out.
      await expect(claim('holder', '+33655556666')).rejects.toMatchObject({
        response: { code: LYDIA_RESPONSABLE_PHONE_LOCKED },
      });
      const again = await claim();
      expect(again.retry).toBe(true);
      const done = await recordAfter(again, true);
      expect(done.outcome).toBe('handed-over');
      expect(await responsableNumbers()).toEqual({
        id: done.cashierId,
        current: HEIR,
        other: HOLDER_PHONE,
      });

      takeLogged(
        'error',
        /^\[AUDIT\] Lydia Responsable hand-over on association [0-9a-f-]{36}: to user member-2, phone ending 22, by holder - unconfirmed: Lydia did not confirm the rights - the Responsable is unchanged unless none was left; the number is tracked for a retry or a removal$/
      );
      takeLogged(
        'warn',
        /^\[LYDIA-CASHIER\] hand-over refused on [0-9a-f-]{36}: LYDIA_RESPONSABLE_PHONE_LOCKED$/
      );
    });

    it('the heir left while Lydia was asked: nothing handed over, their number tracked and removable', async () => {
      await reset();
      await members('holder', 'member-2');
      const pre = await claim();
      await ds.query(`DELETE FROM association_members WHERE "userId" = 'member-2'`);
      const out = await recordAfter(pre, true);
      expect(out).toMatchObject({ outcome: 'target-left', remove: 'previous' });
      expect(tellResponsable).not.toHaveBeenCalled();
      const numbers = await responsableNumbers();
      expect(numbers).toMatchObject({ current: HOLDER_PHONE, other: HEIR });
      expect(out.cashierId).toBe(numbers.id);
      await revoke(out.cashierId, 'previous', true);
      expect((await responsableNumbers()).other).toBeNull();

      takeLogged(
        'warn',
        /^\[AUDIT\] Lydia Responsable hand-over on association [0-9a-f-]{36}: to user member-2, phone ending 22, by holder - target-left: the new holder left meanwhile - not recorded as the Responsable; their number is tracked and removed next$/
      );
    });

    it('the heir left AND Lydia did not confirm: target-left wins - the number removed next, never tracked with nobody to end it', async () => {
      await reset();
      await members('holder', 'member-2');
      const pre = await claim();
      await ds.query(`DELETE FROM association_members WHERE "userId" = 'member-2'`);
      const out = await recordAfter(pre, false);
      expect(out).toMatchObject({ outcome: 'target-left', remove: 'previous' });
      expect(await responsableNumbers()).toMatchObject({ current: HOLDER_PHONE, other: HEIR });
      await revoke(out.cashierId, 'previous', true);
      expect((await responsableNumbers()).other).toBeNull();
      expect((await liveRows()).map((r) => r.userId)).toEqual(['holder']);

      takeLogged(
        'warn',
        /^\[AUDIT\] Lydia Responsable hand-over on association [0-9a-f-]{36}: to user member-2, phone ending 22, by holder - target-left: the new holder left meanwhile - not recorded as the Responsable; their number is tracked and removed next$/
      );
    });

    it('the heir lost MANAGE_PAYOUT_ACCOUNT between claim and record: never recorded, their number tracked and removed', async () => {
      await reset();
      await members('holder', 'member-2');
      const pre = await claim();
      await ds.query(`UPDATE association_members SET permissions = 0 WHERE "userId" = 'member-2'`);
      const out = await recordAfter(pre, true);
      expect(out).toMatchObject({ outcome: 'heir-ineligible', remove: 'previous' });
      expect(tellResponsable).not.toHaveBeenCalled();
      expect(await claimHeld()).toBe(false);
      expect((await liveRows()).map((r) => r.userId)).toEqual(['holder']);
      expect(await responsableNumbers()).toMatchObject({ current: HOLDER_PHONE, other: HEIR });
      await revoke(out.cashierId, 'previous', true);
      expect((await responsableNumbers()).other).toBeNull();

      takeLogged(
        'warn',
        /^\[AUDIT\] Lydia Responsable hand-over on association [0-9a-f-]{36}: to user member-2, phone ending 22, by holder - heir-ineligible: the new holder no longer manages the payout account - not recorded as the Responsable; their number is tracked and removed next$/
      );
    });

    it('crash between the add and the record: the claim stays, every next attempt is IN_FLIGHT until a global admin clears it', async () => {
      await reset();
      await members('holder', 'member-2');
      await claim();
      await expect(claim()).rejects.toMatchObject({
        response: { code: LYDIA_CASHIER_IN_FLIGHT },
      });
      await associations.releaseLydiaEnrolment(ASSO, 'admin');
      await expect(claim()).resolves.toMatchObject({ retry: false });

      takeLogged(
        'warn',
        /^\[LYDIA-CASHIER\] Responsable hand-over refused on [0-9a-f-]{36}: another cashier operation is in flight$/
      );
    });

    it('a record REFUSED after Lydia added (CLAIM_LOST) writes nothing; the same hand-over again, same number, completes it', async () => {
      await reset();
      await members('holder', 'member-2');
      const pre = await claim();
      await associations.releaseLydiaEnrolment(ASSO, 'admin');
      await expect(recordAfter(pre, true)).rejects.toMatchObject({
        response: { code: LYDIA_CASHIER_CLAIM_LOST },
      });
      expect((await liveRows()).map((r) => r.userId)).toEqual(['holder']);
      expect(await responsableNumbers()).toMatchObject({ current: HOLDER_PHONE, other: null });
      // The recovery core's ERROR names: no row holds the number, so it is free to ask again.
      const again = await claim();
      expect(again.retry).toBe(false);
      expect(await recordAfter(again, true)).toMatchObject({ outcome: 'handed-over' });
      expect(await responsableNumbers()).toMatchObject({ current: HEIR, other: HOLDER_PHONE });

      takeLogged(
        'error',
        /^\[LYDIA-CASHIER\] hand-over record refused on [0-9a-f-]{36}: the claim no longer carries its token - Lydia's answer is not recorded$/
      );
      takeLogged(
        'warn',
        /^\[LYDIA-CASHIER\] release on association [0-9a-f-]{36} ignored: the claim no longer carries that token$/
      );
    });

    it('switched off: social refuses the claim itself (defence in depth), nothing claimed', async () => {
      await reset();
      await members('holder', 'member-2');
      jest.spyOn(cashiers, 'handoverEnabled').mockReturnValue(false);
      await expect(claim()).rejects.toMatchObject({
        response: { code: LYDIA_RESPONSABLE_HANDOVER_DISABLED },
      });
      expect(await claimHeld()).toBe(false);

      takeLogged(
        'warn',
        /^\[LYDIA-CASHIER\] hand-over claim refused on [0-9a-f-]{36}: switched off$/
      );
    });

    it('an heir without MANAGE_PAYOUT_ACCOUNT is refused, nothing claimed (owner, 2026-11-20)', async () => {
      await reset();
      await members('holder');
      await ds.query(
        `INSERT INTO association_members ("associationId", "userId", permissions) VALUES ($1, 'member-2', 0)`,
        [ASSO]
      );
      await expect(claim()).rejects.toMatchObject({
        response: { code: LYDIA_RESPONSABLE_HANDOVER_HEIR_NOT_PAYOUT_MANAGER },
      });
      expect(await claimHeld()).toBe(false);

      takeLogged(
        'warn',
        /^\[LYDIA-CASHIER\] hand-over refused on [0-9a-f-]{36}: LYDIA_RESPONSABLE_HANDOVER_HEIR_NOT_PAYOUT_MANAGER$/
      );
    });

    it('a cashier is PROMOTED in one step: their own row closed and the Responsable row theirs, in ONE transaction', async () => {
      await reset();
      await members('holder', 'member-2');
      const vendeur = await record('member-2', HEIR);
      const pre = await claim();
      expect(pre.heirCashierId).toBe(vendeur.id);
      const done = await recordAfter(pre, true);
      expect(done).toMatchObject({ outcome: 'handed-over', remove: 'previous' });
      expect(await liveRows()).toEqual([
        { id: done.cashierId, userId: 'member-2', role: 'responsable', confirmed: true },
      ]);
      expect(await responsableNumbers()).toMatchObject({ current: HEIR, other: HOLDER_PHONE });
    });

    it('a cashier heir asked with ANOTHER number is refused (CASHIER_NUMBER), nothing claimed', async () => {
      await reset();
      await members('holder', 'member-2');
      await record('member-2', '+33600000002');
      await expect(claim()).rejects.toMatchObject({
        response: { code: LYDIA_RESPONSABLE_HANDOVER_CASHIER_NUMBER },
      });
      expect(await claimHeld()).toBe(false);

      takeLogged(
        'warn',
        /^\[LYDIA-CASHIER\] hand-over refused on [0-9a-f-]{36}: LYDIA_RESPONSABLE_HANDOVER_CASHIER_NUMBER$/
      );
    });

    it('a promotion Lydia did not confirm: the Responsable unchanged, the cashier row marked unconfirmed, nothing tracked', async () => {
      await reset();
      await members('holder', 'member-2');
      const vendeur = await record('member-2', HEIR);
      const out = await recordAfter(await claim(), false);
      expect(out).toMatchObject({ outcome: 'unconfirmed', cashierId: vendeur.id, remove: null });
      expect(await liveRows()).toEqual([
        { id: expect.any(String), userId: 'holder', role: 'responsable', confirmed: true },
        { id: vendeur.id, userId: 'member-2', role: 'vendeur', confirmed: false },
      ]);
      expect(await responsableNumbers()).toMatchObject({ other: null });
      expect(await claimHeld()).toBe(false);

      takeLogged(
        'error',
        /^\[AUDIT\] Lydia Responsable hand-over on association [0-9a-f-]{36}: to user member-2, phone ending 22, by holder - unconfirmed: Lydia did not confirm the rights - the Responsable is unchanged unless none was left; the number is tracked for a retry or a removal$/
      );
    });

    it('a promoted cashier who left meanwhile: their own number is the one removed next', async () => {
      await reset();
      await members('holder', 'member-2');
      const vendeur = await record('member-2', HEIR);
      const pre = await claim();
      await ds.query(`DELETE FROM association_members WHERE "userId" = 'member-2'`);
      const out = await recordAfter(pre, true);
      expect(out).toMatchObject({
        outcome: 'target-left',
        cashierId: vendeur.id,
        remove: 'current',
      });
      await revoke(vendeur.id, 'current', true);
      expect((await liveRows()).map((r) => r.userId)).toEqual(['holder']);

      takeLogged(
        'warn',
        /^\[AUDIT\] Lydia Responsable hand-over on association [0-9a-f-]{36}: to user member-2, phone ending 22, by holder - target-left: the new holder left meanwhile - not recorded as the Responsable; their number is tracked and removed next$/
      );
    });

    it('no old Responsable left AND the heir left (M4): target-left, the number tracked as a departed Responsable', async () => {
      await reset();
      await members('holder', 'member-2');
      const pre = await claim();
      await ds.query(`UPDATE lydia_cashiers SET "removedAt" = now() WHERE role = 'responsable'`);
      await ds.query(`DELETE FROM association_members WHERE "userId" = 'member-2'`);
      const out = await recordAfter(pre, true);
      expect(out).toMatchObject({ outcome: 'target-left', remove: null });
      expect(await liveRows()).toEqual([
        { id: out.cashierId, userId: 'member-2', role: 'responsable', confirmed: true },
      ]);
      expect(tellResponsable).not.toHaveBeenCalled();

      takeLogged(
        'error',
        /^\[LYDIA-CASHIER\] hand-over on [0-9a-f-]{36}: the old Responsable row was gone - the new one was recorded alone \(target-left\): a platform admin hands the role over$/
      );
      takeLogged(
        'warn',
        /^\[AUDIT\] Lydia Responsable hand-over on association [0-9a-f-]{36}: to user member-2, phone ending 22, by holder - target-left: the new holder left meanwhile - recorded as a DEPARTED Responsable \(no old Responsable was left to keep\): a platform admin hands the role over, which removes the number$/
      );
    });

    it('no old Responsable left AND the heir lost MANAGE_PAYOUT_ACCOUNT: recorded and answered as the Responsable', async () => {
      await reset();
      await members('holder', 'member-2');
      const pre = await claim();
      await ds.query(`UPDATE lydia_cashiers SET "removedAt" = now() WHERE role = 'responsable'`);
      await ds.query(`UPDATE association_members SET permissions = 0 WHERE "userId" = 'member-2'`);
      const out = await recordAfter(pre, true);
      expect(out).toMatchObject({ outcome: 'handed-over', remove: null });
      expect(await liveRows()).toEqual([
        { id: out.cashierId, userId: 'member-2', role: 'responsable', confirmed: true },
      ]);
      expect(await claimHeld()).toBe(false);

      takeLogged(
        'error',
        /^\[LYDIA-CASHIER\] hand-over on [0-9a-f-]{36}: the old Responsable row was gone - the new one was recorded alone \(handed-over\) WITHOUT MANAGE_PAYOUT_ACCOUNT: a manager grants it, or a platform admin hands the role over$/
      );
    });

    describe('the departure rule, on the real SQL', () => {
      type Guarded = {
        assertNotLydiaResponsable: (
          manager: unknown,
          id: string,
          userId: string,
          how: { leaving: boolean; adminAcknowledged: boolean }
        ) => Promise<void>;
      };
      const guard = (userId: string, how = { leaving: true, adminAcknowledged: false }) =>
        (associations as unknown as Guarded).assertNotLydiaResponsable(
          ds.manager,
          ASSO,
          userId,
          how
        );

      it('the confirmed Responsable of the managed Business may not leave', async () => {
        await reset();
        await expect(guard('holder')).rejects.toMatchObject({
          response: { code: LYDIA_RESPONSABLE_MUST_HAND_OVER },
        });

        takeLogged(
          'warn',
          /^removeMember refused on association [0-9a-f-]{36}: the leaver is the Lydia Responsable - the role is handed over first$/
        );
      });

      it('an UNCONFIRMED Responsable leaves freely: the hand-over could not take the role from them', async () => {
        await reset();
        await ds.query(`UPDATE lydia_cashiers SET "confirmedAt" = NULL WHERE role = 'responsable'`);
        await expect(guard('holder')).resolves.toBeUndefined();
      });

      it('a Responsable row of another Business than the managed one holds nobody', async () => {
        await reset();
        await ds.query(`UPDATE lydia_cashiers SET "vendorToken" = 'another-business'`);
        await expect(guard('holder')).resolves.toBeUndefined();
      });

      it("a platform admin's typed confirmation lets the removal through", async () => {
        await reset();
        await expect(
          guard('holder', { leaving: false, adminAcknowledged: true })
        ).resolves.toBeUndefined();

        takeLogged(
          'error',
          /^removeMember on association [0-9a-f-]{36}: a platform admin removed the Lydia Responsable without a hand-over \(confirmed by typing\) - their number keeps every right at Lydia until it is removed$/
        );
      });
    });

    it('a payout manager who is not the Responsable is refused, nothing claimed', async () => {
      await reset();
      await members('holder', 'member-2', 'treasurer');
      await expect(claim('treasurer')).rejects.toMatchObject({
        response: { code: LYDIA_RESPONSABLE_HANDOVER_FORBIDDEN },
      });
      expect(await claimHeld()).toBe(false);

      takeLogged(
        'warn',
        /^\[LYDIA-CASHIER\] hand-over refused on [0-9a-f-]{36}: LYDIA_RESPONSABLE_HANDOVER_FORBIDDEN$/
      );
    });

    it('two hand-overs at once: ONE claim, ONE typed IN_FLIGHT', async () => {
      await reset();
      await members('holder', 'member-2');
      const settled = await Promise.allSettled([claim(), claim()]);
      expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const [lost] = settled.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      expect((lost.reason as HttpException).getResponse()).toMatchObject({
        code: LYDIA_CASHIER_IN_FLIGHT,
      });

      takeLogged(
        'warn',
        /^\[LYDIA-CASHIER\] Responsable hand-over refused on [0-9a-f-]{36}: another cashier operation is in flight$/
      );
    });
  });

  describe('under concurrency (Promise.all, one connection each)', () => {
    it('two adds of the same member: ONE claim, ONE typed IN_FLIGHT', async () => {
      await reset();
      const settled = await Promise.allSettled([
        cashiers.claimAdd(ASSO, { userId: 'member-3', phone: '+33600000003', role: 'vendeur' }),
        cashiers.claimAdd(ASSO, { userId: 'member-3', phone: '+33600000003', role: 'tresorier' }),
      ]);
      expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const [lost] = settled.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      expect((lost.reason as HttpException).getResponse()).toMatchObject({
        code: LYDIA_CASHIER_IN_FLIGHT,
      });

      takeLogged(
        'warn',
        /^\[LYDIA-CASHIER\] add refused on [0-9a-f-]{36}: another cashier operation is in flight$/
      );
    });

    it('two RECORDS under one claim: ONE row, the other the typed CLAIM_LOST', async () => {
      await reset();
      const { claimToken } = await cashiers.claimAdd(ASSO, {
        userId: 'member-3',
        phone: '+33600000003',
        role: 'vendeur',
      });
      const settled = await Promise.allSettled([
        recordUnder(claimToken, 'member-3', '+33600000003'),
        recordUnder(claimToken, 'member-3', '+33600000004'),
      ]);
      expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const [lost] = settled.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      expect((lost.reason as HttpException).getResponse()).toMatchObject({
        code: LYDIA_CASHIER_CLAIM_LOST,
      });
      expect(
        await ds.query(
          `SELECT count(*)::int AS n FROM lydia_cashiers WHERE "userId" = 'member-3' AND "removedAt" IS NULL`
        )
      ).toEqual([{ n: 1 }]);

      takeLogged(
        'error',
        /^\[LYDIA-CASHIER\] record refused on [0-9a-f-]{36}: the claim no longer carries its token - Lydia's answer is not recorded$/
      );
      takeLogged(
        'warn',
        /^\[LYDIA-CASHIER\] release on association [0-9a-f-]{36} ignored: the claim no longer carries that token$/
      );
    });

    it('an add racing a removal: ONE wins the claim, the other is the typed IN_FLIGHT', async () => {
      await reset();
      const view = await record('member-2', '+33600000002');
      const settled = await Promise.allSettled([
        cashiers.claimAdd(ASSO, { userId: 'member-3', phone: '+33600000003', role: 'vendeur' }),
        cashiers.claimRevoke(ASSO, { cashierId: view.id, number: 'current' }),
      ]);
      expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const [lost] = settled.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      expect((lost.reason as HttpException).getResponse()).toMatchObject({
        code: LYDIA_CASHIER_IN_FLIGHT,
      });
      // Which contender loses is the race's to decide: the add or the revoke, but exactly one of them.
      takeLogged(
        'warn',
        /^\[LYDIA-CASHIER\] (?:add|revoke \(current\)) refused on [0-9a-f-]{36}: another cashier operation is in flight$/
      );
    });
  });
});
