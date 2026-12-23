import { readJsonBody } from '$lib/utils/readJsonBody';
import { apiFetch } from '$lib/utils/apiFetch';
import { coreUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';
import { m } from '$lib/paraglide/messages';

/**
 * Every Lydia credential of the platform as the admin screen reads and writes them
 * (`/api/users/admin/platform/lydia-credentials`, core-service). The shapes copy core's. A stored
 * secret is NEVER read back: the server answers its last four characters, when and by whom it was
 * changed, and the result of the last check against Lydia. No function here logs a pasted value.
 */

export type LydiaCheckResult = 'ok' | 'refused';

/** One of the two platform (Provider) tokens. */
export interface LydiaProviderCredentialStatus {
  kind: 'public' | 'private';
  set: boolean;
  last4: string | null;
  changedAt: string | null;
  changedByName: string | null;
  lastCheckAt: string | null;
  lastCheckResult: LydiaCheckResult | null;
  /** False for the private token: Lydia offers no side-effect-free test of it. */
  verifiable: boolean;
}

/** One fact of an account's journal (core-service `AccountEventView`): never a secret value. */
export interface LydiaAccountEvent {
  /** The last time seen: webhooks and checks are FOLDED, one row per kind and result with a count. */
  at: string;
  firstAt: string;
  count: number;
  kind:
    | 'webhook'
    | 'readiness-ready'
    | 'readiness-refused'
    | 'manual-validation'
    | 'check'
    | 'key-changed'
    | string;
  result: string | null;
  code: string | null;
  sentence: string | null;
  actorName: string | null;
  last4: string | null;
}

/**
 * One journal line in plain words, for the admin who must tell whether Lydia said "validated" and
 * payments are refused anyway. The date is drawn beside it by the caller.
 */
export function describeLydiaEvent(e: LydiaAccountEvent): string {
  const text = describeLydiaFact(e);
  return e.count > 1 ? m.admin_lydia_cred_event_repeated({ text, count: e.count }) : text;
}

function describeLydiaFact(e: LydiaAccountEvent): string {
  switch (e.kind) {
    case 'webhook':
      return e.result === 'BUSINESS_VALIDATED'
        ? m.admin_lydia_cred_event_webhook_validated()
        : m.admin_lydia_cred_event_webhook_unvalidated();
    case 'readiness-ready':
      return m.admin_lydia_cred_event_ready();
    case 'readiness-refused':
      return m.admin_lydia_cred_event_refused({
        code: e.code ?? '?',
        sentence: e.sentence ?? '',
      });
    case 'manual-validation':
      return m.admin_lydia_cred_event_manual({ name: e.actorName ?? '?' });
    case 'check':
      return e.result === 'ok'
        ? m.admin_lydia_cred_event_check_ok()
        : m.admin_lydia_cred_event_check_refused();
    case 'key-changed':
      return m.admin_lydia_cred_event_key({ name: e.actorName ?? '?', last4: e.last4 ?? '' });
    default:
      Log.w('admin.lydiaCred', `an unknown journal kind: ${String(e.kind).slice(0, 24)}`);
      return String(e.kind);
  }
}

/** One association's Lydia Business account and its key. */
export interface LydiaBusinessKeyStatus {
  associationId: string;
  associationName: string | null;
  /** The public Business identifier: safe to show whole. */
  vendorToken: string;
  role: 'active' | 'pending' | 'retired';
  origin: 'canari' | 'historical';
  hasKey: boolean;
  last4: string | null;
  changedAt: string | null;
  changedByName: string | null;
  lastCheckAt: string | null;
  lastCheckResult: LydiaCheckResult | null;
  /** The latest facts of the account, newest first. */
  events: LydiaAccountEvent[];
}

/** The counts of a "check everything" run (core-service `LydiaCheckTally`). */
export interface LydiaCheckTally {
  ok: number;
  refused: number;
  /** Lydia gave no answer to conclude on. */
  skipped: number;
  /** Verdicts discarded because the key was replaced while Lydia was asked. */
  superseded: number;
}

export interface LydiaCredentialsOverview {
  /** Present on the answer of "check everything" only. */
  checkTally?: LydiaCheckTally;
  environment: 'production' | 'homologation';
  provider: { public: LydiaProviderCredentialStatus; private: LydiaProviderCredentialStatus };
  businesses: LydiaBusinessKeyStatus[];
}

/** Why core refused a pasted value (`LYDIA_CREDENTIAL_REFUSED`); the previous value is kept. */
const LYDIA_CREDENTIAL_REFUSAL_REASONS = [
  'wrong-environment',
  'unknown',
  'key-mismatch',
  'unreachable',
  'empty',
  'storage-unavailable',
] as const;
export type LydiaCredentialRefusalReason = (typeof LYDIA_CREDENTIAL_REFUSAL_REASONS)[number];

/** A refusal of a pasted value: typed `reason` when core named one, else `null` (generic). */
export class LydiaCredentialRefused extends Error {
  constructor(readonly reason: LydiaCredentialRefusalReason | null) {
    super(`lydia credential refused${reason ? ` (${reason})` : ''}`);
    this.name = 'LydiaCredentialRefused';
  }
}

const BASE = () => `${coreUrl()}/api/users/admin/platform/lydia-credentials`;

function asReason(value: unknown): LydiaCredentialRefusalReason | null {
  return (LYDIA_CREDENTIAL_REFUSAL_REASONS as readonly unknown[]).includes(value)
    ? (value as LydiaCredentialRefusalReason)
    : null;
}

/** Reads the overview. Throws on any refusal. */
export async function fetchLydiaCredentials(): Promise<LydiaCredentialsOverview> {
  Log.d('admin.lydiaCred', 'reading the credentials overview');
  const res = await apiFetch(BASE());
  if (!res.ok) throw new Error(`lydia credentials read answered ${res.status}`);
  return (await res.json()) as LydiaCredentialsOverview;
}

/** Checks every credential against Lydia now and returns the refreshed overview. */
export async function checkLydiaCredentials(): Promise<LydiaCredentialsOverview> {
  Log.d('admin.lydiaCred', 'checking every credential now');
  const res = await apiFetch(`${BASE()}/check`, { method: 'POST' });
  if (!res.ok) throw new Error(`lydia credentials check answered ${res.status}`);
  return (await res.json()) as LydiaCredentialsOverview;
}

/** A 422 `LYDIA_CREDENTIAL_REFUSED` becomes a {@link LydiaCredentialRefused}; nothing was stored. */
async function putSecret<T>(url: string, body: Record<string, string>, what: string): Promise<T> {
  // The body holds the secret: only `what` is ever logged.
  Log.d('admin.lydiaCred', `replacing ${what}`);
  const res = await apiFetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 422) {
    const answer = await readJsonBody<{ code?: unknown; reason?: unknown }>(res, 'admin.lydiaCred');
    const reason = answer?.code === 'LYDIA_CREDENTIAL_REFUSED' ? asReason(answer.reason) : null;
    Log.w('admin.lydiaCred', `${what} refused reason=${reason ?? 'none'}`);
    throw new LydiaCredentialRefused(reason);
  }
  if (!res.ok) throw new Error(`lydia credential write (${what}) answered ${res.status}`);
  return (await res.json()) as T;
}

/** Replaces a platform token; Lydia checks it first where it can. */
export function saveLydiaProviderCredential(
  kind: 'public' | 'private',
  value: string
): Promise<LydiaProviderCredentialStatus> {
  return putSecret(`${BASE()}/provider/${kind}`, { value }, `the ${kind} provider token`);
}

/** Replaces one association's Business key, checked against that Business first. */
export function saveLydiaBusinessKey(
  vendorToken: string,
  key: string
): Promise<LydiaBusinessKeyStatus> {
  return putSecret(
    `${BASE()}/business/${encodeURIComponent(vendorToken)}`,
    { key },
    'a business key'
  );
}

/** The sentence for a refusal: it always says the previous value is kept. */
export function lydiaCredentialRefusalMessage(reason: LydiaCredentialRefusalReason | null): string {
  switch (reason) {
    case 'wrong-environment':
      return m.admin_lydia_cred_err_wrong_environment();
    case 'unknown':
      return m.admin_lydia_cred_err_unknown();
    case 'key-mismatch':
      return m.admin_lydia_cred_err_key_mismatch();
    case 'unreachable':
      return m.admin_lydia_cred_err_unreachable();
    case 'empty':
      return m.admin_lydia_cred_err_empty();
    case 'storage-unavailable':
      return m.admin_lydia_cred_err_storage();
    default:
      return m.admin_lydia_cred_err_generic();
  }
}

/** A credential whose last check against Lydia was a refusal: drawn red. */
export function isLydiaCredentialRefused(status: {
  lastCheckResult: LydiaCheckResult | null;
}): boolean {
  return status.lastCheckResult === 'refused';
}

/** How many credentials, platform and associations, Lydia currently refuses. */
export function lydiaRefusedCount(overview: LydiaCredentialsOverview): number {
  return (
    [overview.provider.public, overview.provider.private].filter(isLydiaCredentialRefused).length +
    overview.businesses.filter(isLydiaCredentialRefused).length
  );
}

/** The Business rows whose association name contains `query` (case and accent blind). */
export function filterLydiaBusinesses(
  businesses: LydiaBusinessKeyStatus[],
  query: string
): LydiaBusinessKeyStatus[] {
  const fold = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  const needle = fold(query.trim());
  if (needle === '') return businesses;
  return businesses.filter((b) => fold(b.associationName ?? '').includes(needle));
}
