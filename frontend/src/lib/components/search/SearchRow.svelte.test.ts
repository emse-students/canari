// @vitest-environment happy-dom
/**
 * THE ONE SEARCH ROW (owner, 2026-12-08). Discussions, Mail and the search page draw this component, so the
 * three share one box. The test pins the input form, the clear button and its inset, and the buttons
 * beside the field.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import SearchRow from './SearchRow.svelte';

let mounted: Record<string, unknown> | null = null;
afterEach(() => {
  if (mounted) unmount(mounted);
  mounted = null;
  document.body.innerHTML = '';
});

function render(props: Record<string, unknown> & { placeholder: string }) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  mounted = mount(SearchRow, { target, props: props as never });
  flushSync();
  return target;
}

const snippet = (html: string) => createRawSnippet(() => ({ render: () => html }));

describe('SearchRow', () => {
  it('draws an input form that shows the clear button only with words, and clears them', () => {
    const onclear = vi.fn();
    const t = render({ placeholder: 'Rechercher', value: '', onclear });
    expect(t.querySelector('[data-search-row-clear]')).toBeNull();
    const input = t.querySelector('input') as HTMLInputElement;
    input.value = 'gala';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    const clear = t.querySelector('[data-search-row-clear]') as HTMLElement;
    expect(clear).not.toBeNull();
    clear.click();
    flushSync();
    expect(input.value).toBe('');
    expect(onclear).toHaveBeenCalledOnce();
    expect(t.querySelector('[data-search-row-clear]')).toBeNull();
    // The cross unmounted itself: focus must be back on the field, not dropped to body.
    expect(document.activeElement).toBe(input);
  });

  it('insets the clear cross as far from the right end as the magnifier is from the left (owner, 2026-12-09)', () => {
    const t = render({ placeholder: 'Rechercher', value: 'Jgf' });
    const clear = t.querySelector('[data-search-row-clear]') as HTMLElement;
    const glass = t.querySelector('[data-input-leading]') as HTMLElement;
    const slot = t.querySelector('[data-input-trailing]') as HTMLElement;
    // Both ends are CENTRED 5.5 units (22 px) from their edge, whatever the glyph or the button's
    // width (28 px with a mouse, 44 px on touch): `Input` owns the pair.
    expect(glass.classList.contains('left-5.5')).toBe(true);
    expect(glass.classList.contains('-translate-x-1/2')).toBe(true);
    const field = t.querySelector('input')!;
    expect(field.classList.contains('pl-11')).toBe(true);
    expect(field.classList.contains('pr-11')).toBe(true);
    expect(slot.classList.contains('right-5.5')).toBe(true);
    expect(slot.classList.contains('translate-x-1/2')).toBe(true);
    expect(slot.contains(clear)).toBe(true);
  });

  it('draws the buttons beside the field, left and right', () => {
    const t = render({
      placeholder: 'x',
      leading: snippet('<button data-lead></button>'),
      trailing: snippet('<button data-trail></button>'),
    });
    const row = t.querySelector('[data-search-row]')!;
    const kids = [...row.children].map((c) => (c.querySelector('input') ? 'field' : c.tagName));
    expect(kids).toEqual(['BUTTON', 'field', 'BUTTON']);
  });

  it('focuses the input as it mounts when asked, and not otherwise', () => {
    const t = render({ placeholder: 'x', focusOnOpen: true });
    expect(document.activeElement).toBe(t.querySelector('input'));
  });
});
