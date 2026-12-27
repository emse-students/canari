import {
  FORM_ANSWER_RETENTION_DAYS,
  FORM_CLOSED_AT_SQL,
  FormAnswerRetentionScheduler,
} from './form-answer-retention.scheduler';

/**
 * The run's SHAPE against a fake manager (the predicate itself is read from PostgreSQL by
 * `form-answer-retention.integration.spec.ts`): the window is 365 days, batches loop until empty, the
 * accounting link is cleared with each batch, and a failure is logged and swallowed by the tick.
 */
const NOW = new Date('2026-12-27T04:10:00.000Z');

function world(batches: string[][]) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const pending = [...batches];
  const run = (sql: string, params: unknown[] = []) => {
    queries.push({ sql, params });
    if (sql.includes('FROM gone'))
      return Promise.resolve((pending.shift() ?? []).map((id) => ({ id, formId: `form-${id}` })));
    if (sql.startsWith('UPDATE purchase_records'))
      return Promise.resolve([[], (params[0] as string[]).length]);
    if (sql.includes('GROUP BY s."formId"')) return Promise.resolve([{ formId: 'form-x', n: 2 }]);
    if (sql.startsWith('DELETE FROM form_respondents')) return Promise.resolve([[], 2]);
    if (sql.startsWith('DELETE FROM form_answers_held')) return Promise.resolve([[], 4]);
    return Promise.reject(new Error(`unexpected query ${sql}`));
  };
  const repo: any = {
    manager: { transaction: (fn: any) => fn({ query: run }), query: run },
    query: run,
  };
  return { scheduler: new FormAnswerRetentionScheduler(repo), queries };
}

const deletesSql = (qs: Array<{ sql: string }>) => qs.find((q) => q.sql.includes('FROM gone'))!.sql;

describe('FormAnswerRetentionScheduler', () => {
  it('keeps answers for a year after close and judges the earliest end of the form', () => {
    expect(FORM_ANSWER_RETENTION_DAYS).toBe(365);
    expect(FORM_CLOSED_AT_SQL).toContain('LEAST');
  });

  it('loops over batches, clears the accounting link of each, then the markers', async () => {
    const { scheduler, queries } = world([['a', 'b'], ['c'], []]);
    const report = await scheduler.purgeOnce(NOW);
    expect(report).toEqual({
      submissions: 3,
      recordsUnlinked: 3,
      respondents: 2,
      heldAnswers: 4,
      byForm: { 'form-a': 1, 'form-b': 1, 'form-c': 1 },
      stuck: { 'form-x': 2 },
    });
    // Money owed or moving is excluded and the candidates are locked, in the very statement.
    expect(deletesSql(queries)).toContain('SKIP LOCKED');
    expect(deletesSql(queries)).toContain('paid_over_capacity');
    expect(deletesSql(queries)).toContain('purchaseRecordedAt');
    const deletes = queries.filter((q) => q.sql.includes('FROM gone'));
    expect(deletes).toHaveLength(3);
    expect(deletes[0].params).toEqual([NOW.toISOString(), 365, 500]);
    expect(queries.filter((q) => q.sql.startsWith('UPDATE purchase_records'))).toHaveLength(2);
  });

  it('a failing run is swallowed by the tick (logged, nothing thrown)', async () => {
    const { scheduler } = world([]);
    jest.spyOn(scheduler, 'purgeOnce').mockRejectedValue(new Error('db down'));
    await expect(scheduler.purgeExpiredFormAnswers()).resolves.toBeUndefined();
  });
});
