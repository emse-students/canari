// @vitest-environment happy-dom
/**
 * The entitlement floor store: one server instant per group, only ever raised, never a clock.
 */
import {
  ENTITLEMENT_FLOOR_LIMIT,
  entitlementFloorOf,
  isBeforeEntitlement,
  noteEntitlementFloor,
} from './entitlementFloor';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

const USER = 'user-1';
const GROUP = 'group-1';

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('noteEntitlementFloor', () => {
  it('stores the admission instant and reads it back', () => {
    noteEntitlementFloor(USER, GROUP, 1000);
    expect(entitlementFloorOf(USER, GROUP)).toBe(1000);
  });

  it('only raises: an older Welcome redelivered later cannot lower it', () => {
    noteEntitlementFloor(USER, GROUP, 2000);
    noteEntitlementFloor(USER, GROUP, 1000);
    expect(entitlementFloorOf(USER, GROUP)).toBe(2000);
    noteEntitlementFloor(USER, GROUP, 3000);
    expect(entitlementFloorOf(USER, GROUP)).toBe(3000);
  });

  it('writes nothing, and says so, when the Welcome carried no server instant', () => {
    noteEntitlementFloor(USER, GROUP, undefined);
    expect(entitlementFloorOf(USER, GROUP)).toBeNull();
    expect(console.warn).toHaveBeenCalled();
  });

  it('is bounded as a FIFO: the oldest group is dropped, the newest kept', () => {
    for (let i = 0; i < ENTITLEMENT_FLOOR_LIMIT + 5; i++)
      noteEntitlementFloor(USER, `g${i}`, 10 + i);
    expect(entitlementFloorOf(USER, 'g0')).toBeNull();
    expect(entitlementFloorOf(USER, `g${ENTITLEMENT_FLOOR_LIMIT + 4}`)).not.toBeNull();
  });

  it('reads a corrupt store as empty and says it at error', () => {
    localStorage.setItem(ACCOUNT_KEY.entitlementFloor(USER), '{not json');
    expect(entitlementFloorOf(USER, GROUP)).toBeNull();
    expect(console.error).toHaveBeenCalled();
  });
});

describe('isBeforeEntitlement', () => {
  it('is true at and below the floor, false above it', () => {
    noteEntitlementFloor(USER, GROUP, 1000);
    expect(isBeforeEntitlement(USER, GROUP, 999)).toBe(true);
    expect(isBeforeEntitlement(USER, GROUP, 1000)).toBe(true);
    expect(isBeforeEntitlement(USER, GROUP, 1001)).toBe(false);
  });

  it('is false with no floor (a device admitted before the floor existed) or no instant', () => {
    expect(isBeforeEntitlement(USER, GROUP, 1)).toBe(false);
    noteEntitlementFloor(USER, GROUP, 1000);
    expect(isBeforeEntitlement(USER, GROUP, undefined)).toBe(false);
    expect(isBeforeEntitlement(USER, 'other-group', 1)).toBe(false);
  });
});
