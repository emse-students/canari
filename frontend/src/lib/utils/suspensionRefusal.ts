/**
 * THE ONE PLACE A SUSPENSION ANSWER IS RECOGNISED AND TURNED INTO A TYPE.
 *
 * A suspended account is refused by nginx's `auth_request` before any service runs: a `403` whose
 * JSON body is `{ statusCode: 403, code: 'ACCOUNT_SUSPENDED' }`. That body repeats the status as
 * `statusCode`, so the destructive readers' origin test (`refusalOrigin`) used to read it as the
 * delivery service's own 403 - a MEMBERSHIP verdict - and retired conversations, forgot owed exits and
 * signed the person out. A suspension is a statement about the ACCOUNT, never about a group, a
 * session or a message (charter principle 2: the essential is never lost), so it is classified here,
 * ONCE, at the lowest seam every request passes (`trackedFetch`, and the MLS delivery API's own
 * fetch), and leaves as an {@link AccountSuspendedError} no 403 reader can see as a 403.
 *
 * Branches on the body's `code`, never on its words.
 */

import { AccountSuspendedError } from '$lib/stores/authErrors';
import { isAccountSuspended, noteSuspensionFromBody } from '$lib/stores/accountSuspension.svelte';

/** The `code` of the suspension refusal (server: `AuthController.suspensionRefusal`, nginx `@api_error_403`). */
export const ACCOUNT_SUSPENDED_CODE = 'ACCOUNT_SUSPENDED';

/** Whether a parsed body is the suspension refusal. */
export function isAccountSuspendedBody(body: unknown): boolean {
  return (
    !!body &&
    typeof body === 'object' &&
    (body as { code?: unknown }).code === ACCOUNT_SUSPENDED_CODE
  );
}

/**
 * Reads `res` (from a CLONE: the caller's body is untouched) and, when it is a 403 carrying the
 * suspension refusal, returns the parsed body. `null` for every other answer, including a 403 that is
 * not JSON (an edge's page) - said at debug, never silent.
 */
export async function suspensionBodyOf(res: Response): Promise<unknown> {
  if (res.status !== 403) return null;
  // `headers` read defensively: a test double of `fetch` answers a bare object.
  const type = res.headers?.get?.('content-type') ?? '';
  if (!/json/i.test(type)) return null;
  let body: unknown;
  try {
    body = JSON.parse(await res.clone().text());
  } catch (e) {
    console.debug('[SUSPENSION] a 403 with a JSON type did not parse - not the suspension:', e);
    return null;
  }
  return isAccountSuspendedBody(body) ? body : null;
}

/**
 * Returns `res`, or throws {@link AccountSuspendedError} when it is the suspension refusal - after
 * noting it, which raises the person's screen and stops every socket
 * (`accountSuspension.svelte.ts`). Nothing else is touched: no session is latched dead, no
 * conversation retired, no exit forgotten.
 */
export async function raiseIfSuspended(res: Response): Promise<Response> {
  const body = await suspensionBodyOf(res);
  if (body === null) return res;
  // SAID ONCE PER SUSPENSION (the store's own state is the memory: cleared at a sign-out or a lift),
  // since a screen sends several requests before it settles.
  if (isAccountSuspended()) {
    console.debug('[SUSPENSION] another request refused: the account is suspended');
  } else {
    console.warn('[SUSPENSION] the server refused a request: the account is suspended');
  }
  noteSuspensionFromBody(body);
  throw new AccountSuspendedError();
}

/** `fetchImpl` whose every answer passes {@link raiseIfSuspended}. */
export function refusingSuspension(fetchImpl: typeof fetch): typeof fetch {
  const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
    raiseIfSuspended(await fetchImpl(input, init));
  return wrapped as typeof fetch;
}
