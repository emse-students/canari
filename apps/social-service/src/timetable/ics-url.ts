/**
 * The ONE place a timetable link is parsed, normalised and masked.
 *
 * A link is a bearer secret (the portal's timetable URL carries the student's token in its query),
 * so nothing outside this file builds a string from one: every log line, every answer and every
 * error uses {@link maskIcsUrl}, which keeps the host and drops the path, the query and the
 * fragment.
 */

/** Longest link accepted, in characters: the portal's own links are well under 300. */
export const ICS_URL_MAX_LENGTH = 2048;

/** Why a link was refused before any network call: a type, so no caller reads prose. */
export type IcsUrlProblem = 'empty' | 'too_long' | 'invalid' | 'scheme' | 'credentials' | 'port';

/** Thrown by {@link normalizeIcsUrl}; `problem` carries the decision. */
export class IcsUrlError extends Error {
  constructor(readonly problem: IcsUrlProblem) {
    super(`timetable link refused: ${problem}`);
    this.name = 'IcsUrlError';
  }
}

/**
 * The https URL a pasted link stands for. `webcal://` and `webcals://` are the calendar apps'
 * spelling of https, rewritten here; plain `http://` is REFUSED (a bearer token must not cross the
 * network in clear). Credentials in the authority and any port other than 443 are refused, so the
 * server cannot be aimed at an arbitrary service port.
 */
export function normalizeIcsUrl(raw: string): URL {
  const trimmed = (raw ?? '').trim();
  if (trimmed.length === 0) throw new IcsUrlError('empty');
  if (trimmed.length > ICS_URL_MAX_LENGTH) throw new IcsUrlError('too_long');
  const rewritten = trimmed.replace(/^webcals?:\/\//i, 'https://');
  let parsed: URL;
  try {
    parsed = new URL(rewritten);
  } catch {
    throw new IcsUrlError('invalid');
  }
  if (parsed.protocol !== 'https:') throw new IcsUrlError('scheme');
  if (parsed.username || parsed.password) throw new IcsUrlError('credentials');
  if (parsed.port !== '' && parsed.port !== '443') throw new IcsUrlError('port');
  parsed.hash = '';
  return parsed;
}

/** `https://host/...`: all a log line or an answer may say about a link. */
export function maskIcsUrl(raw: string | URL): string {
  try {
    const parsed =
      typeof raw === 'string' ? new URL(raw.replace(/^webcals?:\/\//i, 'https://')) : raw;
    return `${parsed.protocol}//${parsed.hostname}/...`;
  } catch {
    return 'invalid-link';
  }
}
