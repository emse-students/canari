import { describe, expect, it } from 'vitest';
import type { PostEntity } from '$lib/posts/api';
import { announcePublished, type PublishedAnnouncer } from './announcePublished';
import type { QueuedPost } from './publishQueueStore';

function announcer() {
  const said: unknown[] = [];
  const a: PublishedAnnouncer = {
    toast: (t) => said.push(['toast', t]),
    comment: (postId, change) => said.push(['comment', postId, change]),
    edited: (postId, updated) => said.push(['edited', postId, updated]),
    texts: { post: 'post published', edit: 'edit saved' },
    log: (l) => said.push(['log', l]),
  };
  return { a, said };
}

const base = { id: 'q', queuedAt: 1, media: [], landing: null };

describe('announcePublished', () => {
  it('a new post is a notice only: the page reads its feed again', () => {
    const { a, said } = announcer();
    announcePublished({ ...base, payload: { markdown: 'x' } } as QueuedPost, {}, a);
    expect(said).toEqual([['toast', 'post published']]);
  });

  it('an edit hands the edited post to the cards showing it', () => {
    const { a, said } = announcer();
    const updated = { id: 'p1' } as PostEntity;
    announcePublished(
      { ...base, kind: 'edit', postId: 'p1', keep: [], payload: { markdown: 'x' } },
      updated,
      a
    );
    expect(said).toEqual([
      ['toast', 'edit saved'],
      ['edited', 'p1', updated],
    ]);
  });

  it('a comment is upserted into the threads of its post, with no notice', () => {
    const { a, said } = announcer();
    const comment = { id: 'c1' };
    announcePublished(
      { ...base, kind: 'comment', postId: 'p1', payload: { text: 't' } },
      { ok: true, comment },
      a
    );
    expect(said).toEqual([['comment', 'p1', { kind: 'upsert', comment }]]);
  });

  it('an answer without what its kind promises is logged, never thrown', () => {
    const { a, said } = announcer();
    announcePublished({ ...base, kind: 'comment', postId: 'p1', payload: { text: 't' } }, {}, a);
    expect(said).toHaveLength(1);
    expect((said[0] as unknown[])[0]).toBe('log');
  });
});
