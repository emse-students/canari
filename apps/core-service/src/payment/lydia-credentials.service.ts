import {
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { PaymentService } from './payment.service';
import type { LydiaProbeResult } from './lydia-payment-provider';
import type { VaultAccountEvent, VaultBusinessStatus } from './lydia-vault';

const TAG = '[LYDIA-CREDENTIALS]';

/** The typed 422 of a refused paste; the previous value is kept. */
export const LYDIA_CREDENTIAL_REFUSED = 'LYDIA_CREDENTIAL_REFUSED';

/** Why a pasted value was not taken (the screen words each). */
export type LydiaCredentialRefusal =
  | 'empty'
  | 'unknown'
  | 'key-mismatch'
  | 'unreachable'
  | 'storage-unavailable';

/** A 422 naming the reason; nothing was stored. */
function refused(reason: LydiaCredentialRefusal): HttpException {
  return new HttpException({ code: LYDIA_CREDENTIAL_REFUSED, reason }, 422);
}

/** A Provider credential as the admin screen reads it (the contract of the frontend client). */
export interface ProviderCredentialView {
  kind: 'public' | 'private';
  set: boolean;
  last4: string | null;
  changedAt: string | null;
  changedByName: string | null;
  lastCheckAt: string | null;
  lastCheckResult: 'ok' | 'refused' | null;
  /** False for the private token: Lydia offers no test without an effect. */
  verifiable: boolean;
}

/** A Business key as the admin screen reads it. */
/** One journal row of an account, the actor named. */
export interface AccountEventView extends Omit<VaultAccountEvent, 'actor'> {
  actorName: string | null;
}

export interface BusinessKeyView extends Omit<VaultBusinessStatus, 'changedBy' | 'events'> {
  changedByName: string | null;
  /** The latest facts of the account, newest first (webhooks, refusals, validations, checks, key changes). */
  events: AccountEventView[];
}

/**
 * What a check of one credential concluded: Lydia's answer, or `superseded` when the vault
 * discarded the verdict because the key it ran on is no longer the held key (replaced meanwhile).
 */
export type LydiaCheckOutcome = LydiaProbeResult | 'superseded';

/** The counts of a "check everything" run, shown after the button. */
export interface LydiaCheckTally {
  ok: number;
  refused: number;
  /** Lydia gave no answer to conclude on. */
  skipped: number;
  /** Verdicts discarded because the key changed while Lydia was asked. */
  superseded: number;
}

/** The whole screen. */
export interface LydiaCredentialsOverview {
  /** Present on the answer of "check everything" only. */
  checkTally?: LydiaCheckTally;
  environment: 'production' | 'homologation';
  provider: { public: ProviderCredentialView; private: ProviderCredentialView };
  businesses: BusinessKeyView[];
}

/**
 * The daily check is POLLED at this rhythm after the process is up for a while, and runs only when
 * the vault's durable claim says a day passed since the last one (never from a clock of this
 * process: every restart and every instance asks the same row).
 */
const FIRST_CHECK_DELAY_MS = 2 * 60_000;
const CHECK_POLL_INTERVAL_MS = 6 * 60 * 60_000;
/** A callback that fails to verify triggers one re-check of its Business, at most this often. */
const RECHECK_MIN_GAP_MS = 5 * 60_000;

/**
 * EVERY LYDIA CREDENTIAL, MANAGED BY THE PLATFORM ADMINS (owner, 2026-12-23,
 * docs/wiki/decisions/2026-12-23/lydia-credentials-in-platform-admin.md): the Provider pair and the
 * Business key of every association's account, checked against Lydia BEFORE they are taken (a refused
 * value is stored nowhere and the previous one stays), shown masked, and re-checked daily.
 *
 * The values live in social-service's vault; this orchestrates the checks (it holds the Lydia
 * client) and the screen's reads. No value is ever logged.
 */
@Injectable()
export class LydiaCredentialsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(LydiaCredentialsService.name);
  private timers: NodeJS.Timeout[] = [];
  private readonly lastRecheck = new Map<string, number>();

  constructor(
    private readonly payments: PaymentService,
    @InjectRepository(User) private readonly users: Repository<User>
  ) {}

  /**
   * First start: an early attempt to move the env pair into the vault when it holds none (a row is
   * never replaced; a boot that loses the deploy race to the old social-service replica ends
   * nothing: every later read of the pair seeds, see `LydiaVault.healedProviderPair`), then starts the
   * daily check. The env read is kept, conditional and loud, until both
   * estates show the pair as set (see {@link seedFromEnv}).
   */
  onApplicationBootstrap(): void {
    if (process.env.JEST_WORKER_ID !== undefined) return;
    void this.seedFromEnv();
    const first = setTimeout(() => void this.dailyCheck(), FIRST_CHECK_DELAY_MS);
    const every = setInterval(() => void this.dailyCheck(), CHECK_POLL_INTERVAL_MS);
    first.unref?.();
    every.unref?.();
    this.timers = [first, every];
  }

  onModuleDestroy(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  /**
   * The one-shot move of the env pair into an EMPTY vault: the pair goes in together or not at all,
   * and never beside a row an admin already pasted (the vault decides, under a lock). Never throws.
   *
   * THE ENV READ IS KEPT, AND SAYS SO, until both estates show the pair as "set" on the screen: what
   * it does is decided by a fact the server knows - whether the vault holds a Provider public token
   * - and each case is LOGGED, never silent. Vault holds one and the env still carries one: WARN,
   * the env is read by nothing and its lines can go. Vault empty and env carries one: ERROR, this
   * legacy seed is the only reason payments work. Vault empty and no env: ERROR, payments are off
   * until an admin pastes the pair on Admin > Plateforme > Paiements > Identifiants.
   */
  async seedFromEnv(): Promise<void> {
    this.logger.log(`${TAG} seeding the vault from the environment pair if it holds none`);
    const publicToken = process.env.LYDIA_PROVIDER_TOKEN?.trim();
    const privateToken = process.env.LYDIA_PROVIDER_PRIVATE_TOKEN?.trim() || null;
    let held: boolean;
    try {
      held = !!(await this.payments.vault.providerPair()).providerToken;
    } catch (err: unknown) {
      this.logger.warn(
        `${TAG} the vault could not say whether it holds the Provider pair at boot (${describe(err)}) - the next read of the pair seeds it`
      );
      return;
    }
    if (held) {
      if (publicToken || privateToken) {
        this.logger.warn(
          `${TAG} the vault holds the Provider pair: the LYDIA_PROVIDER_* environment values are read by nothing - remove them (docs/wiki/backlog.d/lydia-credentials-follow-up.md)`
        );
      }
      return;
    }
    if (!publicToken) {
      this.logger.error(
        `${TAG} the vault holds no Provider public token and the environment carries none - Lydia payments are OFF until an admin pastes the pair on Admin > Plateforme`
      );
      return;
    }
    try {
      await this.payments.vault.healedProviderPair();
    } catch (err: unknown) {
      this.logger.error(
        `${TAG} seeding the Provider pair failed (${describe(err)}) - the next read of the pair tries again`
      );
    }
  }

  /** The screen reads the vault: an env pair still waiting is seeded by that read; a failure only logs. */
  private async healPair(): Promise<void> {
    try {
      await this.payments.vault.healedProviderPair();
    } catch (err: unknown) {
      this.logger.warn(
        `${TAG} the Provider pair could not be read to heal the vault (${describe(err)})`
      );
    }
  }

  /** The screen's whole read. */
  async overview(): Promise<LydiaCredentialsOverview> {
    await this.healPair();
    const { provider, businesses } = await this.payments.vault.overview();
    const names = await this.namesOf([
      ...provider.map((p) => p.changedBy),
      ...businesses.map((b) => b.changedBy),
      ...businesses.flatMap((b) => b.events.map((e) => e.actor)),
    ]);
    const nameOf = (id: string | null) =>
      id ? (id === 'seed' ? 'seed' : (names.get(id) ?? null)) : null;
    const view = (kind: 'public' | 'private'): ProviderCredentialView => {
      const row = provider.find((p) => p.kind === `provider_${kind}`);
      return {
        kind,
        set: row?.set ?? false,
        last4: row?.last4 ?? null,
        changedAt: row?.changedAt ?? null,
        changedByName: nameOf(row?.changedBy ?? null),
        lastCheckAt: row?.lastCheckAt ?? null,
        lastCheckResult: row?.lastCheckResult ?? null,
        verifiable: kind === 'public',
      };
    };
    return {
      environment: this.payments.lydia.environment(),
      provider: { public: view('public'), private: view('private') },
      businesses: businesses.map(({ changedBy, events, ...rest }) => ({
        ...rest,
        changedByName: nameOf(changedBy),
        events: events.map(({ actor, ...e }) => ({ ...e, actorName: nameOf(actor) })),
      })),
    };
  }

  /**
   * Replaces a Provider credential. The PUBLIC token is checked first (a token Lydia does not know in
   * this environment is refused, nothing stored); the PRIVATE one cannot be checked without a side
   * effect (docs/wiki/lydia-api.md), so it is taken as pasted and proves itself at its first use.
   */
  async setProvider(
    kind: 'public' | 'private',
    raw: unknown,
    actor: string
  ): Promise<ProviderCredentialView> {
    const value = typeof raw === 'string' ? raw.trim() : '';
    this.logger.log(`${TAG} [AUDIT] ${actor.slice(0, 8)} pastes the Provider ${kind} token`);
    if (!value) throw refused('empty');
    if (kind === 'public') {
      const probe = await this.payments.lydia.probeProviderPublicToken(value);
      if (probe === 'refused') {
        this.logger.warn(
          `${TAG} the pasted Provider public token is unknown to Lydia here - refused`
        );
        throw refused('unknown');
      }
      if (probe === 'unreachable') throw refused('unreachable');
    }
    await this.store(() =>
      this.payments.vault.storeProvider(
        `provider_${kind}`,
        value,
        actor,
        kind === 'public' ? 'ok' : null
      )
    );
    const view = (await this.overview()).provider[kind];
    return view;
  }

  /** Replaces the key of a Business after `auth/vendortoken` confirms it pairs with the Business. */
  async setBusinessKey(vendorToken: string, raw: unknown, actor: string): Promise<BusinessKeyView> {
    const key = typeof raw === 'string' ? raw.trim() : '';
    this.logger.log(`${TAG} [AUDIT] ${actor.slice(0, 8)} pastes a Business key`);
    if (!key) throw refused('empty');
    // Ours first: a vendor token no association holds is a 404 BEFORE Lydia is asked anything.
    if (!(await this.holds(vendorToken))) {
      this.logger.warn(`${TAG} a Business key was pasted for a vendor token no association holds`);
      throw new NotFoundException({ code: 'LYDIA_BUSINESS_NOT_FOUND' });
    }
    const probe = await this.payments.lydia.probeBusinessKey(vendorToken, key);
    if (probe === 'refused') {
      this.logger.warn(`${TAG} the pasted Business key does not pair with its Business - refused`);
      throw refused('key-mismatch');
    }
    if (probe === 'unreachable') throw refused('unreachable');
    await this.store(async () => {
      try {
        await this.payments.vault.storeBusinessKey(vendorToken, key, actor);
      } catch (err: unknown) {
        if ((err as { response?: { status?: number } })?.response?.status === 404) {
          throw new NotFoundException({ code: 'LYDIA_BUSINESS_NOT_FOUND' });
        }
        throw err;
      }
    });
    const row = (await this.overview()).businesses.find((b) => b.vendorToken === vendorToken);
    if (!row) throw new NotFoundException({ code: 'LYDIA_BUSINESS_NOT_FOUND' });
    return row;
  }

  /** Whether an association holds the Business; a vault that cannot answer is the typed refusal. */
  private async holds(vendorToken: string): Promise<boolean> {
    try {
      return await this.payments.vault.holdsBusiness(vendorToken);
    } catch (err: unknown) {
      this.logger.error(
        `${TAG} the vault could not say whether a Business is held (${describe(err)})`
      );
      throw refused('unreachable');
    }
  }

  /** Runs a vault write; a vault that cannot store (no secret) is the typed refusal, not a 500. */
  private async store(write: () => Promise<unknown>): Promise<void> {
    try {
      await write();
    } catch (err: unknown) {
      if (err instanceof HttpException) throw err;
      const status = (err as { response?: { status?: number } })?.response?.status;
      this.logger.error(`${TAG} the vault refused the write (${describe(err)})`);
      throw refused(status === 503 ? 'storage-unavailable' : 'unreachable');
    }
  }

  /**
   * Checks every stored credential against Lydia and records each result: the Provider public token
   * and the key of EVERY Business the platform holds one for (active, pending and historical). An
   * unreachable Lydia concludes nothing and records nothing. Returns the counts, for the log and the
   * screen's button.
   */
  async checkAll(): Promise<LydiaCheckTally> {
    this.logger.log(`${TAG} checking every stored Lydia credential`);
    const tally: LydiaCheckTally = { ok: 0, refused: 0, skipped: 0, superseded: 0 };
    const count = (r: LydiaCheckOutcome) => {
      if (r === 'ok') tally.ok++;
      else if (r === 'refused') tally.refused++;
      else if (r === 'superseded') tally.superseded++;
      else tally.skipped++;
    };
    try {
      const { providerToken } = await this.payments.vault.healedProviderPair();
      if (providerToken) {
        const r = await this.payments.lydia.probeProviderPublicToken(providerToken);
        count(r);
        if (r !== 'unreachable')
          await this.payments.vault.recordProviderCheck('provider_public', r);
      }
    } catch (err: unknown) {
      tally.skipped++;
      this.logger.error(`${TAG} the Provider public token could not be checked: ${describe(err)}`);
    }
    let tokens: string[] = [];
    try {
      tokens = await this.payments.vault.businessTokens();
    } catch (err: unknown) {
      this.logger.error(
        `${TAG} the Business list could not be read - none checked: ${describe(err)}`
      );
    }
    for (const vendorToken of tokens) {
      count(await this.checkBusiness(vendorToken));
    }
    const line = `${TAG} check done: ${tally.ok} ok, ${tally.refused} refused, ${tally.skipped} not concluded, ${tally.superseded} superseded`;
    if (tally.refused > 0) this.logger.error(`${line} - see Admin > Plateforme`);
    else this.logger.log(line);
    return tally;
  }

  /** One Business's key against Lydia, the result recorded; never throws. */
  async checkBusiness(vendorToken: string): Promise<LydiaCheckOutcome> {
    try {
      const found = await this.payments.vault.businessKeyForCheck(vendorToken);
      if (!found) {
        this.logger.warn(`${TAG} a Business holds no openable key - not checked`);
        return 'unreachable';
      }
      const result = await this.payments.lydia.probeBusinessKey(vendorToken, found.key);
      // The verdict goes back with the hash of the key it was run on: a key replaced while Lydia
      // answered makes it stale, and the vault discards it.
      if (result !== 'unreachable') {
        const recorded = await this.payments.vault.recordBusinessCheck(
          vendorToken,
          result,
          found.keyHash
        );
        if (!recorded) return 'superseded';
      }
      return result;
    } catch (err: unknown) {
      this.logger.error(`${TAG} a Business key could not be checked: ${describe(err)}`);
      return 'unreachable';
    }
  }

  /**
   * A callback of this Business failed its signature: re-check its key now, so the association's alert
   * rests on Lydia's own answer and not on a callback anyone could forge. At most once per few
   * minutes per Business (a load limit on calls to Lydia, nothing more).
   */
  async recheckAfterBadCallback(vendorToken: string): Promise<void> {
    const now = Date.now();
    const last = this.lastRecheck.get(vendorToken) ?? 0;
    if (now - last < RECHECK_MIN_GAP_MS) {
      this.logger.debug(`${TAG} a bad callback re-check was run recently - skipped`);
      return;
    }
    this.lastRecheck.set(vendorToken, now);
    this.logger.warn(`${TAG} a callback failed its signature - re-checking that Business's key`);
    await this.checkBusiness(vendorToken);
  }

  /**
   * The scheduled check: runs when the vault's durable claim is won (once per day across restarts
   * and instances) and completes it afterwards. A claim that cannot be read skips the run - it is
   * logged, and the next poll asks again. The screen's button calls `checkAll` directly, ungated.
   */
  async dailyCheck(): Promise<void> {
    try {
      const claim = await this.payments.vault.claimDailyCheck();
      if (!claim) {
        this.logger.debug(`${TAG} the daily check is not due, or another instance runs it`);
        return;
      }
      const tally = await this.checkAll();
      if (tally.ok + tally.refused === 0 && tally.skipped > 0) {
        // Nothing concluded (Lydia or the vault out of reach): the claim lapses with its lease.
        this.logger.warn(`${TAG} the daily check concluded nothing - it will be claimed again`);
        return;
      }
      // A completion refused because the claim was taken over is logged by the vault (ONE line).
      await this.payments.vault.completeDailyCheck(claim);
    } catch (err: unknown) {
      this.logger.error(
        `${TAG} the daily check failed - credentials unwatched today: ${describe(err)}`
      );
    }
  }

  private async namesOf(ids: Array<string | null>): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((i): i is string => !!i && i !== 'seed'))];
    if (wanted.length === 0) return new Map();
    const rows = await this.users.find({
      where: { id: In(wanted) },
      select: { id: true, displayName: true, firstName: true, lastName: true },
    });
    return new Map(
      rows.map((u) => [
        u.id,
        u.displayName || [u.firstName, u.lastName].filter(Boolean).join(' ') || u.id.slice(0, 8),
      ])
    );
  }
}

/** A log-safe sentence for an error: its message or HTTP status, never a body. */
function describe(err: unknown): string {
  const status = (err as { response?: { status?: number } })?.response?.status;
  return status ? `HTTP ${status}` : err instanceof Error ? err.message : String(err);
}
