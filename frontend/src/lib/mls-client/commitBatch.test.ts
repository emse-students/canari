import { COMMIT_BATCH_MAX_GROUPS, CommitBatchQueue } from './commitBatch';

/**
 * A batch is what waited for the MLS mutex - read at the grant, bounded by a COUNT, one commit per
 * group - and what it leaves starts the next batch at once. No clock anywhere.
 */
describe('CommitBatchQueue', () => {
  const c = (groupId: string, tag = groupId) => ({ groupId, tag });

  it('starts ONE batch for a burst, and the batch takes everything that waited', () => {
    const q = new CommitBatchQueue<ReturnType<typeof c>>();
    expect(q.enqueue(c('a'))).toBe(true);
    expect(q.enqueue(c('b'))).toBe(false);
    expect(q.enqueue(c('c'))).toBe(false);

    const { batch, more } = q.takeAtGrant();
    expect(batch.map((x) => x.groupId)).toEqual(['a', 'b', 'c']);
    expect(more).toBe(false);
    // Nothing waits: the next commit starts a batch of its own.
    expect(q.enqueue(c('d'))).toBe(true);
  });

  it('never takes two commits of one group: the second waits for the next batch, in order', () => {
    const q = new CommitBatchQueue<ReturnType<typeof c>>();
    q.enqueue(c('a', 'a1'));
    q.enqueue(c('b'));
    q.enqueue(c('a', 'a2'));
    q.enqueue(c('c'));

    const first = q.takeAtGrant();
    expect(first.batch.map((x) => x.tag)).toEqual(['a1', 'b', 'c']);
    expect(first.more).toBe(true);
    // The batch left work: it asked for the next batch, so a new commit does not start another.
    expect(q.enqueue(c('d'))).toBe(false);

    const second = q.takeAtGrant();
    expect(second.batch.map((x) => x.tag)).toEqual(['a2', 'd']);
    expect(second.more).toBe(false);
  });

  it(`cuts a burst into batches of at most ${COMMIT_BATCH_MAX_GROUPS} groups, oldest first`, () => {
    const q = new CommitBatchQueue<ReturnType<typeof c>>();
    const ids = Array.from({ length: 40 }, (_, i) => `g${i}`);
    for (const id of ids) q.enqueue(c(id));

    const sizes: number[] = [];
    const taken: string[] = [];
    for (let more = true; more;) {
      const t = q.takeAtGrant();
      sizes.push(t.batch.length);
      taken.push(...t.batch.map((x) => x.groupId));
      more = t.more;
    }
    expect(sizes).toEqual([COMMIT_BATCH_MAX_GROUPS, COMMIT_BATCH_MAX_GROUPS, 8]);
    expect(taken).toEqual(ids);
    expect(q.size).toBe(0);
  });

  it('leaves a group named by `waitsForEarlier` - and its later commits - for the next batch, in order', () => {
    const q = new CommitBatchQueue<ReturnType<typeof c>>();
    q.enqueue(c('a', 'a1'));
    q.enqueue(c('b'));
    q.enqueue(c('a', 'a2'));

    // A commit of 'a' run alone asked first: neither Add of 'a' may go ahead of it.
    const first = q.takeAtGrant((x) => x.groupId === 'a');
    expect(first.batch.map((x) => x.tag)).toEqual(['b']);
    expect(first.heldBack.map((x) => x.tag)).toEqual(['a1']);
    expect(first.more).toBe(true);

    // That commit has run: the next batch takes 'a' in the order it was asked.
    const second = q.takeAtGrant();
    expect(second.batch.map((x) => x.tag)).toEqual(['a1']);
    const third = q.takeAtGrant();
    expect(third.batch.map((x) => x.tag)).toEqual(['a2']);
    expect(third.more).toBe(false);
  });
});
