// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  user: 'u1' as string | null,
  list: [] as unknown[],
  failed: false,
  canaquiz: true as boolean | Error,
  seat: false,
}));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => h.user }));
vi.mock('$lib/associations/api', () => ({
  ensureMyAssociations: async () => h.list,
  didMyAssociationsProbeFail: () => h.failed,
}));
vi.mock('$lib/canaquiz/api', () => ({
  isCanaquizAvailable: async () => {
    if (h.canaquiz instanceof Error) throw h.canaquiz;
    return h.canaquiz;
  },
}));
vi.mock('$lib/vss/referent/api', () => ({ hasReferentSeat: async () => h.seat }));

import {
  adoptMenuFacts,
  menuCanaquizAvailable,
  menuFactsKnown,
  menuManaged,
  resetMenuFacts,
  warmMenuFacts,
} from './menuFacts.svelte';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

const a = (id: string, isAdmin: boolean) => ({ id, isAdmin });

beforeEach(() => {
  resetMenuFacts();
  localStorage.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  Object.assign(h, { user: 'u1', list: [], failed: false, canaquiz: true, seat: false });
});

describe('menu facts', () => {
  it('keeps only the managed memberships, publishes and remembers them', async () => {
    h.list = [a('x', true), a('y', false)];
    expect(menuFactsKnown()).toBe(false);
    await warmMenuFacts();
    expect(menuManaged().map((m) => m.id)).toEqual(['x']);
    expect(menuCanaquizAvailable()).toBe(true);
    expect(menuFactsKnown()).toBe(true);
    expect(JSON.parse(localStorage.getItem(ACCOUNT_KEY.menuSnapshot('u1'))!).managed).toHaveLength(
      1
    );
  });

  it('adopts the kept snapshot synchronously, known before any answer', () => {
    localStorage.setItem(
      ACCOUNT_KEY.menuSnapshot('u1'),
      JSON.stringify({ managed: [a('x', true)], canaquizAvailable: true, referentSeat: false })
    );
    adoptMenuFacts('u1');
    expect(menuFactsKnown()).toBe(true);
    expect(menuManaged()).toHaveLength(1);
    expect(menuCanaquizAvailable()).toBe(true);
  });

  it('a failed source keeps the held value instead of its failure default', async () => {
    localStorage.setItem(
      ACCOUNT_KEY.menuSnapshot('u1'),
      JSON.stringify({ managed: [a('x', true)], canaquizAvailable: true, referentSeat: false })
    );
    h.failed = true;
    h.list = [];
    h.canaquiz = new Error('500');
    await warmMenuFacts();
    expect(menuManaged()).toHaveLength(1);
    expect(menuCanaquizAvailable()).toBe(true);
  });

  it('a failure with nothing kept still settles, so the page is not held back forever', async () => {
    h.failed = true;
    h.canaquiz = new Error('500');
    await warmMenuFacts();
    expect(menuFactsKnown()).toBe(true);
    expect(menuManaged()).toEqual([]);
  });

  it('never shows one account the previous account facts', async () => {
    h.list = [a('x', true)];
    await warmMenuFacts();
    h.user = 'u2';
    expect(menuManaged()).toEqual([]);
    expect(menuFactsKnown()).toBe(false);
  });
});
