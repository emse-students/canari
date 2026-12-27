// @vitest-environment happy-dom
/**
 * THE ASSOCIATION PAGE IS ONE READ (weak-network audit C3): the slug read and the four reads keyed
 * by its id (roster, shop, partnership cards, follow status) are a single request, so a slow link
 * pays one round trip, not two serial levels.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const state = vi.hoisted(() => ({ uid: null as string | null }));
const api = vi.hoisted(() => ({
  getAssociationPageBySlug: vi.fn(),
  listMembers: vi.fn(async () => []),
  listAssociationProducts: vi.fn(async () => []),
  listAssociationPartnerships: vi.fn(async () => []),
}));
const follows = vi.hoisted(() => ({
  recordAssociationFollowed: vi.fn(),
  readAssociationFollowed: vi.fn(async () => false),
}));

vi.mock('$lib/follows/bell', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getBellLevel: vi.fn(async () => 'all'),
}));
vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  currentUserId: () => state.uid,
  isGlobalAdmin: () => false,
}));
vi.mock('$lib/associations/api', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ...api,
  getMyBdeReach: vi.fn(async () => ({ manageAsso: [], validateEvents: [] })),
}));
vi.mock('$lib/follows/followState.svelte', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ...follows,
}));
vi.mock('$lib/components/suggestions/FollowAlsoSuggestions.svelte', () => ({ default: () => {} }));
vi.mock('$app/state', () => ({
  page: { url: new URL('https://x.test/associations/a'), params: {} },
}));
vi.mock('$app/env', () => ({ browser: true, dev: false }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));

import AssociationDetailView from './AssociationDetailView.svelte';

let component: ReturnType<typeof mount> | null = null;
async function settle() {
  for (let i = 0; i < 10; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

beforeEach(() => {
  api.getAssociationPageBySlug.mockReset();
  api.getAssociationPageBySlug.mockResolvedValue({
    association: { id: 'a1', name: 'Asso', type: 'association' },
    members: [],
    products: [],
    partnerships: [],
    following: true,
  });
  for (const fn of [
    api.listMembers,
    api.listAssociationProducts,
    api.listAssociationPartnerships,
    follows.recordAssociationFollowed,
    follows.readAssociationFollowed,
  ]) {
    fn.mockClear();
  }
});
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('AssociationDetailView, one read for the page', () => {
  it('asks the page route once and none of the four reads keyed by the id', async () => {
    state.uid = 'u1';
    component = mount(AssociationDetailView, {
      target: document.body,
      props: { slug: 'a', kind: 'association' },
    });
    await settle();
    expect(api.getAssociationPageBySlug).toHaveBeenCalledTimes(1);
    expect(api.getAssociationPageBySlug).toHaveBeenCalledWith('a');
    expect(api.listMembers).not.toHaveBeenCalled();
    expect(api.listAssociationProducts).not.toHaveBeenCalled();
    expect(api.listAssociationPartnerships).not.toHaveBeenCalled();
    expect(follows.readAssociationFollowed).not.toHaveBeenCalled();
  });

  it('teaches the follow ledger the answer for a signed-in reader, not for a guest', async () => {
    state.uid = 'u1';
    component = mount(AssociationDetailView, {
      target: document.body,
      props: { slug: 'a', kind: 'association' },
    });
    await settle();
    expect(follows.recordAssociationFollowed).toHaveBeenCalledWith('a1', true, expect.any(Number));
    unmount(component);
    component = null;
    follows.recordAssociationFollowed.mockClear();
    state.uid = null;
    component = mount(AssociationDetailView, {
      target: document.body,
      props: { slug: 'a', kind: 'association' },
    });
    await settle();
    expect(follows.recordAssociationFollowed).not.toHaveBeenCalled();
  });
});
