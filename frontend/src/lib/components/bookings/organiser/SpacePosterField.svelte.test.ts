// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import SpacePosterField from './SpacePosterField.svelte';
import { dropFiles, fileDragEvent } from '../../../../test/dropFiles';
import { m } from '$lib/paraglide/messages';

vi.mock('$lib/media', () => ({
  MediaService: class {},
  preparePostMedia: vi.fn(),
}));
vi.mock('$lib/stores/auth', () => ({ getToken: vi.fn() }));

/**
 * The poster zone: a keyboard-reachable file input inside a dashed zone, and a drop that goes
 * through the same checks as a click (a refused type is said, nothing is uploaded).
 */
const mounted: Record<string, unknown>[] = [];

afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
});

function open() {
  mounted.push(
    mount(SpacePosterField, {
      target: document.body,
      props: { spaceId: null, spaceName: 'Salle', poster: null, onChanged: vi.fn() },
    })
  );
  flushSync();
}

describe('SpacePosterField - the drop zone', () => {
  it('is one zone around the file input, named by its choose sentence', () => {
    open();
    const zone = document.querySelector('[data-poster-zone]') as HTMLElement;
    expect(zone.tagName).toBe('LABEL');
    expect(zone.querySelector('input[type="file"]')).not.toBeNull();
    expect(zone.textContent).toContain(m.bookings_poster_choose());
  });

  it('keeps the drop highlight while the pointer crosses onto a child, ends it on a real leave', () => {
    open();
    const zone = document.querySelector('[data-poster-zone]') as HTMLElement;
    const lit = () => zone.className.includes('bg-accent/15');
    const host = zone.parentElement!;
    host.dispatchEvent(fileDragEvent('dragenter'));
    host.dispatchEvent(fileDragEvent('dragover'));
    flushSync();
    expect(lit()).toBe(true);
    // Crossing onto a child fires enter on the child then leave on the zone: still lit.
    const child = zone.querySelector('svg') ?? zone;
    child.dispatchEvent(fileDragEvent('dragenter'));
    const leave = (relatedTarget: EventTarget | null) => {
      const e = fileDragEvent('dragleave');
      Object.defineProperty(e, 'relatedTarget', { value: relatedTarget });
      host.dispatchEvent(e);
      flushSync();
    };
    leave(child);
    expect(lit()).toBe(true);
    leave(null);
    expect(lit()).toBe(false);
  });

  it('refuses a dropped file of a type the server does not take', async () => {
    open();
    const zone = document.querySelector('[data-poster-zone]') as HTMLElement;
    dropFiles(zone, [new File(['x'], 'a.pdf', { type: 'application/pdf' })]);
    await Promise.resolve();
    flushSync();
    expect(document.body.textContent).toContain(m.bookings_poster_type_error());
  });
});
