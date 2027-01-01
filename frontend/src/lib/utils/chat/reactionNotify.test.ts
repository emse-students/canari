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
      messageId: 'm',
      at: 1,
    });

    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch.mock.calls[0][0]).toBe('https://delivery.example.test/api/mls/notify-reaction');
  });

  it('sends no emoji: the server does not read a reaction', async () => {
    await notifyReaction({ groupId: 'g', targetSenderId: 'u', messageId: 'm', at: 1 });

    const body = JSON.parse(String(apiFetch.mock.calls[0][1]?.body)) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['at', 'groupId', 'messageId', 'targetSenderId']);
  });
});

describe('notifyReaction frameRings', () => {
  it('is sent only when the caller states it, never defaulted', async () => {
    await notifyReaction({ groupId: 'g', targetSenderId: 'u', messageId: 'm', at: 1 });
    await notifyReaction({
      groupId: 'g',
      targetSenderId: 'u',
      messageId: 'm',
      at: 1,
      frameRings: true,
    });
    const bodyOf = (i: number) =>
      JSON.parse(String(apiFetch.mock.calls[i][1]?.body)) as Record<string, unknown>;
    expect('frameRings' in bodyOf(0)).toBe(false);
    expect(bodyOf(1).frameRings).toBe(true);
  });
});

describe('notifyReaction failures are typed, not swallowed', () => {
  it('throws an ApiRefusalError carrying the status when the server answers no', async () => {
    apiFetch.mockResolvedValueOnce(new Response('{}', { status: 403 }));
    await expect(
      notifyReaction({ groupId: 'g', targetSenderId: 'u', messageId: 'm', at: 1 })
    ).rejects.toMatchObject({ status: 403 });
  });
});
