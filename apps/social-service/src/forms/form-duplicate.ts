import { randomUUID } from 'crypto';
import type { Form } from './entities/form.entity';
import type { CreateFormDto } from './dto/form.dto';

/**
 * DUPLICATING A FORM (owner, 2026-11-30: "dupliquer un formulaire (les questions, pas les reponses)").
 *
 * The copy is built as a CREATE the manager sent: the same content, new ids, no date, a draft. The
 * create then judges it with the rules of any save, so a form that is no longer valid is refused,
 * never cloned silently. What is copied and what is not is in `forms.md`; the pure half - the
 * input of that create - lives here so it is tested without a database.
 */

/** The 503 refusing a duplicate whose question images could not all be copied; nothing is created. */
export const FORM_DUPLICATE_IMAGE_COPY_FAILED = 'FORM_DUPLICATE_IMAGE_COPY_FAILED';

/**
 * The 422 refusing a duplicate because one question's image is gone, is not an image or is too large
 * to copy: a fact about that image, so retrying never helps. It carries `itemId` (the question,
 * under its id in the ORIGINAL), and the page names the question and says to remove the image from the
 * original and duplicate again. Nothing is created and no image of the other questions is kept.
 */
export const FORM_DUPLICATE_IMAGE_UNAVAILABLE = 'FORM_DUPLICATE_IMAGE_UNAVAILABLE';

/** An object, as opposed to null and an array. */
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The new id of every question and every option of `items`. (A matrix's rows are labels, not ids.)
 * An id is whatever the client minted - a UUID today, a short token in an older form - so it is NOT
 * recognised by its shape: `remapIds` rewrites it only in the fields that carry ids.
 */
export function freshIdMap(items: unknown): Map<string, string> {
  const map = new Map<string, string>();
  const take = (id: unknown) => {
    if (typeof id === 'string' && id !== '' && !map.has(id)) map.set(id, randomUUID());
  };
  for (const item of Array.isArray(items) ? items : []) {
    if (!isRecord(item)) continue;
    take(item.id);
    if (Array.isArray(item.options)) {
      for (const option of item.options) if (isRecord(option)) take(option.id);
    }
  }
  return map;
}

/**
 * The fields that hold the id of a question or of an option, wherever they sit: a question's and an
 * option's own `id`, `dependsOn` and `dependsValue`, an answer condition's `questionId` and
 * `optionIds` (`showIf`, `submitCondition`), a pricing dimension's `questionId` and its buckets'
 * `values`. A string anywhere else - a label, a description - is text and is never rewritten, whatever
 * it says.
 */
const ID_FIELDS = new Set(['id', 'dependsOn', 'dependsValue', 'questionId', 'optionIds', 'values']);

/**
 * `value` with the old id in every id field (above) replaced by its new one, at any depth. A priced
 * grid's own row and column ids are not in the map and stay as they are: they are scoped to their
 * question, and a price key is built from them.
 */
export function remapIds<T>(value: T, map: ReadonlyMap<string, string>, inIdField = false): T {
  if (typeof value === 'string') return (inIdField ? (map.get(value) ?? value) : value) as T;
  if (Array.isArray(value)) return value.map((v) => remapIds(v, map, inIdField)) as T;
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, remapIds(v, map, ID_FIELDS.has(k))])
    ) as T;
  }
  return value;
}

/** The content of a stored form as the create's input, the columns a create accepts and no other. */
export function inputFromForm(form: Form): Record<string, unknown> {
  return {
    description: form.description ?? undefined,
    basePrice: form.basePrice,
    maxSubmissions: form.maxSubmissions ?? undefined,
    waitlistEnabled: form.waitlistEnabled,
    requiresPayment: form.requiresPayment,
    paymentMethods: form.paymentMethods,
    items: form.items,
    priceMatrix: form.priceMatrix,
    submitCondition: form.submitCondition,
    grantsCotisation: form.grantsCotisation,
    cotisationVariantKey: form.cotisationVariantKey,
    anonymous: form.anonymous,
    isPublic: form.isPublic,
    guestFields: form.guestFields,
    respondentFields: form.respondentFields,
    allowMultipleSubmissions: form.allowMultipleSubmissions,
    allowAnswerEdit: form.allowAnswerEdit,
    allowCashPayment: form.allowCashPayment,
    allowOnlinePayment: form.allowOnlinePayment,
    cashPaymentExpiryDays: form.cashPaymentExpiryDays ?? undefined,
    fileRetentionDays: form.fileRetentionDays,
  };
}

/**
 * The create that makes the copy of `source` (a stored form's `inputFromForm`, or the editor's
 * unpublished revision of it): every question under a new id with every reference to it following,
 * no opening and no closing date, a DRAFT, under `title`, owned by the caller, in the same
 * association. The banner is not part of it (`forms.md`), and `gridRequiredSwitch` is set so a
 * priced grid keeps the required flag it was saved with.
 */
export function duplicateInput(
  source: Record<string, unknown>,
  params: { title: string; ownerId: string; associationId: string | null; clientCreateId?: string }
): CreateFormDto {
  const map = freshIdMap(source.items);
  const {
    opensAt: _opens,
    closedAt: _closes,
    draft: _draft,
    clientCreateId: _key,
    imageUrl: _banner,
    imageMediaId: _bannerMedia,
    ...content
  } = source;
  const remapped = remapIds(content, map);
  return {
    ...remapped,
    title: params.title,
    ownerId: params.ownerId,
    associationId: params.associationId,
    currency: 'eur',
    opensAt: undefined,
    closedAt: null,
    draft: true,
    gridRequiredSwitch: true,
    clientCreateId: params.clientCreateId,
  } as unknown as CreateFormDto;
}

/** `value` trimmed, or null when it is not a string or is blank: an association id, as the create reads it. */
export function trimmedOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}
