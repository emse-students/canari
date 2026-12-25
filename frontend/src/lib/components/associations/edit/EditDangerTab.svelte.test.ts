// @vitest-environment happy-dom
/**
 * THE PLATFORM ADMIN'S OVERRIDE OF `LYDIA_CASHIERS_LIVE` on an association's delete: offered only to
 * a global admin, once, behind a confirmation dialog; cancelling keeps the refusal; a second refusal
 * says the numbers were never tried; a non-admin never sees the offer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { Association } from '$lib/associations/api';
import { SocialApiError } from '$lib/associations/api';
import { m } from '$lib/paraglide/messages';
import { flushMacrotask } from '../../../../test/flush';

const state = vi.hoisted(() => ({
  deleteAssociation: vi.fn(),
  showConfirm: vi.fn(),
  admin: false,
}));

vi.mock('$lib/associations/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/associations/api')>()),
  deleteAssociation: state.deleteAssociation,
}));
vi.mock('$lib/stores/confirm.svelte', () => ({ showConfirm: state.showConfirm }));
vi.mock('$lib/stores/user', () => ({ isGlobalAdmin: () => state.admin }));

import EditDangerTab from './EditDangerTab.svelte';

const LIVE = () => new SocialApiError('live', 'LYDIA_CASHIERS_LIVE', 409);
const mounted: (() => void)[] = [];
const onDeleted = vi.fn();

beforeEach(() => {
  state.admin = false;
  onDeleted.mockReset();
  state.deleteAssociation.mockReset();
  state.showConfirm.mockReset();
});
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
});

/** Mounts the panel and clicks the delete button; `confirms` answers each dialog in order. */
async function deleteIt(confirms: boolean[]): Promise<HTMLElement> {
  confirms.forEach((answer) => state.showConfirm.mockResolvedValueOnce(answer));
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(EditDangerTab, {
    target,
    props: {
      asso: { id: 'asso-1', type: 'association', archived: false } as unknown as Association,
      onUpdated: vi.fn(),
      onDeleted,
      canDelete: true,
    },
  });
  mounted.push(() => void unmount(app));
  flushSync();
  const buttons = [...target.querySelectorAll('button')];
  buttons[buttons.length - 1].click();
  for (let i = 0; i < 4; i++) await flushMacrotask();
  flushSync();
  return target;
}

describe('EditDangerTab - the cashier override on delete', () => {
  it('a platform admin met the refusal: asks once, then deletes with the override', async () => {
    state.admin = true;
    state.deleteAssociation.mockRejectedValueOnce(LIVE()).mockResolvedValueOnce(undefined);
    await deleteIt([true, true]);
    expect(state.showConfirm).toHaveBeenCalledTimes(2);
    expect(state.showConfirm.mock.calls[1][0]).toBe(m.asso_lydia_cashiers_override_confirm());
    expect(state.deleteAssociation.mock.calls).toEqual([['asso-1'], ['asso-1', true]]);
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it('cancelling the override keeps the refusal and deletes nothing more', async () => {
    state.admin = true;
    state.deleteAssociation.mockRejectedValueOnce(LIVE());
    const target = await deleteIt([true, false]);
    expect(state.deleteAssociation).toHaveBeenCalledTimes(1);
    expect(target.textContent).toContain(m.asso_lydia_cashiers_live_on_delete());
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('a second refusal (a number never tried) says so, and is not offered again', async () => {
    state.admin = true;
    state.deleteAssociation.mockRejectedValueOnce(LIVE()).mockRejectedValueOnce(LIVE());
    const target = await deleteIt([true, true]);
    expect(state.showConfirm).toHaveBeenCalledTimes(2);
    expect(state.deleteAssociation).toHaveBeenCalledTimes(2);
    expect(target.textContent).toContain(m.asso_lydia_cashiers_override_refused());
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('any other failure of the override is the generic delete error', async () => {
    state.admin = true;
    state.deleteAssociation
      .mockRejectedValueOnce(LIVE())
      .mockRejectedValueOnce(new SocialApiError('boom', null, 500));
    const target = await deleteIt([true, true]);
    expect(target.textContent).toContain(m.common_delete_error());
  });

  it('a manager who is not a platform admin is never offered the override', async () => {
    state.admin = false;
    state.deleteAssociation.mockRejectedValueOnce(LIVE());
    const target = await deleteIt([true]);
    expect(state.showConfirm).toHaveBeenCalledTimes(1);
    expect(state.deleteAssociation).toHaveBeenCalledTimes(1);
    expect(target.textContent).toContain(m.asso_lydia_cashiers_live_on_delete());
  });
});
