// @vitest-environment happy-dom
/**
 * The case-collision report: told ONCE PER MARKER (durable, never a clock), only a delivered 2xx is
 * remembered, a failed send is retried, and the evidence names no account id.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { caseCollisionEvidence, reportCaseCollisionOnce } from './caseCollisionReport';
import {
  markDeletedAccountWipePending,
  clearDeletedAccountWipePending,
} from './deletedAccountMarker';

const apiFetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
vi.mock('./apiFetch', () => ({ apiFetch: (u: string, i?: RequestInit) => apiFetch(u, i) }));
vi.mock('./apiUrl', () => ({ coreUrl: () => 'https://core.test' }));
vi.mock('./appVersion', () => ({
  getClientAppVersion: () => '1.10.2',
  currentUpdatePlatform: () => ({ android: true, ios: false, native: true }),
}));

const EVIDENCE = caseCollisionEvidence('Abc', ['abc'], [], 'deleted', true);
const ok = () => new Response('{"recorded":true}', { status: 201 });

describe('caseCollisionEvidence', () => {
  it('separates the causes: which side is lower case, how many twins, how many also owed', () => {
    expect(caseCollisionEvidence('abc', ['ABC', 'aBc'], ['ABC'], 'revoked', false)).toEqual({
      reason: 'revoked',
      twins: 2,
      twinsAlsoOwed: 1,
      ownIdLowerCase: true,
      native: false,
    });
    expect(EVIDENCE.ownIdLowerCase).toBe(false);
  });
});

describe('reportCaseCollisionOnce', () => {
  beforeEach(() => {
    localStorage.clear();
    apiFetch.mockReset();
    markDeletedAccountWipePending('Abc');
  });

  it('sends once per marker and remembers only a delivered report', async () => {
    apiFetch.mockResolvedValue(ok());
    expect(await reportCaseCollisionOnce('Abc', EVIDENCE)).toBe(true);
    expect(await reportCaseCollisionOnce('Abc', EVIDENCE)).toBe(true);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    const init = apiFetch.mock.calls[0][1];
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toMatchObject({
      kind: 'wipe-case-collision',
      version: '1.10.2',
      platform: 'android-app',
    });
  });

  it('retries a send that failed, at ERROR, and never throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    apiFetch.mockRejectedValueOnce(new Error('offline'));
    expect(await reportCaseCollisionOnce('Abc', EVIDENCE)).toBe(false);
    apiFetch.mockResolvedValueOnce(new Response('{}', { status: 401 }));
    expect(await reportCaseCollisionOnce('Abc', EVIDENCE)).toBe(false);
    apiFetch.mockResolvedValueOnce(ok());
    expect(await reportCaseCollisionOnce('Abc', EVIDENCE)).toBe(true);
    expect(apiFetch).toHaveBeenCalledTimes(3);
    expect(error.mock.calls.some((c) => String(c[0]).includes('not delivered'))).toBe(true);
    error.mockRestore();
  });

  it('reports again for a NEW marker of the same id, once the old one is gone', async () => {
    apiFetch.mockResolvedValue(ok());
    await reportCaseCollisionOnce('Abc', EVIDENCE);
    clearDeletedAccountWipePending('Abc');
    await reportCaseCollisionOnce('Abc', EVIDENCE); // not owed: pruned, but still sent (a live wipe)
    markDeletedAccountWipePending('Abc');
    await reportCaseCollisionOnce('Abc', EVIDENCE);
    expect(apiFetch).toHaveBeenCalledTimes(3);
  });
});
