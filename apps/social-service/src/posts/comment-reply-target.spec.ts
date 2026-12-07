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

  it('refuses a target of another thread, an unknown one, or one without a thread', () => {
    expect(() => resolveReplyToId(thread, 'root', 'o1')).toThrow(BadRequestException);
    expect(() => resolveReplyToId(thread, 'root', 'ghost')).toThrow(BadRequestException);
    expect(() => resolveReplyToId(thread, undefined, 'r1')).toThrow(BadRequestException);
  });
});
