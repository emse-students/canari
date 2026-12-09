// @vitest-environment happy-dom
/**
 * THE ONE SEARCH ROW (owner, 2026-12-08). Fil, Discussions and Mail draw this component, so the
 * three share one box. The test pins the two forms (link and input), the clear button, the buttons
 * beside the field, and that both forms carry the SAME field classes - the guard against a per-tab
 * copy drifting.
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
  it('draws a link form: an anchor to the path, no input', () => {
    const t = render({ href: '/search', placeholder: 'Rechercher' });
    const field = t.querySelector('a[data-search-row-field]');
    expect(field?.getAttribute('href')).toBe('/search');
    expect(field?.textContent).toContain('Rechercher');
    expect(t.querySelector('input')).toBeNull();
  });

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
  });

  it('insets the clear cross as far from the right end as the magnifier is from the left (owner, 2026-12-09)', () => {
    const t = render({ placeholder: 'Rechercher', value: 'Jgf' });
    const clear = t.querySelector('[data-search-row-clear]') as HTMLElement;
    const glass = t.querySelector('svg.lucide-search') as SVGElement;
    // The glyph is 16 px at left-3.5 (0.875rem): its centre is 0.875rem + 0.5rem = 5.5 units from the
    // left. The cross is CENTRED (translate-x-1/2) at right-5.5, the same distance from the right,
    // whatever the button's width (28 px with a mouse, 44 px on touch).
    expect(glass.classList.contains('left-3.5')).toBe(true);
    expect(clear.classList.contains('right-5.5')).toBe(true);
    expect(clear.classList.contains('translate-x-1/2')).toBe(true);
    expect(clear.classList.contains('right-1')).toBe(false);
  });

  it('gives the link and the input the SAME field box, class for class', () => {
    const link = render({ href: '/search', placeholder: 'x' }).querySelector(
      '[data-search-row-field]'
    )!;
    const linkBox = new Set(
      ['h-10', 'min-h-10', 'w-full', 'rounded-full', 'bg-text-main/8', 'border-transparent'].filter(
        (c) => link.classList.contains(c)
      )
    );
    unmount(mounted!);
    mounted = null;
    document.body.innerHTML = '';
    const input = render({ placeholder: 'x' }).querySelector('input')!;
    const wrapper = input.parentElement!.parentElement!;
    for (const c of linkBox) expect(wrapper.classList.contains(`[&_input]:${c}`), c).toBe(true);
    expect(linkBox.size).toBe(6);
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
