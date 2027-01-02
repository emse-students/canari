// @vitest-environment happy-dom
/**
 * THE ADMIN PAGE HEADER AT A DOUBLED FONT (Mi 9T, 2027-01-02): the icon tile was squashed into a
 * sliver and the hub's row descriptions and breadcrumbs were cut. happy-dom lays nothing out, so
 * these assert the classes that decide it: the tile never shrinks, the text column may, and nothing
 * that carries meaning is clipped.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createRawSnippet, mount, unmount } from 'svelte';
import { Wrench } from '@lucide/svelte';
import AdminPageHeader from './AdminPageHeader.svelte';
import { svelteSources } from '$lib/styles/markupTree';
import { withoutComments } from '$lib/styles/markupSources';

const mounted: Record<string, unknown>[] = [];
afterEach(() => {
  for (const c of mounted.splice(0)) unmount(c);
  document.body.innerHTML = '';
});

function render(props: Record<string, unknown>) {
  const target = document.body.appendChild(document.createElement('div'));
  mounted.push(
    mount(AdminPageHeader, {
      target,
      props: { icon: Wrench, title: 'Title', description: 'Sentence', ...props } as never,
    })
  );
  return target;
}

const CLIPS = /\b(truncate|line-clamp-\d+|whitespace-nowrap)\b/;

describe('AdminPageHeader', () => {
  it.each([
    ['page', 'h2'],
    ['console', 'h1'],
  ])('%s: the icon tile never shrinks and the text wraps', (variant, tag) => {
    const target = render({ variant });
    const tile = target.querySelector('[data-admin-header-icon]')!;
    expect(tile.classList.contains('shrink-0')).toBe(true);
    const heading = target.querySelector(tag)!;
    const text = heading.parentElement!;
    expect(text.classList.contains('min-w-0')).toBe(true);
    for (const el of [heading, text.querySelector('p')!]) {
      expect(el.className).toContain('break-words');
      expect(el.className).not.toMatch(CLIPS);
    }
  });

  it('lets a page action drop below the text instead of squeezing it', () => {
    const actions = createRawSnippet(() => ({ render: () => '<button>Add</button>' }));
    const target = render({ actions });
    const header = target.querySelector('header')!;
    expect(header.classList.contains('flex-wrap')).toBe(true);
    expect(header.querySelector(':scope > button')).not.toBeNull();
    expect(header.firstElementChild!.classList.contains('basis-48')).toBe(true);
  });
});

/**
 * The class lists of the `span`/`div` icon tiles (a centred square flex box) that a flex row may
 * squash. Positioned tiles are out of the flow, so they cannot be.
 */
function squashableTiles(body: string): string[] {
  return [...body.matchAll(/<(?:span|div)\b[^>]*?\sclass="([^"]*)"/g)]
    .map((match) => match[1].replace(/\s+/g, ' ').trim())
    .filter((cls) => {
      const words = cls.split(' ');
      const square = /(?:^| )(?:size-(?:[89]|1\d)|h-([89]|1\d) w-\1)(?: |$)/.test(cls);
      const centred = ['items-center', 'justify-center'].every((w) => words.includes(w));
      return square && centred && !words.includes('shrink-0') && !words.includes('absolute');
    });
}

describe('the admin hubs', () => {
  const source = (path: string) =>
    withoutComments(
      svelteSources('src/lib', 'src/routes').find((f) => f.path.endsWith(path))!.text
    );

  it('no fixed-size icon tile under the admin tree may shrink', () => {
    const offenders = svelteSources('src/routes/admin', 'src/lib/components/admin').flatMap((f) =>
      squashableTiles(withoutComments(f.text)).map((cls) => `${f.path}: ${cls}`)
    );
    expect(offenders).toEqual([]);
  });

  it('the tile guard catches the sliver, whatever the size is written as', () => {
    const tile = (cls: string) => `<span\n  class="${cls}"\n>x</span>`;
    expect(squashableTiles(tile('flex h-9 w-9 items-center justify-center'))).toHaveLength(1);
    expect(squashableTiles(tile('inline-flex size-10 items-center justify-center'))).toHaveLength(
      1
    );
    expect(squashableTiles(tile('flex h-9 w-9 shrink-0 items-center justify-center'))).toEqual([]);
    expect(squashableTiles(tile('h-8 w-8 animate-spin rounded-full'))).toEqual([]);
  });

  it.each(['navigation/SectionHub.svelte', 'navigation/Breadcrumb.svelte'])(
    '%s clips no label, description or crumb',
    (path) => {
      expect(source(path)).not.toMatch(CLIPS);
    }
  );
});
