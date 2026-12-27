import {
  fullOptionsOf,
  assertOptionPlaces,
  freesAPlace,
  isValidQuota,
  overbookedOptions,
  placesTakenBy,
  OPTION_PICKS_SQL,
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
    expect(quotaOptionsOf(items)).toEqual([
      { itemId: 'q1', optionId: 'a', quota: 3, perGuest: true },
    ]);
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
    { itemId: 'q1', optionId: 'a', quota: 2, perGuest: false },
    { itemId: 'q1', optionId: 'b', quota: 2, perGuest: false },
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

describe('a menu per guest: the places an answer takes', () => {
  const whole = { itemId: 'q1', optionId: 'a', quota: 3, perGuest: false };
  const each = { ...whole, perGuest: true };

  it('takes `seats` places of a whole-party pick, one per element of a per-guest list', () => {
    expect(placesTakenBy(whole, { q1: 'a' }, 3)).toBe(3);
    expect(placesTakenBy(whole, { q1: 'b' }, 3)).toBe(0);
    expect(placesTakenBy(each, { q1: ['a', 'b', 'a'] }, 3)).toBe(2);
    expect(placesTakenBy(each, { q1: 'a' }, 1)).toBe(1);
    expect(placesTakenBy(each, null, 2)).toBe(0);
  });

  it('a LEGACY STRING on a seat-list question counts the whole party, mark or no mark', () => {
    // Stored before the mark was switched on, or by a client that predates it: `seats` places.
    expect(placesTakenBy(each, { q1: 'a' }, 3)).toBe(3);
    expect(placesTakenBy(each, { q1: 'b' }, 3)).toBe(0);
    // A multiple choice's list is a set for the whole party: seats places, whatever its length.
    expect(placesTakenBy(whole, { q1: ['a', 'b'] }, 3)).toBe(3);
  });

  it('a list that is not one pick per seat counts the whole party, per distinct option', () => {
    // A short list stored on 3 seats (never accepted by a save) must not count 1: seats places.
    expect(placesTakenBy(each, { q1: ['a'] }, 3)).toBe(3);
    expect(placesTakenBy(each, { q1: ['a', 'a'] }, 3)).toBe(3);
    expect(placesTakenBy(each, { q1: ['a', 'a', 'a', 'a'] }, 3)).toBe(3);
    expect(placesTakenBy(each, { q1: ['b', 'b'] }, 3)).toBe(0);
    // A list holding a non-string is not complete: whole party per distinct string option.
    expect(placesTakenBy(each, { q1: ['a', 3, 'b'] }, 3)).toBe(3);
    expect(placesTakenBy(each, { q1: ['b', null, 'b'] }, 3)).toBe(0);
    // Complete: per element.
    expect(placesTakenBy(each, { q1: ['a', 'a', 'b'] }, 3)).toBe(2);
  });

  it('the mark itself never changes a count: only the type and the stored shape do', () => {
    const on = [{ ...choice([{ id: 'a', quota: 3 }]), quotaPerGuest: true }];
    const off = [choice([{ id: 'a', quota: 3 }])];
    expect(quotaOptionsOf(on)).toEqual(quotaOptionsOf(off));
    // A list stored while the mark was on, read after it went off (and the reverse for a string).
    const [opt] = quotaOptionsOf(off);
    expect(placesTakenBy(opt, { q1: ['a', 'a', 'b'] }, 3)).toBe(2);
    expect(placesTakenBy(opt, { q1: 'a' }, 3)).toBe(3);
  });

  const marked = [{ ...choice([{ id: 'a', quota: 3 }, { id: 'b' }]), quotaPerGuest: true }];

  it('flags the option as a seat list on a single-choice question, never on a multiple choice', () => {
    expect(quotaOptionsOf(marked)[0].perGuest).toBe(true);
    expect(
      quotaOptionsOf([
        { ...choice([{ id: 'a', quota: 3 }], 'multiple_choice'), quotaPerGuest: true },
      ])[0].perGuest
    ).toBe(false);
  });

  it('asks the per-guest question ids as the count statement parameter, and counts them one each', async () => {
    const query = jest.fn(async (..._args: unknown[]): Promise<any> => [
      { itemId: 'q1', optionId: 'a', n: 2 },
    ]);
    const full = await overbookedOptions({ query }, 'f1', marked, { q1: ['a', 'a'] }, null, 2);
    expect(query).toHaveBeenCalledWith(OPTION_PICKS_SQL, ['f1', ['q1'], [], ['q1']]);
    // 2 taken + 2 guests > 3
    expect(full.map((o) => o.optionId)).toEqual(['a']);
    // The SQL is the same rule: a list element on a seat-list question is one place, a string is `seats`.
    expect(OPTION_PICKS_SQL).toContain('a.item_id = ANY($4::text[])');
    // The length test sits INSIDE the array branch: AND order is not guaranteed in PostgreSQL.
    expect(OPTION_PICKS_SQL).toContain("CASE WHEN jsonb_typeof(a.val) = 'array' THEN");
    expect(OPTION_PICKS_SQL).toContain('AND jsonb_array_length(a.val) = s.seats');
    expect(OPTION_PICKS_SQL).not.toMatch(/jsonb_typeof\(a\.val\) = 'array'\s+AND/);
    // Only string elements are picks, in the SQL as in `pickedIds`.
    expect(OPTION_PICKS_SQL).toContain("AND jsonb_typeof(v.elem) = 'string'");
    expect(OPTION_PICKS_SQL).toContain("jsonb_typeof(e) <> 'string'");
    expect(OPTION_PICKS_SQL).toContain('ELSE s.seats END AS w');
    expect(OPTION_PICKS_SQL).toContain(
      "GROUP BY s.id, a.item_id, a.val, (v.elem #>> '{}'), s.seats"
    );
  });

  it('lets a party fit when its guests take fewer places than its seats', async () => {
    const query = jest.fn(async (..._args: unknown[]): Promise<any> => [
      { itemId: 'q1', optionId: 'a', n: 2 },
    ]);
    // 2 taken + 1 guest on a = 3 <= 3, although the party has 3 seats (whole-party would be 5).
    expect(
      await overbookedOptions({ query }, 'f1', marked, { q1: ['a', 'b', 'b'] }, null, 3)
    ).toEqual([]);
    const plain = [choice([{ id: 'a', quota: 3 }, { id: 'b' }])];
    expect(
      (await overbookedOptions({ query }, 'f1', plain, { q1: 'a' }, null, 3)).map((o) => o.optionId)
    ).toEqual(['a']);
  });

  it('an edit frees a place when an option takes fewer places, even if it stays picked', () => {
    const limited = quotaOptionsOf(marked);
    const frees = (before: unknown, after: unknown) =>
      freesAPlace(limited, { q1: before }, { q1: after }, 3);
    expect(frees(['a', 'a', 'b'], ['a', 'b', 'b'])).toBe(true);
    expect(frees(['a', 'b', 'b'], ['b', 'a', 'b'])).toBe(false);
    expect(frees(['a', 'b', 'b'], ['a', 'a', 'b'])).toBe(false);
    // A whole-party string moved to another option frees all its seats.
    expect(frees('a', 'b')).toBe(true);
  });

  it('an edit is refused only for places beyond those the row held', async () => {
    const query = jest.fn(async (..._args: unknown[]): Promise<any> => [
      { itemId: 'q1', optionId: 'a', n: 3 },
    ]);
    const edit = (answers: Record<string, unknown>, held: Record<string, unknown>) =>
      assertOptionPlaces({ query }, 'f1', marked, answers, {
        seats: 2,
        exceptSubmissionId: 's1',
        alreadyHeld: held,
      });
    // The option is full (3 of 3 without this row). A legacy string of 2 seats stays as it was.
    await expect(edit({ q1: 'a' }, { q1: 'a' })).resolves.toBeUndefined();
    // Same count of a: allowed (a swap).
    await expect(edit({ q1: ['b', 'a'] }, { q1: ['a', 'b'] })).resolves.toBeUndefined();
    // Fewer: allowed. More: refused.
    await expect(edit({ q1: ['b', 'b'] }, { q1: ['a', 'b'] })).resolves.toBeUndefined();
    await expect(edit({ q1: ['a', 'a'] }, { q1: ['a', 'b'] })).rejects.toMatchObject({
      response: { code: 'OPTION_FULL' },
    });
  });
});
