import type { AssociationProduct } from '$lib/associations/api';
import { eurosToCents } from '$lib/associations/cotisationTiers';
import { Log } from '$lib/utils/Log';

/** What the product settings form typed for a product's own identity, still as text. */
export interface ProductIdentityFields {
  name: string;
  description: string;
  /** The base price in euros as typed; ignored when the price is not editable here. */
  priceEuros: string;
}

/** The fields a settings save may send for a product's identity: only what CHANGED. */
export interface ProductIdentityEdits {
  name?: string;
  description?: string;
  amountCents?: number;
}

export type ProductIdentityProblem = 'name-required' | 'price-invalid';

/**
 * Whether the settings panel offers a base price for this product.
 *
 * It does not when a grid is on (the grid REPLACES the fixed price, so a field still showing a
 * figure nothing charges would read as the truth) nor for a pay-what-you-want product with no fixed
 * price (there is no price to edit, the buyer types it).
 */
export function basePriceEditable(
  product: Pick<AssociationProduct, 'amountCents' | 'allowCustomAmount'>,
  gridded: boolean
): boolean {
  if (gridded) return false;
  return !(product.allowCustomAmount && product.amountCents == null);
}

/**
 * Turns the typed name, description and base price into the PATCH fields that changed, or says
 * what is wrong. Same bounds as the creation form (a name, a price of at least one cent).
 *
 * Only changed fields are sent: the server logs which ones changed, and a save that only touches a
 * limit must not look like a price edit. Past purchases keep the price they paid (they carry their
 * own amount), so a price sent here applies to the NEXT purchase only.
 */
export function productIdentityEdits(
  product: Pick<AssociationProduct, 'name' | 'description' | 'amountCents' | 'allowCustomAmount'>,
  fields: ProductIdentityFields,
  gridded: boolean
): { edits: ProductIdentityEdits } | { problem: ProductIdentityProblem } {
  const name = fields.name.trim();
  if (!name) {
    Log.d('ASSO', 'product settings refused: empty name');
    return { problem: 'name-required' };
  }
  const edits: ProductIdentityEdits = {};
  if (name !== product.name) edits.name = name;
  const description = fields.description.trim();
  if (description !== (product.description ?? '')) edits.description = description;
  if (basePriceEditable(product, gridded)) {
    const cents = eurosToCents(fields.priceEuros);
    if (cents === null || cents < 1) {
      Log.d('ASSO', 'product settings refused: price below one cent or not a number');
      return { problem: 'price-invalid' };
    }
    if (cents !== product.amountCents) edits.amountCents = cents;
  }
  return { edits };
}
