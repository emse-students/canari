import { Logger } from '@nestjs/common';
import axios from 'axios';
import { internalLydiaCredentialsUrl, internalSocialRequestConfig } from './social-internal-client';
import type { LydiaProviderCredentials } from './lydia-payment-provider';

/** One Provider credential as the vault answers it (never its value). */
export interface VaultProviderStatus {
  kind: 'provider_public' | 'provider_private';
  set: boolean;
  last4: string | null;
  changedAt: string | null;
  changedBy: string | null;
  lastCheckAt: string | null;
  lastCheckResult: 'ok' | 'refused' | null;
}

/** One Business as the vault answers it (never its key). */
export interface VaultBusinessStatus {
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
  lastCheckResult: 'ok' | 'refused' | null;
  events: VaultAccountEvent[];
}

/** One journal row of a Lydia account. */
export interface VaultAccountEvent {
  /** The last time seen (a folded row: webhook or check). */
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

const TIMEOUT_MS = 10_000;

/**
 * Core-service's side of the vault: social-service holds every Lydia credential (it holds the
 * encryption secret), and this is the only code that talks to it for them. Nothing here logs a value
 * and nothing keeps one: each call reads the vault afresh, so a token an admin replaces is the next
 * call's token. A failure to reach the vault THROWS - it is not "no credentials".
 */
export class LydiaVault {
  private readonly logger = new Logger(LydiaVault.name);
  /** The vault refused the seed because a private-only row exists; cleared when a read shows a public token. */
  private seedRefusedForRow = false;

  private config() {
    return { ...internalSocialRequestConfig(), timeout: TIMEOUT_MS };
  }

  /** The Provider pair, each part null when not stored. */
  async providerPair(): Promise<LydiaProviderCredentials> {
    const { data } = await axios.get<LydiaProviderCredentials>(
      internalLydiaCredentialsUrl('provider-pair'),
      this.config()
    );
    return {
      providerToken: data?.providerToken || null,
      providerPrivateToken: data?.providerPrivateToken?.trim() || null,
    };
  }

  /**
   * The Provider pair, healed: when the vault ANSWERS that it holds no public token and the legacy
   * `LYDIA_PROVIDER_*` environment carries one, the pair is seeded (the vault decides under its lock and
   * never replaces a held row) and returned. The accusing line is logged by the ONE caller whose seed wrote.
   * A refusal because a private-only row exists is remembered (one ERROR, no re-seed per call). The decision rests on a vault answer, never on a boot
   * call: a 404 from a not-yet-rolled social-service replica or a transport failure THROWS here (it is
   * not "empty") and ends nothing, so the next read - a payment, the daily check, the admin screen -
   * asks again. Every reader of the pair goes through this one method.
   */
  async healedProviderPair(): Promise<LydiaProviderCredentials> {
    const held = await this.providerPair();
    if (held.providerToken) {
      this.seedRefusedForRow = false;
      return held;
    }
    const publicToken = process.env.LYDIA_PROVIDER_TOKEN?.trim();
    if (!publicToken || this.seedRefusedForRow) return held;
    const privateToken = process.env.LYDIA_PROVIDER_PRIVATE_TOKEN?.trim() || null;
    const written = await this.seedProviderPair(publicToken, privateToken, 'seed');
    if (written) {
      this.logger.error(
        '[LYDIA-CREDENTIALS] the vault held no Provider public token: seeded it from the legacy environment pair - paste it on Admin > Plateforme and remove the environment lines'
      );
      return { providerToken: publicToken, providerPrivateToken: privateToken };
    }
    const after = await this.providerPair();
    if (!after.providerToken) {
      // A DEFINITE answer: a row exists (a private token pasted alone) but no public one, and the
      // vault never pairs the env public token with another Provider's private one. Do not re-ask on
      // every call; an admin pasting the public token (seen by the next read) clears this.
      this.seedRefusedForRow = true;
      this.logger.error(
        '[LYDIA-CREDENTIALS] the vault holds a Provider private token but no public one, and refuses the environment seed: Lydia payments are OFF until an admin pastes the public token on Admin > Plateforme'
      );
    }
    return after;
  }

  /** Stores (replaces) a Provider credential an admin pasted. */
  async storeProvider(
    kind: VaultProviderStatus['kind'],
    value: string,
    actor: string,
    check: 'ok' | null
  ): Promise<void> {
    this.logger.debug(`[LYDIA-CREDENTIALS] storing ${kind}`);
    await axios.put(
      internalLydiaCredentialsUrl('provider'),
      { kind, value, actor, ...(check ? { check } : {}) },
      this.config()
    );
  }

  /** Seeds an EMPTY vault with the pair (both or none, never replacing); whether it was written. */
  async seedProviderPair(
    publicToken: string,
    privateToken: string | null,
    actor: string
  ): Promise<boolean> {
    this.logger.debug('[LYDIA-CREDENTIALS] seeding the Provider pair');
    const { data } = await axios.post<{ written: boolean }>(
      internalLydiaCredentialsUrl('provider-seed'),
      { publicToken, ...(privateToken ? { privateToken } : {}), actor },
      this.config()
    );
    return data?.written === true;
  }

  /** Whether an association holds the Business of this vendor token. */
  async holdsBusiness(vendorToken: string): Promise<boolean> {
    const { data } = await axios.post<{ held: boolean }>(
      internalLydiaCredentialsUrl('business-held'),
      { vendorToken },
      this.config()
    );
    return data?.held === true;
  }

  /** Claims the daily check: a claim token for ONE caller per day across restarts and instances. */
  async claimDailyCheck(): Promise<string | null> {
    const { data } = await axios.post<{ claim: string | null }>(
      internalLydiaCredentialsUrl('daily-check-claim'),
      {},
      this.config()
    );
    return typeof data?.claim === 'string' && data.claim ? data.claim : null;
  }

  /** Marks the claimed daily check completed; false when its claim was taken over meanwhile. */
  async completeDailyCheck(claim: string): Promise<boolean> {
    const { data } = await axios.post<{ completed: boolean }>(
      internalLydiaCredentialsUrl('daily-check-complete'),
      { claim },
      this.config()
    );
    return data?.completed === true;
  }

  /**
   * The key of a Business for a check, with the hash of the sealed key it was read from (to be sent
   * back with the verdict). Null when the Business holds no openable key.
   */
  async businessKeyForCheck(vendorToken: string): Promise<{ key: string; keyHash: string } | null> {
    const { data } = await axios.post<{ key: string | null; keyHash: string | null }>(
      internalLydiaCredentialsUrl('business-check-key'),
      { vendorToken },
      this.config()
    );
    return data?.key && data?.keyHash ? { key: data.key, keyHash: data.keyHash } : null;
  }

  /** Records a Provider credential's check result. */
  async recordProviderCheck(kind: VaultProviderStatus['kind'], result: 'ok' | 'refused') {
    await axios.post(
      internalLydiaCredentialsUrl('provider-check'),
      { subject: kind, result },
      this.config()
    );
  }

  /** Every credential's status. */
  async overview(): Promise<{
    provider: VaultProviderStatus[];
    businesses: VaultBusinessStatus[];
  }> {
    const { data } = await axios.get<{
      provider: VaultProviderStatus[];
      businesses: VaultBusinessStatus[];
    }>(internalLydiaCredentialsUrl('overview'), this.config());
    return { provider: data.provider ?? [], businesses: data.businesses ?? [] };
  }

  /** Replaces a Business key; social answers 404 when no single association holds the token. */
  async storeBusinessKey(vendorToken: string, key: string, actor: string): Promise<void> {
    await axios.put(
      internalLydiaCredentialsUrl('business-key'),
      { vendorToken, key, actor },
      this.config()
    );
  }

  /** The vendor tokens of every Business holding a key. */
  async businessTokens(): Promise<string[]> {
    const { data } = await axios.get<{ vendorTokens: string[] }>(
      internalLydiaCredentialsUrl('business-tokens'),
      this.config()
    );
    return data?.vendorTokens ?? [];
  }

  /** Journals a business webhook Lydia sent (social ignores tokens no account holds). */
  async recordWebhook(vendorToken: string, event: string): Promise<void> {
    await axios.post(
      internalLydiaCredentialsUrl('webhook-event'),
      { vendorToken, event },
      this.config()
    );
  }

  /**
   * Records a Business key's check result, bound to the key that was checked (`keyHash`). False
   * when the key was replaced meanwhile and the vault discarded the stale verdict.
   */
  async recordBusinessCheck(
    vendorToken: string,
    result: 'ok' | 'refused',
    keyHash: string
  ): Promise<boolean> {
    const { data } = await axios.post<{ recorded: boolean }>(
      internalLydiaCredentialsUrl('business-check'),
      { subject: vendorToken, result, keyHash },
      this.config()
    );
    return data?.recorded === true;
  }
}
