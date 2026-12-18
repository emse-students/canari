// @vitest-environment happy-dom
/**
 * THE PUBLIC GUEST FORM SAYS "VOUS" (owner, 2026-12-18), and its fill components are SHARED with the
 * member page, which says "tu". Three things hold it:
 *
 *  - the shared components and mappers pick the `form_guest_*` sentence under the guest voice and
 *    the member one without it (the proof is the pair of mounts below);
 *  - the guest route files never name a member key that has a guest twin (a new string that skips
 *    the twin fails here, not in a guest's browser);
 *  - no key the guest route reads, and no `form_guest_*` key, says tu.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { GUEST_VOICE } from '$lib/forms/guestVoice';
import { emptyDeclaredValues } from '$lib/forms/respondentFields';
import { FORM_ANSWER_MISSING, FORM_FULL, formCodeMessage } from '$lib/forms/answerBounds';
import { OPTION_FULL } from '$lib/forms/optionQuota';
import { missingAnswerMessage } from '$lib/forms/fillAnswers';
import { describeApiRefusal } from '$lib/utils/apiRefusal';
import DeclaredIdentityFields from '$lib/components/forms/DeclaredIdentityFields.svelte';
import PayerEmailPrompt from '$lib/components/payments/PayerEmailPrompt.svelte';

/** A pronoun or possessive of "tu", or a contracted "t'". */
const TU = /(?<![\p{L}\p{N}_-])(?:tu|te|toi|ton|ta|tes)(?![\p{L}\p{N}_-])|(?<![\p{L}])t'/iu;

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

/** Mounts a component, under the guest voice or not, and returns its text. */
function textOf(component: never, props: Record<string, unknown>, guest: boolean): string {
  const target = document.body.appendChild(document.createElement('div'));
  const context = guest ? new Map([[GUEST_VOICE, true]]) : undefined;
  const instance = mount(component, { target, props, context });
  mounted.push(() => unmount(instance));
  flushSync();
  return target.textContent ?? '';
}

describe('the shared fill components follow the voice they are mounted under', () => {
  const declared = {
    asked: ['status'],
    values: emptyDeclaredValues(),
    showErrors: false,
    anonymous: false,
  };

  it('the declared-identity block says vous for a guest and tu for a member', () => {
    const guest = textOf(DeclaredIdentityFields as never, declared, true);
    expect(guest).toContain(m.form_guest_respondent_declared_title());
    expect(guest).toContain(m.form_guest_respondent_declared_hint());
    expect(TU.test(guest)).toBe(false);
    const member = textOf(DeclaredIdentityFields as never, declared, false);
    expect(member).toContain(m.form_respondent_declared_title());
    expect(member).not.toContain(m.form_guest_respondent_declared_title());
  });

  it('the payer e-mail prompt says vous for a guest and tu for a member', () => {
    const props = { onSubmit: () => {}, onClose: () => {} };
    textOf(PayerEmailPrompt as never, props, true);
    expect(document.body.textContent).toContain(m.form_guest_payer_email_hint());
    expect(TU.test(document.body.textContent ?? '')).toBe(false);
    document.body.innerHTML = '';
    textOf(PayerEmailPrompt as never, props, false);
    expect(document.body.textContent).toContain(m.payer_email_hint());
  });
});

describe('the mappers word a refusal in the voice they are asked for', () => {
  it('a form code reads "vous" for a guest, "tu" otherwise', () => {
    for (const code of [FORM_ANSWER_MISSING, OPTION_FULL]) {
      expect(TU.test(formCodeMessage(code, true) ?? '')).toBe(false);
      expect(formCodeMessage(code)).not.toBe(formCodeMessage(code, true));
    }
    // A sentence with nothing to address is the same for both.
    expect(formCodeMessage(FORM_FULL, true)).toBe(formCodeMessage(FORM_FULL));
  });

  it('a missing answer and a bare status read "vous" for a guest', () => {
    expect(missingAnswerMessage({ itemId: 'q', kind: 'answer', label: 'Nom' }, true)).toContain(
      'Répondez'
    );
    expect(missingAnswerMessage({ itemId: 'q', kind: 'answer', label: 'Nom' })).toContain(
      'Réponds'
    );
    expect(describeApiRefusal(401, 'Envoi', true)).toContain('votre session');
    expect(describeApiRefusal(401, 'Envoi')).toContain('ta session');
  });
});

describe('the guest route says no "tu"', () => {
  const root = resolve(import.meta.dirname, '../..');
  const fr = JSON.parse(readFileSync(resolve(root, '../messages/fr.json'), 'utf8')) as Record<
    string,
    unknown
  >;

  /** The files of the public guest route (`/f/...`), tests excluded. */
  function guestRouteFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return guestRouteFiles(path);
      return name.endsWith('.svelte') && !name.includes('.test.') ? [path] : [];
    });
  }
  const files = guestRouteFiles(resolve(root, 'routes/f'));

  /** The guest twin of a member key: `form_x` -> `form_guest_x`, `other` -> `form_guest_other`. */
  const twin = (key: string) => `form_guest_${key.startsWith('form_') ? key.slice(5) : key}`;

  it('reads the guest route files', () => {
    expect(files.length).toBeGreaterThanOrEqual(2);
  });

  it.each(files)('%s names no member key that has a guest twin', (file) => {
    const used = [...new Set(readFileSync(file, 'utf8').match(/\bm\.[a-z0-9_]+/g) ?? [])].map((k) =>
      k.slice(2)
    );
    expect(used.filter((k) => !k.startsWith('form_guest_') && twin(k) in fr)).toEqual([]);
  });

  it.each(files)('%s reads no key that says tu', (file) => {
    const used = [...new Set(readFileSync(file, 'utf8').match(/\bm\.[a-z0-9_]+/g) ?? [])].map((k) =>
      k.slice(2)
    );
    const bad = used.filter((k) => typeof fr[k] === 'string' && TU.test(fr[k] as string));
    expect(bad).toEqual([]);
  });

  it.each(files)('%s provides the guest voice to the components below it', (file) => {
    expect(readFileSync(file, 'utf8')).toContain('provideGuestVoice()');
  });

  it('a plural form_guest_* message says vous too (its variants are read, not skipped)', () => {
    const variants = JSON.stringify(fr.form_guest_file_hint_fill);
    expect(variants).toContain('daysPlural=one');
    expect(TU.test(variants)).toBe(false);
    expect(variants).toContain('votre r\u00e9ponse');
  });

  it('every form_guest_* sentence says vous, never tu', () => {
    const bad = Object.entries(fr)
      .filter(([k, v]) => k.startsWith('form_guest_') && typeof v === 'string' && TU.test(v))
      .map(([k]) => k);
    expect(bad).toEqual([]);
  });
});
