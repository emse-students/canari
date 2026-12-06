import { ConflictException, GoneException, Logger } from '@nestjs/common';
import { claimCommentId, commentClientIdVerdict } from './comment-client-id';

const live = { postId: 'p1', userId: 'alice', deletedAt: null };

describe('commentClientIdVerdict - a resend of a queued comment is one comment', () => {
  it('creates when the id was free and no comment holds it', () => {
    expect(commentClientIdVerdict({ claim: null, held: null }, 'p1', 'alice')).toBe('create');
  });

  it("replays the writer's own row on the same post", () => {
    expect(commentClientIdVerdict({ claim: live, held: { userId: 'alice' } }, 'p1', 'alice')).toBe(
      'replay'
    );
  });

  it('M1: refuses (409) a claim of another post, even the same writer', () => {
    expect(() =>
      commentClientIdVerdict({ claim: { ...live, postId: 'p2' }, held: null }, 'p1', 'alice')
    ).toThrow(ConflictException);
  });

  it('refuses (409) a claim of another writer', () => {
    expect(() =>
      commentClientIdVerdict({ claim: live, held: { userId: 'alice' } }, 'p1', 'bob')
    ).toThrow(ConflictException);
  });

  it('refuses (409) a claim whose writer was erased', () => {
    expect(() =>
      commentClientIdVerdict({ claim: { ...live, userId: null }, held: null }, 'p1', 'x')
    ).toThrow(ConflictException);
  });

  it('refuses (410) a retired claim, and a live claim whose row is gone', () => {
    const deleted = { ...live, deletedAt: new Date() };
    expect(() => commentClientIdVerdict({ claim: deleted, held: null }, 'p1', 'alice')).toThrow(
      GoneException
    );
    expect(() => commentClientIdVerdict({ claim: live, held: null }, 'p1', 'alice')).toThrow(
      GoneException
    );
  });

  it('S3: a moderation tombstone is gone (410) for its writer, never a 409', () => {
    expect(() =>
      commentClientIdVerdict({ claim: live, held: { removedByModeration: true } }, 'p1', 'alice')
    ).toThrow(GoneException);
  });

  it('a free id held here by its writer (older than the table) replays; by another, 409', () => {
    expect(commentClientIdVerdict({ claim: null, held: { userId: 'alice' } }, 'p1', 'alice')).toBe(
      'replay'
    );
    expect(() =>
      commentClientIdVerdict({ claim: null, held: { userId: 'bob' } }, 'p1', 'alice')
    ).toThrow(ConflictException);
  });
});

describe('claimCommentId - a claim row that vanished', () => {
  it('reads as taken by nobody, and says so at warn', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const m = { query: jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([]) };
      const claim = await claimCommentId(m, 'a1b2c3d4-0000-4000-8000-000000000000', 'p1', 'alice');
      expect(claim).toEqual({ postId: '', userId: null, deletedAt: null });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('was there, then gone'));
    } finally {
      warn.mockRestore();
    }
  });
});
