/// <reference types="jest" />
import {
  SKIPPED_KEY_PACKAGE_REASONS,
  isSkippedKeyPackageReason,
  skippedReasonBreakdown,
} from './skipped-key-package-reason';

describe('skipped KeyPackage reason', () => {
  it('accepts every allowlisted wire name and nothing else', () => {
    for (const r of SKIPPED_KEY_PACKAGE_REASONS) expect(isSkippedKeyPackageReason(r)).toBe(true);
    for (const bad of ['Expired', 'expired ', '', null, undefined, 3, 'KeyPackage expired']) {
      expect(isSkippedKeyPackageReason(bad)).toBe(false);
    }
  });

  it('breaks seats down by reason, most frequent first, unreported for the rest', () => {
    expect(
      skippedReasonBreakdown([
        { skippedReason: 'expired' },
        { skippedReason: null },
        { skippedReason: 'expired' },
        { skippedReason: 'invalid-signature' },
        { skippedReason: 'not-in-the-allowlist' },
      ])
    ).toBe('expired=2 unreported=2 invalid-signature=1');
  });
});
