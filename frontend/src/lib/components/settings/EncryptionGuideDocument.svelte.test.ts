// @vitest-environment happy-dom
/**
 * "COMPRENDRE LE CHIFFREMENT": the page renders the ONE text of the user guide, in French, with its
 * sections in order, and carries no second copy of it.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';
import guide from '../../../../../docs/user-guide/chiffrement-et-historique.md?raw';
import EncryptionGuideDocument from './EncryptionGuideDocument.svelte';

let component: ReturnType<typeof mount> | null = null;

afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

async function render() {
  component = mount(EncryptionGuideDocument, { target: document.body });
  await tick();
  flushSync();
}

describe('EncryptionGuideDocument', () => {
  it('renders every section heading of the source, in order', async () => {
    await render();
    const expected = [...guide.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
    const drawn = [...document.querySelectorAll('[data-encryption-guide-document] h2')].map((h) =>
      h.textContent?.trim()
    );
    expect(expected.length).toBeGreaterThan(5);
    expect(drawn).toEqual(expected);
  });

  it('is French whatever the interface language, and drops its own title line', async () => {
    await render();
    const root = document.querySelector('[data-encryption-guide-document]');
    expect(root?.getAttribute('lang')).toBe('fr');
    expect(root?.querySelector('h1')).toBeNull();
    expect(root?.textContent).toContain("L'idée en une minute");
  });
});
