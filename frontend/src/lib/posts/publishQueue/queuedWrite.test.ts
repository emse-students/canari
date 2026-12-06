import { describe, expect, it } from 'vitest';
import { commentMediaOf, queuedWriteKind, queuedWriteReady } from './queuedWrite';

describe('queuedWrite', () => {
  it('a record with no kind is a new post', () => {
    expect(queuedWriteKind({})).toBe('post');
    expect(queuedWriteKind({ kind: 'edit' })).toBe('edit');
    expect(queuedWriteKind({ kind: 'comment' })).toBe('comment');
  });

  it('a post needs the queue; an edit and a comment need queuedWrites too; unknown is never yes', () => {
    const estate = (publishQueue: boolean | null, queuedWrites: boolean | null) => ({
      publishQueue,
      queuedWrites,
    });
    expect(queuedWriteReady({}, estate(true, false))).toBe(true);
    expect(queuedWriteReady({ kind: 'edit' }, estate(true, false))).toBe(false);
    expect(queuedWriteReady({ kind: 'comment' }, estate(true, null))).toBe(false);
    expect(queuedWriteReady({ kind: 'edit' }, estate(true, true))).toBe(true);
    expect(queuedWriteReady({}, estate(null, true))).toBe(false);
    expect(queuedWriteReady({ kind: 'comment' }, estate(false, true))).toBe(false);
  });

  it('the comment picture keeps its own fields and drops what a post media adds', () => {
    const ref = {
      type: 'image' as const,
      mediaId: 'm',
      key: 'k',
      iv: 'i',
      mimeType: 'image/webp',
      size: 9,
      fileName: 'c.webp',
      placeholder: 'AAAA',
      caption: 'hi',
      encoding: 'x',
    };
    expect(commentMediaOf(ref)).toEqual({
      type: 'image',
      mediaId: 'm',
      key: 'k',
      iv: 'i',
      mimeType: 'image/webp',
      size: 9,
      fileName: 'c.webp',
    });
  });
});
