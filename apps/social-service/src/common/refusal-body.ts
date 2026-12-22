/**
 * THE BODY OF A CODED REFUSAL, with its status repeated.
 *
 * A refusal is told apart by a stable `code`, never by the sentence beside it (durable rule: never
 * branch on an error message). The body keeps `statusCode`, the field Nest's own envelope carries,
 * because the client reads WHO refused from the body of a 404 or 403 that decides a destructive
 * step (`refusalOrigin`): a `{ code, message }` body with no `statusCode` and a code outside the
 * shared contract is read as the edge's, so a delete that finds "already gone" would stop treating
 * it as done. With the status in it, a code can be added to an old answer without moving its reader.
 *
 * `message` stays the dev-facing English a pre-code client already read; it is for logs.
 */
export interface RefusalBody<Code extends string = string> {
  statusCode: number;
  code: Code;
  message: string;
}

/**
 * Builds the body of a coded refusal.
 *
 * @param statusCode The HTTP status the exception carries (it must match, the exception class decides).
 * @param code A stable code, additive and never renamed.
 * @param message The dev-facing sentence kept for logs and for clients that predate the code (the
 *   code itself when omitted).
 */
export function refusalBody<Code extends string>(
  statusCode: number,
  code: Code,
  message: string = code
): RefusalBody<Code> {
  return { statusCode, code, message };
}

/**
 * Binds one area's `{ CODE: [status, sentence] }` table to its builder: `build('CODE')` is the body
 * of that refusal, `build('CODE', detail)` keeps a site's own sentence (a key, a number) for logs
 * without moving the code. The status is the one the exception class carries
 * (`refusal-body.spec.ts` checks every site against its row).
 */
export function defineRefusals<Rows extends Record<string, readonly [number, string]>>(
  rows: Rows
): (code: keyof Rows & string, message?: string) => RefusalBody<keyof Rows & string> {
  return (code, message) => {
    const [statusCode, sentence] = rows[code];
    return refusalBody(statusCode, code, message ?? sentence);
  };
}
