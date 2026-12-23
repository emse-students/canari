// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  user: 'u1' as string | null,
  list: [] as unknown[],
  failed: false,
  canaquiz: true as boolean | Error,
  seat: false,
  /** Holds the membership answer until `release()` (a request still in flight). */
  hold: null as null | Promise<void>,
  listeners: new Set<() => void>(),
}));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => h.user }));
vi.mock('$lib/associations/api', () => ({
  ensureMyAssociations: async () => {
    if (h.hold) await h.hold;
    return h.list;
  },
  didMyAssociationsProbeFail: () => h.failed,
  onMyAssociationsAnswered: (l: () => void) => {
    h.listeners.add(l);
    return () => h.listeners.delete(l);
  },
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

const a = (id: string, isAdmin: boolean) => ({ id, isAdmin, name: id, bioMarkdown: 'secret' });

beforeEach(() => {
  resetMenuFacts();
  localStorage.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  Object.assign(h, {
    user: 'u1',
    list: [],
    failed: false,
    canaquiz: true,
    seat: false,
    hold: null,
  });
  h.listeners.clear();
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

  it('persists only what the Menu draws, not the whole record', async () => {
    h.list = [a('x', true)];
    await warmMenuFacts();
    const kept = JSON.parse(localStorage.getItem(ACCOUNT_KEY.menuSnapshot('u1'))!).managed[0];
    expect(kept.id).toBe('x');
    expect(kept.bioMarkdown).toBeUndefined();
  });

  it('an answer replaces the kept value: a 404 switch turns a kept true off, a left association disappears', async () => {
    localStorage.setItem(
      ACCOUNT_KEY.menuSnapshot('u1'),
      JSON.stringify({ managed: [a('x', true)], canaquizAvailable: true, referentSeat: true })
    );
    h.list = [];
    h.canaquiz = false;
    h.seat = false;
    await warmMenuFacts();
    expect(menuCanaquizAvailable()).toBe(false);
    expect(menuManaged()).toEqual([]);
    expect(menuFactsKnown()).toBe(true);
    const kept = JSON.parse(localStorage.getItem(ACCOUNT_KEY.menuSnapshot('u1'))!);
    expect(kept.canaquizAvailable).toBe(false);
    expect(kept.managed).toEqual([]);
    expect(kept.referentSeat).toBe(false);
  });

  it('an answer still in flight for account A never reaches account B or its snapshot', async () => {
    let release!: () => void;
    h.hold = new Promise<void>((r) => (release = r));
    h.list = [a('of-a', true)];
    h.canaquiz = true;
    const run = warmMenuFacts();
    h.user = 'u2';
    adoptMenuFacts('u2');
    h.canaquiz = new Error('500');
    release();
    await run;
    expect(menuManaged()).toEqual([]);
    expect(menuCanaquizAvailable()).toBe(false);
    expect(localStorage.getItem(ACCOUNT_KEY.menuSnapshot('u2'))).toBeNull();
  });

  it('follows the shared membership source when its retry answers after a failed first probe', async () => {
    h.failed = true;
    h.canaquiz = false;
    await warmMenuFacts();
    expect(menuManaged()).toEqual([]);
    h.failed = false;
    h.list = [a('late', true)];
    for (const l of h.listeners) l();
    await new Promise((r) => setTimeout(r, 0));
    expect(menuManaged().map((o) => o.id)).toEqual(['late']);
  });
});
