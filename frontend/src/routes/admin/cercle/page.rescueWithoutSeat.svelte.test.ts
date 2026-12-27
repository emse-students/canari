// @vitest-environment happy-dom
/**
 * THE CERCLE RESCUE SCREEN WITHOUT A SEAT (owner, 2026-12-24): the failed and parked deliveries are
 * platform rescues an unseated admin keeps, the product list is product management and asks a seat.
 * The three reads are independent: a refused product list shows a seat hint and the rescue lists
 * still render, instead of one `admin_cercle_load_error` for the whole screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const api = vi.hoisted(() => ({
  listAssociations: vi.fn(),
  listAssociationProductsForManage: vi.fn(),
  listWebhookFailures: vi.fn(),
  listParkedDeliveries: vi.fn(),
}));

vi.mock('$lib/stores/user', () => ({ isGlobalAdmin: () => true }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/associations/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/associations/api')>()),
  ...api,
}));

import Page from './+page.svelte';
import { SocialApiError } from '$lib/associations/api';
import { m } from '$lib/paraglide/messages';

const mounted: (() => void)[] = [];

const delivery = (id: string) => ({
  id,
  productId: 'prod-1',
  productName: 'Recharge',
  userId: 'user-' + id + '-aaaaaaaa',
  firstName: 'Payer',
  lastName: id,
  amountCents: 500,
  paymentIntentId: 'pi_' + id,
  status: 'failed' as const,
  attemptCount: 1,
  autoRetryCount: 0,
  lastAttemptAt: '2026-12-01T10:00:00.000Z',
  nextAttemptAt: null,
  lastError: 'boom',
  createdAt: '2026-12-01T10:00:00.000Z',
});

beforeEach(() => {
  api.listAssociations
    .mockReset()
    .mockResolvedValue([{ id: 'a1', slug: 'cercle', name: 'Le Cercle' }]);
  api.listAssociationProductsForManage.mockReset();
  api.listWebhookFailures.mockReset().mockResolvedValue([delivery('f1')]);
  api.listParkedDeliveries.mockReset().mockResolvedValue([delivery('p1')]);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function render() {
  const app = mount(Page, { target: document.body });
  mounted.push(() => unmount(app));
  for (let i = 0; i < 10; i++) {
    await tick();
    flushSync();
    await new Promise((r) => setTimeout(r, 0));
  }
}

describe('admin/cercle without a seat', () => {
  it('renders the rescue lists and a seat hint when the product list is refused', async () => {
    api.listAssociationProductsForManage.mockRejectedValue(
      new SocialApiError('no', 'PLATFORM_ADMIN_ELEVATION_REQUIRED', 403)
    );
    await render();
    const text = document.body.textContent ?? '';
    expect(document.querySelector('[data-testid="cercle-seat-hint"]')).not.toBeNull();
    expect(text).toContain('Payer f1');
    expect(text).toContain('Payer p1');
    expect(text).not.toContain(m.admin_cercle_load_error());
  });

  it('still says the load failed when a rescue list itself fails', async () => {
    api.listAssociationProductsForManage.mockResolvedValue([]);
    api.listWebhookFailures.mockRejectedValue(new Error('down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await render();
    expect(document.body.textContent).toContain(m.admin_cercle_load_error());
  });
});
