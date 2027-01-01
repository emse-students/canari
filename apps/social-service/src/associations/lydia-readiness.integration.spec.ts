/**
 * LYDIA READINESS AGAINST A REAL POSTGRESQL (lot 2, migration 118).
 *
 * What a mocked manager cannot prove: that the `UPDATE ... RETURNING` decides the transition (N
 * replayed `BUSINESS_VALIDATED` give ONE notice), that a revert withholds exactly the on-sale
 * products of the holder and its approved delegates and the release puts back exactly those, that a
 * revert committed while a purchase is being prepared refuses it under the lock with the typed code
 * and issues NO request/do, and that migration 118 runs twice. And what only CONCURRENCY proves
 * (`Promise.all` on separate connections): N simultaneous VALIDATED give one transition and one
 * notice, two enrolment claims give one winner and one typed 409, a VALIDATED racing a revert never
 * leaves a withheld product on sale while its holder is not ready, and two simultaneous Responsable
 * steps give one row, one typed conflict and ONE `business/addcashier`.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; CI's
 * `test-social-integration` sets it. Locally, against a throwaway PostgreSQL:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- lydia-readiness.integration
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConflictException, HttpException, Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { ProductCheckout } from './entities/product-checkout.entity';
import { AssociationProduct } from './entities/association-product.entity';
import { Association } from './entities/association.entity';
import { AssociationAudience } from '../spaces/association-audience.entity';
import { Space } from '../spaces/space.entity';
import { PurchaseRecord } from '../users/entities/purchase-record.entity';
import { PurchaseRecordClosing } from '../users/entities/purchase-record-closing.entity';
import { UserTag } from '../users/entities/user-tag.entity';
import { PurchaseRecordService } from '../users/purchase-record.service';
import { UserTagService } from '../users/user-tag.service';
import { PostNotification } from '../posts/entities/post-notification.entity';
import { Form } from '../forms/entities/form.entity';
import { Submission } from '../forms/entities/submission.entity';
import { FormSeatHold } from '../forms/entities/form-seat-hold.entity';
import { lockFormSeats } from '../forms/seat-hold';
import { onlineCollectsThrough, promoteFromWaitlist } from '../forms/waitlist';
import { SECRET_BOX_ENV } from '../common/secret-box';
import { AssociationsService, LYDIA_RESPONSABLE_IN_FLIGHT } from './associations.service';
import { LYDIA_ENROLMENT_IN_FLIGHT } from './lydia-readiness';
import { LYDIA_CASHIER_CLAIM_LOST } from './lydia-cashier-claim';
import { LYDIA_PAYMENTS_PAUSED_TYPE } from './lydia-payments-notifier.service';
import { ProductsService } from './products.service';
import { takeEvery, takeLogged } from '../common/testing/integration-log-guard.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const HOLDER = '00000000-0000-4000-8000-0000000001a1';
const CLUB = '00000000-0000-4000-8000-0000000001a2';
const PENDING_CLUB = '00000000-0000-4000-8000-0000000001a3';
const ENROLLING = '00000000-0000-4000-8000-0000000001a4';
const PHONE = '+33612345678';
const VENDOR = 'vendor-token-of-the-holder';
const migration = (name: string) => readFileSync(join(__dirname, '../migrations', name), 'utf8');

maybe('Lydia readiness: one writer, the UPDATE decides (PostgreSQL)', () => {
  const schema = `lydia_ready_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let associations: AssociationsService;
  let products: ProductsService;
  const tell = jest.fn(async (_asso: { id: string }, _kind: string, _to: string[]) => 1);
  /** A delegate's OWN notice (owner review of #2967): only when its products were withheld or released. */
  const tellDelegation = jest.fn(
    async (_asso: { id: string }, _notice: string, _to: string[]) => 1
  );
  /** The Lydia notices written for one association: the holder's payout managers, once per transition. */
  const tellsTo = (id: string) => tell.mock.calls.filter(([asso]) => asso.id === id).length;
  /** The delegation notices written for one delegate, by notice. */
  const delegationTells = (id: string) =>
    tellDelegation.mock.calls.filter(([asso]) => asso.id === id).map(([, notice]) => notice);
  let savedSecret: string | undefined;
  const requests: unknown[] = [];
  /** The waiting list's after-commit step: what a readiness transaction promoted, handed over. */
  const afterCommit = jest.fn(async (_promoted: unknown[]) => undefined);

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
      AssociationAudience,
      Space,
      PostNotification,
      // The forms and their answers: a holder collecting again promotes its frozen waiting lists.
      Form,
      Submission,
      FormSeatHold,
    ];
    const others = new DataSource(options(true, entities));
    await others.initialize();
    await others.destroy();
    ds = new DataSource(options(false, [ProductCheckout, PurchaseRecordClosing, ...entities]));
    await ds.initialize();
    await ds.query(migration('101_product_checkouts.sql'));
    await admin.query(migration('112_product_checkouts_held_tier.sql'));
    await admin.query(migration('219_product_checkout_confirm_callback_at.sql'));
    await admin.query(migration('113_purchase_record_closings.sql'));
    // TWICE: CD may replay it, and every statement is IF NOT EXISTS.
    await admin.query(migration('118_lydia_cashiers_and_readiness.sql'));
    await admin.query(migration('118_lydia_cashiers_and_readiness.sql'));
    await admin.query(migration('119_lydia_cashiers_lot3.sql'));
    await admin.query(migration('260_lydia_cashier_detached_on_erasure.sql'));
    // Migration 277: every Responsable record ends the traces of its number; twice, idempotent.
    await admin.query(migration('277_lydia_cashier_add_attempts.sql'));
    await admin.query(migration('277_lydia_cashier_add_attempts.sql'));
    // The bridge's table (lydia-account-bridge.ts), read by every Lydia path: twice, idempotent.
    await admin.query(migration('167_lydia_account_bridge.sql'));
    await admin.query(migration('167_lydia_account_bridge.sql'));
    await admin.query(migration('244_lydia_credentials_vault.sql'));
    await admin.query('RESET lock_timeout');
    await admin.query(
      `CREATE TABLE users (id varchar(255) PRIMARY KEY, "firstName" text, "lastName" text,
         "displayName" text, admin boolean NOT NULL DEFAULT false, posts text[] NOT NULL DEFAULT '{}')`
    );
    // The cashier list getPayoutAccount reads marks a departed member by this table.
    await admin.query(
      `CREATE TABLE association_members (id serial PRIMARY KEY, "associationId" uuid NOT NULL, "userId" varchar(255) NOT NULL)`
    );
    await admin.query(
      `INSERT INTO users (id, "firstName", admin) VALUES ('global-admin', 'Admin', true),
         ('member-1', 'Ada', false), ('member-2', 'Bob', false)`
    );
    savedSecret = process.env[SECRET_BOX_ENV];
    process.env[SECRET_BOX_ENV] = 'throwaway-encryption-secret-0123456789abcdef';

    const assoRepo = ds.getRepository(Association);
    for (const [id, extra] of [
      [HOLDER, { lydiaAccountId: VENDOR }],
      [CLUB, { paymentParentAssociationId: HOLDER, paymentDelegationStatus: 'approved' }],
      [PENDING_CLUB, { paymentParentAssociationId: HOLDER, paymentDelegationStatus: 'pending' }],
      [ENROLLING, {}],
    ] as const) {
      await assoRepo.save(
        assoRepo.create({
          id,
          name: `Asso ${id.slice(-2)}`,
          slug: `asso-${id.slice(-2)}`,
          createdBy: 'it',
          ...extra,
        } as Partial<Association>)
      );
    }

    associations = Object.assign(Object.create(AssociationsService.prototype) as object, {
      assoRepo,
      logger: new Logger('AssociationsService'),
      redis: { incr: () => Promise.resolve(1), deleteByPattern: async () => 0 },
      lydiaNotifier: { enabled: () => true, tell, tellDelegation },
      listFlagHolders: async () => ['manager-1'],
      isMember: async () => true,
      waitlist: { afterCommit },
    }) as unknown as AssociationsService;
    products = Object.assign(Object.create(ProductsService.prototype) as object, {
      logger: new Logger('ProductsService'),
      checkoutRepo: ds.getRepository(ProductCheckout),
      productRepo: ds.getRepository(AssociationProduct),
      assoRepo,
      associationsService: associations,
      purchaseRecordService: new PurchaseRecordService(ds.getRepository(PurchaseRecord)),
      userTagService: new UserTagService(ds.getRepository(UserTag)),
      config: { get: () => undefined },
      httpService: {
        post: (...args: unknown[]) => {
          requests.push(args);
          throw new Error('no request/do may be issued in this file');
        },
      },
      pricingFacts: { cursusFor: () => Promise.resolve([{ promo: null, formation: null }]) },
      activePaymentProvider: () => Promise.resolve('lydia'),
    }) as unknown as ProductsService;
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (savedSecret === undefined) delete process.env[SECRET_BOX_ENV];
    else process.env[SECRET_BOX_ENV] = savedSecret;
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  const product = (associationId: string, name: string, over: Partial<AssociationProduct> = {}) =>
    ds.getRepository(AssociationProduct).save(
      ds.getRepository(AssociationProduct).create({
        associationId,
        name,
        type: 'item',
        amountCents: 1500,
        currency: 'eur',
        isActive: true,
        ...over,
      } as Partial<AssociationProduct>)
    );
  const stateOf = async (id: string) =>
    (
      await ds.query(
        `SELECT "lydiaOnboardingComplete" AS ready, "lydiaReadinessCause" AS cause FROM associations WHERE id = $1`,
        [id]
      )
    )[0] as { ready: boolean; cause: string | null };
  const detailOf = async (id: string) =>
    (
      (await ds.query(`SELECT "lydiaReadinessDetail" AS detail FROM associations WHERE id = $1`, [
        id,
      ])) as Array<{ detail: string | null }>
    )[0].detail;
  const flags = async (id: string) =>
    (
      await ds.query(
        `SELECT "isActive", "activationWithheld" FROM association_products WHERE id = $1`,
        [id]
      )
    )[0] as { isActive: boolean; activationWithheld: boolean };

  it('migration 118 ran twice and made what it says', async () => {
    const [cols] = await ds.query(
      `SELECT count(*)::int AS n FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'associations'
          AND column_name IN ('lydiaReadinessCause', 'lydiaReadinessAt', 'lydiaEnrolmentStartedAt',
                              'lydiaResponsableStartedAt', 'lydiaEnrolmentVendorToken')`,
      [schema]
    );
    expect(cols.n).toBe(5);
    await ds.query(
      `INSERT INTO lydia_cashiers ("associationId", "vendorToken", "userId", "phoneEnd", "addedByUserId")
       VALUES ($1, $2, 'u1', '78', 'u0')`,
      [HOLDER, VENDOR]
    );
    // One live Responsable per association, enforced by the index, not by the code alone.
    await expect(
      ds.query(
        `INSERT INTO lydia_cashiers ("associationId", "vendorToken", "userId", "phoneEnd", "addedByUserId")
         VALUES ($1, $2, 'u2', '11', 'u0')`,
        [HOLDER, VENDOR]
      )
    ).rejects.toThrow(/lydia_cashiers_one_responsable/);
    await ds.query(`DELETE FROM lydia_cashiers`);
  });

  it('N replayed VALIDATED: ONE transition, ONE notice, a release on every call', async () => {
    const withheld = await product(HOLDER, 'withheld', {
      isActive: false,
      activationWithheld: true,
    });
    tell.mockClear();
    tellDelegation.mockClear();
    const outcomes = [];
    for (let i = 0; i < 5; i++) {
      outcomes.push(
        (await products.markLydiaReady(VENDOR, 'webhook-validated', { path: 'webhook' })).kind
      );
    }
    expect(outcomes).toEqual(['transitioned', 'replay', 'replay', 'replay', 'replay']);
    expect(tellsTo(HOLDER)).toBe(1);
    // The delegate collects again with the transition - products or none - and is told ONCE; the
    // replays change nobody's collecting.
    expect(tellsTo(CLUB)).toBe(0);
    expect(delegationTells(CLUB)).toEqual(['resumed']);
    expect(delegationTells(PENDING_CLUB)).toEqual([]);
    expect(await stateOf(HOLDER)).toEqual({ ready: true, cause: 'webhook-validated' });
    expect(await flags(withheld.id)).toEqual({ isActive: true, activationWithheld: false });
  });

  it('a revert withholds the on-sale products of the holder and its APPROVED delegates only; the release puts back exactly those', async () => {
    await products.markLydiaReady(VENDOR, 'admin', { path: 'admin' });
    const own = await product(HOLDER, 'own');
    const delegate = await product(CLUB, 'delegate');
    const pending = await product(PENDING_CLUB, 'pending-club');
    const offSale = await product(HOLDER, 'taken off sale', { isActive: false });
    tell.mockClear();
    tellDelegation.mockClear();

    await associations.revertLydiaReadinessAfterRefusal(
      VENDOR,
      'request-refused',
      { path: 'shop', id: 'checkout-it' },
      "Ce lieu d'activite est temporairement bloque"
    );
    expect(await stateOf(HOLDER)).toEqual({ ready: false, cause: 'request-refused' });
    expect(await detailOf(HOLDER)).toBe("Ce lieu d'activite est temporairement bloque");
    // The managers' card reads it back with the cause (display only).
    expect((await associations.getPayoutAccount(HOLDER)).readiness).toMatchObject({
      cause: 'request-refused',
      detail: "Ce lieu d'activite est temporairement bloque",
    });
    expect(await flags(own.id)).toEqual({ isActive: false, activationWithheld: true });
    expect(await flags(delegate.id)).toEqual({ isActive: false, activationWithheld: true });
    expect(await flags(pending.id)).toEqual({ isActive: true, activationWithheld: false });
    expect(await flags(offSale.id)).toEqual({ isActive: false, activationWithheld: false });
    expect(tell).toHaveBeenCalledWith(expect.anything(), 'paused', ['manager-1']);
    // The report a person sees: one bell row per global admin, committed with the revert.
    expect(
      await ds.query(
        `SELECT "recipientId", type, "postId" FROM post_notifications WHERE type = $1`,
        [LYDIA_PAYMENTS_PAUSED_TYPE]
      )
    ).toEqual([{ recipientId: 'global-admin', type: LYDIA_PAYMENTS_PAUSED_TYPE, postId: HOLDER }]);

    // A second refusal of the same Business is a replay: nothing more, no second notice.
    await associations.revertLydiaReadinessAfterRefusal(VENDOR, 'request-refused', {
      path: 'form',
    });
    expect(tellsTo(HOLDER)).toBe(1);
    // The delegate is told by its OWN notice, once: its product was withheld.
    expect(tellsTo(CLUB)).toBe(0);
    expect(delegationTells(CLUB)).toEqual(['receiver-not-ready']);
    expect(delegationTells(PENDING_CLUB)).toEqual([]);

    // An unsigned VALIDATED CLEARS Lydia's own refusal (owner, 2026-12-10): released, the sentence
    // erased, nobody told (the clear is silent; "active" is heard at the next success).
    await expect(
      products.markLydiaReady(VENDOR, 'webhook-validated', { path: 'webhook' })
    ).resolves.toMatchObject({ kind: 'transitioned', previousCause: 'request-refused' });
    expect(await stateOf(HOLDER)).toEqual({ ready: true, cause: 'webhook-validated' });
    expect(await detailOf(HOLDER)).toBeNull();
    expect(tellsTo(HOLDER)).toBe(1);
    expect(tell).toHaveBeenLastCalledWith(expect.anything(), 'paused', ['manager-1']);
    expect(await flags(own.id)).toEqual({ isActive: true, activationWithheld: false });
    expect(await flags(delegate.id)).toEqual({ isActive: true, activationWithheld: false });
    expect(await flags(offSale.id)).toEqual({ isActive: false, activationWithheld: false });
    // Released in the readiness transaction; the clear tells nobody.
    expect(delegationTells(CLUB)).toEqual(['receiver-not-ready']);

    takeLogged(
      'error',
      /^\[LYDIA-READINESS\] holder [0-9a-f-]{36} reverted: request\/do answered error 5 \(shop checkout-it\); before: was marked by webhook-validated at \d{4}-\d{2}-\d{2}T[0-9:.]+Z; 3 on-sale product\(s\) withheld; 1 global admin\(s\) told; managers told next$/
    );
    takeLogged(
      'warn',
      /^\[LYDIA-READINESS\] holder [0-9a-f-]{36}: an unsigned BUSINESS_VALIDATED CLEARED Lydia's own request-refused \(webhook\); before: was marked by request-refused at \d{4}-\d{2}-\d{2}T[0-9:.]+Z; the next request Lydia refuses reverts it; managers not told \(a clear of a Lydia refusal is silent\)$/
    );
    takeLogged(
      'warn',
      /^\[LYDIA-READINESS\] holder [0-9a-f-]{36}: the clear of a Lydia refusal tells the managers nobody \(a notice cycle is bounded by durable state\)$/
    );
  });

  it('a waiting list frozen while its association cannot collect is promoted by the readiness itself, no form saved', async () => {
    // Paused: Lydia blocked the holder's Business.
    await associations.revertLydiaReadinessAfterRefusal(VENDOR, 'request-blocked', {
      path: 'shop',
    });
    expect((await stateOf(HOLDER)).ready).toBe(false);
    const forms = ds.getRepository(Form);
    const answers = ds.getRepository(Submission);
    // A paid online form of the holder and one of its approved delegate, each with its place free
    // and an online answer first in line.
    const lists: Array<{ formId: string; waitingId: string }> = [];
    for (const [associationId, userId] of [
      [HOLDER, 'member-1'],
      [CLUB, 'member-2'],
    ] as const) {
      const form = await forms.save(
        forms.create({
          ownerId: 'it',
          title: `Gala ${associationId.slice(-2)}`,
          associationId,
          status: 'published',
          maxSubmissions: 1,
          requiresPayment: true,
          basePrice: 1500,
          currency: 'eur',
          allowOnlinePayment: true,
          waitlistEnabled: true,
          items: [],
        } as Partial<Form>)
      );
      const waiting = await answers.save(
        answers.create({
          formId: form.id,
          userId,
          answers: {},
          totalPaid: 1500,
          paymentMethod: null,
          paymentStatus: 'waiting',
          waitlistOrder: '1',
        } as Partial<Submission>)
      );
      lists.push({ formId: form.id, waitingId: waiting.id });
    }
    const statusOf = async (id: string) =>
      (
        (await ds.query(`SELECT "paymentStatus" FROM submissions WHERE id = $1`, [id]))[0] as {
          paymentStatus: string;
        }
      ).paymentStatus;
    // A freeing while paused promotes nobody: the first in line could not pay (the FROZEN list).
    for (const { formId, waitingId } of lists) {
      const promoted = await ds.transaction('READ COMMITTED', async (m) => {
        await lockFormSeats(m, formId);
        return promoteFromWaitlist(
          m,
          formId,
          'cash-expiry',
          new Logger('it'),
          onlineCollectsThrough(associations)
        );
      });
      expect(promoted).toEqual([]);
      expect(await statusOf(waitingId)).toBe('waiting');
    }
    // Collection resumes - the readiness event alone, no form saved: both lists are promoted in the
    // readiness transaction, and handed to the after-commit step (notices, conversions) once.
    afterCommit.mockClear();
    await expect(
      products.markLydiaReady(VENDOR, 'admin', { path: 'admin' })
    ).resolves.toMatchObject({ kind: 'transitioned' });
    for (const { waitingId } of lists) expect(await statusOf(waitingId)).toBe('payment_due');
    expect(afterCommit).toHaveBeenCalledTimes(1);
    const handed = afterCommit.mock.calls[0][0] as Array<{ submissionId: string; status: string }>;
    expect(handed.map((p) => p.submissionId).sort()).toEqual(lists.map((l) => l.waitingId).sort());
    expect(new Set(handed.map((p) => p.status))).toEqual(new Set(['payment_due']));
    // A replay finds nobody waiting: nothing promoted, nothing handed over.
    afterCommit.mockClear();
    await products.markLydiaReady(VENDOR, 'admin', { path: 'admin' });
    expect(afterCommit).not.toHaveBeenCalled();
    await ds.query(`DELETE FROM submissions`);
    await ds.query(`DELETE FROM forms`);

    takeLogged(
      'error',
      /^\[LYDIA-READINESS\] holder [0-9a-f-]{36} reverted: request\/do answered error 2701 \(shop\); before: .+; 3 on-sale product\(s\) withheld; 1 global admin\(s\) told; managers told next$/
    );
    // The FROZEN list, once per form, while the association could not collect.
    takeLogged(
      'warn',
      /^\[WAITLIST\] cash-expiry: form [0-9a-f]{8} list FROZEN at [0-9a-f]{8}: it would be payment_due, and the form can take no online payment now - .+$/,
      2
    );
  });

  it("a promotion reads the association's readiness on ITS OWN connection: it completes on a pool of one", async () => {
    await products.markLydiaReady(VENDOR, 'admin', { path: 'admin' });
    expect((await stateOf(HOLDER)).ready).toBe(true);
    // A paid online form of the DELEGATE (its readiness reads the holder too), its place free and
    // an online answer first in line.
    const form = await ds.getRepository(Form).save(
      ds.getRepository(Form).create({
        ownerId: 'it',
        title: 'Gala pool',
        associationId: CLUB,
        status: 'published',
        maxSubmissions: 1,
        requiresPayment: true,
        basePrice: 1500,
        currency: 'eur',
        allowOnlinePayment: true,
        waitlistEnabled: true,
        items: [],
      } as Partial<Form>)
    );
    const waiting = await ds.getRepository(Submission).save(
      ds.getRepository(Submission).create({
        formId: form.id,
        userId: 'member-1',
        answers: {},
        totalPaid: 1500,
        paymentMethod: null,
        paymentStatus: 'waiting',
        waitlistOrder: '1',
      } as Partial<Submission>)
    );
    const narrow = new DataSource({
      ...ds.options,
      extra: {
        options: `-c search_path=${schema},public`,
        max: 1,
        connectionTimeoutMillis: 2_000,
      },
    } as typeof ds.options);
    await narrow.initialize();
    try {
      const single = Object.assign(Object.create(AssociationsService.prototype) as object, {
        assoRepo: narrow.getRepository(Association),
        logger: new Logger('AssociationsService'),
      }) as unknown as AssociationsService;
      // The promotion holds the form's seat lock on the only connection: a readiness read asking
      // for a second one would wait for it, and time out.
      const promoted = await narrow.transaction('READ COMMITTED', async (m) => {
        await lockFormSeats(m, form.id);
        return promoteFromWaitlist(
          m,
          form.id,
          'cash-expiry',
          new Logger('it'),
          onlineCollectsThrough(single)
        );
      });
      expect(promoted).toEqual([
        expect.objectContaining({ submissionId: waiting.id, status: 'payment_due' }),
      ]);
    } finally {
      await narrow.destroy();
      await ds.query(`DELETE FROM submissions`);
      await ds.query(`DELETE FROM forms`);
    }
  });

  it('a revert committed while the purchase is prepared: the typed 409 under the lock, and NO request/do', async () => {
    await products.markLydiaReady(VENDOR, 'admin', { path: 'admin' });
    const item = await product(HOLDER, 'raced');
    const prepare = (products as any).preparePurchase.bind(products);
    const spy = jest
      .spyOn(products as any, 'preparePurchase')
      .mockImplementationOnce(async (...args: unknown[]) => {
        const prepared = await prepare(...args);
        // Lydia's error 2701 on ANOTHER payer's request commits here, between the two reads.
        await associations.revertLydiaReadinessAfterRefusal(VENDOR, 'request-blocked', {
          path: 'shop',
          id: 'another-payer',
        });
        return prepared;
      });
    const refusal = await products
      .createCheckoutSession(HOLDER, item.id, 'buyer-it')
      .catch((e: unknown) => e);
    spy.mockRestore();
    expect(refusal).toBeInstanceOf(ConflictException);
    expect((refusal as ConflictException).getResponse()).toMatchObject({
      code: 'PAYMENTS_BLOCKED',
    });
    expect(requests).toHaveLength(0);
    expect(
      await ds.query(`SELECT id FROM product_checkouts WHERE "productId" = $1`, [item.id])
    ).toEqual([]);

    takeLogged(
      'error',
      /^\[LYDIA-READINESS\] holder [0-9a-f-]{36} reverted: request\/do answered error 2701 \(shop another-payer\); before: was marked by admin at \d{4}-\d{2}-\d{2}T[0-9:.]+Z; 4 on-sale product\(s\) withheld; 1 global admin\(s\) told; managers told next$/
    );
    takeLogged(
      'warn',
      /^\[SHOP\] refused under the lock: product=[0-9a-f]{6,8} - payments stopped being ready while the purchase was being prepared \(cause=request-blocked\)$/
    );
  });

  describe('under concurrency (Promise.all, one connection each)', () => {
    const reset = async (ready: boolean, cause: string | null) => {
      await ds.query(
        `UPDATE associations SET "lydiaOnboardingComplete" = $2, "lydiaReadinessCause" = $3,
                "lydiaReadinessAt" = NULL, "lydiaEnrolmentStartedAt" = NULL,
                "lydiaResponsableStartedAt" = NULL, "lydiaCashierClaimToken" = NULL,
                "lydiaEnrolmentVendorToken" = NULL, "lydiaReadinessDetail" = NULL,
                "lydiaClearedRefusal" = NULL
          WHERE id = $1`,
        [HOLDER, ready, cause]
      );
      await ds.query(`DELETE FROM association_products`);
      await ds.query(`DELETE FROM post_notifications`);
      await ds.query(`DELETE FROM lydia_cashiers`);
    };

    it('N simultaneous VALIDATED: ONE transition and ONE notice', async () => {
      await reset(false, null);
      tell.mockClear();
      tellDelegation.mockClear();
      const outcomes = await Promise.all(
        Array.from({ length: 8 }, () =>
          products.markLydiaReady(VENDOR, 'webhook-validated', { path: 'webhook' })
        )
      );
      expect(outcomes.filter((o) => o.kind === 'transitioned')).toHaveLength(1);
      expect(outcomes.filter((o) => o.kind === 'replay')).toHaveLength(7);
      expect(tellsTo(HOLDER)).toBe(1);
      expect(tellsTo(CLUB)).toBe(0);
      // ONE transition, so the delegate is told once, whatever the concurrency.
      expect(delegationTells(CLUB)).toEqual(['resumed']);
      expect(await stateOf(HOLDER)).toEqual({ ready: true, cause: 'webhook-validated' });
    });

    it('two simultaneous enrolment claims: one wins, the other is the typed 409', async () => {
      await ds.query(
        `UPDATE associations SET "lydiaEnrolmentStartedAt" = NULL, "lydiaAccountId" = NULL WHERE id = $1`,
        [ENROLLING]
      );
      const settled = await Promise.allSettled([
        associations.claimLydiaEnrolment(ENROLLING),
        associations.claimLydiaEnrolment(ENROLLING),
      ]);
      expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const [lost] = settled.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      expect(lost.reason).toBeInstanceOf(ConflictException);
      expect((lost.reason as ConflictException).getResponse()).toMatchObject({
        code: LYDIA_ENROLMENT_IN_FLIGHT,
      });

      takeLogged(
        'warn',
        /^\[LYDIA\] enrolment refused on association [0-9a-f-]{36}: another one is in flight since \d{4}-\d{2}-\d{2}T[0-9:.]+Z$/
      );
    });

    it('a VALIDATED racing a revert: consistent, and nothing withheld goes back on sale while not ready', async () => {
      for (let round = 0; round < 10; round++) {
        await reset(false, null);
        const withheld = await product(HOLDER, `withheld-${round}`, {
          isActive: false,
          activationWithheld: true,
        });
        const onSale = await product(CLUB, `delegate-withheld-${round}`, {
          isActive: false,
          activationWithheld: true,
        });
        await Promise.all([
          products.markLydiaReady(VENDOR, 'webhook-validated', { path: 'webhook' }),
          associations.revertLydiaReadinessAfterRefusal(VENDOR, 'request-refused', {
            path: 'shop',
            id: `race-${round}`,
          }),
        ]);
        // Both writers take the holder's row FOR UPDATE, so the race is one of two SERIAL orders and
        // never a mix (owner, 2026-12-10: a VALIDATED clears a refusal, the next refusal reverts it):
        // - VALIDATED then revert: not ready, request-refused, both products withheld again;
        // - revert then VALIDATED: ready, webhook-validated, both products on sale.
        const state = await stateOf(HOLDER);
        const serial = [
          { state: { ready: true, cause: 'webhook-validated' }, isActive: true },
          { state: { ready: false, cause: 'request-refused' }, isActive: false },
        ].find((outcome) => outcome.state.ready === state.ready);
        expect(serial).toBeDefined();
        expect(state).toEqual(serial!.state);
        // Nothing withheld is on sale while not ready, and nothing is withheld while ready.
        for (const item of [withheld, onSale]) {
          expect(await flags(item.id)).toEqual({
            isActive: serial!.isActive,
            activationWithheld: !serial!.isActive,
          });
        }
      }
      // RACY COUNTS: each round races a revert against a VALIDATED, so how many revert, and how many
      // VALIDATED then clear that refusal, is the race's to decide: 0 to 10 of each over the rounds.
      takeEvery(
        'error',
        /^\[LYDIA-READINESS\] holder [0-9a-f-]{36} reverted: request\/do answered error 5 \(shop race-\d+\); before: was marked by webhook-validated at \d{4}-\d{2}-\d{2}T[0-9:.]+Z; 2 on-sale product\(s\) withheld; \d+ global admin\(s\) told; managers told next$/
      );
      takeEvery(
        'warn',
        /^\[LYDIA-READINESS\] holder [0-9a-f-]{36}: an unsigned BUSINESS_VALIDATED CLEARED Lydia's own request-refused \(webhook\); before: was marked by request-refused at \d{4}-\d{2}-\d{2}T[0-9:.]+Z; the next request Lydia refuses reverts it; managers not told \(a clear of a Lydia refusal is silent\)$/
      );
      takeEvery(
        'warn',
        /^\[LYDIA-READINESS\] holder [0-9a-f-]{36}: the clear of a Lydia refusal tells the managers nobody \(a notice cycle is bounded by durable state\)$/
      );
    });

    it('a release that runs AFTER a revert undid the ready re-reads under its lock and releases nothing', async () => {
      await reset(true, 'webhook-validated');
      const item = await product(HOLDER, 'late-release', {
        isActive: false,
        activationWithheld: true,
      });
      // The VALIDATED committed ready; Lydia's error 5 reverts before its release runs.
      await associations.revertLydiaReadinessAfterRefusal(VENDOR, 'request-refused', {
        path: 'shop',
      });
      await expect(products.releaseWithheldProducts(HOLDER)).resolves.toBe(0);
      expect(await flags(item.id)).toEqual({ isActive: false, activationWithheld: true });

      takeLogged(
        'error',
        /^\[LYDIA-READINESS\] holder [0-9a-f-]{36} reverted: request\/do answered error 5 \(shop\); before: was marked by webhook-validated at an unrecorded date; 0 on-sale product\(s\) withheld; 1 global admin\(s\) told; managers told next$/
      );
    });

    it('two simultaneous Responsable steps: ONE row, ONE typed conflict, ONE addcashier', async () => {
      await reset(true, 'admin');
      let addcashier = 0;
      // What core-service does: claim, then (only when claimed) business/addcashier, then record.
      const step = async (userId: string) => {
        const pre = await associations.claimLydiaResponsable(HOLDER, userId, PHONE);
        if (!pre.claimed) throw new Error('not claimed');
        addcashier += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return associations.recordLydiaResponsable(HOLDER, {
          vendorToken: VENDOR,
          userId,
          phone: PHONE,
          addedByUserId: 'treasurer',
          confirmed: true,
          claimToken: pre.claimToken,
        });
      };
      const settled = await Promise.allSettled([step('member-1'), step('member-2')]);
      expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const [lost] = settled.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      expect(lost.reason).toBeInstanceOf(HttpException);
      expect((lost.reason as HttpException).getResponse()).toMatchObject({
        code: LYDIA_RESPONSABLE_IN_FLIGHT,
      });
      expect(addcashier).toBe(1);
      expect(
        await ds.query(`SELECT count(*)::int AS n FROM lydia_cashiers WHERE "removedAt" IS NULL`)
      ).toEqual([{ n: 1 }]);

      takeLogged(
        'warn',
        /^\[LYDIA\] Responsable claim refused on [0-9a-f-]{36}: another cashier operation is in flight$/
      );
    });

    it('an UNCONFIRMED Responsable locks its number and the one-Responsable rule; the same number confirms it', async () => {
      await reset(true, 'admin');
      // What core-service does: the claim, then the record carrying its token.
      const record = async (userId: string, phone: string, confirmed: boolean) => {
        const pre = await associations.claimLydiaResponsable(HOLDER, userId, phone);
        expect(pre.claimed).toBe(true);
        const recorded = await associations.recordLydiaResponsable(HOLDER, {
          vendorToken: VENDOR,
          userId,
          phone,
          addedByUserId: 'treasurer',
          confirmed,
          claimToken: pre.claimToken,
        });
        return recorded.view;
      };
      await expect(record('member-1', PHONE, false)).resolves.toMatchObject({ confirmed: false });
      expect(
        await ds.query(
          `SELECT "confirmedAt" IS NULL AS unconfirmed, "lydiaResponsableStartedAt" IS NULL AS released
             FROM lydia_cashiers c JOIN associations a ON a.id = c."associationId"
            WHERE c."removedAt" IS NULL`
        )
      ).toEqual([{ unconfirmed: true, released: true }]);
      // The claim reads the unconfirmed row like a confirmed one: another number, another person.
      await expect(
        associations.claimLydiaResponsable(HOLDER, 'member-1', '+33600000099')
      ).resolves.toMatchObject({ phoneMatches: false, claimed: false });
      await expect(
        associations.claimLydiaResponsable(HOLDER, 'member-2', PHONE)
      ).resolves.toMatchObject({ currentUserId: 'member-1', claimed: false });
      // The same number is claimed, re-added, and the record confirms the SAME row.
      await expect(record('member-1', PHONE, true)).resolves.toMatchObject({ confirmed: true });
      expect(
        await ds.query(
          `SELECT count(*)::int AS n, bool_and("confirmedAt" IS NOT NULL) AS confirmed
             FROM lydia_cashiers WHERE "removedAt" IS NULL`
        )
      ).toEqual([{ n: 1, confirmed: true }]);

      takeLogged(
        'error',
        /^\[AUDIT\] Lydia Responsable recorded on association [0-9a-f-]{36}: user member-1, phone ending 78, by treasure - live: a new row - UNCONFIRMED: added at Lydia, rights not read back$/
      );
    });

    it('a VALIDATED is retried (503) ONLY for the pending token of an unlinked enrolment', async () => {
      await ds.query(
        `UPDATE associations SET "lydiaEnrolmentStartedAt" = NULL, "lydiaAccountId" = NULL,
                "lydiaEnrolmentVendorToken" = NULL WHERE id = $1`,
        [ENROLLING]
      );
      const validated = (token: string) =>
        associations.setLydiaReadiness(token, true, 'webhook-validated', { path: 'webhook' });
      // No enrolment: nothing is pending, the token is recorded nowhere.
      await expect(
        associations.recordLydiaEnrolmentVendorToken(ENROLLING, 'pending-token')
      ).resolves.toBe(false);
      await associations.claimLydiaEnrolment(ENROLLING);
      await expect(
        associations.recordLydiaEnrolmentVendorToken(ENROLLING, 'pending-token')
      ).resolves.toBe(true);
      await expect(validated('pending-token')).resolves.toEqual({
        kind: 'no-holder-enrolment-in-flight',
      });
      // Any other unknown token is a 200 while that enrolment is in flight.
      await expect(validated('a-stranger-token')).resolves.toEqual({ kind: 'no-holder' });
      // A typed refusal clears the marker AND the pending token.
      await associations.releaseLydiaEnrolment(ENROLLING, 'refused');
      await expect(validated('pending-token')).resolves.toEqual({ kind: 'no-holder' });
      expect(
        await ds.query(`SELECT "lydiaEnrolmentVendorToken" AS t FROM associations WHERE id = $1`, [
          ENROLLING,
        ])
      ).toEqual([{ t: null }]);

      takeLogged(
        'warn',
        /^\[LYDIA\] pending enrolment token NOT recorded on association [0-9a-f-]{36}: no enrolment in flight there$/
      );
      takeLogged(
        'warn',
        "[LYDIA-READINESS] no association holds the vendor token - nothing written (webhook); it is a pending enrolment's, a retry is asked for"
      );
      takeLogged(
        'warn',
        '[LYDIA-READINESS] no association holds the vendor token - nothing written (webhook)',
        2
      );
    });

    it('two simultaneous records of two people under one claim: ONE row, the other the typed CLAIM_LOST', async () => {
      await reset(true, 'admin');
      const { claimToken } = await associations.claimLydiaResponsable(HOLDER, 'member-1', PHONE);
      const record = (userId: string) =>
        associations.recordLydiaResponsable(HOLDER, {
          vendorToken: VENDOR,
          userId,
          phone: PHONE,
          addedByUserId: 'treasurer',
          confirmed: true,
          claimToken,
        });
      const settled = await Promise.allSettled([record('member-1'), record('member-2')]);
      expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const [lost] = settled.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      expect((lost.reason as HttpException).getResponse()).toMatchObject({
        code: LYDIA_CASHIER_CLAIM_LOST,
      });
      expect(
        await ds.query(`SELECT count(*)::int AS n FROM lydia_cashiers WHERE "removedAt" IS NULL`)
      ).toEqual([{ n: 1 }]);

      takeLogged(
        'error',
        /^\[LYDIA\] Responsable record refused on [0-9a-f-]{36}: the claim no longer carries its token - Lydia may hold a number this record does not keep$/
      );
      takeLogged(
        'warn',
        /^\[LYDIA\] Responsable step release on association [0-9a-f-]{36} ignored: the claim no longer carries that token$/
      );
    });
  });
});
