/**
 * THE STABLE `code` OF THE REFUSALS OF THE PRICING GRID (ITS VALIDATION AND THE FACTS IT NEEDS).
 *
 * Each used to be a bare English sentence thrown at one site, so a client could tell it from another
 * only by its prose. A code is a TYPE: the client words it (or ignores it) by the code and never reads
 * the sentence. One code per cause, additive, never renamed. The row is `[status, sentence]`: the
 * status is the one the exception class carries and the sentence is the dev-facing English old
 * clients already read, kept for logs. A site with a dynamic detail passes it as `message`; the code
 * does not move. No code here repeats one of another registry (`refusal-body.spec.ts` checks it).
 */
import { defineRefusals } from './refusal-body';

export const PRICING_REFUSALS = {
  PRICING_ALL_UNAVAILABLE: [400, 'Every price of the grid is unavailable'],
  PRICING_PRICE_INVALID: [400, 'Price "..." must be a whole number of cents, at least 0.'],
  PRICING_GRID_EXTRA_PRICES: [
    400,
    'The pricing grid has ... price(s) that match no combination, starting with "...".',
  ],
  PRICING_GRID_INCOMPLETE: [
    400,
    'The pricing grid is incomplete: ... price(s) missing, starting with "...".',
  ],
  PRICING_GRID_TOO_LARGE: [
    400,
    'This grid would have ... prices to fill (limit ...). Use fewer groups.',
  ],
  PRICING_GROUPS_OVERLAP: [400, 'Two groups of a criterion can both apply to the same person'],
  PRICING_GROUP_DUPLICATE: [400, 'Duplicate group "..." in criterion "...".'],
  PRICING_OTHERS_RESERVED: [
    400,
    '"..." is reserved: every criterion already ends with an "everyone else" group.',
  ],
  PRICING_CRITERION_NO_GROUP: [
    400,
    'Criterion "..." has no group, so it separates nobody. Remove it or add a group.',
  ],
  PRICING_CRITERION_DUPLICATE: [400, 'Duplicate criterion "..." in the pricing grid.'],
  PRICING_NO_CRITERION: [400, 'A pricing grid needs at least one criterion.'],
  PRICING_CELL_UNKNOWN: [400, 'A price names a combination the grid does not have'],
  PRICING_FORMATIONS_UNAVAILABLE: [503, 'Cannot list formations right now. Try again in a moment.'],
  PRICING_PROFILE_UNAVAILABLE: [
    503,
    'Cannot check your profile right now, so this cannot be priced. Please try again in a moment.',
  ],
  PRICING_DIMENSIONS_NOT_A_LIST: [400, 'priceMatrix.dimensions must be a list.'],
  PRICING_KIND_INVALID: [400, '<where>.kind must be one of: cotisation, promo, formation, answer.'],
  PRICING_BUCKET_OPTION_UNKNOWN: [
    400,
    '<where>.buckets[...] names an option that question does not offer.',
  ],
  PRICING_QUESTION_NO_OPTIONS: [
    400,
    '<where> prices on a question that offers no options, so it separates nobody.',
  ],
  PRICING_QUESTION_UNKNOWN: [400, '<where>.questionId names a question that does not exist here.'],
  PRICING_BUCKET_LABEL_REQUIRED: [400, '<where>.buckets[...].label is required.'],
  PRICING_BUCKET_ID_REQUIRED: [400, '<where>.buckets[...].id is required.'],
  PRICING_BUCKETS_NOT_A_LIST: [400, '<where>.buckets must be a list.'],
  PRICING_ID_REQUIRED: [400, '<where>.id is required.'],
  PRICING_RULE_NO_CRITERION: [
    400,
    '<where> has no criterion, so it would apply to everybody. Remove it instead.',
  ],
  PRICING_ANSWER_OPTION_UNKNOWN: [
    400,
    '<where>.answer names an option that question does not offer.',
  ],
  PRICING_ANSWER_QUESTION_UNKNOWN: [
    400,
    '<where>.answer names a question that does not exist here.',
  ],
  PRICING_COTISATION_NOT_ENABLED: [
    400,
    '<where> refers to a cotisation, but this association has none: enable it and add a tier first.',
  ],
  PRICING_PROMO_OUT_OF_RANGE: [
    400,
    '<where> holds ..., which is not a promo: they run from ... to ....',
  ],
  PRICING_LIST_EMPTY: [400, '<where> cannot be empty.'],
  PRICING_YEAR_LIST_INVALID: [400, '<where> must be a list of whole years.'],
  PRICING_TIER_LIST_INVALID: [400, '<where> must be a list of cotisation tiers.'],
  PRICING_NOT_A_STRING_LIST: [400, '<where> must be a list of strings.'],
  PRICING_NOT_AN_OBJECT: [400, '<where> must be an object.'],
  PRICING_TIER_UNKNOWN: [400, 'Unknown cotisation tier "..." for this association.'],
  PRICING_TIER_REQUIRED: [
    400,
    'This association has no base cotisation tier, so a tier must be named.',
  ],
  PRICING_PROFILE_UNREADABLE: [
    503,
    'Cannot read your profile right now. Please try again in a moment.',
  ],
} as const;

export type PricingRefusalCode = keyof typeof PRICING_REFUSALS;

/**
 * Builds the body of a refusal of the pricing grid (its validation and the facts it needs).
 *
 * @param code A key of `PRICING_REFUSALS`; it decides the status and the default sentence.
 * @param message A site's own sentence (a key, a number) for logs, when it must say more.
 */
export const pricingAreaRefusal = defineRefusals(PRICING_REFUSALS);
