// @vitest-environment happy-dom
/**
 * THE SCHEME PANEL: an administrator creates a REAL scheme unless they say otherwise, the root is
 * picked with the shared person search, and the explanations sit behind (i) pastilles, not in the page.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';

vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => 'https://core.test' }));

import Panel from './VssSchemePanel.svelte';
import { m } from '$lib/paraglide/messages';

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (app) void unmount(app);
  app = null;
  document.body.innerHTML = '';
});

async function render(): Promise<void> {
  app = mount(Panel, { target: document.body });
  await tick();
}

describe('VssSchemePanel', () => {
  it('starts with the demonstration switch OFF: the default is a real scheme', async () => {
    await render();
    const toggle = document.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(toggle.checked).toBe(false);
  });

  it('picks the root with the shared person search, not a button of its own', async () => {
    await render();
    expect(document.getElementById('vss-root')).not.toBeNull();
    expect(document.body.textContent).not.toContain('Chercher');
  });

  it('keeps its explanations behind (i) pastilles, out of the page text', async () => {
    await render();
    expect(document.querySelectorAll('[data-testid="info-tip"]').length).toBe(2);
    expect(document.body.textContent).not.toContain(m.admin_vss_desc());
    expect(document.body.textContent).not.toContain(m.admin_vss_demonstration_hint());
  });

  it('cannot be submitted before a name and a root are given', async () => {
    await render();
    const submit = document.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
  });
});
