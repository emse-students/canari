import { assertNoCashierOwed, LYDIA_CASHIERS_LIVE } from './lydia-cashier-claim';
import { countCashierDebt, CASHIER_DEBT_LISTED } from './lydia-cashiers-list';

/** A manager whose first query answers "not claimed" and whose second answers the cashier rows. */
const managerOf = (rows: Array<{ vendorToken: string; owed: boolean; untried: boolean }>) => ({
  query: jest
    .fn()
    .mockResolvedValueOnce([{ claimed: false }])
    .mockResolvedValueOnce(rows),
});

describe('assertNoCashierOwed - the platform admin override (backlog item 6)', () => {
  it('without the override, any owed number refuses, flagged or not', async () => {
    const manager = managerOf([{ vendorToken: 'v', owed: true, untried: false }]);
    await expect(assertNoCashierOwed(manager as never, 'a')).rejects.toMatchObject({
      response: { code: LYDIA_CASHIERS_LIVE },
    });
  });

  it('with the override, every owed number flagged lifts it and names the owed rows', async () => {
    const manager = managerOf([
      { vendorToken: 'v', owed: true, untried: false },
      { vendorToken: 'v', owed: false, untried: false },
    ]);
    await expect(assertNoCashierOwed(manager as never, 'a', null, true)).resolves.toEqual([
      { vendorToken: 'v', owed: true },
      { vendorToken: 'v' },
    ]);
  });

  it('with the override, one number never tried keeps the refusal', async () => {
    const manager = managerOf([
      { vendorToken: 'v', owed: true, untried: false },
      { vendorToken: 'v', owed: true, untried: true },
    ]);
    await expect(assertNoCashierOwed(manager as never, 'a', null, true)).rejects.toMatchObject({
      response: { code: LYDIA_CASHIERS_LIVE },
    });
  });

  it('the override never lifts a claim in flight', async () => {
    const manager = { query: jest.fn().mockResolvedValueOnce([{ claimed: true }]) };
    await expect(assertNoCashierOwed(manager as never, 'a', null, true)).rejects.toMatchObject({
      response: { code: 'LYDIA_CASHIER_IN_FLIGHT' },
    });
  });
});

describe('countCashierDebt - the flagged and departed rows, per association (backlog item 5)', () => {
  it('sums the rows, counts the associations and lists the first ones only', async () => {
    const rows = Array.from({ length: CASHIER_DEBT_LISTED + 2 }, (_, i) => ({
      id: `asso-${i}`,
      flagged: 1,
      departed: i === 0 ? 2 : 0,
    }));
    const query = jest.fn().mockResolvedValue(rows);
    const debt = await countCashierDebt(query);
    expect(debt.flagged).toBe(CASHIER_DEBT_LISTED + 2);
    expect(debt.departed).toBe(2);
    expect(debt.associations).toBe(CASHIER_DEBT_LISTED + 2);
    expect(debt.listed).toHaveLength(CASHIER_DEBT_LISTED);
    expect(String(query.mock.calls[0][0])).toContain('"removedAt" IS NULL');
  });

  it('an empty platform is a zero report', async () => {
    await expect(countCashierDebt(jest.fn().mockResolvedValue([]))).resolves.toEqual({
      flagged: 0,
      departed: 0,
      associations: 0,
      listed: [],
    });
  });
});
