import {
  CAMPUS_MEMBERSHIP_SQL,
  GROWTH_MONTHS,
  growthMonths,
  readAccountTotals,
  type RunQuery,
} from './admin-account-totals';

const NOW = new Date('2026-12-17T10:00:00Z');

describe('the account totals of the observatory', () => {
  it('names the twelve months ending with the current one, across a year boundary', () => {
    const months = growthMonths(NOW);
    expect(months).toHaveLength(GROWTH_MONTHS);
    expect(months[0]).toBe('2026-01');
    expect(months[11]).toBe('2026-12');
    expect(growthMonths(new Date('2027-02-10T00:00:00Z'))[0]).toBe('2026-03');
  });

  it('names the current month in Paris: 23:30 UTC on 30 November is already December there', () => {
    expect(growthMonths(new Date('2026-11-30T23:30:00Z'))[11]).toBe('2026-12');
    expect(growthMonths(new Date('2026-11-30T22:30:00Z'))[11]).toBe('2026-11');
  });

  it('counts, fills the months nobody signed up in with a true zero, and asks from the first month', async () => {
    const run = jest.fn(async (sql: string) =>
      sql.includes('membership')
        ? []
        : sql.includes('GROUP BY')
          ? [
              { month: '2026-10', created: 40 },
              { month: '2026-12', created: '7' },
            ]
          : [{ total: '1234' }]
    );
    const answer = await readAccountTotals(run as unknown as RunQuery, NOW);
    expect(answer.total).toBe(1234);
    expect(answer.monthly.find((m) => m.month === '2026-10')?.created).toBe(40);
    expect(answer.monthly.find((m) => m.month === '2026-12')?.created).toBe(7);
    expect(answer.monthly.find((m) => m.month === '2026-11')?.created).toBe(0);
    expect(run).toHaveBeenCalledWith(expect.any(String), ['2026-01-01']);
  });

  it('counts accounts per campus, with a "no campus" bucket, from the one membership fragment', async () => {
    const run = jest.fn(async (sql: string) =>
      sql.includes('membership')
        ? [
            { campus: 'saint-etienne', accounts: '600' },
            { campus: 'gardanne', accounts: 25 },
            { campus: null, accounts: 3 },
            { campus: '', accounts: 1 },
          ]
        : sql.includes('GROUP BY')
          ? []
          : [{ total: 629 }]
    );
    const answer = await readAccountTotals(run as unknown as RunQuery, NOW);
    expect(answer.byCampus).toEqual([
      { campus: 'saint-etienne', accounts: 600 },
      { campus: 'gardanne', accounts: 25 },
      { campus: null, accounts: 3 },
      { campus: null, accounts: 1 },
    ]);
    const campusSql = run.mock.calls.map((c) => c[0]).find((q) => q.includes('membership'))!;
    expect(campusSql).toContain(CAMPUS_MEMBERSHIP_SQL);
    expect(campusSql).toContain('COUNT(DISTINCT id)');
  });

  it('serialises numbers and month labels only: an identity a row carries never reaches the answer', async () => {
    const leaky = jest.fn(async (sql: string) =>
      sql.includes('membership')
        ? [{ campus: 'gardanne', accounts: 2, id: 'user-secret-id', email: 'ana@example.org' }]
        : sql.includes('GROUP BY')
          ? [
              {
                month: '2026-12',
                created: 1,
                id: 'user-secret-id',
                displayName: 'Ana Dupont',
                email: 'ana@example.org',
              },
            ]
          : [
              {
                total: 5,
                id: 'user-secret-id',
                displayName: 'Ana Dupont',
                email: 'ana@example.org',
              },
            ]
    );
    const wire = JSON.stringify(await readAccountTotals(leaky as unknown as RunQuery, NOW));
    for (const identity of ['user-secret-id', 'Ana Dupont', 'ana@example.org']) {
      expect(wire).not.toContain(identity);
    }
    expect(Object.keys(JSON.parse(wire)).sort()).toEqual(['byCampus', 'monthly', 'total']);
  });
});
