/**
 * NO LOCALIZED STRING PAIRS "CHIFFR" WITH A FEATURE WHOSE KEY THE SERVER HOLDS (owner, 2026-12-24).
 *
 * The association vault, its shared notepad and the timetable link are kept under a key the server
 * holds, and posts and forms are readable by it. Calling any of them "chiffre" (or "encrypted")
 * would tell a member the server cannot read what it can. The wording for these says "protected",
 * "opening", "sending" and the page "Ce que voit le serveur" says the rest. The list below is the
 * features, by message-key prefix; a new server-keyed feature is a new line here.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

/** Message-key prefixes of the features whose key the server holds, or whose content it reads. */
export const SERVER_KEYED_KEY_PREFIXES = [
  'asso_doc_',
  'reviewer_docs_',
  'timetable_privacy',
  'timetable_status_',
  'forms_',
  'form_',
  'posts_',
  'post_',
];

/** Any form of the words, in French and in English, that claims the server cannot open something. */
const ENCRYPTION_WORDING = /chiffr|crypt|encrypt|decrypt/i;

/** A message is a claim of encryption only when it says so affirmatively. */
function load(locale: 'fr' | 'en'): Record<string, string> {
  return JSON.parse(readFileSync(resolve(here, '../../../messages', `${locale}.json`), 'utf8'));
}

describe.each(['fr', 'en'] as const)('server-keyed wording (%s)', (locale) => {
  const messages = load(locale);
  const keys = Object.keys(messages).filter((key) =>
    SERVER_KEYED_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))
  );

  it('covers a real set of keys, so a renamed prefix cannot empty the guard', () => {
    expect(keys.length).toBeGreaterThan(40);
  });

  it('says "chiffre" or "encrypted" in none of them', () => {
    const offenders = keys.filter((key) => ENCRYPTION_WORDING.test(messages[key]));
    expect(offenders).toEqual([]);
  });
});
