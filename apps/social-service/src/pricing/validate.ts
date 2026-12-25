import { BadRequestException } from '@nestjs/common';
import { OTHERS_BUCKET_ID, type AudienceCondition, type Dimension } from './audience';
import type { Grid } from '../grid/grid';
import {
  assertMatrixValid,
  type CellValue,
  type PriceMatrix,
  type PricedSubject,
} from './price-matrix';
import { pricingAreaRefusal } from '../common/pricing-refusal-codes';

/**
 * Turns the untyped documents a client sends into the typed criteria this module evaluates, or
 * refuses them.
 *
 * Structural validation lives here rather than in nested class-validator DTOs: a criterion is a
 * small discriminated document whose validity depends on things a decorator cannot see - the
 * association's own cotisation tiers, and the ids of the questions in the very form being saved. A
 * `@ValidateNested` tree over four optional shapes would still need this function, and then there
 * would be two places to keep in step.
 *
 * Every refusal below is a submitter who would otherwise have had no price, a criterion that
 * silently matches nobody, or a price decided by the order of two groups.
 */
export interface CriteriaContext {
  /** The formation slugs of the grid (WP-D1b): a condition may name no other. */
  formations: readonly string[];
  /** `variantKey`s the beneficiary association sells; `null` is the base tier. */
  tierKeys: (string | null)[];
  /**
   * The questions the answer dimension may price on, and the option ids each offers.
   *
   * EMPTY for a boutique product, which has no questions - which is also what refuses an `answer`
   * dimension there, rather than a second list of allowed kinds that could disagree with this one.
   */
  questions: Map<string, Set<string>>;
}

/**
 * The context a set of questions is validated in: the association's cotisation tiers, and each
 * question's option ids. ONE builder for every caller (a form, a booking space), so a form and a
 * space agree on what a condition may name.
 */
export function criteriaContextFor(
  tiers: readonly { variantKey: string | null }[],
  items: readonly { id?: string; options?: readonly { id?: string }[] }[],
  grid: Grid
): CriteriaContext {
  return {
    formations: grid.formations.map((f) => f.slug),
    tierKeys: tiers.map((t) => t.variantKey),
    questions: new Map(
      items.map((item) => [
        item.id as string,
        new Set<string>((item.options ?? []).map((o) => o.id).filter((x): x is string => !!x)),
      ])
    ),
  };
}

function asRecord(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BadRequestException(
      pricingAreaRefusal('PRICING_NOT_AN_OBJECT', `${where} must be an object.`)
    );
  }
  return value as Record<string, unknown>;
}

function asStringArray(value: unknown, where: string): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new BadRequestException(
      pricingAreaRefusal('PRICING_NOT_A_STRING_LIST', `${where} must be a list of strings.`)
    );
  }
  if (value.length === 0)
    throw new BadRequestException(
      pricingAreaRefusal('PRICING_LIST_EMPTY', `${where} cannot be empty.`)
    );
  return value as string[];
}

/**
 * The `code` of the 400 a criterion gets when it names a formation no profile can carry. Worded by
 * the client through Paraglide (`paymentRefusal.ts`).
 */
export const AUDIENCE_FORMATION_UNKNOWN = 'AUDIENCE_FORMATION_UNKNOWN';

/**
 * Formation values: each one of the formations a profile may name (the grid's formations, the list a
 * cursus is validated against). Any other string matches NOBODY, for ever - a question nobody sees,
 * a form nobody may submit, a priced cell nobody falls in - so it is refused where it is written,
 * for a condition and for a grid dimension alike.
 */
function asFormationValues(value: unknown, where: string, ctx: CriteriaContext): string[] {
  const values = asStringArray(value, where);
  const known = ctx.formations;
  const unknown = values.filter((v) => !known.includes(v));
  if (unknown.length > 0) {
    throw new BadRequestException({
      statusCode: 400,
      code: AUDIENCE_FORMATION_UNKNOWN,
      message: `${where} names a formation no profile carries; known: ${known.join(', ')}.`,
    });
  }
  return values;
}

/** Cotisation keys: strings, or `null` for the base tier - which is a value, not a missing one. */
function asTierKeys(value: unknown, where: string, ctx: CriteriaContext): (string | null)[] {
  if (!Array.isArray(value) || value.some((v) => v !== null && typeof v !== 'string')) {
    throw new BadRequestException(
      pricingAreaRefusal(
        'PRICING_TIER_LIST_INVALID',
        `${where} must be a list of cotisation tiers.`
      )
    );
  }
  if (value.length === 0)
    throw new BadRequestException(
      pricingAreaRefusal('PRICING_LIST_EMPTY', `${where} cannot be empty.`)
    );
  const keys = value as (string | null)[];
  for (const key of keys) {
    if (!ctx.tierKeys.some((k) => k === key)) {
      throw new BadRequestException(
        key
          ? pricingAreaRefusal(
              'PRICING_TIER_UNKNOWN',
              `Unknown cotisation tier "${key}" for this association.`
            )
          : pricingAreaRefusal('PRICING_TIER_REQUIRED')
      );
    }
  }
  return keys;
}

/**
 * A promo is an ENTRY year, bounded by the school's founding year and today.
 *
 * The bounds are not decoration: a promo outside them matches nobody, for ever, and a criterion
 * that silently matches nobody is exactly what this module refuses. `2O24` typed for `2024` is the
 * realistic way one is written, and it would price a whole cohort as "everyone else" in silence.
 */
export const FIRST_PROMO_YEAR = 1816;

function asPromoValues(value: unknown, where: string, now: Date = new Date()): number[] {
  if (!Array.isArray(value) || value.some((v) => !Number.isInteger(v))) {
    throw new BadRequestException(
      pricingAreaRefusal('PRICING_YEAR_LIST_INVALID', `${where} must be a list of whole years.`)
    );
  }
  if (value.length === 0)
    throw new BadRequestException(
      pricingAreaRefusal('PRICING_LIST_EMPTY', `${where} cannot be empty.`)
    );
  const lastYear = now.getFullYear();
  for (const year of value as number[]) {
    if (year < FIRST_PROMO_YEAR || year > lastYear) {
      throw new BadRequestException(
        pricingAreaRefusal(
          'PRICING_PROMO_OUT_OF_RANGE',
          `${where} holds ${year}, which is not a promo: they run from ${FIRST_PROMO_YEAR} to ${lastYear}.`
        )
      );
    }
  }
  return value as number[];
}

/** A cotisation criterion needs the association to actually sell a cotisation. */
function assertSellsCotisation(ctx: CriteriaContext, where: string): void {
  if (ctx.tierKeys.length === 0) {
    throw new BadRequestException(
      pricingAreaRefusal(
        'PRICING_COTISATION_NOT_ENABLED',
        `${where} refers to a cotisation, but this association has none: enable it and add a tier first.`
      )
    );
  }
}

/**
 * The `code` of the 400 a condition gets when it names a cotisation both as held (`cotisation`) and
 * as not held (`notCotisation`). Worded by the client through Paraglide (`paymentRefusal.ts`).
 */
export const AUDIENCE_COTISATION_BOTH_MODES = 'AUDIENCE_COTISATION_BOTH_MODES';

/**
 * A cotisation criterion, held (`cotisation`) or not held (`notCotisation`): one shape, one check,
 * so the two modes cannot come to accept different tiers.
 */
function parseCotisationCriterion(
  raw: unknown,
  ctx: CriteriaContext,
  where: string
): NonNullable<AudienceCondition['cotisation']> {
  const c = asRecord(raw, where);
  assertSellsCotisation(ctx, where);
  if (c.anyTier === true) return { anyTier: true };
  return { variantKeys: asTierKeys(c.variantKeys, `${where}.variantKeys`, ctx) };
}

/** Validates and normalises one condition - a question's visibility, or who may submit. */
export function parseAudienceCondition(
  raw: unknown,
  ctx: CriteriaContext,
  where: string
): AudienceCondition {
  const doc = asRecord(raw, where);
  const condition: AudienceCondition = {};

  // One cotisation criterion per condition, held OR not held. Both at once is either a contradiction
  // (`anyTier` on one side matches nobody) or a roundabout spelling of one of them, and the editor
  // offers a single mode - so a pair it could not show is refused rather than stored. Typed, because
  // the one editor that sends it is an older one (it spreads `notCotisation` through and adds
  // `cotisation` beside it): a newer client words the code, an older one shows the sentence.
  if (doc.cotisation !== undefined && doc.notCotisation !== undefined) {
    throw new BadRequestException({
      statusCode: 400,
      code: AUDIENCE_COTISATION_BOTH_MODES,
      message:
        `${where} both requires and excludes a cotisation: keep one of the two ` +
        '(update the app to edit a "does not hold" condition).',
    });
  }
  if (doc.cotisation !== undefined) {
    condition.cotisation = parseCotisationCriterion(doc.cotisation, ctx, `${where}.cotisation`);
  }
  if (doc.notCotisation !== undefined) {
    condition.notCotisation = parseCotisationCriterion(
      doc.notCotisation,
      ctx,
      `${where}.notCotisation`
    );
  }
  if (doc.promo !== undefined) {
    const p = asRecord(doc.promo, `${where}.promo`);
    condition.promo = { values: asPromoValues(p.values, `${where}.promo.values`) };
  }
  if (doc.formation !== undefined) {
    const f = asRecord(doc.formation, `${where}.formation`);
    condition.formation = { values: asFormationValues(f.values, `${where}.formation.values`, ctx) };
  }
  if (doc.answer !== undefined) {
    const a = asRecord(doc.answer, `${where}.answer`);
    const questionId = typeof a.questionId === 'string' ? a.questionId : '';
    const options = ctx.questions.get(questionId);
    if (!options) {
      throw new BadRequestException(
        pricingAreaRefusal(
          'PRICING_ANSWER_QUESTION_UNKNOWN',
          `${where}.answer names a question that does not exist here.`
        )
      );
    }
    const optionIds = asStringArray(a.optionIds, `${where}.answer.optionIds`);
    for (const id of optionIds) {
      if (!options.has(id)) {
        throw new BadRequestException(
          pricingAreaRefusal(
            'PRICING_ANSWER_OPTION_UNKNOWN',
            `${where}.answer names an option that question does not offer.`
          )
        );
      }
    }
    condition.answer = { questionId, optionIds };
  }

  if (Object.keys(condition).length === 0) {
    throw new BadRequestException(
      pricingAreaRefusal(
        'PRICING_RULE_NO_CRITERION',
        `${where} has no criterion, so it would apply to everybody. Remove it instead.`
      )
    );
  }
  return condition;
}

/**
 * Validates and normalises one criterion: a dimension of a form's price grid, or the tier criterion
 * of a priced grid question (`forms/product-grid.ts`), which reuses it so a category means the same
 * thing in both. `where` names it in a refusal.
 */
export function parseDimension(raw: unknown, ctx: CriteriaContext, where: string): Dimension {
  const doc = asRecord(raw, where);
  const id = typeof doc.id === 'string' && doc.id.trim() ? doc.id : '';
  if (!id)
    throw new BadRequestException(
      pricingAreaRefusal('PRICING_ID_REQUIRED', `${where}.id is required.`)
    );
  if (!Array.isArray(doc.buckets)) {
    throw new BadRequestException(
      pricingAreaRefusal('PRICING_BUCKETS_NOT_A_LIST', `${where}.buckets must be a list.`)
    );
  }

  const base = (raw: unknown, i: number) => {
    const b = asRecord(raw, `${where}.buckets[${i}]`);
    const bucketId = typeof b.id === 'string' && b.id.trim() ? b.id : '';
    if (!bucketId)
      throw new BadRequestException(
        pricingAreaRefusal('PRICING_BUCKET_ID_REQUIRED', `${where}.buckets[${i}].id is required.`)
      );
    if (bucketId === OTHERS_BUCKET_ID) {
      throw new BadRequestException(
        pricingAreaRefusal(
          'PRICING_OTHERS_RESERVED',
          `"${OTHERS_BUCKET_ID}" is reserved: every criterion already ends with an "everyone else" group.`
        )
      );
    }
    const label = typeof b.label === 'string' ? b.label.trim() : '';
    if (!label)
      throw new BadRequestException(
        pricingAreaRefusal(
          'PRICING_BUCKET_LABEL_REQUIRED',
          `${where}.buckets[${i}].label is required.`
        )
      );
    return { doc: b, id: bucketId, label };
  };

  switch (doc.kind) {
    case 'cotisation': {
      assertSellsCotisation(ctx, where);
      return {
        id,
        kind: 'cotisation',
        buckets: doc.buckets.map((raw, i) => {
          const { doc: b, id: bucketId, label } = base(raw, i);
          return b.anyTier === true
            ? { id: bucketId, label, anyTier: true }
            : {
                id: bucketId,
                label,
                variantKeys: asTierKeys(b.variantKeys, `${where}.buckets[${i}].variantKeys`, ctx),
              };
        }),
      };
    }
    case 'promo': {
      return {
        id,
        kind: 'promo',
        buckets: doc.buckets.map((raw, i) => {
          const { doc: b, id: bucketId, label } = base(raw, i);
          return {
            id: bucketId,
            label,
            values: asPromoValues(b.values, `${where}.buckets[${i}].values`),
          };
        }),
      };
    }
    case 'formation':
      return {
        id,
        kind: 'formation',
        buckets: doc.buckets.map((raw, i) => {
          const { doc: b, id: bucketId, label } = base(raw, i);
          return {
            id: bucketId,
            label,
            values: asFormationValues(b.values, `${where}.buckets[${i}].values`, ctx),
          };
        }),
      };
    case 'answer': {
      const questionId = typeof doc.questionId === 'string' ? doc.questionId : '';
      const options = ctx.questions.get(questionId);
      if (!options) {
        throw new BadRequestException(
          pricingAreaRefusal(
            'PRICING_QUESTION_UNKNOWN',
            `${where}.questionId names a question that does not exist here.`
          )
        );
      }
      if (options.size === 0) {
        throw new BadRequestException(
          pricingAreaRefusal(
            'PRICING_QUESTION_NO_OPTIONS',
            `${where} prices on a question that offers no options, so it separates nobody.`
          )
        );
      }
      return {
        id,
        kind: 'answer',
        questionId,
        buckets: doc.buckets.map((raw, i) => {
          const { doc: b, id: bucketId, label } = base(raw, i);
          const values = asStringArray(b.values, `${where}.buckets[${i}].values`);
          for (const v of values) {
            if (!options.has(v)) {
              throw new BadRequestException(
                pricingAreaRefusal(
                  'PRICING_BUCKET_OPTION_UNKNOWN',
                  `${where}.buckets[${i}] names an option that question does not offer.`
                )
              );
            }
          }
          return { id: bucketId, label, values };
        }),
      };
    }
    default:
      throw new BadRequestException(
        pricingAreaRefusal(
          'PRICING_KIND_INVALID',
          `${where}.kind must be one of: cotisation, promo, formation, answer.`
        )
      );
  }
}

/**
 * Validates and normalises a whole grid.
 *
 * `assertMatrixValid` then checks what only the assembled document can show: completeness,
 * non-overlapping groups, and the cell count. Kept as two functions because the second is the one a
 * test wants to call with a hand-written matrix, without a form or an association in sight.
 */
export function parsePriceMatrix(
  raw: unknown,
  ctx: CriteriaContext,
  subject: PricedSubject = 'form'
): PriceMatrix {
  const doc = asRecord(raw, 'priceMatrix');
  if (!Array.isArray(doc.dimensions)) {
    throw new BadRequestException(pricingAreaRefusal('PRICING_DIMENSIONS_NOT_A_LIST'));
  }
  const cells = asRecord(doc.cells, 'priceMatrix.cells');
  // Values are checked by `assertMatrixValid`, which is the one place that knows a cell may be a
  // number OR the null that means "this combination does not exist".
  const matrix: PriceMatrix = {
    dimensions: doc.dimensions.map((d, i) =>
      parseDimension(d, ctx, `priceMatrix.dimensions[${i}]`)
    ),
    cells: cells as Record<string, CellValue>,
  };
  assertMatrixValid(matrix, undefined, subject);
  return matrix;
}
