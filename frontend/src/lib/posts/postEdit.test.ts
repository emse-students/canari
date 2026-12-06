import { describe, expect, it, vi } from 'vitest';
import type { PostEntity } from '$lib/posts/api';
import { onPostEdited, publishPostEdited } from './postEdit';

describe('postEdit', () => {
  it('tells only the surfaces showing that post, until they stop listening', () => {
    const mine = vi.fn();
    const other = vi.fn();
    const off = onPostEdited('p1', mine);
    onPostEdited('p2', other);
    const updated = { id: 'p1' } as PostEntity;

    publishPostEdited('p1', updated);
    expect(mine).toHaveBeenCalledWith(updated);
    expect(other).not.toHaveBeenCalled();

    off();
    publishPostEdited('p1', updated);
    expect(mine).toHaveBeenCalledOnce();
  });
});
