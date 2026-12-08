/**
 * THE HINT READER MUST NOT SIT ON `appVersion.ts` (Mi 9T, 1.9.1-alpha.1, every launch: "the stored
 * mail-mode hint is unreadable and ignored: TypeError: Cannot read properties of undefined (reading
 * 'find')"). `appVersion.ts` reaches `appVersionCheck.svelte.ts` through `openExternal` ->
 * `checkLinkSafety` -> `apiFetch` -> `auth`, and that store reads the hint AT IMPORT: in the built
 * bundle it ran before `appVersion.ts` had evaluated its body, so `MAIL_MODES` was `undefined`.
 * Vitest's module runner resolves that cycle in a friendlier order and cannot reproduce it, so
 * the guard is the shape that makes it impossible: the hint reader and the list it reads both live
 * in a module that imports nothing, read as TEXT (the reasoning of `mailModesAgree.test.ts`).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAIL_MODES } from './mailModes';
import { MAIL_MODES as REEXPORTED } from '$lib/utils/appVersion';

const here = dirname(fileURLToPath(import.meta.url));
const importsOf = (file: string) =>
  [...readFileSync(join(here, file), 'utf8').matchAll(/^import [^;]*?from '([^']+)'/gms)].map(
    (m) => m[1]
  );

describe('the mail-mode hint and the import cycle through appVersion', () => {
  it('the hint reader imports the modes from the leaf, never from appVersion', () => {
    expect(importsOf('mailModeHint.ts')).toEqual(['$lib/mail/mailModes']);
  });

  it('the leaf imports nothing, so no cycle can ever reach it half-evaluated', () => {
    expect(importsOf('mailModes.ts')).toEqual([]);
  });

  it('appVersion re-exports the very same list', () => {
    expect(REEXPORTED).toBe(MAIL_MODES);
  });
});
