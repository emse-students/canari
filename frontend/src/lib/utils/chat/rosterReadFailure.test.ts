import { describe, expect, it } from 'vitest';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { TransportFailureError } from '$lib/utils/transportFailure';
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

  it('replaces the list only on the server answering with a refusal', () => {
    const v = rosterReadVerdict('g1', new ApiRefusalError(403, 'NOT_A_MEMBER', 'refused'));
    expect(v.replaceList).toBe(true);
    expect(v.line).toContain('HTTP 403 NOT_A_MEMBER');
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
