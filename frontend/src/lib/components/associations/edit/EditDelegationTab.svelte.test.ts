// @vitest-environment happy-dom
/**
 * THE RECEIVER REFUNDS A DELEGATE'S PAYMENT FROM ITS OWN SCREEN. The delegation section's view of an
 * approved child's purchases draws a "Refund" button on a payment the receiver's Business took, behind
 * the refund route's own right (a 403 hides it), and the button asks the existing refund route with the
 * RECEIVER as the refunding association.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { Association, AssociationPurchase } from '$lib/associations/api';
import { SocialApiError } from '$lib/associations/api';
import { m } from '$lib/paraglide/messages';
import { flushMacrotask } from '../../../../test/flush';

const state = vi.hoisted(() => ({
  rows: [] as unknown[],
  refunds: vi.fn(),
  refund: vi.fn(),
}));

vi.mock('$lib/associations/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/associations/api')>()),
  listAssociations: vi.fn(() => Promise.resolve([])),
  getPaymentDelegation: vi.fn(() => Promise.resolve({ status: 'none' })),
  listDelegatedChildren: vi.fn(() =>
    Promise.resolve([{ associationId: 'child-1', name: 'BDS', status: 'approved' }])
  ),
  listChildPurchases: vi.fn(() => Promise.resolve(state.rows)),
  listChildRefunds: state.refunds,
  refundAssociationPurchase: state.refund,
}));

vi.mock('$lib/associations/activePaymentProvider.svelte', () => ({
  activePaymentProvider: { current: 'lydia' },
  loadActivePaymentProvider: vi.fn(() => Promise.resolve()),
}));

import EditDelegationTab from './EditDelegationTab.svelte';

const row: AssociationPurchase = {
  id: 'rec-1',
  userId: 'user-1',
  source: 'product',
  productId: 'prod-1',
  formId: null,
  productName: 'Cotisation',
  amountCents: 3000,
  paymentMethod: 'online',
  paidAt: '2026-10-27T10:00:00.000Z',
  firstName: 'Alice',
  lastName: 'Martin',
  notGranted: false,
  closedOutcome: null,
  closedAt: null,
  grantRefusal: null,
  buyerTier: null,
} as AssociationPurchase;

const standing = (over: Record<string, unknown> = {}) => ({
  purchaseRecordId: 'rec-1',
  refundable: true,
  reason: null,
  withdrawal: 'membership',
  paidCents: 3000,
  refundedCents: 0,
  openRefund: null,
  ...over,
});

const mounted: (() => void)[] = [];
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
  state.refunds.mockReset();
  state.refund.mockReset();
});

async function openChild(): Promise<HTMLElement> {
  state.rows = [row];
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(EditDelegationTab, {
    target,
    props: { asso: { id: 'receiver-1', type: 'association' } as unknown as Association },
  });
  mounted.push(() => void unmount(app));
  await flushMacrotask();
  flushSync();
  const view = [...target.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === m.asso_deleg_view_accounting()
  );
  view!.click();
  await flushMacrotask();
  await flushMacrotask();
  flushSync();
  return target;
}

describe("EditDelegationTab, refunding a delegate's payment", () => {
  it("draws Refund on a payment the receiver's Business took", async () => {
    state.refunds.mockResolvedValue({ standings: [standing()], refunds: [] });
    const target = await openChild();
    expect(state.refunds).toHaveBeenCalledWith('receiver-1', 'child-1');
    expect(target.querySelector('[data-testid="refund-open"]')).not.toBeNull();
  });

  it('draws nothing for a member without the payout permission (403), and the rows stay', async () => {
    state.refunds.mockRejectedValue(new SocialApiError('forbidden', null, 403));
    const target = await openChild();
    expect(target.querySelector('[data-testid="refund-open"]')).toBeNull();
    expect(target.textContent).toContain('Cotisation');
  });

  it("draws no button on a payment the receiver's Business did not take (no standing)", async () => {
    state.refunds.mockResolvedValue({ standings: [], refunds: [] });
    const target = await openChild();
    expect(target.querySelector('[data-testid="refund-open"]')).toBeNull();
  });

  it('opens the refund dialog on that payment', async () => {
    state.refunds.mockResolvedValue({ standings: [standing()], refunds: [] });
    state.refund.mockResolvedValue({ id: 'ref-1', state: 'refunded' });
    const target = await openChild();
    (target.querySelector('[data-testid="refund-open"]') as HTMLElement).click();
    await flushMacrotask();
    flushSync();
    // The dialog is portalled to the body: its title names the refund of this payment.
    expect(document.body.textContent).toContain(m.asso_refund_button());
    expect(document.querySelector('textarea, input')).not.toBeNull();
  });
});
