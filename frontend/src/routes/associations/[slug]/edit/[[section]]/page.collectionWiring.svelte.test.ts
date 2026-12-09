// @vitest-environment happy-dom
/**
 * HOW THE association EDIT PAGE WIRES THE COLLECTION SECTION (owner, 2026-12-09): the Lydia block is drawn
 * only for an association whose reader holds the payout right, the delegation block on the products
 * right (a list has no Lydia block at all), and a refused `shop` (the legacy payments link) moves a
 * payout-only member on to `collection`. A wrong prop here shows a reader a block they may not
 * use, or hides one they may, and no other test renders the page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { AssociationPermissionFlag as F } from '$lib/associations/api';

const env = vi.hoisted(() => ({ section: 'collection' as string, goto: vi.fn(async () => {}) }));
vi.mock('$app/state', () => ({
  page: {
    get params() {
      return { slug: 'club', section: env.section };
    },
    url: new URL('https://canari.test/'),
    state: {},
  },
}));
vi.mock('$app/navigation', () => ({ goto: env.goto }));
vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/user')>()),
  isGlobalAdmin: () => false,
  currentUserId: () => 'me',
}));
const api = vi.hoisted(() => ({
  kind: 'association' as 'association' | 'list',
  flags: 0,
}));
vi.mock('$lib/associations/api', async (orig) => ({
  ...(await orig<typeof import('$lib/associations/api')>()),
  getAssociationBySlug: vi.fn(async () => ({ id: 'a1', type: api.kind, name: 'Club' })),
  listMembers: vi.fn(async () => [
    { id: 'r1', associationId: 'a1', userId: 'me', isAdmin: true, permissions: api.flags },
  ]),
  getMyBdeReach: vi.fn(async () => ({ manageAsso: [] })),
  canTakePayments: () => true,
  keepPaymentsReady: vi.fn(),
}));
vi.mock('$lib/utils/users/displayName', () => ({
  resolveUserDisplayName: vi.fn(async () => 'Moi'),
  rosterDisplayName: () => 'Moi',
}));
vi.mock('$lib/associations/activePaymentProvider.svelte', () => ({
  activePaymentProvider: { current: 'lydia', failed: false },
  loadActivePaymentProvider: vi.fn(async () => {}),
}));
vi.mock('$lib/components/associations/edit/EditCollectionTab.svelte', async () => ({
  default: (await import('../../../../../test/stubs/EditCollectionProbe.svelte')).default,
}));

import Page from './+page.svelte';

let host: HTMLElement;
let app: ReturnType<typeof mount> | undefined;

async function open(kind: 'association' | 'list', flags: number, section = 'collection') {
  api.kind = kind;
  api.flags = flags;
  env.section = section;
  app = mount(Page, { target: host });
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
    flushSync();
  }
  await new Promise((r) => setTimeout(r, 0));
  flushSync();
  return host.querySelector<HTMLElement>('[data-probe="collection"]');
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  env.goto.mockClear();
});
afterEach(() => {
  if (app) unmount(app);
  app = undefined;
  host.remove();
});

describe('association edit page, collection section', () => {
  it('draws the Lydia block on the payout right and the delegation block on the products right', async () => {
    const both = await open('association', F.MANAGE_PAYOUT_ACCOUNT | F.MANAGE_PRODUCTS);
    expect(both?.dataset.lydia).toBe('true');
    expect(both?.dataset.delegation).toBe('true');
  });

  it('gives a payout-only member the Lydia block alone', async () => {
    const probe = await open('association', F.MANAGE_PAYOUT_ACCOUNT);
    expect(probe?.dataset.lydia).toBe('true');
    expect(probe?.dataset.delegation).toBe('false');
  });

  it('gives a products-only member the delegation block alone', async () => {
    const probe = await open('association', F.MANAGE_PRODUCTS);
    expect(probe?.dataset.lydia).toBe('false');
    expect(probe?.dataset.delegation).toBe('true');
  });

  it('moves a payout-only member from the refused shop to collection, not the hub', async () => {
    await open('association', F.MANAGE_PAYOUT_ACCOUNT, 'shop');
    expect(env.goto).toHaveBeenCalledWith('/associations/club/edit/collection', { replace: true });
  });
});
