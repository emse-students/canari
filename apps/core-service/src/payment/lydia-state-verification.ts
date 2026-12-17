import { verifyLydiaSignature } from './lydia-signature';
import { lydiaAmountString } from './lydia-payment-provider';
import type { CheckoutRequestLookup } from './payment-provider.interface';

/**
 * How a `request/state` answer is proven to come from Lydia AND to be about a request of the
 * expected amount.
 *
 * LYDIA'S DOCUMENTATION (`/api/request/state`, read 2026-10-27; MEASURED by request_uuid on 28 real
 * requests, 2026-12-17: all verify; by order_ref all 28 failed, see `verifyLydiaStateSignature`): "If a vendor_token is
 * provided, the return contains a signature. This signature ensures that you are connected to a
 * Lydia server. This signature is composed by: amount; request_id, request_uuid or order_ref (based
 * on what you give); business private token" - built like every Lydia signature (`signLydiaParams`:
 * MD5 of the `key=value` pairs sorted by key, joined by `&`, then `&` and the key).
 *
 * The answer carries NO amount (measured 2026-10-15), so the amount signed is the one the request
 * was issued for, known only to Lydia and to the caller: recomputing the signature over the
 * caller's EXPECTED amount verifies the origin and the amount in one comparison. The amount is
 * written exactly as `request/do` sent it (`lydiaAmountString`); Lydia signs that same
 * string (measured), and a wrong guess would fail CLOSED (`mismatch`, nothing settled), never open.
 *
 * WHAT IT DOES NOT COVER: the `state`. The documented composition leaves it out, so this proves
 * which request and which amount the answer is about, not what it says of them; the state rests on
 * the TLS read from Lydia's host, as it did before.
 */

/**
 * The verdict on one answer: `verified` (signed by the Business key over the expected amount and
 * the id read), `mismatch` (a signature that does not verify - another amount, another key, or a
 * malformed value), `unsigned` (Lydia answered none, e.g. the "not found" error of an order_ref
 * lookup), `unprovable` (a signed answer to an order_ref read: what Lydia signs there is NOT the
 * documented composition, measured 2026-12-17 on 28 real requests, so nothing can be recomputed and
 * the answer is neither proven nor accused), `no-key` (no Business key is stored for the vendor
 * token, so nothing can be verified and Lydia was not asked).
 */
export type RequestStateVerification =
  | 'verified'
  | 'mismatch'
  | 'unsigned'
  | 'unprovable'
  | 'no-key';

/**
 * The fields a `request/state` signature covers for a read BY `request_uuid`: the amount written
 * as `request/do` sent it, and the uuid. Measured on 28 real production requests (2026-12-17): all
 * 28 verify over exactly this, and one cent more is a `mismatch`. There is NO such composition for
 * an order_ref read - the same 28 requests read by order_ref all failed it - so none is guessed.
 */
export function lydiaStateSignedFields(
  lookup: { requestUuid: string },
  expectedAmountCents: number
): Record<string, string> {
  return { amount: lydiaAmountString(expectedAmountCents), request_uuid: lookup.requestUuid };
}

/**
 * Verifies a `request/state` answer's `signature` with the Business private token, over the
 * expected amount and the id the read named. Never throws; a null signature is `unsigned`. A read
 * by order_ref is `unprovable` whatever it carries: its signed composition is unknown, and calling
 * it a `mismatch` would accuse a good answer of being another key or amount. It is never
 * `verified`, so no caller may settle money on it.
 */
export function verifyLydiaStateSignature(
  lookup: CheckoutRequestLookup,
  expectedAmountCents: number,
  businessKey: string,
  signature: string | null
): Exclude<RequestStateVerification, 'no-key'> {
  if (signature === null) return 'unsigned';
  if ('orderRef' in lookup) return 'unprovable';
  return verifyLydiaSignature(
    lydiaStateSignedFields(lookup, expectedAmountCents),
    businessKey,
    signature
  )
    ? 'verified'
    : 'mismatch';
}
