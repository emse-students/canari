/// <reference types="jest" />

import {
  CONVERSATION_KIND_EXTENSION_TYPE,
  keyPackageKindFilterEnabled,
  keyPackageKindVerdict,
  kindFilterServes,
  readLeafExtensionTypes,
} from './key-package-kind';
import { ALICE_KEY_PACKAGE } from '../testing/keyPackageFixture';
import { keyPackageListing } from '../testing/keyPackageKindFixture';

describe('key-package-kind - does a served KeyPackage list the conversation-kind type', () => {
  it('reads the extension types of a real, pre-marker KeyPackage: none, so it lacks the type', () => {
    expect(readLeafExtensionTypes(ALICE_KEY_PACKAGE)).toEqual([]);
    expect(keyPackageKindVerdict(ALICE_KEY_PACKAGE)).toBe('lacks');
  });

  it('lists the type when the leaf capabilities carry 0xF1CA, beside LastResort (0x000A)', () => {
    expect(readLeafExtensionTypes(keyPackageListing([0xf1ca, 0x000a]))).toEqual([0xf1ca, 0x000a]);
    expect(keyPackageKindVerdict(keyPackageListing([0xf1ca]))).toBe('lists');
    expect(CONVERSATION_KIND_EXTENSION_TYPE).toBe(0xf1ca);
  });

  it('lacks the type when only other extensions are listed', () => {
    expect(keyPackageKindVerdict(keyPackageListing([0x000a]))).toBe('lacks');
  });

  it('says unreadable, never lacks, for bytes it cannot walk', () => {
    expect(keyPackageKindVerdict('')).toBe('unreadable');
    expect(keyPackageKindVerdict('THE-STATIC-ROW')).toBe('unreadable');
    const whole = Buffer.from(keyPackageListing([0xf1ca]), 'base64');
    expect(keyPackageKindVerdict(whole.subarray(0, whole.length - 3).toString('base64'))).toBe(
      'unreadable'
    );
    // A non-basic credential is not walked.
    const other = Buffer.from(whole);
    other.writeUInt16BE(2, 4 + 33 * 3 + 0);
    expect(keyPackageKindVerdict(other.toString('base64'))).toBe('unreadable');
  });

  it('is off by default and for any word but 1', () => {
    expect(keyPackageKindFilterEnabled({})).toBe(false);
    expect(keyPackageKindFilterEnabled({ KEY_PACKAGE_KIND_FILTER: '' })).toBe(false);
    expect(keyPackageKindFilterEnabled({ KEY_PACKAGE_KIND_FILTER: '0' })).toBe(false);
    expect(keyPackageKindFilterEnabled({ KEY_PACKAGE_KIND_FILTER: 'true' })).toBe(false);
    expect(keyPackageKindFilterEnabled({ KEY_PACKAGE_KIND_FILTER: '1' })).toBe(true);
  });

  it('serves everything while the switch is off, and holds back only a READ package that lacks the type once on', () => {
    expect(kindFilterServes(ALICE_KEY_PACKAGE, false)).toBe(true);
    expect(kindFilterServes(ALICE_KEY_PACKAGE, true)).toBe(false);
    expect(kindFilterServes(keyPackageListing([0xf1ca]), true)).toBe(true);
    // An unreadable package is the adder's validation to type, not this filter's.
    expect(kindFilterServes('THE-STATIC-ROW', true)).toBe(true);
  });
});
