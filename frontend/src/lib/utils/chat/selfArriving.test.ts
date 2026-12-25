import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import {
  clearSelfArriving,
  noteSelfArriving,
  readSelfArriving,
  silentOpenIsArriving,
} from './selfArriving';

/** The node test environment has no `localStorage`: a Map-backed one stands in. */
function stubLocalStorage(): void {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() {
      return data.size;
    },
  });
}

const ME = 'a1'.repeat(32);
const GROUP = 'e4c1f0aa-0000-4000-8000-00000000005e';

describe('the durable "another device holds my notes" record', () => {
  beforeEach(() => stubLocalStorage());

  it('a silent open answers arriving locally while the group is not held here', () => {
    noteSelfArriving(ME, GROUP);
    expect(readSelfArriving(ME)).toBe(GROUP);
    expect(silentOpenIsArriving({ getLocalGroups: () => [] }, ME)).toBe(true);
    expect(localStorage.getItem(ACCOUNT_KEY.selfArriving(ME))).toBe(GROUP);
  });

  it('ends when the group is held here (a Welcome landed): the open goes on', () => {
    noteSelfArriving(ME, GROUP);
    expect(silentOpenIsArriving({ getLocalGroups: () => [GROUP] }, ME)).toBe(false);
    expect(readSelfArriving(ME)).toBeNull();
  });

  it('no record, no local answer; a cleared record neither', () => {
    expect(silentOpenIsArriving({ getLocalGroups: () => [] }, ME)).toBe(false);
    noteSelfArriving(ME, GROUP);
    clearSelfArriving(ME);
    expect(silentOpenIsArriving({ getLocalGroups: () => [] }, ME)).toBe(false);
  });
});
