import { BadRequestException } from '@nestjs/common';
import { resolveReplyToId } from './comment-reply-target';

describe('resolveReplyToId', () => {
  const thread = [
    { id: 'root', parentId: null },
    { id: 'r1', parentId: 'root' },
    { id: 'other-root', parentId: null },
    { id: 'o1', parentId: 'other-root' },
  ];

  it('keeps the answered reply, not the root', () => {
    expect(resolveReplyToId(thread, 'root', 'r1')).toBe('r1');
  });

  it('stores nothing when the reply answers the root itself or names nobody', () => {
    expect(resolveReplyToId(thread, 'root', 'root')).toBeNull();
    expect(resolveReplyToId(thread, 'root', undefined)).toBeNull();
  });

  it('refuses a target that exists in another thread, or a reply with no thread', () => {
    expect(() => resolveReplyToId(thread, 'root', 'o1')).toThrow(BadRequestException);
    expect(() => resolveReplyToId(thread, undefined, 'r1')).toThrow(BadRequestException);
  });

  it('downgrades a target that no longer exists to a reply under the root, never a 400', () => {
    expect(resolveReplyToId(thread, 'root', 'ghost')).toBeNull();
  });
});
