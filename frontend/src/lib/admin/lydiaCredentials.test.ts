import { afterEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: fetchMock }));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => 'https://core.test' }));

import {
  LydiaCredentialRefused,
  describeLydiaEvent,
  filterLydiaBusinesses,
  lydiaCredentialRefusalMessage,
  lydiaRefusedCount,
  saveLydiaBusinessKey,
  saveLydiaProviderCredential,
  type LydiaBusinessKeyStatus,
  type LydiaCredentialsOverview,
  type LydiaProviderCredentialStatus,
} from './lydiaCredentials';
import { m } from '$lib/paraglide/messages';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const provider = (
  kind: 'public' | 'private',
  lastCheckResult: 'ok' | 'refused' | null
): LydiaProviderCredentialStatus => ({
  kind,
  set: true,
  last4: 'abcd',
  changedAt: null,
  changedByName: null,
  lastCheckAt: null,
  lastCheckResult,
  verifiable: kind === 'public',
});
const business = (name: string | null, lastCheckResult: 'ok' | 'refused' | null) =>
  ({
    associationId: `a-${name}`,
    associationName: name,
    vendorToken: `v-${name}`,
    role: 'active',
    origin: 'canari',
    hasKey: true,
    last4: '1234',
    changedAt: null,
    changedByName: null,
    lastCheckAt: null,
    lastCheckResult,
    events: [],
  }) as LydiaBusinessKeyStatus;

afterEach(() => fetchMock.mockReset());

describe('lydiaCredentials client', () => {
  it('maps a 422 refusal to its typed reason and sends the value only in the body', async () => {
    fetchMock.mockResolvedValue(
      json(422, { code: 'LYDIA_CREDENTIAL_REFUSED', reason: 'wrong-environment' })
    );
    const err = await saveLydiaProviderCredential('public', 'secret-value').catch((e) => e);
    expect(err).toBeInstanceOf(LydiaCredentialRefused);
    expect(err.reason).toBe('wrong-environment');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'https://core.test/api/users/admin/platform/lydia-credentials/provider/public'
    );
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({ value: 'secret-value' });
  });

  it('reads an unknown 422 reason as generic, and any other failure as a plain error', async () => {
    fetchMock.mockResolvedValueOnce(json(422, { code: 'LYDIA_CREDENTIAL_REFUSED', reason: 'zzz' }));
    const err = await saveLydiaBusinessKey('tok/en', 'k').catch((e) => e);
    expect(err).toBeInstanceOf(LydiaCredentialRefused);
    expect(err.reason).toBeNull();
    expect(fetchMock.mock.calls[0][0]).toContain('/business/tok%2Fen');
    fetchMock.mockResolvedValueOnce(json(500, {}));
    const other = await saveLydiaBusinessKey('t', 'k').catch((e) => e);
    expect(other).not.toBeInstanceOf(LydiaCredentialRefused);
  });

  it('every refusal sentence says the previous value is kept, distinct per reason', () => {
    const reasons = [
      'wrong-environment',
      'unknown',
      'key-mismatch',
      'unreachable',
      'empty',
      'storage-unavailable',
      null,
    ] as const;
    const texts = reasons.map((r) => lydiaCredentialRefusalMessage(r));
    expect(new Set(texts).size).toBe(reasons.length);
    expect(texts[0]).toBe(m.admin_lydia_cred_err_wrong_environment());
  });

  it('counts the refused credentials, platform and associations', () => {
    const overview: LydiaCredentialsOverview = {
      environment: 'production',
      provider: { public: provider('public', 'refused'), private: provider('private', null) },
      businesses: [business('A', 'refused'), business('B', 'ok'), business('C', 'refused')],
    };
    expect(lydiaRefusedCount(overview)).toBe(3);
  });

  it('filters by association name, accents and case ignored', () => {
    const rows = [
      business('Bureau des Élèves', null),
      business('Sport', null),
      business(null, null),
    ];
    expect(filterLydiaBusinesses(rows, 'eleves').map((r) => r.associationName)).toEqual([
      'Bureau des Élèves',
    ]);
    expect(filterLydiaBusinesses(rows, '  ')).toHaveLength(3);
  });

  it('words each journal fact in plain French and carries no secret', () => {
    const at = '2026-12-04T10:00:00Z';
    const base = {
      at,
      firstAt: at,
      count: 1,
      result: null,
      code: null,
      sentence: null,
      actorName: null,
      last4: null,
    };
    expect(describeLydiaEvent({ ...base, kind: 'webhook', result: 'BUSINESS_VALIDATED' })).toBe(
      m.admin_lydia_cred_event_webhook_validated()
    );
    expect(
      describeLydiaEvent({ ...base, kind: 'readiness-refused', code: '5', sentence: 'x' })
    ).toBe(m.admin_lydia_cred_event_refused({ code: '5', sentence: 'x' }));
    expect(
      describeLydiaEvent({ ...base, kind: 'key-changed', actorName: 'Ada', last4: 'ab12' })
    ).toBe(m.admin_lydia_cred_event_key({ name: 'Ada', last4: 'ab12' }));
    expect(describeLydiaEvent({ ...base, kind: 'check', result: 'refused' })).toBe(
      m.admin_lydia_cred_event_check_refused()
    );
    // A folded row says how many times it was seen, so one line stands for the whole run.
    expect(
      describeLydiaEvent({ ...base, kind: 'webhook', result: 'BUSINESS_VALIDATED', count: 60 })
    ).toBe(
      m.admin_lydia_cred_event_repeated({
        text: m.admin_lydia_cred_event_webhook_validated(),
        count: 60,
      })
    );
  });
});
