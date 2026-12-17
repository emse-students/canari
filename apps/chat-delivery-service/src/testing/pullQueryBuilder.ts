import type { QueuedMessage } from '../entities/queued-message.entity';

/**
 * A fake of the query builder the pending pull (`MessagingService.pullMessages`) reads through, for
 * specs whose subject is NOT the paging: it serves `rows()` in the order given, honours the keyset
 * condition the way the database would (strictly after the `(instant, id)` pair), and has no
 * `offset` at all - the pull must never page by one. The paging itself is pinned by
 * `messaging.pending-page.spec.ts` and, on a real database, `messaging.pull-keyset.integration.spec.ts`.
 */
export function pullQueryBuilder(rows: () => Array<Partial<QueuedMessage>>) {
  const positionOf = (r: Partial<QueuedMessage>) => ({
    instant:
      (r.createdAt instanceof Date ? r.createdAt : new Date(0)).toISOString().slice(0, 23) + '000',
    id: String(r.id),
  });
  const state = { take: 0, keyset: null as { instant: string; id: string } | null };
  const qb = {
    leftJoinAndSelect: () => qb,
    addSelect: () => qb,
    where: () => qb,
    andWhere: (condition?: string, params?: { pullInstant?: string; pullId?: string }) => {
      if (condition && /q\."createdAt", q\."id"\) >/.test(condition)) {
        state.keyset = { instant: params?.pullInstant ?? '', id: params?.pullId ?? '' };
      }
      return qb;
    },
    orderBy: () => qb,
    addOrderBy: () => qb,
    limit: (n: number) => {
      state.take = n;
      return qb;
    },
    getRawAndEntities: async () => {
      const { keyset } = state;
      const after = keyset
        ? rows().filter((r) => {
            const p = positionOf(r);
            return p.instant > keyset.instant || (p.instant === keyset.instant && p.id > keyset.id);
          })
        : rows();
      const entities = after.slice(0, state.take);
      return {
        entities,
        raw: entities.map((r) => ({ q_id: r.id, pull_instant: positionOf(r).instant })),
      };
    },
  };
  return qb;
}

/** A readable row name as a UUID the cursor can carry: the hex of its characters, order-preserving. */
export const queuedRowId = (name: string): string =>
  `00000000-0000-4000-8000-${Buffer.from(name).toString('hex').padStart(12, '0')}`;

/** The name {@link queuedRowId} was made from. */
export const queuedRowName = (id: string): string =>
  Buffer.from(id.slice(24).replace(/^(00)+/, ''), 'hex').toString();
