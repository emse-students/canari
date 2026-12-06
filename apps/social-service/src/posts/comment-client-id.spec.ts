import { ConflictException, GoneException } from '@nestjs/common';
import { commentClientIdVerdict, tombstonableCommentIds } from './comment-client-id';

describe('commentClientIdVerdict - a resend of a queued comment is one comment', () => {
  it('creates when no row holds the id and no deleted comment did', () => {
    expect(commentClientIdVerdict(null, false, 'alice')).toBe('create');
  });

  it("replays the writer's own row, so the second request makes no second comment", () => {
    expect(commentClientIdVerdict({ userId: 'alice' }, false, 'alice')).toBe('replay');
  });

  it("refuses (409) an id that names another writer's comment", () => {
    expect(() => commentClientIdVerdict({ userId: 'bob' }, false, 'alice')).toThrow(
      ConflictException
    );
  });

  it('refuses (409) a row with no writer rather than replaying it', () => {
    expect(() => commentClientIdVerdict({}, false, 'alice')).toThrow(ConflictException);
  });

  it('refuses (410) the id of a deleted comment: a resend never brings it back', () => {
    expect(() => commentClientIdVerdict(null, true, 'alice')).toThrow(GoneException);
  });
});

describe('tombstonableCommentIds', () => {
  it('keeps uuid-shaped ids only', () => {
    const id = '0b6a3c1e-8f2d-4a5b-9c7d-1e2f3a4b5c6d';
    expect(tombstonableCommentIds([id, 'not-a-uuid', ''])).toEqual([id]);
  });
});
