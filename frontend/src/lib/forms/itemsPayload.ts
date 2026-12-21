import type { FormItem } from './api';
import { hasAnswerFormat } from './answerFormat';
import { PRODUCT_GRID_TYPE } from './productGridContract';
import { editorProductGrid, productGridPayload } from './productGridEditor';
import { formBlockPayload, isFormBlock } from './formBlocks';
import { quotaPayload } from './optionQuota';

/** Question types that carry no option list, so their options are dropped on save. */
const TYPES_WITHOUT_OPTIONS = [
  'short_text',
  'long_text',
  'linear_scale',
  'file',
  PRODUCT_GRID_TYPE,
];

/**
 * Question types whose options may carry a supplement. Any other type (a matrix) keeps its options
 * as columns at no price, so a question turned from a choice into a matrix drops its old supplements
 * rather than store prices its answer can never charge.
 */
const TYPES_WITH_PRICED_OPTIONS = ['single_choice', 'multiple_choice', 'dropdown'];

/**
 * Converts the builder's questions into the payload the API expects: prices in cents, blank
 * options dropped, matrix rows flattened to strings.
 *
 * Both admin screens carried a verbatim copy of this thirty-line mapping inside their `handleSave`,
 * which is a poor place for a money conversion to live twice - the euro-to-cent rounding is exactly
 * the kind of thing that must not be able to differ between creating a form and editing it.
 *
 * There is one supplement per option, not one per audience: who somebody is decides which CELL of
 * the pricing grid they land in, and a question the grid prices on carries no supplement at all.
 *
 * A priced grid (`product_grid`) carries its definition under `productGrid`, in the contract's
 * exact shape (`productGridPayload`: cents, one price per category x axis key); every other type
 * sends none - a question turned from a grid into a choice drops it here rather than on the server.
 * A grid's `required` is its "Obligatoire" switch, sent as the card holds it. `gridSwitch` false - an estate older
 * than the switch ([LEGACY], `gridRequiredSwitchOn`) - sends every grid `required: true`, the only
 * flag that server saves (it refuses anything else `PRODUCT_GRID_NOT_REQUIRED`).
 */
/**
 * A short text question's format as the API takes it: `number` with its bounds (cleared inputs are
 * left out, not sent as empty text) and its decimals switch, `phone` and `email` alone; a question
 * of any other type, or with no format, sends none - turned into another type it drops them here.
 */
function formatPayload(item: any): Record<string, unknown> {
  const none = { format: undefined, min: undefined, max: undefined, allowDecimals: undefined };
  if (item.type !== 'short_text' || !hasAnswerFormat(item)) return none;
  if (item.format !== 'number') return { ...none, format: item.format };
  const bound = (v: unknown) =>
    v === '' || v == null || !Number.isFinite(Number(v)) ? undefined : Number(v);
  return {
    format: 'number',
    min: bound(item.min),
    max: bound(item.max),
    allowDecimals: item.allowDecimals === true,
  };
}

export function toFormItemsPayload(items: any[], gridSwitch: boolean): FormItem[] {
  return items.map((item) => {
    // A text or image block is sent with a block's fields alone (`formBlockPayload`).
    if (isFormBlock(item)) return formBlockPayload(item) as unknown as FormItem;
    const hasOptions = !TYPES_WITHOUT_OPTIONS.includes(item.type);
    const pricesOptions = TYPES_WITH_PRICED_OPTIONS.includes(item.type);
    const { productGrid, ...rest } = item;
    return {
      ...rest,
      // A comment is a choice question's: a question turned into another type does not carry it.
      ...(!pricesOptions && item.allowComment ? { allowComment: false } : {}),
      ...formatPayload(item),
      ...(item.type === PRODUCT_GRID_TYPE && productGrid
        ? {
            productGrid: productGridPayload(productGrid),
            required: gridSwitch ? item.required === true : true,
          }
        : {}),
      options: hasOptions
        ? (item.options ?? [])
            .filter((opt: any) => opt.label?.trim())
            .map(({ quota, ...opt }: any) => ({
              ...opt,
              priceModifier:
                pricesOptions && opt.priceModifier != null
                  ? Math.round(opt.priceModifier * 100)
                  : 0,
              // A limited option on a choice question; an empty or invalid field sends no key.
              ...(pricesOptions && !opt.other && quotaPayload(quota) !== undefined
                ? { quota: quotaPayload(quota) }
                : {}),
            }))
        : [],
      rows: (item.rows ?? [])
        .map((r: any) => (typeof r === 'string' ? r : r.value))
        .filter(Boolean),
    };
  });
}

/**
 * The reverse trip, for the edit screen: cents back to euros so the inputs can bind to them.
 *
 * A form that takes no payment reads every supplement as zero rather than showing the stored
 * cents, so turning payment off and saving cannot silently keep old prices alive. A priced grid's
 * prices are read back as stored either way: a grid always charges, and the save refuses it on a
 * form without payment (`PRODUCT_GRID_REQUIRES_PAYMENT`) instead of zeroing what was typed.
 */
export function fromFormItems(items: any[], requiresPayment: boolean): any[] {
  return (items ?? []).map((item: any) => ({
    ...item,
    ...(item.type === PRODUCT_GRID_TYPE
      ? { productGrid: editorProductGrid(item.productGrid) }
      : {}),
    options:
      item.options?.map((opt: any) => ({
        ...opt,
        priceModifier: requiresPayment ? (opt.priceModifier ?? 0) / 100 : 0,
      })) || [],
    rows: item.rows || [],
  }));
}
