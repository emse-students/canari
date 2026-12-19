import { Log } from '$lib/utils/Log';
import { loggedRequestPath } from '$lib/utils/requestPath';
/**
 * The most JSON leaf values (string, number, boolean, null - objects and arrays themselves do not
 * count) one request body may carry. THE EDGE WAF IN FRONT OF EVERY ESTATE REFUSES, with an HTML 403
 * and before any service sees the request, a JSON body of more than 1000 leaves (found 2026-12-09:
 * a Minesweeper move log of ~5000 leaves was refused and the win lost; exactly 1000 passes, 1001
 * is refused). We conform, we never ask for the setting to change. The budget is that wall minus a
 * margin, so a body that is near it for a reason we did not count (a wrapper field added later)
 * still passes. A list that can outgrow it is chunked or packed by its caller, never sent whole.
 */
export const JSON_BODY_LEAF_BUDGET = 990;

/**
 * A JSON body over {@link JSON_BODY_LEAF_BUDGET}: thrown BEFORE the request is sent, because the
 * edge WAF would answer it with a 403 that no retry can change. A client bug (a list that was not
 * chunked), never a server verdict: classify by this type, not by message text. It is not a
 * transport failure and not an auth failure, so nothing retries it and nothing logs a user out.
 */
export class JsonBodyLeafBudgetError extends Error {
  constructor(
    readonly endpoint: string,
    readonly leaves: number
  ) {
    super(`JSON body of ${leaves} leaves exceeds the budget of ${JSON_BODY_LEAF_BUDGET}`);
    this.name = 'JsonBodyLeafBudgetError';
  }
}

/**
 * Counts the leaf values of a parsed JSON value, iteratively (a deep value cannot overflow the
 * stack). Stops counting past `stopAfter`, since the caller only needs to know it was exceeded.
 */
export function countJsonLeaves(value: unknown, stopAfter = Number.POSITIVE_INFINITY): number {
  let leaves = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0 && leaves <= stopAfter) {
    const v = stack.pop();
    if (Array.isArray(v)) {
      for (const item of v) stack.push(item);
    } else if (v !== null && typeof v === 'object') {
      for (const item of Object.values(v)) stack.push(item);
    } else {
      leaves += 1;
    }
  }
  return leaves;
}

/** True when `value`, sent as a JSON body, stays within {@link JSON_BODY_LEAF_BUDGET}. */
export function fitsLeafBudget(value: unknown): boolean {
  return countJsonLeaves(value, JSON_BODY_LEAF_BUDGET) <= JSON_BODY_LEAF_BUDGET;
}

/**
 * The one key of a PACKED body: `{ packedJson: "<the original body, stringified>" }` is a single leaf
 * however large the body is. The social and chat-delivery services unwrap it before any validation
 * (`packed-body.ts` of each app); docs/wiki/frontend/json-body-leaf-budget.md, "The packed envelope".
 */
export const PACKED_BODY_KEY = 'packedJson';

/**
 * The body to send for `body`: the object itself while it fits {@link JSON_BODY_LEAF_BUDGET} (every
 * server, old or new, reads it), the packed envelope only above it. THE OLD SHAPE WHEN IT FITS:
 * a stable reaches the stores before production deploys, and a server that predates the envelope
 * answers 400 to it, so a body that used to work is never packed (removal condition:
 * legacy-compatibility.md, "Packed request bodies").
 *
 * @param what Names the call, for the log line when a body is packed.
 */
export function packWhenOverBudget<T extends object>(
  body: T,
  what: string
): T | { [PACKED_BODY_KEY]: string } {
  if (fitsLeafBudget(body)) return body;
  Log.i('jsonLeafBudget', `${what}: body over ${JSON_BODY_LEAF_BUDGET} leaves, sent packed`);
  return { [PACKED_BODY_KEY]: JSON.stringify(body) };
}

/**
 * Refuses, with {@link JsonBodyLeafBudgetError}, a string body whose JSON has more leaves than the
 * budget. Anything that is not a string (FormData, Blob, bytes) or does not parse as JSON is not
 * counted here. A body shorter than `2 * budget + 1` characters cannot hold more leaves than the
 * budget (each leaf costs at least itself and a separator), so the common small body is not parsed.
 *
 * @param method HTTP method, for the log line.
 * @param url The request URL; only its path is logged (a query can carry what no log may).
 */
export function assertJsonLeafBudget(
  method: string,
  url: string,
  body: BodyInit | null | undefined
): void {
  if (typeof body !== 'string' || body.length < 2 * JSON_BODY_LEAF_BUDGET + 1) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    // Not JSON (a form-encoded or plain text body): the WAF's JSON argument rule is not ours to count.
    return;
  }
  const leaves = countJsonLeaves(parsed);
  if (leaves <= JSON_BODY_LEAF_BUDGET) return;
  // As a log may name it (requestPath.ts): a scheme's write route carries a dossier id.
  const endpoint = `${method} ${loggedRequestPath(url)}`;
  Log.w(
    'jsonLeafBudget',
    `${endpoint} not sent: ${leaves} JSON leaves, budget ${JSON_BODY_LEAF_BUDGET}`
  );
  throw new JsonBodyLeafBudgetError(endpoint, leaves);
}

/**
 * Splits a list into chunks that each fit {@link JSON_BODY_LEAF_BUDGET} once sent, with 40 leaves
 * left for the wrapper fields around the list. The chunk size is a pure function of the leaves one
 * item carries, so a caller states a fact about its item and never a number.
 *
 * @param items The list to send.
 * @param leavesPerItem Leaf values one item serializes to (an id string is 1, an object of three
 *   scalar fields is 3). At least 1.
 */
export function chunkForLeafBudget<T>(items: readonly T[], leavesPerItem: number): T[][] {
  const size = Math.max(1, Math.floor((JSON_BODY_LEAF_BUDGET - 40) / Math.max(1, leavesPerItem)));
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}
