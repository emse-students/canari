// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import PageHeader from './PageHeader.svelte';
import { ADMIN_NAV_OWNED } from '$lib/admin/adminNavContext';

const mounted: (() => void)[] = [];
function render(owned: boolean) {
  const target = document.body.appendChild(document.createElement('div'));
  const app = mount(PageHeader, {
    target,
    props: { title: 'T', backHref: '/admin/people', backLabel: 'Back' },
    context: new Map(owned ? [[ADMIN_NAV_OWNED, true]] : []),
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
});

describe('PageHeader under the admin layout', () => {
  it('draws its own back link elsewhere', () => {
    expect(render(false).querySelector('[data-back-link]')).not.toBeNull();
  });
  it('draws none under the admin layout: the layout breadcrumb is the one bar', () => {
    expect(render(true).querySelector('[data-back-link]')).toBeNull();
  });
});
