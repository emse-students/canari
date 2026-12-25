// @vitest-environment happy-dom
/**
 * THE POLICY'S GOOGLE PARAGRAPH IS THE SWITCH'S VALUE (content-free push, reading 5): the wake
 * sentence only when `serverPushMode()` says `wake`, the full description otherwise - including
 * before any answer, so the page never claims less than the estate sends.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const mode = vi.hoisted(() => ({ value: 'full' as 'full' | 'wake' }));

vi.mock('$app/state', () => ({
  page: { url: new URL('https://canari.test/legal/privacy') },
}));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  refreshAppVersionCheck: () => new Promise(() => {}),
  serverPushMode: () => mode.value,
  serverRetention: () => null,
}));

import Page from './+page.svelte';
import { m } from '$lib/paraglide/messages';

const mounted: (() => void)[] = [];

function render(): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const component = mount(Page, { target });
  flushSync();
  mounted.push(() => {
    unmount(component);
    target.remove();
  });
  return target;
}

/** The text of the recipients section, whitespace collapsed. */
function recipients(target: HTMLElement): string {
  return (target.querySelector('#tiers')?.textContent ?? '').replace(/\s+/g, ' ');
}

afterEach(() => {
  while (mounted.length) mounted.pop()!();
});

describe('the privacy policy and push_mode', () => {
  it('describes the full payload while the switch reads full (and before any answer)', () => {
    mode.value = 'full';
    const text = recipients(render());
    expect(text).toContain("le nom de l'expéditeur et le nom du groupe ou du salon.");
    expect(text).not.toContain(m.legal_privacy_push_wake_google());
  });

  it('describes the wake-up signal while the switch reads wake', () => {
    mode.value = 'wake';
    const text = recipients(render());
    expect(text).toContain(m.legal_privacy_push_wake_google().replace(/\s+/g, ' '));
    expect(text).not.toContain(
      "Google reçoit le jeton de l'appareil et la notification elle-même : le message chiffré"
    );
  });
});

describe('the privacy policy and "Ce que voit le serveur"', () => {
  it('links the plain-words page from the security section, and bears the new date', () => {
    const target = render();
    const link = target.querySelector<HTMLAnchorElement>(
      '#stockage a[href="/legal/ce-que-voit-le-serveur"]'
    );
    expect(link).not.toBeNull();
    expect(target.textContent).toContain('24/12/2026');
  });

  it('no longer says a post attachment is simply encrypted before sending', () => {
    const text = (render().querySelector('#collecte')?.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain("ce n'est pas un chiffrement de bout en bout");
    expect(text).not.toContain("Les fichiers joints sont chiffrés avant l'envoi");
  });

  it('says the notification of a reaction is the exception to the encrypted reactions', () => {
    const text = (render().querySelector('#stockage')?.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain("La notification d'une réaction");
  });
});
