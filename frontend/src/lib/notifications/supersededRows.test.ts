import { describe, expect, it } from 'vitest';
import type { PostNotification } from '$lib/posts/api';
import { withoutSupersededManagerRows } from './supersededRows';

const row = (over: Partial<PostNotification>): PostNotification => ({
  id: over.id ?? 'n',
  type: 'form_paid_over_capacity',
  postId: 'f1',
  actorId: 'system',
  actorName: 'Canari',
  text: 'Gala',
  read: false,
  createdAt: '2026-12-01T09:30:00.000Z',
  ...over,
});

describe('withoutSupersededManagerRows (owner, 2026-12-01)', () => {
  it("leaves out the managers' row of a payment the reader is told to refund", () => {
    const manager = row({ id: 'm', meta: { submissionId: 's1' } });
    const refund = row({
      id: 'r',
      type: 'form_paid_over_capacity_refund',
      postId: 'a1',
      meta: { submissionId: 's1', delegated: false },
    });
    expect(withoutSupersededManagerRows([manager, refund]).map((r) => r.id)).toEqual(['r']);
  });

  it("keeps the managers' row of another payment, and one naming no payment", () => {
    const other = row({ id: 'm2', meta: { submissionId: 's2' } });
    const legacy = row({ id: 'm0', meta: null });
    const refund = row({
      id: 'r',
      type: 'form_paid_over_capacity_refund',
      postId: 'a1',
      meta: { submissionId: 's1' },
    });
    expect(withoutSupersededManagerRows([other, legacy, refund]).map((r) => r.id)).toEqual([
      'm2',
      'm0',
      'r',
    ]);
  });

  it("keeps the managers' row when the reader has no refund row (a manager who cannot refund)", () => {
    const manager = row({ id: 'm', meta: { submissionId: 's1' } });
    expect(withoutSupersededManagerRows([manager]).map((r) => r.id)).toEqual(['m']);
  });
});
