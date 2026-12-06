/**
 * The reason of a hide, a delete and a comment delete reaches the wire as `{ reason, note }` and only
 * when given (decision 14): an absent one sends no body, which the server reads as no reason.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetched = vi.hoisted(() => ({ calls: [] as [string, RequestInit][] }));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(async (url: string, init: RequestInit) => {
    fetched.calls.push([url, init]);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }),
}));
vi.mock('$lib/admin/adminQueueCounts.svelte', () => ({ loadAdminQueueCounts: vi.fn() }));

import { actReasonBody, muteReasonText } from './reasons';
import { m } from '$lib/paraglide/messages';
import { deleteReportedComment } from './api';
import { deletePost, hidePost } from '$lib/posts/api';

beforeEach(() => {
  fetched.calls = [];
});

describe('actReasonBody', () => {
  it('carries only what was given', () => {
    expect(actReasonBody({ reason: 'spam', note: ' ads ' })).toBe('{"reason":"spam","note":"ads"}');
    expect(actReasonBody({ reason: 'other' })).toBe('{"reason":"other"}');
    expect(actReasonBody({ note: 'words' })).toBe('{"note":"words"}');
  });

  it('is no body at all when nothing was given', () => {
    expect(actReasonBody()).toBeUndefined();
    expect(actReasonBody({})).toBeUndefined();
    expect(actReasonBody({ note: '   ' })).toBeUndefined();
  });
});

describe('the three moderation routes send the dialog choice', () => {
  const why = { reason: 'harassment', note: 'said more' } as const;
  const sent = '{"reason":"harassment","note":"said more"}';

  it('PATCH /api/posts/:id/hide', async () => {
    await hidePost('p1', why);
    await hidePost('p1');
    expect(
      fetched.calls.map(([u, i]) => [u.endsWith('/api/posts/p1/hide'), i.method, i.body])
    ).toEqual([
      [true, 'PATCH', sent],
      [true, 'PATCH', undefined],
    ]);
  });

  it('DELETE /api/posts/:id', async () => {
    await deletePost('p1', why);
    await deletePost('p1');
    expect(fetched.calls.map(([u, i]) => [u.endsWith('/api/posts/p1'), i.method, i.body])).toEqual([
      [true, 'DELETE', sent],
      [true, 'DELETE', undefined],
    ]);
  });

  it('POST /api/moderation/comments/:id/delete', async () => {
    await deleteReportedComment('c1', why);
    await deleteReportedComment('c1');
    expect(
      fetched.calls.map(([u, i]) => [
        u.endsWith('/api/moderation/comments/c1/delete'),
        i.method,
        i.body,
      ])
    ).toEqual([
      [true, 'POST', sent],
      [true, 'POST', undefined],
    ]);
  });
});

describe('muteReasonText - what a mute says for the same choice', () => {
  it('writes the code as its label, then the words; nothing when nothing was given', () => {
    expect(muteReasonText({ reason: 'spam', note: ' ads ' })).toBe(`${m.post_spam()} : ads`);
    expect(muteReasonText({ note: 'words' })).toBe('words');
    expect(muteReasonText({ reason: 'other' })).toBe(m.post_autre());
    expect(muteReasonText()).toBeUndefined();
  });
});
