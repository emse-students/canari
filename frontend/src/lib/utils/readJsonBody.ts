import { Log } from './Log';

/**
 * The JSON body of a REFUSAL answer, or `null` when it carries none (an empty body, a proxy's HTML
 * page, a truncated read). Never rejects: the caller branches on `null` as "no code", and the line
 * here says why the code is missing, so a refusal that reads as unknown is explained at debug rather
 * than silent. The caller still decides what an absent code means (a typed error, a log).
 */
export async function readJsonBody<T>(res: Response, tag: string): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch (e) {
    Log.d(tag, `answer ${res.status} carries no readable JSON body: ${String(e)}`.slice(0, 200));
    return null;
  }
}
