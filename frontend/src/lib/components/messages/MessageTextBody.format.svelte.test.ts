// @vitest-environment happy-dom
/**
 * The bubble's text body draws the hand-typed markers (`*bold*`, `_italic_`, `~strike~`, `code`) and
 * ONLY draws them: no tag typed by a sender becomes an element, a link and a mention inside a span
 * stay a link and a mention, and a plain message keeps the markup it always had.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount } from 'svelte';
import { INLINE_CODE_CLASS } from '$lib/utils/inlineCodeClass';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));
vi.mock('$lib/stores/user', () => ({
  currentUserId: vi.fn(() => 'u-me'),
  getSavedDisplayName: vi.fn(() => null),
  fetchUserProfile: vi.fn(() => new Promise(() => {})),
  isAbsentUserError: () => false,
  isDeletedAccountError: () => false,
  MalformedUserIdError: class MalformedUserIdError extends Error {},
}));

import MessageTextBody from './MessageTextBody.svelte';
import { splitTextWithLinks } from '$lib/utils/chat/messageDisplay';
import { seedUserDisplayName } from '$lib/utils/users/displayName';

afterEach(() => {
  document.body.innerHTML = '';
});

function draw(text: string, searchTerm = ''): HTMLElement {
  const target = document.body.appendChild(document.createElement('div'));
  const comp = mount(MessageTextBody, {
    target,
    props: {
      textSegments: splitTextWithLinks(text),
      searchTerm,
      isDeleted: false,
      firstLink: null,
    },
  });
  flushSync();
  void comp;
  return target;
}

const formats = (el: HTMLElement) =>
  [...el.querySelectorAll('[data-inline-format]')].map((n) => [
    n.getAttribute('data-inline-format'),
    n.textContent?.trim(),
  ]);

describe('MessageTextBody inline formatting', () => {
  it('draws each marker as its style and drops the marker characters', () => {
    const el = draw('*gras* _ital_ ~barre~ `code` fin');
    expect(formats(el)).toEqual([
      ['bold', 'gras'],
      ['italic', 'ital'],
      ['strike', 'barre'],
      ['code', 'code'],
    ]);
    expect(el.querySelector('p')!.textContent).toBe('gras ital barre code fin');
    expect(el.querySelector('[data-inline-format="bold"]')!.className).toContain('font-bold');
    expect(el.querySelector('[data-inline-format="code"]')!.className).toContain('font-mono');
    expect(el.querySelector('[data-inline-format="code"]')!.className).toContain(INLINE_CODE_CLASS);
  });

  it('nests: one element carrying both styles', () => {
    const el = draw('*a _b_ c*');
    expect(formats(el)).toEqual([
      ['bold', 'a'],
      ['bold italic', 'b'],
      ['bold', 'c'],
    ]);
  });

  it('a plain message has no wrapper at all', () => {
    const el = draw('2 * 3 * 4 et snake_case_name');
    expect(el.querySelector('[data-inline-format]')).toBeNull();
    expect(el.querySelector('p')!.textContent).toBe('2 * 3 * 4 et snake_case_name');
  });

  it('HTML typed in a message stays text, formatted or not', () => {
    const el = draw('*<script>window.__x=1</script>* <img src=x onerror="window.__x=1">');
    expect(el.querySelector('script')).toBeNull();
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('p')!.textContent).toBe(
      '<script>window.__x=1</script> <img src=x onerror="window.__x=1">'
    );
    expect(formats(el)).toEqual([['bold', '<script>window.__x=1</script>']]);
  });

  it('a link inside bold stays one link, its URL untouched by _ and *', () => {
    const el = draw('*voir https://example.com/a_b_c/*d* ok*');
    const a = el.querySelector('a');
    expect(a).not.toBeNull();
    expect(a!.getAttribute('href')).toBe('https://example.com/a_b_c/*d*');
    expect(a!.closest('[data-inline-format="bold"]')).not.toBeNull();
  });

  it('a mention inside a span is still a mention chip', () => {
    const id = 'ab'.repeat(32);
    seedUserDisplayName(id, 'Bob Martin');
    const el = draw(`_salut @[${id}]_`);
    const chip = el.querySelector('button');
    expect(chip?.textContent).toContain('Bob Martin');
    expect(chip!.closest('[data-inline-format="italic"]')).not.toBeNull();
    expect(el.querySelector('p')!.textContent).not.toContain(id);
  });

  it('a search highlight still lands inside a formatted run', () => {
    const el = draw('*important* message', 'import');
    const mark = el.querySelector('mark');
    expect(mark?.textContent).toBe('import');
    expect(mark!.closest('[data-inline-format="bold"]')).not.toBeNull();
  });
});
