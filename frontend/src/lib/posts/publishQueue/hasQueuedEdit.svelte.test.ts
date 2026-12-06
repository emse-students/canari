// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { hasQueuedEdit, publishQueueState } from './publishQueue.svelte';
import type { PublishView } from './publishQueue';

const line = (patch: Partial<PublishView>): PublishView => ({
  id: 'q',
  kind: 'post',
  phase: 'queued',
  index: 0,
  count: 1,
  fraction: 0,
  step: 0,
  ...patch,
});

afterEach(() => {
  publishQueueState.views = [];
});

describe('hasQueuedEdit', () => {
  it('is true only for an EDIT of that post, whatever phase it is in', () => {
    publishQueueState.views = [
      line({ id: 'a', kind: 'edit', postId: 'p1', phase: 'failed' }),
      line({ id: 'b', kind: 'comment', postId: 'p2' }),
      line({ id: 'c', kind: 'post' }),
    ];
    expect(hasQueuedEdit('p1')).toBe(true);
    expect(hasQueuedEdit('p2')).toBe(false);
    expect(hasQueuedEdit('p3')).toBe(false);
  });
});
