import { describe, it, expect, vi, beforeEach } from 'vitest';

const showConfirm = vi.hoisted(() => vi.fn());
const tapPostDelete = vi.hoisted(() => vi.fn());
vi.mock('$lib/stores/confirm.svelte', () => ({ showConfirm }));
vi.mock('./postChangeWritesOwed', () => ({ tapPostDelete }));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'u-1' }));

import { deletePostAfterConfirm } from './postDeletion';
import { m } from '$lib/paraglide/messages';

beforeEach(() => {
  showConfirm.mockReset();
  tapPostDelete.mockReset();
});

describe('deletePostAfterConfirm - a post is deleted only once its author confirms', () => {
  it('asks, as a destructive action, before the delete is owed', async () => {
    showConfirm.mockResolvedValueOnce(true);
    tapPostDelete.mockResolvedValueOnce({ result: 'sent' });

    await expect(deletePostAfterConfirm('p-1')).resolves.toBe('deleted');

    expect(showConfirm).toHaveBeenCalledWith(
      m.post_delete_confirm(),
      expect.objectContaining({ confirmLabel: m.common_delete_button(), danger: true })
    );
    expect(tapPostDelete).toHaveBeenCalledWith('u-1', 'p-1');
    expect(showConfirm.mock.invocationCallOrder[0]).toBeLessThan(
      tapPostDelete.mock.invocationCallOrder[0]
    );
  });

  it('owes nothing when the author keeps the post', async () => {
    showConfirm.mockResolvedValueOnce(false);

    await expect(deletePostAfterConfirm('p-1')).resolves.toBe('declined');

    expect(tapPostDelete).not.toHaveBeenCalled();
  });

  it('says pending when the link is down: the delete is kept, not failed', async () => {
    showConfirm.mockResolvedValueOnce(true);
    tapPostDelete.mockResolvedValueOnce({ result: 'pending' });

    await expect(deletePostAfterConfirm('p-1')).resolves.toBe('pending');
  });

  it('says refused when the server said no (the handler told why)', async () => {
    showConfirm.mockResolvedValueOnce(true);
    tapPostDelete.mockResolvedValueOnce({ result: 'dropped', refusal: new Error('403') });

    await expect(deletePostAfterConfirm('p-1')).resolves.toBe('refused');
  });
});
