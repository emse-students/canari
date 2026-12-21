// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { setLocale } from '$lib/paraglide/runtime';
import AgendaModerateButton from './AgendaModerateButton.svelte';

const mounted: ReturnType<typeof mount>[] = [];
beforeEach(() => setLocale('en', { reload: false }));
afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
});

function render(props: { canModerate: boolean; pendingCount: number }) {
  const target = document.body.appendChild(document.createElement('div'));
  mounted.push(mount(AgendaModerateButton, { target, props }));
  flushSync();
  return target;
}

describe('the moderation shield', () => {
  it('shows a moderator the queue, with the count in its name and on its badge', () => {
    const root = render({ canModerate: true, pendingCount: 3 });
    const link = root.querySelector('[data-agenda-moderate]')!;
    expect(link.getAttribute('aria-label')).toBe('Moderate pending events: 3');
    expect(link.getAttribute('href')).toContain('/admin/agenda');
    expect(root.textContent).toContain('3');
  });

  it('has no badge and a plain name when nothing waits', () => {
    const root = render({ canModerate: true, pendingCount: 0 });
    expect(root.querySelector('[data-agenda-moderate]')!.getAttribute('aria-label')).toBe(
      'Moderate pending events'
    );
    expect(root.querySelector('[aria-hidden="true"]:not(svg)')).toBeNull();
  });

  it('is not drawn for anyone else', () => {
    const root = render({ canModerate: false, pendingCount: 5 });
    expect(root.querySelector('[data-agenda-moderate]')).toBeNull();
    expect(root.textContent?.trim()).toBe('');
  });
});
