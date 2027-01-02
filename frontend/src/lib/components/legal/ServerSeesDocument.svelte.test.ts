// @vitest-environment happy-dom
/**
 * "CE QUE VOIT LE SERVEUR": the page renders the ONE text of the user guide, in French, and the
 * section that lists what the server can read never claims it is encrypted (owner, 2026-12-24).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';
import source from '../../../../../docs/user-guide/ce-que-voit-le-serveur.md?raw';
import ServerSeesDocument from './ServerSeesDocument.svelte';

let component: ReturnType<typeof mount> | null = null;

afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

async function render() {
  component = mount(ServerSeesDocument, { target: document.body });
  await tick();
  flushSync();
}

/** The text of the list that follows the heading starting with `title`. */
function listAfter(title: string): string {
  const heading = [...document.querySelectorAll('[data-server-sees-document] h2')].find((h) =>
    h.textContent?.trim().startsWith(title)
  );
  expect(heading, title).toBeTruthy();
  return heading!.nextElementSibling?.textContent ?? '';
}

describe('ServerSeesDocument', () => {
  it('renders every section heading of the source, in order, without its own title', async () => {
    await render();
    const expected = [...source.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
    const drawn = [...document.querySelectorAll('[data-server-sees-document] h2')].map((h) =>
      h.textContent?.trim()
    );
    expect(expected.length).toBeGreaterThanOrEqual(4);
    expect(drawn).toEqual(expected);
    expect(document.querySelector('[data-server-sees-document] h1')).toBeNull();
  });

  it('is French whatever the interface language', async () => {
    await render();
    expect(document.querySelector('[data-server-sees-document]')?.getAttribute('lang')).toBe('fr');
  });

  it('names each thing the server cannot read, and each thing it can', async () => {
    await render();
    const cannot = listAfter('Ce que le serveur ne peut pas lire');
    for (const word of ['messages', 'appels', 'Mes notes']) expect(cannot).toContain(word);
    const can = listAfter('Ce que le serveur peut lire');
    for (const word of ['publications', 'formulaires', 'documents des associations', 'communautés'])
      expect(can).toContain(word);
  });

  it('never says "chiffre" in the list of what the server can read', async () => {
    await render();
    expect(listAfter('Ce que le serveur peut lire')).not.toMatch(/chiffr/i);
  });

  it('lists what a chat still shows the server: reaction notifications, IP, link checks, live chat', async () => {
    await render();
    const always = listAfter('Ce que le serveur voit toujours');
    for (const word of ['réaction', 'adresse IP', 'Safe Browsing']) expect(always).toContain(word);
    expect(listAfter('Ce que le serveur peut lire')).toContain('chat');
  });

  it('says what is built and keeps the planned things apart', async () => {
    await render();
    const always = listAfter('Ce que le serveur voit toujours');
    expect(always).toContain('quatre premiers octets');
    expect(always).toContain('code PIN');
    expect(always).toContain('dans une conversation ou un salon');
    expect(listAfter('Ce que le serveur ne peut pas lire')).toContain('Sur le site web');
    expect(listAfter('Ce que le serveur ne peut pas lire')).toContain("photo d'un groupe");
    expect(listAfter('Ce que le serveur peut lire')).not.toContain('scellé');
    const planned = [...document.querySelectorAll('[data-server-sees-document] h2')].find(
      (h) => h.textContent?.trim() === 'Ce qui est prévu'
    );
    expect(planned?.nextElementSibling?.textContent).toContain('en place aujourd');
    expect(planned?.nextElementSibling?.nextElementSibling?.textContent).toContain('scellé');
  });

  it('is calm: no link carries an alarm, and nothing asks for an action', async () => {
    await render();
    const text = document.querySelector('[data-server-sees-document]')?.textContent ?? '';
    expect(text).toContain('Rien ici ne demande une action de ta part');
    expect(document.querySelector('[data-server-sees-document] button')).toBeNull();
  });
});
