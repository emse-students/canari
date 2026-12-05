/**
 * The query of a profile's posts: one publisher named by the right key, the page size, the cursor
 * only when there is one, and the replays only for a client that can draw them.
 */
import { describe, expect, it } from 'vitest';
import { PUBLISHED_BY_PAGE, publishedByQuery } from './publishedBy';

const ASSO = '00000000-0000-4000-8000-000000000001';

describe('publishedByQuery', () => {
  it('names an association by associationId and a person by authorId, never both', () => {
    const a = new URLSearchParams(publishedByQuery({ kind: 'association', id: ASSO }));
    expect(a.get('associationId')).toBe(ASSO);
    expect(a.has('authorId')).toBe(false);
    const p = new URLSearchParams(publishedByQuery({ kind: 'person', id: 'u1' }));
    expect(p.get('authorId')).toBe('u1');
    expect(p.has('associationId')).toBe(false);
  });

  it('asks the default page, no cursor on the first page and no replay unless asked', () => {
    const q = new URLSearchParams(publishedByQuery({ kind: 'person', id: 'u1' }, { cursor: null }));
    expect(q.get('limit')).toBe(String(PUBLISHED_BY_PAGE));
    expect(q.has('cursor')).toBe(false);
    expect(q.has('withReplays')).toBe(false);
  });

  it('carries the cursor of the page before, and the replays when the client draws them', () => {
    const cursor = '2026-12-05T10:00:00.123456Z_00000000-0000-4000-8000-000000000009';
    const q = new URLSearchParams(
      publishedByQuery({ kind: 'person', id: 'u1' }, { cursor, withReplays: true })
    );
    expect(q.get('cursor')).toBe(cursor);
    expect(q.get('withReplays')).toBe('true');
  });
});
