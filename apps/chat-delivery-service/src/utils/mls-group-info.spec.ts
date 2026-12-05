import { groupInfoHoldsUser, groupInfoLeafIdentity } from './mls-group-info';
import { OPENMLS_BASE } from '../testing/openmlsExternalRemoveFixture';

describe('groupInfoLeafIdentity', () => {
  it('names every leaf of a base openmls exported, by leaf index', () => {
    expect(groupInfoLeafIdentity(OPENMLS_BASE, 0)).toBe('user-0:device-0');
    expect(groupInfoLeafIdentity(OPENMLS_BASE, 1)).toBe('user-1:device-1');
    expect(groupInfoLeafIdentity(OPENMLS_BASE, 2)).toBe('user-2:device-2');
  });

  it('answers null past the tree, and for bytes that are not a GroupInfo', () => {
    expect(groupInfoLeafIdentity(OPENMLS_BASE, 3)).toBeNull();
    expect(groupInfoLeafIdentity('cGF5bG9hZA==', 0)).toBeNull();
    const truncated = Buffer.from(OPENMLS_BASE, 'base64').subarray(0, 200).toString('base64');
    expect(groupInfoLeafIdentity(truncated, 2)).toBeNull();
  });
});

describe('groupInfoHoldsUser', () => {
  it('finds a leaf of each user the tree holds, the user half compared ASCII-case-insensitively', () => {
    expect(groupInfoHoldsUser(OPENMLS_BASE, 'user-0')).toBe(true);
    expect(groupInfoHoldsUser(OPENMLS_BASE, 'user-2')).toBe(true);
    expect(groupInfoHoldsUser(OPENMLS_BASE, ' USER-1 ')).toBe(true);
  });

  it('answers false only once the whole tree was read, and holds no device half for a user', () => {
    expect(groupInfoHoldsUser(OPENMLS_BASE, 'user-7')).toBe(false);
    expect(groupInfoHoldsUser(OPENMLS_BASE, 'device-0')).toBe(false);
  });

  it('answers null, never false, for bytes that are not a GroupInfo or stop parsing', () => {
    expect(groupInfoHoldsUser('cGF5bG9hZA==', 'user-7')).toBeNull();
    const truncated = Buffer.from(OPENMLS_BASE, 'base64').subarray(0, 200).toString('base64');
    expect(groupInfoHoldsUser(truncated, 'user-7')).toBeNull();
  });
});
