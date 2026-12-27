// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import {
  MAX_KEPT_OWN_DEVICE_KEYS,
  isOwnDeviceBaselined,
  keptOwnDeviceKeys,
  ownKeyStatus,
  recordOwnDeviceKeys,
} from './ownDeviceFingerprints';

beforeEach(() => localStorage.clear());

describe('ownDeviceFingerprints - the record this device keeps itself', () => {
  it('stays out of the way until the baseline is taken', () => {
    expect(ownKeyStatus('alice', 'alice:laptop|aa')).toBe('unbaselined');
    recordOwnDeviceKeys('alice', ['alice:laptop|aa']);
    expect(ownKeyStatus('alice', 'alice:laptop|aa'), 'an alert-time record is not a baseline').toBe(
      'unbaselined'
    );
  });

  it('after the baseline, a key it holds is known and any other is unknown', () => {
    recordOwnDeviceKeys('alice', ['alice:laptop|aa'], { baseline: true });
    expect(isOwnDeviceBaselined('alice')).toBe(true);
    expect(ownKeyStatus('alice', 'alice:laptop|aa')).toBe('known');
    expect(ownKeyStatus('alice', 'alice:laptop|bb')).toBe('unknown');
    expect(ownKeyStatus('alice', 'alice:tablet|aa')).toBe('unknown');
  });

  it("a baselined record is never re-seeded from the server's list", () => {
    recordOwnDeviceKeys('alice', ['alice:laptop|aa'], { baseline: true });
    recordOwnDeviceKeys('alice', ['alice:evil|ff'], { baseline: true });
    expect(ownKeyStatus('alice', 'alice:evil|ff')).toBe('unknown');
  });

  it('is per account and reads a corrupt record as not baselined', () => {
    recordOwnDeviceKeys('alice', ['alice:laptop|aa'], { baseline: true });
    expect(ownKeyStatus('bob', 'alice:laptop|aa')).toBe('unbaselined');
    localStorage.setItem(ACCOUNT_KEY.ownDeviceFingerprints('alice'), '{nope');
    expect(ownKeyStatus('alice', 'alice:laptop|aa')).toBe('unbaselined');
  });

  it('is bounded and lists its keys for the expert view', () => {
    const many = Array.from({ length: MAX_KEPT_OWN_DEVICE_KEYS + 5 }, (_, i) => `alice:d${i}|aa`);
    recordOwnDeviceKeys('alice', many, { baseline: true });
    const kept = keptOwnDeviceKeys('alice');
    expect(kept).toHaveLength(MAX_KEPT_OWN_DEVICE_KEYS);
    expect(kept.at(-1)).toEqual({
      deviceId: `d${MAX_KEPT_OWN_DEVICE_KEYS + 4}`,
      fingerprint: 'aa',
    });
  });
});
