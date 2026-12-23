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
  at: string;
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

  /** Stores a Provider credential; `seedOnly` never replaces one. Answers whether a row was written. */
  async storeProvider(
    kind: VaultProviderStatus['kind'],
    value: string,
    actor: string,
    check: 'ok' | null,
    seedOnly = false
  ): Promise<boolean> {
    this.logger.debug(`[LYDIA-CREDENTIALS] storing ${kind} (seedOnly=${seedOnly})`);
    const { data } = await axios.put<{ written: boolean }>(
      internalLydiaCredentialsUrl('provider'),
      { kind, value, actor, ...(check ? { check } : {}), seedOnly },
      this.config()
    );
    return data?.written === true;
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

  /** Records a Business key's check result. */
  async recordBusinessCheck(vendorToken: string, result: 'ok' | 'refused') {
    await axios.post(
      internalLydiaCredentialsUrl('business-check'),
      { subject: vendorToken, result },
      this.config()
    );
  }
}
