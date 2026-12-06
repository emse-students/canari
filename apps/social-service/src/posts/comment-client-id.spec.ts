import { ConflictException, GoneException } from '@nestjs/common';
import { commentClientIdVerdict } from './comment-client-id';

const live = { postId: 'p1', userId: 'alice', deletedAt: null };
const none = { elsewhere: false };

describe('commentClientIdVerdict - a resend of a queued comment is one comment', () => {
  it('creates when the id was free and no comment holds it', () => {
    expect(commentClientIdVerdict({ claim: null, held: null, ...none }, 'p1', 'alice')).toBe(
      'create'
    );
  });

  it("replays the writer's own row on the same post", () => {
    expect(
      commentClientIdVerdict({ claim: live, held: { userId: 'alice' }, ...none }, 'p1', 'alice')
    ).toBe('replay');
  });

  it('M1: refuses (409) a claim of another post, even the same writer', () => {
    expect(() =>
      commentClientIdVerdict(
        { claim: { ...live, postId: 'p2' }, held: null, ...none },
        'p1',
        'alice'
      )
    ).toThrow(ConflictException);
  });

  it('refuses (409) a claim of another writer', () => {
    expect(() =>
      commentClientIdVerdict({ claim: live, held: { userId: 'alice' }, ...none }, 'p1', 'bob')
    ).toThrow(ConflictException);
  });

  it('refuses (409) a claim whose writer was erased', () => {
    expect(() =>
      commentClientIdVerdict({ claim: { ...live, userId: null }, held: null, ...none }, 'p1', 'x')
    ).toThrow(ConflictException);
  });

  it('refuses (410) a retired claim, and a live claim whose row is gone', () => {
    const deleted = { ...live, deletedAt: new Date() };
    expect(() =>
      commentClientIdVerdict({ claim: deleted, held: null, ...none }, 'p1', 'alice')
    ).toThrow(GoneException);
    expect(() =>
      commentClientIdVerdict({ claim: live, held: null, ...none }, 'p1', 'alice')
    ).toThrow(GoneException);
  });

  it('S3: a moderation tombstone is gone (410) for its writer, never a 409', () => {
    expect(() =>
      commentClientIdVerdict(
        { claim: live, held: { removedByModeration: true }, ...none },
        'p1',
        'alice'
      )
    ).toThrow(GoneException);
  });

  it('M1: a free id that a comment of another post holds is a 409', () => {
    expect(() =>
      commentClientIdVerdict({ claim: null, held: null, elsewhere: true }, 'p1', 'alice')
    ).toThrow(ConflictException);
  });

  it('a free id held here by its writer (older than the table) replays; by another, 409', () => {
    expect(
      commentClientIdVerdict({ claim: null, held: { userId: 'alice' }, ...none }, 'p1', 'alice')
    ).toBe('replay');
    expect(() =>
      commentClientIdVerdict({ claim: null, held: { userId: 'bob' }, ...none }, 'p1', 'alice')
    ).toThrow(ConflictException);
  });
});
