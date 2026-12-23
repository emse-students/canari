// @vitest-environment happy-dom
/**
 * THE FACES OF A MAIL ROW (docs/wiki/mail-client.md, "A row's names and faces"): the others, the
 * most recent in front; one other is one face; the account's own face only when it stands alone.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { MailAddress } from '$lib/mail/mailTypes';

vi.mock('./MailSenderAvatar.svelte', async () => ({
  default: (await import('./MailSenderAvatarStub.test-helper.svelte')).default,
}));

// The transport chain behind mailErrors loads generated WASM; the faces never touch it.
vi.mock('$lib/mail/mailErrors', () => ({ MailError: class extends Error {} }));

import MailRowFaces from './MailRowFaces.svelte';
import { rowFaces } from '$lib/mail/mailFormat';

const SELF = ['me@etu.example.test'];
const person = (name: string): MailAddress => ({
  address: `${name.toLowerCase()}@example.test`,
  name,
});
const me: MailAddress = { address: 'me@etu.example.test', name: 'Moi Meme' };

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

/** Renders the faces of a conversation whose senders Zimbra lists OLDEST first. */
function render(senders: MailAddress[]): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MailRowFaces, {
    target,
    props: { faces: rowFaces(senders, SELF), seed: 'conv' },
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}

const drawn = (el: HTMLElement) =>
  [...el.querySelectorAll('[data-sender-stub]')].map((n) => n.getAttribute('data-sender-stub'));

describe('MailRowFaces', () => {
  it('two or more others: stacked, the most recent in front, the next behind', () => {
    const el = render([person('Arnauld'), person('Jacques'), person('Anne')]);
    expect(el.querySelector('[data-mail-row-faces="stack"]')).not.toBeNull();
    expect(drawn(el)).toEqual(['anne@example.test', 'jacques@example.test']);
    const front = el.querySelector('[data-mail-row-face="anne@example.test"]');
    const behind = el.querySelector('[data-mail-row-face="jacques@example.test"]');
    expect(front?.className).toContain('z-10');
    expect(behind?.className).not.toContain('z-10');
    // The face's z-10 must stay inside the stack, or it beats the sticky day heading (also z-10).
    expect(el.querySelector('[data-mail-row-faces="stack"]')?.className).toContain('isolate');
  });

  it('one other: a single face, never the account', () => {
    const el = render([me, person('Sandrine')]);
    expect(el.querySelector('[data-mail-row-faces="single"]')).not.toBeNull();
    expect(drawn(el)).toEqual(['sandrine@example.test']);
  });

  it('nobody but the account: its own face', () => {
    const el = render([me]);
    expect(el.querySelector('[data-mail-row-faces="single"]')).not.toBeNull();
    expect(drawn(el)).toEqual(['me@etu.example.test']);
  });
});
