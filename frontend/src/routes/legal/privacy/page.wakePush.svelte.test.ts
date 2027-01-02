// @vitest-environment happy-dom
/**
 * THE POLICY'S PUSH PARAGRAPH IS A FIXED WAKE SENTENCE (content-free push, section 12, WP-W7): every
 * push is a wake since 2026-12-24, so the page no longer reads an estate switch and says the same
 * before, after and without any `/api/version` answer. No push carries content since 2026-12-27; the
 * three that are not a wake are named, and an app older than 1.12.0 is said to may get none.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$app/state', () => ({
  page: { url: new URL('https://canari.test/legal/privacy') },
}));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  refreshAppVersionCheck: () => new Promise(() => {}),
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

describe('the privacy policy and the wake-up push', () => {
  it('says every push is a wake-up signal, with no estate switch to read', () => {
    const text = recipients(render());
    expect(text).toContain(m.legal_privacy_push_wake_google().replace(/\s+/g, ' '));
    expect(text).toContain(m.legal_privacy_push_wake_apple().replace(/\s+/g, ' '));
  });

  it('never states the old unconditional full description', () => {
    const text = recipients(render());
    expect(text).not.toContain('la notification elle-même : le message chiffré, et');
  });

  it('says an old Android app gets the welcome request as identifiers only', () => {
    expect(recipients(render())).toContain("demande d'accueil d'un nouvel appareil");
  });

  it('says only the website relays the school mail', () => {
    const text = (render().textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain('sans passer par le serveur de Canari');
    expect(text).toContain('Sur le site web, le serveur de Canari relaie');
  });

  it('says an app older than 1.12.0 receives no content either', () => {
    const text = recipients(render());
    expect(text).toContain('antérieure à la 1.12.0');
    expect(text).not.toContain('reçoit encore le message chiffré');
  });

  it('names every push that is NOT a wake for an app up to date (producers guard): rings, mail check, untraced activity', () => {
    const text = recipients(render());
    for (const word of [
      "sonnerie d'un appel",
      'vérification des nouveaux e-mails',
      'mots fixes et neutres',
    ]) {
      expect(text).toContain(word);
    }
    // A live announcement is a wake like every social push: it no longer names the streamer.
    expect(text).toContain("L'annonce d'un direct est un signal de réveil");
    expect(text).not.toContain('la notification contient en clair son nom');
  });
});

describe('the privacy policy and "Ce que voit le serveur"', () => {
  it('links the plain-words page from the security section, and bears the new date', () => {
    const target = render();
    const link = target.querySelector<HTMLAnchorElement>(
      '#stockage a[href="/legal/ce-que-voit-le-serveur"]'
    );
    expect(link).not.toBeNull();
    expect(target.textContent).toContain('02/01/2027');
  });

  it("states a community's own moderation journal: current moderators only, 90 days", () => {
    const text = (render().textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain('journal propre à cette communauté');
    expect(text).toContain('Seuls les modérateurs actuels de la communauté le lisent');
    expect(text).toContain('même si la communauté est supprimée avant');
  });

  it('no longer says a post attachment is simply encrypted before sending', () => {
    const text = (render().querySelector('#collecte')?.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain("ce n'est pas un chiffrement de bout en bout");
    expect(text).not.toContain("Les fichiers joints sont chiffrés avant l'envoi");
  });

  it('says the server no longer reads a reaction emoji, and Google and Apple see an envelope number only', () => {
    const text = (render().querySelector('#stockage')?.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain("ne lit pas l'émoji d'une réaction");
    expect(text).toContain("qu'avec un numéro d'enveloppe");
    expect(text).not.toContain("porte l'émoji");
  });
});
