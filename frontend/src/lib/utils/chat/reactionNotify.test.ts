// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { apiFetch } = vi.hoisted(() => ({
  apiFetch: vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 201 })),
}));
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch }));
vi.mock('$lib/utils/apiUrl', () => ({ deliveryUrl: () => 'https://delivery.example.test' }));

import { notifyReaction } from '$lib/utils/chat/reactionNotify';

beforeEach(() => apiFetch.mockClear());

describe('notifyReaction', () => {
  it('posts to the delivery base, never a relative path (native apps resolve those against themselves)', async () => {
    await notifyReaction({
      groupId: 'g',
      targetSenderId: 'u',
      emoji: 'x',
      messageId: 'm',
      at: 1,
    });

    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch.mock.calls[0][0]).toBe('https://delivery.example.test/api/mls/notify-reaction');
  });
});

describe('notifyReaction failures are typed, not swallowed', () => {
  it('throws an ApiRefusalError carrying the status when the server answers no', async () => {
    apiFetch.mockResolvedValueOnce(new Response('{}', { status: 403 }));
    await expect(
      notifyReaction({ groupId: 'g', targetSenderId: 'u', emoji: 'x', messageId: 'm', at: 1 })
    ).rejects.toMatchObject({ status: 403 });
  });
});
