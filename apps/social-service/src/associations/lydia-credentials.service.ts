import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { Association } from './entities/association.entity';
import { LYDIA_BUSINESS_KEY_PURPOSE, lydiaBusinessKeyContext } from './associations.service';
import { HELD_BUSINESSES_SQL, lockBridge } from './lydia-account-bridge';
import { openSecret, sealSecret, SecretBoxUnavailableError } from '../common/secret-box';
import { sanitizeLog } from '../common/log.utils';
import { appendLydiaAccountEvent } from './lydia-account-events';
import { associationRefusal } from '../common/association-refusal-codes';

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

/** One journal row as the admin screen reads it. */
export interface AccountEventView {
  at: string;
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
    private readonly assoRepo: Repository<Association>
  ) {}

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

  /**
   * Seals and stores a Provider credential. `onlyIfAbsent` is the boot seed from the env pair: it
   * never replaces a row. `check` is the result of the check core ran BEFORE (null: not checkable).
   * Returns whether a row was written.
   */
  async setProvider(
    kind: LydiaProviderKind,
    value: string,
    actor: string,
    check: LydiaCheckResult | null,
    onlyIfAbsent = false
  ): Promise<boolean> {
    this.logger.log(
      `${LYDIA_CREDENTIALS_LOG_TAG} [AUDIT] ${kind} ${onlyIfAbsent ? 'seeded' : 'replaced'} by ${sanitizeLog(actor)}`
    );
    let sealed: string;
    try {
      sealed = sealSecret(LYDIA_PROVIDER_CREDENTIAL_PURPOSE, providerContext(kind), value);
    } catch (err: unknown) {
      if (err instanceof SecretBoxUnavailableError) throw this.storageUnavailable(kind);
      throw err;
    }
    const rows: unknown[] = await this.assoRepo.query(
      `INSERT INTO lydia_platform_credentials (kind, ciphertext, "changedBy", "lastCheckAt", "lastCheckResult")
       VALUES ($1, $2, $3, CASE WHEN $4::varchar IS NULL THEN NULL ELSE now() END, $4)
       ON CONFLICT (kind) DO ${
         onlyIfAbsent
           ? 'NOTHING'
           : `UPDATE SET ciphertext = EXCLUDED.ciphertext, "changedAt" = now(),
              "changedBy" = EXCLUDED."changedBy", "lastCheckAt" = EXCLUDED."lastCheckAt",
              "lastCheckResult" = EXCLUDED."lastCheckResult"`
       }
       RETURNING kind`,
      [kind, sealed, actor, check]
    );
    if (onlyIfAbsent && rows.length === 0) {
      this.logger.debug(`${LYDIA_CREDENTIALS_LOG_TAG} ${kind} already stored - seed skipped`);
    }
    return rows.length > 0;
  }

  /** Records the result of a check of a Provider credential. */
  async recordProviderCheck(kind: LydiaProviderKind, result: LydiaCheckResult): Promise<void> {
    if (result === 'refused') {
      this.logger.error(`${LYDIA_CREDENTIALS_LOG_TAG} Lydia REFUSES the stored ${kind}`);
    } else {
      this.logger.log(`${LYDIA_CREDENTIALS_LOG_TAG} ${kind} checked: ok`);
    }
    await this.assoRepo.query(
      `UPDATE lydia_platform_credentials SET "lastCheckAt" = now(), "lastCheckResult" = $2 WHERE kind = $1`,
      [kind, result]
    );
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
              s."changedAt", s."changedBy", s."lastCheckAt", s."lastCheckResult"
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
        `INSERT INTO lydia_business_key_status ("vendorToken", "changedAt", "changedBy", "lastCheckAt", "lastCheckResult")
         VALUES ($1, now(), $2, now(), 'ok')
         ON CONFLICT ("vendorToken") DO UPDATE SET "changedAt" = now(), "changedBy" = EXCLUDED."changedBy",
           "lastCheckAt" = now(), "lastCheckResult" = 'ok'`,
        [vendorToken, actor]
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

  /** Records the result of a check of a Business key; a refusal is an ERROR line. */
  async recordBusinessCheck(vendorToken: string, result: LydiaCheckResult): Promise<void> {
    if (result === 'refused') {
      this.logger.error(
        `${LYDIA_CREDENTIALS_LOG_TAG} Lydia REFUSES the key of a Business (see the admin screen)`
      );
    } else {
      this.logger.debug(`${LYDIA_CREDENTIALS_LOG_TAG} a Business key checked: ok`);
    }
    await this.assoRepo.query(
      `INSERT INTO lydia_business_key_status ("vendorToken", "lastCheckAt", "lastCheckResult")
       VALUES ($1, now(), $2)
       ON CONFLICT ("vendorToken") DO UPDATE SET "lastCheckAt" = now(), "lastCheckResult" = EXCLUDED."lastCheckResult"`,
      [vendorToken, result]
    );
    await appendLydiaAccountEvent(this.assoRepo.manager, { vendorToken, kind: 'check', result });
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

  /** The latest journal rows of every account, newest first, at most `perAccount` each. */
  async journalsByToken(perAccount = 8): Promise<Map<string, AccountEventView[]>> {
    const rows: Array<AccountEventView & { vendorToken: string; at: Date }> =
      await this.assoRepo.query(
        `SELECT * FROM (
           SELECT "vendorToken", at, kind, result, code, sentence, actor, last4,
                  row_number() OVER (PARTITION BY "vendorToken" ORDER BY at DESC, id DESC) AS rn
             FROM lydia_account_events) e WHERE rn <= $1 ORDER BY at DESC`,
        [perAccount]
      );
    const out = new Map<string, AccountEventView[]>();
    for (const r of rows) {
      const list = out.get(r.vendorToken) ?? [];
      list.push({
        at: new Date(r.at).toISOString(),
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

  /** Whether Lydia refused the key of ANY Business the association holds: the managers' alert. */
  async keyRefusedFor(associationId: string): Promise<boolean> {
    const rows: unknown[] = await this.assoRepo.query(
      `SELECT 1 FROM ${HELD_BUSINESSES_SQL} h
         JOIN lydia_business_key_status s ON s."vendorToken" = h."vendorToken"
        WHERE h."associationId" = $1 AND s."lastCheckResult" = 'refused' LIMIT 1`,
      [associationId]
    );
    return rows.length > 0;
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
