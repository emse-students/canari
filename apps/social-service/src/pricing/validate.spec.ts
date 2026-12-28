import { BadRequestException } from '@nestjs/common';
import { TEST_GRID } from '../grid/grid.fixture';
import {
  AUDIENCE_COTISATION_BOTH_MODES,
  AUDIENCE_FORMATION_UNKNOWN,
  FIRST_PROMO_YEAR,
  parseAudienceCondition,
  parsePriceMatrix,
  type CriteriaContext,
} from './validate';

/**
 * What the parser refuses, and why each refusal is a real submitter rather than a style rule.
 *
 * The promo bound is the one added when `yearsToGraduation` was deleted. A promo outside it matches
 * NOBODY, for ever, and a criterion that silently matches nobody is exactly what this module exists
 * to catch - the graduation-year modes it replaced were themselves two criteria that matched nobody
 * and were saved without complaint.
 */
describe('criteria validation', () => {
  const ctx: CriteriaContext = {
    formations: TEST_GRID.formations.map((f) => f.slug),
    tierKeys: [],
    questions: new Map(),
  };
  /** Derived, never hard-coded: asserting a literal year would make this test expire. */
  const THIS_YEAR = new Date().getFullYear();

  const promoCondition = (values: unknown) =>
    parseAudienceCondition({ promo: { values } }, ctx, 'submitCondition');

  describe('a promo is an entry year between the founding year and today', () => {
    it('accepts both bounds and everything between', () => {
      expect(promoCondition([FIRST_PROMO_YEAR, 2024, THIS_YEAR])).toEqual({
        promo: { values: [FIRST_PROMO_YEAR, 2024, THIS_YEAR] },
      });
    });

    // The school did not exist, so no user can carry it. `2O24` typed for `2024` is how this is
    // really written, and it would price a whole cohort as "everyone else" in silence.
    it('refuses a year before the school existed', () => {
      expect(() => promoCondition([FIRST_PROMO_YEAR - 1])).toThrow(BadRequestException);
    });

    // Nobody has entered yet. A form saved with it prices nobody and nobody notices until autumn.
    it('refuses a year nobody can have entered in yet', () => {
      expect(() => promoCondition([THIS_YEAR + 1])).toThrow(BadRequestException);
    });

    it('names the offending year and the range, because the manager has to fix it', () => {
      expect(() => promoCondition([3024])).toThrow(
        `submitCondition.promo.values holds 3024, which is not a promo: they run from ${FIRST_PROMO_YEAR} to ${THIS_YEAR}.`
      );
    });

    it('refuses anything that is not a whole year', () => {
      expect(() => promoCondition(['2024'])).toThrow(BadRequestException);
      expect(() => promoCondition([2024.5])).toThrow(BadRequestException);
      expect(() => promoCondition(2024)).toThrow(BadRequestException);
    });

    // An empty criterion is not "no constraint", it is a criterion matching nobody.
    it('refuses an empty list', () => {
      expect(() => promoCondition([])).toThrow(BadRequestException);
    });

    it('refuses a condition with no criterion at all, which would apply to everybody', () => {
      expect(() => parseAudienceCondition({}, ctx, 'submitCondition')).toThrow(BadRequestException);
    });
  });

  // Owner, 2026-10-30: "ne detient pas", validated exactly as "detient" is.
  describe('a cotisation criterion NOT held', () => {
    const tiered: CriteriaContext = { ...ctx, tierKeys: [null, 'bde'] };
    const parse = (raw: unknown, c: CriteriaContext = tiered) =>
      parseAudienceCondition(raw, c, 'submitCondition');

    it('accepts a tier the association sells, and anyTier', () => {
      expect(parse({ notCotisation: { variantKeys: ['bde', null] } })).toEqual({
        notCotisation: { variantKeys: ['bde', null] },
      });
      expect(parse({ notCotisation: { anyTier: true } })).toEqual({
        notCotisation: { anyTier: true },
      });
    });

    it('refuses a tier the association does not sell, and an empty list', () => {
      expect(() => parse({ notCotisation: { variantKeys: ['nope'] } })).toThrow(
        BadRequestException
      );
      expect(() => parse({ notCotisation: { variantKeys: [] } })).toThrow(BadRequestException);
    });

    it('refuses it on an association with no cotisation', () => {
      expect(() => parse({ notCotisation: { anyTier: true } }, ctx)).toThrow(BadRequestException);
    });

    // One criterion, one mode: the pair is a contradiction or a roundabout spelling of one side.
    // What a 1.5.1 editor sends when a manager ticks a held tier on a "does not hold" condition: it
    // spreads `notCotisation` through and adds `cotisation`. Refused with a CODE, never prose only.
    it('refuses it beside a cotisation that must be held, typed', () => {
      let thrown: unknown;
      try {
        parse({ cotisation: { anyTier: true }, notCotisation: { variantKeys: ['bde'] } });
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(BadRequestException);
      expect((thrown as BadRequestException).getResponse()).toMatchObject({
        code: AUDIENCE_COTISATION_BOTH_MODES,
      });
    });
  });

  // A formation a profile cannot name matches nobody: refused where it is written, on both paths.
  describe('a formation criterion', () => {
    const codeOf = (parse: () => unknown): string | null => {
      try {
        parse();
        return null;
      } catch (e) {
        if (!(e instanceof BadRequestException)) throw e;
        return (e.getResponse() as { code?: string }).code ?? 'untyped';
      }
    };
    const condition = (values: unknown) =>
      codeOf(() => parseAudienceCondition({ formation: { values } }, ctx, 'showIf'));
    const dimension = (values: unknown) =>
      codeOf(() =>
        parsePriceMatrix(
          {
            dimensions: [
              { id: 'd1', kind: 'formation', buckets: [{ id: 'b1', label: 'F', values }] },
            ],
            cells: { b1: 1000, _others: 2000 },
          },
          ctx
        )
      );

    it.each([['a condition', condition] as const, ['a grid dimension', dimension] as const])(
      'accepts every formation a profile may name, on %s',
      (_path, parse) => {
        expect(parse(['ICM', 'ISMIN', 'FISA', 'PDIS', 'Autre'])).toBeNull();
      }
    );

    it.each([['a condition', condition] as const, ['a grid dimension', dimension] as const])(
      'refuses a formation no profile carries, typed, on %s',
      (_path, parse) => {
        // The legacy name of what a cursus now calls `Autre`, a case variant, one bad among good.
        expect(parse(['Master'])).toBe(AUDIENCE_FORMATION_UNKNOWN);
        expect(parse(['icm'])).toBe(AUDIENCE_FORMATION_UNKNOWN);
        expect(parse(['ICM', 'Doctorat'])).toBe(AUDIENCE_FORMATION_UNKNOWN);
      }
    );
  });

  // The dimension path shares the promo parser, so the bound cannot be bypassed by pricing on it.
  describe('a promo dimension of the grid', () => {
    const matrix = (values: number[]) => ({
      dimensions: [{ id: 'd1', kind: 'promo', buckets: [{ id: 'b1', label: '2A', values }] }],
      cells: { b1: 1000, _others: 2000 },
    });

    it('accepts a grid whose promos are real and whose cells are complete', () => {
      expect(parsePriceMatrix(matrix([2024]), ctx).dimensions[0]).toEqual({
        id: 'd1',
        kind: 'promo',
        buckets: [{ id: 'b1', label: '2A', values: [2024] }],
      });
    });

    it('refuses a promo outside the range, exactly as a condition does', () => {
      expect(() => parsePriceMatrix(matrix([THIS_YEAR + 1]), ctx)).toThrow(BadRequestException);
    });
  });
});
