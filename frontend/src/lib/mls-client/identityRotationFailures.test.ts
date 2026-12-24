// @vitest-environment happy-dom
import {
  IdentityRenewalFailingError,
  MAX_CONSECUTIVE_ROTATION_FAILURES,
  assertIdentityRenewalNotFailing,
  noteRotationFailed,
  resetRotationFailures,
  rotationFailureCount,
} from './identityRotationFailures';
import { noKeypadNoticeFor } from '$lib/composables/session/loginErrors';
import * as m from '$lib/paraglide/messages';

describe('a rotation that fails every time stops looping through the PIN gate', () => {
  beforeEach(() => localStorage.clear());

  it('refuses the init once the bound is reached, and not before', () => {
    for (let i = 1; i < MAX_CONSECUTIVE_ROTATION_FAILURES; i++) {
      noteRotationFailed('u');
      expect(() => assertIdentityRenewalNotFailing('u')).not.toThrow();
    }
    noteRotationFailed('u');
    expect(() => assertIdentityRenewalNotFailing('u')).toThrow(IdentityRenewalFailingError);
  });

  it('one success (or the sign-out) resets the count', () => {
    for (let i = 0; i < MAX_CONSECUTIVE_ROTATION_FAILURES; i++) noteRotationFailed('u');
    resetRotationFailures('u', 'test');
    expect(rotationFailureCount('u')).toBe(0);
    expect(() => assertIdentityRenewalNotFailing('u')).not.toThrow();
  });

  it("never reads another account's count", () => {
    for (let i = 0; i < MAX_CONSECUTIVE_ROTATION_FAILURES; i++) noteRotationFailed('other');
    expect(rotationFailureCount('u')).toBe(0);
    expect(() => assertIdentityRenewalNotFailing('u')).not.toThrow();
  });

  it('reads a malformed count as zero rather than blocking the unlock', () => {
    localStorage.setItem('mls_rotation_failures_u', 'banana');
    expect(rotationFailureCount('u')).toBe(0);
  });

  it('the gate answers with a no-keypad notice and the sign-out', () => {
    expect(noKeypadNoticeFor('identity_renewal_failing')).toBe(m.auth_identity_renewal_failing());
  });
});
