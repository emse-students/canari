import { describe, expect, it } from 'vitest';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { AwaitingAdmissionError } from '$lib/mls-client/mlsDeliveryApi';
import { rosterReadVerdict } from './rosterReadFailure';

describe('rosterReadVerdict', () => {
  it('keeps the last list when nobody answered', () => {
    const v = rosterReadVerdict('abcdef123456', new TransportFailureError(new TypeError('x')));
    expect(v.replaceList).toBe(false);
    expect(v.level).toBe('warn');
    expect(v.line).toContain('abcdef12');
    expect(v.line).toContain('transport failure: TypeError');
    expect(v.line).not.toContain('abcdef123456');
  });

  it.each([403, 404, 410])('replaces the list on the gateway answering %i', (status) => {
    const v = rosterReadVerdict('g1', new ApiRefusalError(status, 'NOT_A_MEMBER', 'refused'));
    expect(v.replaceList).toBe(true);
    expect(v.line).toContain(`HTTP ${status} NOT_A_MEMBER`);
  });

  it.each([
    ['401 (a refresh in flight)', new ApiRefusalError(401, null, 'x')],
    ['429', new ApiRefusalError(429, null, 'x')],
    ['502 from the edge', new ApiRefusalError(502, null, 'x', { origin: 'edge' })],
    ['503 from the gateway', new ApiRefusalError(503, null, 'x', { origin: 'gateway' })],
    ['404 from the edge', new ApiRefusalError(404, null, 'x', { origin: 'edge' })],
  ])('keeps the list on a %s and says what it was', (_name, err) => {
    const v = rosterReadVerdict('g1', err);
    expect(v.replaceList).toBe(false);
    expect(v.level).toBe('warn');
    expect(v.line).toContain(`HTTP ${err.status}`);
    expect(v.line).toContain('keeping the last list');
  });

  it('keeps emptying the list for a seat awaiting admission, as before', () => {
    const v = rosterReadVerdict('g1', new AwaitingAdmissionError('g1'));
    expect(v.replaceList).toBe(true);
    expect(v.line).toContain('awaits admission');
  });

  it('keeps the list and accuses at error level on an error of no known class', () => {
    const v = rosterReadVerdict('g1', new TypeError('cannot read properties of undefined'));
    expect(v.replaceList).toBe(false);
    expect(v.level).toBe('error');
    expect(v.line).toContain('TypeError');
    expect(v.line).not.toContain('cannot read');
  });

  it('reads a bare string rejection as unclassified, never as a transport failure', () => {
    const v = rosterReadVerdict('g1', 'error sending request');
    expect(v.replaceList).toBe(false);
    expect(v.level).toBe('error');
  });
});
