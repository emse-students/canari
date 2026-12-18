import {
  fullOptionsOf,
  isValidQuota,
  normaliseOptionQuotas,
  OPTION_QUOTA_MAX,
  pickedLimited,
  quotaOptionsOf,
} from './option-quota';

const choice = (options: Record<string, unknown>[], type = 'single_choice') => ({
  id: 'q1',
  type,
  label: 'Navette',
  options,
});

describe('isValidQuota', () => {
  it('accepts a whole number from 1 to the maximum, and nothing else', () => {
    expect(isValidQuota(1)).toBe(true);
    expect(isValidQuota(OPTION_QUOTA_MAX)).toBe(true);
    for (const v of [0, -3, 1.5, OPTION_QUOTA_MAX + 1, '5', null, undefined, NaN]) {
      expect(isValidQuota(v)).toBe(false);
    }
  });
});

describe('quotaOptionsOf', () => {
  it('lists the limited options of a CHOICE question that have an id', () => {
    const items = [
      choice([{ id: 'a', quota: 3 }, { id: 'b' }, { quota: 9 }]),
      { id: 'q2', type: 'short_text', options: [{ id: 'x', quota: 4 }] },
    ];
    expect(quotaOptionsOf(items)).toEqual([{ itemId: 'q1', optionId: 'a', quota: 3 }]);
  });
});

describe('normaliseOptionQuotas', () => {
  it('keeps a valid quota and returns the same question untouched', () => {
    const item = choice([{ id: 'a', quota: 3 }]);
    expect(normaliseOptionQuotas([item])[0]).toBe(item);
  });

  it('drops a quota from a non-choice question, an "Autre", an option with no id, or a bad value', () => {
    const [text] = normaliseOptionQuotas([choice([{ id: 'a', quota: 3 }], 'short_text')]);
    expect(text.options[0]).not.toHaveProperty('quota');
    const [one] = normaliseOptionQuotas([
      choice([
        { id: 'o', quota: 3, other: true },
        { quota: 3 },
        { id: 'c', quota: 0 },
        { id: 'd', quota: 7 },
      ]),
    ]);
    expect(one.options.map((o: any) => o.quota)).toEqual([undefined, undefined, undefined, 7]);
  });
});

describe('pickedLimited', () => {
  const limited = [
    { itemId: 'q1', optionId: 'a', quota: 2 },
    { itemId: 'q1', optionId: 'b', quota: 2 },
  ];
  it('reads a single id and a list alike, and ignores what it does not name', () => {
    expect(pickedLimited(limited, { q1: 'a' })).toEqual([limited[0]]);
    expect(pickedLimited(limited, { q1: ['b', 'zzz'] })).toEqual([limited[1]]);
    expect(pickedLimited(limited, { q2: 'a' })).toEqual([]);
    expect(pickedLimited(limited, null)).toEqual([]);
  });
});

describe('fullOptionsOf', () => {
  it('asks the database nothing when no option has a quota', async () => {
    const query = jest.fn();
    const items = [choice([{ id: 'a' }, { id: 'b' }])];
    await expect(fullOptionsOf({ query }, 'form-1', items)).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });
});
