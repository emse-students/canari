import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  HOMONYMS_IN_SPACE_SQL,
  NAME_TAKEN_IN_SPACE,
  SUBJECT_SQL,
  assertNameFreeInSpace,
  collidingIds,
  collidingRows,
  normalisedNameSql,
  promoSeparates,
  type HomonymRow,
} from './association-name-space';

const row = (over: Partial<HomonymRow> = {}): HomonymRow => ({
  otherId: 'other',
  type: 'association',
  promo: null,
  ...over,
});

/** A manager whose two reads answer what the test says: the subject, then the shared-space rows. */
function manager(
  subject: { type: string; promo: number | null; archived: boolean } | null,
  rows: HomonymRow[]
) {
  const query = jest.fn().mockImplementation(async (sql: string) => {
    if (sql === SUBJECT_SQL) return subject ? [{ ...subject, folded: 'bda' }] : [];
    if (sql === HOMONYMS_IN_SPACE_SQL) return rows;
    return [];
  });
  return { query } as unknown as EntityManager & { query: jest.Mock };
}

const ACTIVE = { type: 'association', promo: null, archived: false };

describe('promoSeparates: the year tells two LISTS apart, and only lists', () => {
  it('separates two lists of different years', () => {
    expect(promoSeparates({ type: 'list', promo: 2013 }, { type: 'list', promo: 2018 })).toBe(true);
  });
  it('does not separate the same year, a list without a year, or an association', () => {
    expect(promoSeparates({ type: 'list', promo: 2018 }, { type: 'list', promo: 2018 })).toBe(
      false
    );
    expect(promoSeparates({ type: 'list', promo: null }, { type: 'list', promo: 2018 })).toBe(
      false
    );
    expect(
      promoSeparates({ type: 'association', promo: 2013 }, { type: 'list', promo: 2018 })
    ).toBe(false);
  });
});

describe('collidingRows', () => {
  it('keeps every homonym a year does not separate', () => {
    const rows = [row({ otherId: 'a', type: 'list', promo: 2013 }), row({ otherId: 'b' })];
    expect(collidingRows({ type: 'list', promo: 2018 }, rows).map((r) => r.otherId)).toEqual(['b']);
  });
});

describe('normalisedNameSql', () => {
  it('trims, collapses whitespace and folds accents and case, with the search fold table', () => {
    const sql = normalisedNameSql('a.name', '$2', '$3');
    expect(sql).toContain('btrim(a.name)');
    expect(sql).toContain("'\\s+'");
    expect(sql).toContain('translate(');
    expect(sql).toContain('lower(');
  });
});

describe('assertNameFreeInSpace: the matrix of the rule', () => {
  it('lets a name through when no active entity has the same name AND the same audience (no row)', async () => {
    await expect(assertNameFreeInSpace(manager(ACTIVE, []), 'me')).resolves.toBeUndefined();
  });

  it('refuses a same-name, same-audience active entity, typed', async () => {
    const err = await assertNameFreeInSpace(manager(ACTIVE, [row()]), 'me').catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({ code: NAME_TAKEN_IN_SPACE });
  });

  it('judges an ARCHIVED entity never: archiving holds no name (the query is not even run)', async () => {
    const m = manager({ ...ACTIVE, archived: true }, [row()]);
    await expect(assertNameFreeInSpace(m, 'me')).resolves.toBeUndefined();
    expect(m.query).toHaveBeenCalledTimes(1);
  });

  it('lets two lists of different years share a name and a space', async () => {
    const list = { type: 'list', promo: 2013, archived: false };
    await expect(
      assertNameFreeInSpace(manager(list, [row({ type: 'list', promo: 2018 })]), 'me')
    ).resolves.toBeUndefined();
  });

  it('refuses two lists of the same year, and a list beside an association', async () => {
    const list = { type: 'list', promo: 2018, archived: false };
    await expect(
      assertNameFreeInSpace(manager(list, [row({ type: 'list', promo: 2018 })]), 'me')
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(assertNameFreeInSpace(manager(list, [row()]), 'me')).rejects.toBeInstanceOf(
      ConflictException
    );
  });

  it('charges only a NEW collision to an audience write (the baseline is let through)', async () => {
    const m = manager(ACTIVE, [row({ otherId: 'old' })]);
    await expect(assertNameFreeInSpace(m, 'me', new Set(['old']))).resolves.toBeUndefined();
    const n = manager(ACTIVE, [row({ otherId: 'old' }), row({ otherId: 'new' })]);
    await expect(assertNameFreeInSpace(n, 'me', new Set(['old']))).rejects.toBeInstanceOf(
      ConflictException
    );
  });

  it('collidingIds is the baseline: the ids of the homonyms met now', async () => {
    const ids = await collidingIds(manager(ACTIVE, [row({ otherId: 'x' })]), 'me');
    expect([...ids]).toEqual(['x']);
  });

  it('takes the per-name lock before reading, so two writes are ordered', async () => {
    const m = manager(ACTIVE, []);
    await assertNameFreeInSpace(m, 'me');
    const sqls = m.query.mock.calls.map((c) => String(c[0]));
    expect(sqls[1]).toContain('pg_advisory_xact_lock');
    expect(sqls[2]).toBe(HOMONYMS_IN_SPACE_SQL);
  });

  it('judges nothing for a row that does not exist', async () => {
    await expect(assertNameFreeInSpace(manager(null, [row()]), 'gone')).resolves.toBeUndefined();
  });
});
