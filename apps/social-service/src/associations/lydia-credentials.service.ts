import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager, Repository } from 'typeorm';
import { Association } from './entities/association.entity';
import { LYDIA_BUSINESS_KEY_PURPOSE, lydiaBusinessKeyContext } from './associations.service';
import { HELD_BUSINESSES_SQL, HELD_KEY_HASH_SQL, lockBridge } from './lydia-account-bridge';
import { createHash } from 'node:crypto';
import { openSecret, sealSecret, SecretBoxUnavailableError } from '../common/secret-box';
import { sanitizeLog } from '../common/log.utils';
import { appendLydiaAccountEvent, LYDIA_ACCOUNT_EVENT_KINDS } from './lydia-account-events';
import { associationRefusal } from '../common/association-refusal-codes';
import { PostNotificationsService } from '../posts/post-notifications.service';
import { SYSTEM_ACTOR_ID, SYSTEM_ACTOR_NAME } from '../posts/system-actor';

/** Log tag of every line of the platform's Lydia credentials vault. */
export const LYDIA_CREDENTIALS_LOG_TAG = '[LYDIA-CREDENTIALS]';

/** HKDF purpose of the Provider pair's encryption key; bump the suffix to rotate the format. */
export const LYDIA_PROVIDER_CREDENTIAL_PURPOSE = 'lydia-provider-credential/v1';

/** The two Provider credentials the platform holds. */
export type LydiaProviderKind = 'provider_public' | 'provider_private';
export const LYDIA_PROVIDER_KINDS: readonly LydiaProviderKind[] = [
  'provider_public',
  'provider_private',
];

/**
 * The bell row told to every global admin when a credential's check turns REFUSED (owner, 2026-12-23,
 * docs/wiki/decisions/2026-12-23/lydia-credentials-in-platform-admin.md). A bell row only, no push.
 */
export const LYDIA_CREDENTIAL_REFUSED_NOTICE_TYPE = 'admin_lydia_credential_refused';

/** The result of a check against Lydia that is recorded; an unreachable Lydia records nothing. */
export type LydiaCheckResult = 'ok' | 'refused';

/** What binds a sealed Provider credential to its kind (additional authenticated data). */
function providerContext(kind: LydiaProviderKind): string {
  return `platform:${kind}`;
}

/** The last four characters of a secret, the only part of it ever shown. */
export function lastFour(secret: string): string {
  return secret.length <= 4 ? '' : secret.slice(-4);
}

/** One Provider credential as the admin screen reads it (never the value). */
export interface ProviderCredentialStatus {
  kind: LydiaProviderKind;
  set: boolean;
  last4: string | null;
  changedAt: string | null;
  changedBy: string | null;
  lastCheckAt: string | null;
  lastCheckResult: LydiaCheckResult | null;
}

/** The most rows of ONE kind the screen reads per account: no kind can push another out. */
export const LYDIA_JOURNAL_ROWS_PER_KIND = 5;

/** The check of the credentials runs once per this long, across restarts and instances. */
export const LYDIA_DAILY_CHECK_PERIOD_HOURS = 24;

/** A claim of the daily check older than this is a run that died: another may take over. */
export const LYDIA_DAILY_CHECK_LEASE_HOURS = 1;

/** sha256 of a sealed key, as `lydia_business_key_status."checkedKeyHash"` stores it. */
const sealedHash = (sealed: string): string =>
  createHash('sha256').update(sealed, 'utf8').digest('hex');

/** One journal row as the admin screen reads it (a folded row carries `count` and `firstAt`). */
export interface AccountEventView {
  /** The last time seen, for a folded row. */
  at: string;
  firstAt: string;
  count: number;
  kind: string;
  result: string | null;
  code: string | null;
  sentence: string | null;
  actor: string | null;
  last4: string | null;
}

/** One Business the platform holds a key for (or should), as the admin screen reads it. */
export interface BusinessKeyStatus {
  associationId: string;
  associationName: string | null;
  vendorToken: string;
  role: 'active' | 'pending' | 'retired';
  origin: 'canari' | 'historical';
  hasKey: boolean;
  last4: string | null;
  changedAt: string | null;
  changedBy: string | null;
  lastCheckAt: string | null;
  lastCheckResult: LydiaCheckResult | null;
  /** The latest journal rows, newest first. */
  events: AccountEventView[];
}

const iso = (at: Date | string | null): string | null => (at ? new Date(at).toISOString() : null);

/**
 * THE VAULT OF EVERY LYDIA CREDENTIAL (owner, 2026-12-23, docs/wiki/decisions/2026-12-23/
 * lydia-credentials-in-platform-admin.md). Social-service holds the encryption secret, so it holds
 * the Provider pair (table `lydia_platform_credentials`) next to the Business keys it already stores,
 * and core-service reaches it through internal routes only. Nothing here calls Lydia: core checks a
 * value BEFORE it is written here, and records the result of its checks afterwards.
 *
 * No value is ever logged or returned except by {@link providerPair} and `lydiaCallbackKey`, to core.
 */
@Injectable()
export class LydiaCredentialsService {
  private readonly logger = new Logger(LydiaCredentialsService.name);

  constructor(
    @InjectRepository(Association)
    private readonly assoRepo: Repository<Association>,
    private readonly notifications: PostNotificationsService
  ) {}

  /**
   * TELLS THE GLOBAL ADMINS that a credential just turned refused, inside the transaction that
   * recorded the verdict. IDEMPOTENT FROM DURABLE STATE: the caller reads the credential's previous
   * result under a per-subject advisory lock and calls this only on a TRANSITION to `refused` (the
   * previous result was `ok` or never checked) - a daily check that finds it refused again tells
   * nobody, and a recovery followed by a new refusal tells again. The row and the verdict commit or
   * roll back together, so a verdict is never recorded without its notice. THE SUBJECT'S EARLIER
   * ROWS ARE DELETED FIRST, in the same transaction: the gate shows every row of a subject while it
   * is refused, so without it a recovery then a new refusal would show the old notice beside the new
   * one. `meta.subject` is a Provider kind or a Business vendor token (the public account identifier
   * Lydia gives, already shown on the admin screen - the key is the secret). Answers how many admins
   * got the row.
   */
  private async tellAdminsOfRefusal(
    manager: EntityManager,
    subject: string,
    postId: string
  ): Promise<number> {
    const retired: unknown[] = await manager.query(
      `DELETE FROM post_notifications WHERE type = $1 AND meta->>'subject' = $2 RETURNING id`,
      [LYDIA_CREDENTIAL_REFUSED_NOTICE_TYPE, subject]
    );
    if (retired.length > 0) {
      this.logger.debug(
        `${LYDIA_CREDENTIALS_LOG_TAG} ${retired.length} earlier refusal notice(s) of this credential retired`
      );
    }
    const admins: Array<{ id: string }> = await manager.query(
      `SELECT id FROM users WHERE admin = true`
    );
    if (admins.length === 0) {
      this.logger.warn(
        `${LYDIA_CREDENTIALS_LOG_TAG} a credential turned refused and there is no global admin to tell`
      );
      return 0;
    }
    const told = await this.notifications.createNotificationRows({
      manager,
      type: LYDIA_CREDENTIAL_REFUSED_NOTICE_TYPE,
      postId,
      actorId: SYSTEM_ACTOR_ID,
      actorName: SYSTEM_ACTOR_NAME,
      text: '',
      rows: admins.map((a) => ({ recipientId: a.id, meta: { subject } })),
    });
    this.logger.log(
      `${LYDIA_CREDENTIALS_LOG_TAG} a credential turned REFUSED: ${told} of ${admins.length} global admin(s) told by bell`
    );
    return told;
  }

  /** The decrypted Provider pair for core-service; each part null when not set or not openable. */
  async providerPair(): Promise<{
    providerToken: string | null;
    providerPrivateToken: string | null;
  }> {
    this.logger.debug(`${LYDIA_CREDENTIALS_LOG_TAG} the Provider pair is read`);
    const rows: Array<{ kind: LydiaProviderKind; ciphertext: string }> = await this.assoRepo.query(
      `SELECT kind, ciphertext FROM lydia_platform_credentials`
    );
    const open = (kind: LydiaProviderKind): string | null => {
      const row = rows.find((r) => r.kind === kind);
      if (!row) return null;
      try {
        return openSecret(LYDIA_PROVIDER_CREDENTIAL_PURPOSE, providerContext(kind), row.ciphertext);
      } catch (err: unknown) {
        if (err instanceof SecretBoxUnavailableError) throw this.storageUnavailable(kind);
        this.logger.error(
          `${LYDIA_CREDENTIALS_LOG_TAG} ${kind} does not open (${err instanceof Error ? err.name : 'unknown'})` +
            ' - an admin must paste it again'
        );
        return null;
      }
    };
    return {
      providerToken: open('provider_public'),
      providerPrivateToken: open('provider_private'),
    };
  }

  private sealProvider(kind: LydiaProviderKind, value: string): string {
    try {
      return sealSecret(LYDIA_PROVIDER_CREDENTIAL_PURPOSE, providerContext(kind), value);
    } catch (err: unknown) {
      if (err instanceof SecretBoxUnavailableError) throw this.storageUnavailable(kind);
      throw err;
    }
  }

  /**
   * Seals and stores (replaces) a Provider credential an admin pasted. `check` is the result of the
   * check core ran BEFORE (null: not checkable).
   */
  async setProvider(
    kind: LydiaProviderKind,
    value: string,
    actor: string,
    check: LydiaCheckResult | null
  ): Promise<void> {
    this.logger.log(
      `${LYDIA_CREDENTIALS_LOG_TAG} [AUDIT] ${kind} replaced by ${sanitizeLog(actor)}`
    );
    const sealed = this.sealProvider(kind, value);
    await this.assoRepo.query(
      `INSERT INTO lydia_platform_credentials (kind, ciphertext, "changedBy", "lastCheckAt", "lastCheckResult")
       VALUES ($1, $2, $3, CASE WHEN $4::varchar IS NULL THEN NULL ELSE now() END, $4)
       ON CONFLICT (kind) DO UPDATE SET ciphertext = EXCLUDED.ciphertext, "changedAt" = now(),
         "changedBy" = EXCLUDED."changedBy", "lastCheckAt" = EXCLUDED."lastCheckAt",
         "lastCheckResult" = EXCLUDED."lastCheckResult"`,
      [kind, sealed, actor, check]
    );
  }

  /**
   * The one-time seed of an EMPTY vault from the env pair: the pair is stored together or not at
   * all, and only when NO Provider row exists (so a pasted public token is never paired with the
   * env private token of another Provider). The table is locked for the decision, so two instances
   * booting together seed once. Returns whether the pair was written.
   */
  async seedProviderPair(
    publicToken: string,
    privateToken: string | null,
    actor: string
  ): Promise<boolean> {
    this.logger.debug(`${LYDIA_CREDENTIALS_LOG_TAG} a Provider pair seed is attempted`);
    const sealedPublic = this.sealProvider('provider_public', publicToken);
    const sealedPrivate = privateToken ? this.sealProvider('provider_private', privateToken) : null;
    return this.assoRepo.manager.transaction(async (manager) => {
      await manager.query(`LOCK TABLE lydia_platform_credentials IN SHARE ROW EXCLUSIVE MODE`);
      const existing: unknown[] = await manager.query(
        `SELECT 1 FROM lydia_platform_credentials LIMIT 1`
      );
      if (existing.length > 0) {
        this.logger.log(
          `${LYDIA_CREDENTIALS_LOG_TAG} [AUDIT] Provider pair seed skipped: the vault already holds one`
        );
        return false;
      }
      await manager.query(
        `INSERT INTO lydia_platform_credentials (kind, ciphertext, "changedBy") VALUES ('provider_public', $1, $2)`,
        [sealedPublic, actor]
      );
      if (sealedPrivate) {
        await manager.query(
          `INSERT INTO lydia_platform_credentials (kind, ciphertext, "changedBy") VALUES ('provider_private', $1, $2)`,
          [sealedPrivate, actor]
        );
      }
      this.logger.log(
        `${LYDIA_CREDENTIALS_LOG_TAG} [AUDIT] the Provider pair was seeded (${sanitizeLog(actor)})`
      );
      return true;
    });
  }

  /** Whether an association holds the Business `vendorToken`: core asks BEFORE it probes Lydia. */
  async holdsBusiness(vendorToken: string): Promise<boolean> {
    const rows: unknown[] = await this.assoRepo.query(
      `SELECT 1 FROM ${HELD_BUSINESSES_SQL} h WHERE h."vendorToken" = $1 LIMIT 1`,
      [vendorToken]
    );
    return rows.length > 0;
  }

  /**
   * Claims the daily check of the credentials: a claim token for ONE caller per period, else null.
   * Idempotence comes from the durable row, never a clock in a process: a check completed less than
   * a day ago, or one claimed less than a lease ago and not yet completed, refuses the claim. The
   * token (a uuid minted with the claim) is handed back at the completion, which only counts when the
   * claim is still the caller's.
   */
  async claimDailyCheck(): Promise<string | null> {
    await this.assoRepo.query(
      `INSERT INTO lydia_check_runs (id) VALUES (1) ON CONFLICT (id) DO NOTHING`
    );
    const rows: Array<{ claim: string }> = await this.assoRepo.query(
      // A CTE: an UPDATE's own result is not a plain row list through the driver.
      `WITH claimed AS (
         UPDATE lydia_check_runs SET "claimedAt" = now(), "claimToken" = gen_random_uuid()
          WHERE id = 1
            AND ("completedAt" IS NULL OR "completedAt" < now() - make_interval(hours => $1))
            AND ("claimedAt" IS NULL OR "claimedAt" <= "completedAt"
                 OR "claimedAt" < now() - make_interval(hours => $2))
          RETURNING "claimToken"::text AS claim)
       SELECT claim FROM claimed`,
      [LYDIA_DAILY_CHECK_PERIOD_HOURS, LYDIA_DAILY_CHECK_LEASE_HOURS]
    );
    this.logger.log(
      `${LYDIA_CREDENTIALS_LOG_TAG} the daily check is ${rows.length > 0 ? 'claimed' : 'not due or already running'}`
    );
    return rows[0]?.claim ?? null;
  }

  /**
   * Marks the daily check completed, only while the claim `claim` is still the row's. A run longer
   * than the lease may have been taken over by another instance: that is an ERROR line (two runs
   * overlapped) and the completion is NOT recorded under the other's claim. Returns whether it was.
   */
  async completeDailyCheck(claim: string): Promise<boolean> {
    const rows: unknown[] = await this.assoRepo.query(
      `WITH done AS (
         UPDATE lydia_check_runs SET "completedAt" = now()
          WHERE id = 1 AND "claimToken" = $1::uuid RETURNING id)
       SELECT id FROM done`,
      [claim]
    );
    if (rows.length === 0) {
      this.logger.error(
        `${LYDIA_CREDENTIALS_LOG_TAG} the daily check outlived its lease: another run took the claim over - two runs overlapped`
      );
      return false;
    }
    this.logger.log(`${LYDIA_CREDENTIALS_LOG_TAG} the daily check is completed`);
    return true;
  }

  /**
   * Records the result of a check of a Provider credential. A TRANSITION to `refused` (the previous
   * result was `ok` or none) tells the global admins once ({@link tellAdminsOfRefusal}); the previous
   * result is read under an advisory lock of this credential, in the transaction that writes the new one.
   */
  async recordProviderCheck(kind: LydiaProviderKind, result: LydiaCheckResult): Promise<void> {
    if (result === 'refused') {
      this.logger.error(`${LYDIA_CREDENTIALS_LOG_TAG} Lydia REFUSES the stored ${kind}`);
    } else {
      this.logger.log(`${LYDIA_CREDENTIALS_LOG_TAG} ${kind} checked: ok`);
    }
    await this.assoRepo.manager.transaction(async (manager) => {
      // hashtext is 32 bits: two subjects may share a lock, which only makes them wait for each other.
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`lydia-check:${kind}`]);
      const before: Array<{ previous: LydiaCheckResult | null }> = await manager.query(
        `SELECT "lastCheckResult" AS previous FROM lydia_platform_credentials WHERE kind = $1`,
        [kind]
      );
      await manager.query(
        `UPDATE lydia_platform_credentials SET "lastCheckAt" = now(), "lastCheckResult" = $2 WHERE kind = $1`,
        [kind, result]
      );
      if (result !== 'refused') return;
      if (before.length === 0) {
        this.logger.debug(
          `${LYDIA_CREDENTIALS_LOG_TAG} ${kind} is not stored: its check is recorded nowhere and nobody is told`
        );
        return;
      }
      if (before[0].previous === 'refused') {
        this.logger.debug(
          `${LYDIA_CREDENTIALS_LOG_TAG} ${kind} was already refused - the admins are not told again`
        );
        return;
      }
      await this.tellAdminsOfRefusal(manager, kind, kind);
    });
  }

  /** The Provider credentials as the admin screen draws them. */
  async providerStatuses(): Promise<ProviderCredentialStatus[]> {
    const rows: Array<{
      kind: LydiaProviderKind;
      ciphertext: string;
      changedAt: Date;
      changedBy: string;
      lastCheckAt: Date | null;
      lastCheckResult: LydiaCheckResult | null;
    }> = await this.assoRepo.query(`SELECT * FROM lydia_platform_credentials`);
    return LYDIA_PROVIDER_KINDS.map((kind) => {
      const row = rows.find((r) => r.kind === kind);
      if (!row) {
        return {
          kind,
          set: false,
          last4: null,
          changedAt: null,
          changedBy: null,
          lastCheckAt: null,
          lastCheckResult: null,
        };
      }
      let last4: string | null = null;
      try {
        last4 = lastFour(
          openSecret(LYDIA_PROVIDER_CREDENTIAL_PURPOSE, providerContext(kind), row.ciphertext)
        );
      } catch {
        this.logger.error(
          `${LYDIA_CREDENTIALS_LOG_TAG} ${kind} does not open - shown without its end`
        );
      }
      return {
        kind,
        set: true,
        last4,
        changedAt: iso(row.changedAt),
        changedBy: row.changedBy,
        lastCheckAt: iso(row.lastCheckAt),
        lastCheckResult: row.lastCheckResult,
      };
    });
  }

  /** Every Business the platform holds (active, pending, retired), with its key status. */
  async businessStatuses(): Promise<BusinessKeyStatus[]> {
    const rows: Array<{
      associationId: string;
      name: string | null;
      vendorToken: string;
      sealed: string | null;
      role: BusinessKeyStatus['role'];
      historicalToken: string | null;
      changedAt: Date | null;
      changedBy: string | null;
      lastCheckAt: Date | null;
      lastCheckResult: LydiaCheckResult | null;
    }> = await this.assoRepo.query(
      `SELECT h."associationId", a.name, h."vendorToken", h.sealed, h.role,
              b."historicalVendorToken" AS "historicalToken",
              s."changedAt", s."changedBy",
              CASE WHEN s."checkedKeyHash" = ${HELD_KEY_HASH_SQL} THEN s."lastCheckAt" END AS "lastCheckAt",
              CASE WHEN s."checkedKeyHash" = ${HELD_KEY_HASH_SQL} THEN s."lastCheckResult" END AS "lastCheckResult"
         FROM ${HELD_BUSINESSES_SQL} h
         JOIN associations a ON a.id = h."associationId"
         LEFT JOIN lydia_account_bridges b ON b."associationId" = h."associationId"
         LEFT JOIN lydia_business_key_status s ON s."vendorToken" = h."vendorToken"
        ORDER BY a.name, h.role`
    );
    const journals = await this.journalsByToken();
    return rows.map((r) => {
      let last4: string | null = null;
      if (r.sealed) {
        try {
          last4 = lastFour(
            openSecret(
              LYDIA_BUSINESS_KEY_PURPOSE,
              lydiaBusinessKeyContext(r.associationId, r.vendorToken),
              r.sealed
            )
          );
        } catch {
          this.logger.error(
            `${LYDIA_CREDENTIALS_LOG_TAG} the key of a Business of ${sanitizeLog(r.associationId)} does not open`
          );
        }
      }
      return {
        associationId: r.associationId,
        associationName: r.name,
        vendorToken: r.vendorToken,
        role: r.role,
        origin: r.historicalToken === r.vendorToken ? 'historical' : 'canari',
        hasKey: r.sealed !== null,
        last4,
        changedAt: iso(r.changedAt),
        changedBy: r.changedBy,
        lastCheckAt: iso(r.lastCheckAt),
        lastCheckResult: r.lastCheckResult,
        events: journals.get(r.vendorToken) ?? [],
      } satisfies BusinessKeyStatus;
    });
  }

  /**
   * Replaces the key of the Business `vendorToken` (core checked it against Lydia first). The key
   * goes where it lives: the association's column for its active Business, the bridge's standby
   * column otherwise - both under the association row's lock, the bridge locked after it (the order
   * of every bridge transition). Throws 404 when no association holds that token.
   */
  async setBusinessKey(vendorToken: string, key: string, actor: string): Promise<void> {
    this.logger.log(
      `${LYDIA_CREDENTIALS_LOG_TAG} [AUDIT] a Business key is replaced by ${sanitizeLog(actor)}`
    );
    const holders: Array<{ id: string; role: BusinessKeyStatus['role'] }> =
      await this.assoRepo.query(
        `SELECT h."associationId" AS id, h.role FROM ${HELD_BUSINESSES_SQL} h WHERE h."vendorToken" = $1`,
        [vendorToken]
      );
    if (holders.length !== 1) {
      this.logger.warn(
        `${LYDIA_CREDENTIALS_LOG_TAG} key replace refused: ${holders.length} holder(s) of that vendor token`
      );
      throw new NotFoundException(associationRefusal('LYDIA_BUSINESS_NOT_FOUND'));
    }
    const associationId = holders[0].id;
    let sealed: string;
    try {
      sealed = sealSecret(
        LYDIA_BUSINESS_KEY_PURPOSE,
        lydiaBusinessKeyContext(associationId, vendorToken),
        key
      );
    } catch (err: unknown) {
      if (err instanceof SecretBoxUnavailableError) throw this.storageUnavailable('business key');
      throw err;
    }
    await this.assoRepo.manager.transaction(async (manager) => {
      await manager.query(`SELECT id FROM associations WHERE id = $1 FOR UPDATE`, [associationId]);
      const bridge = await lockBridge(manager, associationId);
      const standbyToken = bridge
        ? bridge.state === 'historical'
          ? bridge.enrolledVendorToken
          : bridge.historicalVendorToken
        : null;
      if (standbyToken === vendorToken) {
        await manager.query(
          `UPDATE lydia_account_bridges SET "standbyKeyCiphertext" = $2 WHERE "associationId" = $1`,
          [associationId, sealed]
        );
      } else {
        const done: unknown[] = await manager.query(
          `UPDATE associations SET "lydiaBusinessKeyCiphertext" = $3
            WHERE id = $1 AND "lydiaAccountId" = $2 RETURNING id`,
          [associationId, vendorToken, sealed]
        );
        if (done.length === 0) {
          throw new NotFoundException(associationRefusal('LYDIA_BUSINESS_NOT_FOUND'));
        }
      }
      await manager.query(
        `INSERT INTO lydia_business_key_status ("vendorToken", "changedAt", "changedBy", "lastCheckAt", "lastCheckResult", "checkedKeyHash")
         VALUES ($1, now(), $2, now(), 'ok', $3)
         ON CONFLICT ("vendorToken") DO UPDATE SET "changedAt" = now(), "changedBy" = EXCLUDED."changedBy",
           "lastCheckAt" = now(), "lastCheckResult" = 'ok', "checkedKeyHash" = EXCLUDED."checkedKeyHash"`,
        [vendorToken, actor, sealedHash(sealed)]
      );
      await appendLydiaAccountEvent(manager, {
        vendorToken,
        associationId,
        kind: 'key-changed',
        actor: actor.slice(0, 64),
        last4: lastFour(key),
      });
    });
  }

  /** The vendor tokens of every Business holding a key: the daily check runs over all of them. */
  async businessesToCheck(): Promise<string[]> {
    const rows: Array<{ vendorToken: string }> = await this.assoRepo.query(
      `SELECT h."vendorToken" FROM ${HELD_BUSINESSES_SQL} h WHERE h.sealed IS NOT NULL`
    );
    return rows.map((r) => r.vendorToken);
  }

  /**
   * The decrypted key of a Business for a check, WITH the hash of the sealed key it was read from:
   * core sends the hash back with the verdict, so a verdict is only ever recorded for the key that
   * was checked. Null when no association holds the token, it holds no key, or the key does not open.
   * Never logged.
   */
  async businessKeyForCheck(vendorToken: string): Promise<{ key: string; keyHash: string } | null> {
    const rows: Array<{ associationId: string; sealed: string | null }> = await this.assoRepo.query(
      `SELECT h."associationId", h.sealed FROM ${HELD_BUSINESSES_SQL} h WHERE h."vendorToken" = $1 LIMIT 1`,
      [vendorToken]
    );
    const row = rows[0];
    if (!row?.sealed) return null;
    try {
      const key = openSecret(
        LYDIA_BUSINESS_KEY_PURPOSE,
        lydiaBusinessKeyContext(row.associationId, vendorToken),
        row.sealed
      );
      return { key, keyHash: sealedHash(row.sealed) };
    } catch (err: unknown) {
      if (err instanceof SecretBoxUnavailableError) throw this.storageUnavailable('business key');
      this.logger.error(
        `${LYDIA_CREDENTIALS_LOG_TAG} the key of a Business of ${sanitizeLog(row.associationId)} does not open - not checked`
      );
      return null;
    }
  }

  /**
   * Records the result of a check of a Business key, bound to the key that was CHECKED: it is
   * written only while the current sealed key still has the hash `keyHash` the check ran on. A key
   * replaced meanwhile makes the verdict stale: it is discarded with an ERROR line (the next check
   * speaks for the new key), and nothing of the new key's status changes.
   * Returns whether it was recorded. A refusal is an ERROR line.
   */
  async recordBusinessCheck(
    vendorToken: string,
    result: LydiaCheckResult,
    keyHash: string
  ): Promise<boolean> {
    // Under the association row's lock, FOR SHARE: a key replace (`setBusinessKey`, which holds it
    // FOR UPDATE until it commits, then writes the key and its status) is either fully before this
    // write - the hash below is re-read after it, and the stale verdict is refused - or fully after
    // it. Without the lock a READ COMMITTED snapshot would still show the old key while the write
    // waited on the replace's status row, and would then overwrite it.
    const recorded = await this.assoRepo.manager.transaction(async (manager) => {
      const holders: Array<{ id: string }> = await manager.query(
        `SELECT h."associationId" AS id FROM ${HELD_BUSINESSES_SQL} h WHERE h."vendorToken" = $1 LIMIT 1`,
        [vendorToken]
      );
      if (holders.length === 0) return false;
      await manager.query(`SELECT id FROM associations WHERE id = $1 FOR SHARE`, [holders[0].id]);
      // Serializes the checks of ONE Business, so the previous result read below is the one this
      // write replaces and two checks never both see a transition.
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `lydia-check:${vendorToken}`,
      ]);
      const before: Array<{ previous: LydiaCheckResult | null }> = await manager.query(
        `SELECT "lastCheckResult" AS previous FROM lydia_business_key_status WHERE "vendorToken" = $1`,
        [vendorToken]
      );
      const rows: unknown[] = await manager.query(
        `WITH written AS (
           INSERT INTO lydia_business_key_status ("vendorToken", "lastCheckAt", "lastCheckResult", "checkedKeyHash")
           SELECT $1::varchar, now(), $2::varchar, $3::varchar FROM ${HELD_BUSINESSES_SQL} h
            WHERE h."vendorToken" = $1 AND h.sealed IS NOT NULL AND ${HELD_KEY_HASH_SQL} = $3 LIMIT 1
           ON CONFLICT ("vendorToken") DO UPDATE SET "lastCheckAt" = now(),
             "lastCheckResult" = EXCLUDED."lastCheckResult", "checkedKeyHash" = EXCLUDED."checkedKeyHash"
           RETURNING "vendorToken")
         SELECT "vendorToken" FROM written`,
        [vendorToken, result, keyHash]
      );
      if (rows.length === 0) return false;
      await appendLydiaAccountEvent(manager, { vendorToken, kind: 'check', result });
      if (result === 'refused') {
        if (before[0]?.previous === 'refused') {
          this.logger.debug(
            `${LYDIA_CREDENTIALS_LOG_TAG} a Business key was already refused - the admins are not told again`
          );
        } else {
          await this.tellAdminsOfRefusal(manager, vendorToken, holders[0].id);
        }
      }
      return true;
    });
    if (!recorded) {
      this.logger.error(
        `${LYDIA_CREDENTIALS_LOG_TAG} a check verdict was discarded: the key it ran on is no longer the key held for that Business (replaced, removed or moved)`
      );
      return false;
    }
    if (result === 'refused') {
      this.logger.error(
        `${LYDIA_CREDENTIALS_LOG_TAG} Lydia REFUSES the key of a Business (see the admin screen)`
      );
    } else {
      this.logger.debug(`${LYDIA_CREDENTIALS_LOG_TAG} a Business key checked: ok`);
    }
    return true;
  }

  /**
   * Journals a business webhook Lydia sent (unsigned, so `signed` is never claimed). Only for a
   * vendor token an association holds or is enrolling: the route is public upstream, and a forger
   * must not grow the table.
   */
  async recordWebhook(vendorToken: string, event: string): Promise<boolean> {
    const rows: unknown[] = await this.assoRepo.query(
      `SELECT 1 FROM ${HELD_BUSINESSES_SQL} h WHERE h."vendorToken" = $1
       UNION ALL SELECT 1 FROM associations WHERE "lydiaEnrolmentVendorToken" = $1 LIMIT 1`,
      [vendorToken]
    );
    if (rows.length === 0) {
      this.logger.debug(
        `${LYDIA_CREDENTIALS_LOG_TAG} a webhook for no account of ours - not journaled`
      );
      return false;
    }
    await appendLydiaAccountEvent(this.assoRepo.manager, {
      vendorToken,
      kind: 'webhook',
      result: event.slice(0, 40),
    });
    return true;
  }

  /**
   * The journal of every held account, newest first: at most {@link LYDIA_JOURNAL_ROWS_PER_KIND}
   * rows of EACH kind, read per (account, kind) through the `(vendorToken, kind, at DESC)` index. A
   * kind that is plentiful therefore never evicts another from the screen, and the read is bounded
   * by accounts x kinds, never by the size of the table.
   */
  async journalsByToken(): Promise<Map<string, AccountEventView[]>> {
    const rows: Array<{
      vendorToken: string;
      at: Date;
      firstAt: Date;
      count: number;
      kind: string;
      result: string | null;
      code: string | null;
      sentence: string | null;
      actor: string | null;
      last4: string | null;
    }> = await this.assoRepo.query(
      `SELECT e."vendorToken", e.at, e."firstAt", e.count, e.kind, e.result, e.code, e.sentence, e.actor, e.last4
         FROM (SELECT DISTINCT h."vendorToken" FROM ${HELD_BUSINESSES_SQL} h) t
         CROSS JOIN unnest($2::text[]) AS k(kind)
         CROSS JOIN LATERAL (
           SELECT * FROM lydia_account_events x
            WHERE x."vendorToken" = t."vendorToken" AND x.kind = k.kind
            ORDER BY x.at DESC, x.id DESC LIMIT $1) e
        ORDER BY e.at DESC`,
      [LYDIA_JOURNAL_ROWS_PER_KIND, [...LYDIA_ACCOUNT_EVENT_KINDS]]
    );
    const out = new Map<string, AccountEventView[]>();
    for (const r of rows) {
      const list = out.get(r.vendorToken) ?? [];
      list.push({
        at: new Date(r.at).toISOString(),
        firstAt: new Date(r.firstAt).toISOString(),
        count: Number(r.count),
        kind: r.kind,
        result: r.result,
        code: r.code,
        sentence: r.sentence,
        actor: r.actor,
        last4: r.last4,
      });
      out.set(r.vendorToken, list);
    }
    return out;
  }

  private storageUnavailable(what: string): ServiceUnavailableException {
    this.logger.error(
      `${LYDIA_CREDENTIALS_LOG_TAG} ${what}: LYDIA_KEY_ENCRYPTION_SECRET is not configured`
    );
    return new ServiceUnavailableException(
      associationRefusal('BUSINESS_KEY_STORAGE_NOT_CONFIGURED')
    );
  }
}
