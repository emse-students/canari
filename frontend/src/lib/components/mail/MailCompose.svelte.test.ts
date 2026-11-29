// @vitest-environment happy-dom
/**
 * CLOSING THE COMPOSER: every way out (its X, and the overlay's scrim, Escape and system Back, which
 * the screen routes to the same `close`) saves what the reader WROTE as a draft, and only that. A
 * reply or a `mailto:` opened and closed untouched saves nothing: its prefilled recipients are not
 * the reader's writing (review of #4211, P2-3 and P2-4).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { emptyMessage } from '$lib/mail/mailCompose';
import type { OutgoingMessage } from '$lib/mail/mailTypes';
import MailCompose from './MailCompose.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

/** A reply as `replyMessage` opens it: a recipient, a subject and a quote, all prefilled. */
function prefilledReply(): OutgoingMessage {
  return {
    ...emptyMessage(),
    to: [{ address: 'bde@etu.emse.fr', name: 'BDE' }],
    subject: 'Re: Gala',
    text: '\n\n> Le gala est samedi.',
  };
}

function render(initial: OutgoingMessage) {
  const api = {
    send: vi.fn(async (_message: OutgoingMessage) => 'sent-1'),
    saveDraft: vi.fn(async (_message: OutgoingMessage) => 'draft-1'),
    upload: vi.fn(),
    directory: vi.fn(async () => []),
  };
  const onClose = vi.fn();
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MailCompose, {
    target,
    props: { api, initial, from: 'ada@etu.emse.fr', title: 'Répondre', onClose, onSent: vi.fn() },
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return { app, api, onClose, target };
}

describe('MailCompose close', () => {
  it('an untouched reply closes without saving a draft', async () => {
    const { app, api, onClose } = render(prefilledReply());
    await app.close();
    expect(api.saveDraft).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('a reply the reader wrote in is saved as a draft before it closes', async () => {
    const { app, api, onClose, target } = render(prefilledReply());
    const body = target.querySelector('textarea')!;
    body.value = 'Merci !\n\n> Le gala est samedi.';
    body.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    await app.close();
    expect(api.saveDraft).toHaveBeenCalledOnce();
    expect(api.saveDraft.mock.calls[0][0]).toMatchObject({
      text: 'Merci !\n\n> Le gala est samedi.',
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('a second close while the draft is saving saves no second draft (review P3-b)', async () => {
    const { app, api, onClose, target } = render(prefilledReply());
    let saved!: (id: string) => void;
    api.saveDraft.mockImplementationOnce(() => new Promise<string>((resolve) => (saved = resolve)));
    const body = target.querySelector('textarea')!;
    body.value = 'Merci !';
    body.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    const first = app.close();
    const second = app.close();
    saved('draft-1');
    await Promise.all([first, second]);
    expect(api.saveDraft).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });
});
