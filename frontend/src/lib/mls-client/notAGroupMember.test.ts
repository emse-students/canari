import { describe, expect, it } from 'vitest';
import { NotAGroupMemberError } from './mlsDeliveryApi';
import { MlsHostCallError } from './mlsHost/mlsHostPort';
import { isNotAGroupMember } from './notAGroupMember';

describe('isNotAGroupMember', () => {
  it('is true for the in-process error', () => {
    expect(isNotAGroupMember(new NotAGroupMemberError('g1'))).toBe(true);
  });

  it('is true across the worker port, on the typed code the error carried', () => {
    const crossed = new MlsHostCallError(
      'fetchCommitsSince',
      'not-a-group-member',
      'NotAGroupMemberError: Caller is not a member of group g1',
      'NotAGroupMemberError'
    );
    expect(isNotAGroupMember(crossed)).toBe(true);
  });

  it('is false for a port failure that merely carries the name: the code decides, never the name or the message', () => {
    const lookalike = new MlsHostCallError(
      'fetchCommitsSince',
      'failed',
      'Caller is not a member of group g1',
      'NotAGroupMemberError'
    );
    expect(isNotAGroupMember(lookalike)).toBe(false);
  });

  it('is false for an ordinary failure, a port refusal of another kind and a non-error', () => {
    expect(isNotAGroupMember(new Error('boom'))).toBe(false);
    expect(isNotAGroupMember(new MlsHostCallError('x', 'worker-gone', 'died'))).toBe(false);
    expect(isNotAGroupMember(undefined)).toBe(false);
    expect(isNotAGroupMember('not-a-group-member')).toBe(false);
  });
});
