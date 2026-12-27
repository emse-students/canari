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
}));
const follows = vi.hoisted(() => ({ recordAssociationFollowed: vi.fn() }));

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
import { followEpoch, resetFollowState } from '$lib/follows/followState.svelte';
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
  follows.recordAssociationFollowed.mockClear();
});
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('AssociationDetailView, one read for the page', () => {
  it('asks the page route once', async () => {
    state.uid = 'u1';
    component = mount(AssociationDetailView, {
      target: document.body,
      props: { slug: 'a', kind: 'association' },
    });
    await settle();
    expect(api.getAssociationPageBySlug).toHaveBeenCalledTimes(1);
    expect(api.getAssociationPageBySlug).toHaveBeenCalledWith('a');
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

  it('writes the ledger under the epoch of BEFORE the request, so a switch meanwhile drops it', async () => {
    state.uid = 'u1';
    let epochBefore = -1;
    api.getAssociationPageBySlug.mockImplementation(async () => {
      epochBefore = followEpoch();
      // The reader changes (sign-out, account switch) while the request is in flight.
      resetFollowState();
      return {
        association: { id: 'a1', name: 'Asso', type: 'association' },
        members: [],
        products: [],
        partnerships: [],
        following: true,
      };
    });
    component = mount(AssociationDetailView, {
      target: document.body,
      props: { slug: 'a', kind: 'association' },
    });
    await settle();
    expect(follows.recordAssociationFollowed).toHaveBeenCalledTimes(1);
    const at = follows.recordAssociationFollowed.mock.calls[0][2] as number;
    expect(at).toBe(epochBefore);
    // recordAssociationFollowed drops a write whose epoch is not the current one.
    expect(at).not.toBe(followEpoch());
  });
});
