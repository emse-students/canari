// @vitest-environment happy-dom
/**
 * CLOSING THE COMPOSER: every way out (its X, and the overlay's scrim, Escape and system Back, which
 * the screen routes to the same `close`) saves what the reader WROTE as a draft, and only that. A
 * reply or a `mailto:` opened and closed untouched saves nothing: its prefilled recipients are not
 * the reader's writing (review of #4211, P2-3 and P2-4).
 */
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MailTransportError } from '$lib/mail/transport';
import { toastStore } from '$lib/stores/toast.svelte';
import { flushSync, mount, unmount } from 'svelte';
import { emptyMessage } from '$lib/mail/mailCompose';
import type { OutgoingMessage } from '$lib/mail/mailTypes';
import type { SendOutcome } from '$lib/mail/mailOutbox.svelte';
import {
  mailDraftStoreFor,
  mailLocalDraftKeys,
  takenBackDraftOf,
  takenBackSlot,
} from '$lib/mail/mailLocalDraft';
import MailCompose from './MailCompose.svelte';

// Only the account id is read from the client: a factory with no original keeps the whole mail stack out of this suite.
vi.mock('$lib/mail/mailClient.svelte', () => ({
  currentMailClient: () => ({ userId: 'u1' }),
}));
// The recipient chips draw `MailSenderAvatar`; its Canari lookup is its own suite's business.
vi.mock('$lib/mail/mailSenderFaces.svelte', () => ({
  canariSenderOf: () => null,
  wantCanariSender: () => undefined,
  senderRetryEpoch: () => 0,
}));

// The font menu's outro is a Web Animation that may finish after the last test: the shim stays for the file.
adoptTransitionAnimations();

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
    text: '\n\nLe 9 décembre, BDE a écrit :\n> Le gala est samedi.',
    origin: { kind: 'reply', messageId: 'm1', messageIdHeader: '<m1@x>' },
  };
}

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

function render(
  initial: OutgoingMessage,
  device?: { userId: string; mailbox?: string; kind?: string },
  unreachable = false,
  extra: Record<string, unknown> = {}
) {
  const api = {
    send: vi.fn(async (_message: OutgoingMessage): Promise<SendOutcome> => ({ kind: 'sent' })),
    saveDraft: vi.fn(async (_message: OutgoingMessage) => 'draft-1'),
    upload: vi.fn(),
    directory: vi.fn(async () => []),
  };
  const onClose = vi.fn();
  /** Every look for a kept copy, so a test can wait for the open's restore to settle, not for a clock. */
  const loads: Promise<unknown>[] = [];
  const drafts = device
    ? mailDraftStoreFor(device.userId, () => KEY, device.mailbox ?? 'ada@etu.emse.fr')
    : undefined;
  if (drafts) {
    const load = drafts.load.bind(drafts);
    drafts.load = (slot) => {
      const pending = load(slot);
      loads.push(pending);
      return pending;
    };
  }
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MailCompose, {
    target,
    props: {
      api,
      send: api.send,
      initial,
      unreachable,
      ...(device
        ? {
            drafts,
            kind: device.kind ?? 'new',
          }
        : {}),
      from: 'ada@etu.emse.fr',
      ...extra,
      title: 'Répondre',
      onClose,
      onSent: vi.fn(),
    },
  });
  const stop = () => void unmount(app);
  mounted.push(stop);
  flushSync();
  /** Resolves once every restore the open started has answered, and the composer has applied it. */
  const restored = async () => {
    await Promise.all(loads);
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  };
  return { app, api, onClose, target, stop, restored };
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
    body.value = 'Merci !';
    body.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    await app.close();
    expect(api.saveDraft).toHaveBeenCalledOnce();
    expect(api.saveDraft.mock.calls[0][0]).toMatchObject({
      text: 'Merci !\n\nLe 9 décembre, BDE a écrit :\n> Le gala est samedi.',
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

describe('MailCompose device copy (offline rule, 2026-11-30)', () => {
  const typeBody = (target: HTMLElement, text: string) => {
    const body = target.querySelector('textarea')!;
    body.value = text;
    body.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
  };

  it('a mail typed offline survives a kill: the next open puts it back, and a send clears it', async () => {
    localStorage.clear();
    const first = render(emptyMessage(), { userId: 'user-a' });
    await vi.waitFor(() => expect(first.target.querySelector('textarea')).not.toBeNull());
    await new Promise((r) => setTimeout(r, 0));
    typeBody(first.target, 'Bonjour, ceci est un brouillon');
    first.api.saveDraft.mockRejectedValue(new Error('offline'));
    await first.app.close();
    expect(first.onClose).not.toHaveBeenCalled(); // the server save failed: the composer stays open
    await vi.waitFor(() => expect(mailLocalDraftKeys('user-a')).toHaveLength(1));
    // The app is killed and reopened: nothing of the page remains, only the device.
    first.stop();
    const second = render(emptyMessage(), { userId: 'user-a' });
    await vi.waitFor(() =>
      expect(second.target.querySelector('textarea')!.value).toBe('Bonjour, ceci est un brouillon')
    );
    // The server takes it as a draft: the device copy is gone.
    await second.app.close();
    expect(second.api.saveDraft).toHaveBeenCalledOnce();
    expect(mailLocalDraftKeys('user-a')).toEqual([]);
  });

  it('a mailto: composer is never overwritten by an unrelated kept draft', async () => {
    localStorage.clear();
    const first = render(emptyMessage(), { userId: 'user-a' });
    await vi.waitFor(() => expect(first.target.querySelector('textarea')).not.toBeNull());
    await new Promise((r) => setTimeout(r, 0));
    typeBody(first.target, 'a kept mail');
    await vi.waitFor(() => expect(mailLocalDraftKeys('user-a')).toHaveLength(1));
    first.stop();
    const mailto = { ...emptyMessage(), to: [{ address: 'someone@etu.emse.fr', name: '' }] };
    const second = render(mailto, { userId: 'user-a' });
    await second.restored();
    expect(second.target.querySelector('textarea')!.value).toBe('');
    // The kept mail is still there for the blank composer.
    expect(mailLocalDraftKeys('user-a')).toHaveLength(1);
  });

  it('a reply and a reply-all to one mail keep two drafts', async () => {
    localStorage.clear();
    const origin = { kind: 'reply', messageId: 'm1', messageIdHeader: null } as const;
    const reply = { ...prefilledReply(), origin };
    const a = render(reply, { userId: 'user-a', kind: 'reply' });
    await new Promise((r) => setTimeout(r, 0));
    typeBody(a.target, 'only to the sender');
    await vi.waitFor(() => expect(mailLocalDraftKeys('user-a')).toHaveLength(1));
    a.stop();
    const b = render(reply, { userId: 'user-a', kind: 'reply_all' });
    await b.restored();
    expect(b.target.querySelector('textarea')!.value).not.toContain('only to the sender');
  });

  it('a draft written in another mailbox is not offered in this one', async () => {
    localStorage.clear();
    const first = render(emptyMessage(), { userId: 'user-a', mailbox: 'shared@etu.emse.fr' });
    await new Promise((r) => setTimeout(r, 0));
    typeBody(first.target, 'written in the shared mailbox');
    await vi.waitFor(() => expect(mailLocalDraftKeys('user-a')).toHaveLength(1));
    first.stop();
    const second = render(emptyMessage(), { userId: 'user-a' });
    await second.restored();
    expect(second.target.querySelector('textarea')!.value).toBe('');
  });
});

describe('MailCompose with the mailbox out of reach', () => {
  function typeInTo(target: HTMLElement, value: string) {
    const input = target.querySelector<HTMLInputElement>('#mail-to')!;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
  }

  it('asks the directory for each keystroke while the mailbox is reachable', async () => {
    const { api, target } = render(emptyMessage());
    typeInTo(target, 'le');
    typeInTo(target, 'lec');
    expect(api.directory).toHaveBeenCalledTimes(2);
  });

  it('does not ask the directory at all while the mailbox is known unreachable', async () => {
    const { api, target } = render(emptyMessage(), undefined, true);
    typeInTo(target, 'le');
    typeInTo(target, 'lec');
    typeInTo(target, 'leca');
    expect(api.directory).not.toHaveBeenCalled();
  });

  it('maps a draft save refused by the network to the no-connection toast (toast mapping only, the session side is proven in mailSession.test.ts)', async () => {
    const { app, api, target } = render(prefilledReply());
    const body = target.querySelector('textarea')!;
    body.value = 'Merci !';
    body.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    api.saveDraft.mockRejectedValue(new MailTransportError('unreachable', 'no network'));
    await app.close();
    const texts = toastStore.toasts.map((t) => t.message).join('|');
    expect(texts).toContain('pas de connexion au serveur mail');
    expect(texts).not.toContain('session mail a expiré');
  });
});

describe('MailCompose directory suggestions and flat fields', () => {
  it('lists every suggestion in a scrollable box and keeps the fields flat', async () => {
    const { api, target } = render(emptyMessage());
    const many = Array.from({ length: 12 }, (_, i) => ({
      address: `person${i}@etu.emse.fr`,
      name: `Person ${i}`,
    }));
    (api.directory as ReturnType<typeof vi.fn>).mockResolvedValue(many);
    const input = target.querySelector<HTMLInputElement>('#mail-to')!;
    input.value = 'per';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() =>
      expect(target.querySelectorAll('[data-mail-suggestions] [role=option]')).toHaveLength(12)
    );
    const list = target.querySelector('[data-mail-suggestions]')!;
    expect(list.className).toContain('overflow-y-auto');
    expect(list.className).toContain('max-h-');
    expect(input.className).toContain('ui-control--quiet');
    expect(input.className).not.toContain('focus:shadow');
    expect(target.querySelector('#mail-subject')!.className).toContain('ui-control--quiet');
  });
});

describe('MailCompose quoted original (owner, 2026-12-09)', () => {
  const QUOTE = 'Le 9 décembre, BDE a écrit :\n> Le gala est samedi.';
  const SEND = 'button[aria-label="Envoyer"], button[aria-label="Send"]';
  const type = (target: HTMLElement, text: string) => {
    const body = target.querySelector('textarea')!;
    body.value = text;
    body.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
  };

  it('a reply opens with an EMPTY field and the quote collapsed', () => {
    const { target } = render(prefilledReply());
    expect(target.querySelector('textarea')!.value).toBe('');
    expect(target.querySelector('[data-mail-quote-toggle]')).not.toBeNull();
    expect(target.querySelector('[data-mail-quote-body]')).toBeNull();
  });

  it('the pill names itself in a title that follows its state, and its hit area is wider than the pill', () => {
    const { target } = render(prefilledReply());
    const toggle = target.querySelector<HTMLElement>('[data-mail-quote-toggle]')!;
    expect(toggle.getAttribute('title')).toBe(toggle.getAttribute('aria-label'));
    const closed = toggle.getAttribute('title');
    expect(closed).toBeTruthy();
    // The pill stays h-6 to the eye; a pseudo-element widens what a thumb can hit.
    expect(toggle.className).toContain('h-6');
    expect(toggle.className).toContain('before:-inset-y-3');
    toggle.click();
    flushSync();
    expect(toggle.getAttribute('title')).not.toBe(closed);
    expect(toggle.getAttribute('title')).toBe(toggle.getAttribute('aria-label'));
  });

  it('the toggle shows the original without chevrons, and hides it again', () => {
    const { target } = render(prefilledReply());
    const toggle = target.querySelector<HTMLElement>('[data-mail-quote-toggle]')!;
    toggle.click();
    flushSync();
    const shown = target.querySelector('[data-mail-quote-body]')!;
    expect(shown.textContent).toContain('Le 9 décembre, BDE a écrit :');
    expect(shown.textContent).toContain('Le gala est samedi.');
    expect(shown.textContent).not.toContain('>');
    toggle.click();
    flushSync();
    expect(target.querySelector('[data-mail-quote-body]')).toBeNull();
  });

  it('the sent message carries the quote exactly as before, collapsed or not', async () => {
    const { target, api } = render(prefilledReply());
    type(target, 'Merci !');
    target.querySelector<HTMLElement>(SEND)!.click();
    await vi.waitFor(() => expect(api.send).toHaveBeenCalledOnce());
    expect(api.send.mock.calls[0][0].text).toBe(`Merci !\n\n${QUOTE}`);
  });

  it('an untouched reply sends the very text replyMessage built', async () => {
    const { target, api } = render(prefilledReply());
    target.querySelector<HTMLElement>(SEND)!.click();
    await vi.waitFor(() => expect(api.send).toHaveBeenCalledOnce());
    expect(api.send.mock.calls[0][0].text).toBe(`\n\n${QUOTE}`);
  });

  it('a forward shows its header and body as the quote', () => {
    const { target } = render({
      ...emptyMessage(),
      subject: 'Fwd: Gala',
      text: '\n\n---- Message transféré ----\nDe : a\n\nLe gala est samedi.',
      origin: { kind: 'forward', messageId: 'm1', messageIdHeader: null },
    });
    expect(target.querySelector('textarea')!.value).toBe('');
    target.querySelector<HTMLElement>('[data-mail-quote-toggle]')!.click();
    flushSync();
    expect(target.querySelector('[data-mail-quote-body]')!.textContent).toContain(
      'Message transféré'
    );
  });

  it('a kept copy round-trips: the field gets the reader part, the quote stays once', async () => {
    localStorage.clear();
    const first = render(prefilledReply(), { userId: 'user-q', kind: 'reply' });
    await first.restored();
    type(first.target, 'Brouillon');
    await vi.waitFor(() => expect(mailLocalDraftKeys('user-q')).toHaveLength(1));
    first.stop();
    const second = render(prefilledReply(), { userId: 'user-q', kind: 'reply' });
    await vi.waitFor(() =>
      expect(second.target.querySelector('textarea')!.value).toBe('Brouillon')
    );
    await second.app.close();
    expect(second.api.saveDraft.mock.calls[0][0].text).toBe(`Brouillon\n\n${QUOTE}`);
  });
});

describe('MailCompose formatting bar and typeface (owner, 2026-12-08)', () => {
  const SEND = 'button[aria-label="Envoyer"], button[aria-label="Send"]';
  const type = (target: HTMLElement, value: string) => {
    const body = target.querySelector<HTMLTextAreaElement>('[data-mail-body]')!;
    body.value = value;
    body.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    return body;
  };
  const withRecipient = (): OutgoingMessage => ({
    ...emptyMessage(),
    to: [{ address: 'a@b.fr', name: '' }],
  });

  it('the bar has the six buttons and a preview toggle', () => {
    const { target } = render(emptyMessage());
    const bar = target.querySelector('[data-mail-format-bar]')!;
    expect(bar.getAttribute('role')).toBe('toolbar');
    expect(bar.querySelectorAll('button[aria-label]').length).toBeGreaterThanOrEqual(7);
  });

  it('bold wraps the selection in the field', async () => {
    const { target } = render(emptyMessage());
    const body = type(target, 'a word b');
    body.setSelectionRange(2, 6);
    target.querySelector<HTMLButtonElement>('[data-mail-format-bar] button')!.click();
    flushSync();
    await vi.waitFor(() => expect(body.value).toBe('a **word** b'));
  });

  it('the preview shows the sent rendering and the buttons stand down', () => {
    const { target } = render(emptyMessage());
    type(target, 'a **bold** move');
    const buttons = target.querySelectorAll<HTMLButtonElement>('[data-mail-format-bar] button');
    target.querySelector<HTMLButtonElement>('[data-mail-format-bar] [aria-pressed]')!.click();
    flushSync();
    expect(target.querySelector('[data-mail-body]')).toBeNull();
    expect(target.querySelector('[data-mail-preview] strong')!.textContent).toBe('bold');
    expect(buttons[0].disabled).toBe(true);
  });

  it('a send carries the markdown rendering in the html half and the source in the text half', async () => {
    const { target, api } = render(withRecipient());
    type(target, 'so **yes**');
    target.querySelector<HTMLElement>(SEND)!.click();
    await vi.waitFor(() => expect(api.send).toHaveBeenCalledOnce());
    const sent = api.send.mock.calls[0][0];
    expect(sent.text).toBe('so **yes**');
    expect(sent.html).toContain('<strong>yes</strong>');
  });

  it('a plain mail stays plain text with no html half (the reply design of #4651 is kept)', async () => {
    const { target, api } = render(prefilledReply());
    type(target, 'Merci !');
    target.querySelector<HTMLElement>(SEND)!.click();
    await vi.waitFor(() => expect(api.send).toHaveBeenCalledOnce());
    expect(api.send.mock.calls[0][0].html).toBeNull();
  });

  it('a formatted reply carries its quote in a Gmail block, beside the typed html', async () => {
    const { target, api } = render(prefilledReply());
    type(target, 'so **yes**');
    target.querySelector<HTMLElement>(SEND)!.click();
    await vi.waitFor(() => expect(api.send).toHaveBeenCalledOnce());
    const sent = api.send.mock.calls[0][0];
    expect(sent.html).toContain('<strong>yes</strong>');
    expect(sent.html).toContain('<blockquote class="gmail_quote"');
    expect(sent.html).toContain('Le gala est samedi.');
    expect(sent.text).toBe('so **yes**\n\nLe 9 décembre, BDE a écrit :\n> Le gala est samedi.');
  });

  it("the account's kept typeface is applied to the sent html, on the wrapper only", async () => {
    localStorage.setItem('canari_mail_compose_font:v1:u1', 'serif');
    const { target, api } = render(withRecipient());
    type(target, 'plain words');
    target.querySelector<HTMLElement>(SEND)!.click();
    await vi.waitFor(() => expect(api.send).toHaveBeenCalledOnce());
    const html = api.send.mock.calls[0][0].html!;
    expect(html.startsWith('<div style="font-family:Georgia')).toBe(true);
    expect(html.split('font-family').length - 1).toBe(1);
    localStorage.clear();
  });

  const preview = (target: HTMLElement) => {
    target.querySelector<HTMLButtonElement>('[data-mail-format-bar] [aria-pressed]')!.click();
    flushSync();
    return target.querySelector<HTMLElement>('[data-mail-preview]')!;
  };

  it('a hostile body shows no script, image or handler in the preview, before or after toggling', () => {
    const { target } = render(emptyMessage());
    type(
      target,
      'hi <script>alert(1)</script><img src=x onerror=alert(2)> [x](javascript:alert(3)) <a href="https://ok.example" onclick="alert(4)">ok</a>'
    );
    for (let round = 0; round < 2; round += 1) {
      const view = preview(target);
      expect(view.querySelectorAll('script,img,iframe,svg').length).toBe(0);
      expect(view.innerHTML).not.toMatch(/onerror|onclick|javascript:/i);
      for (const a of Array.from(view.querySelectorAll('a')))
        expect(a.getAttributeNames()).toEqual(['href']);
      expect(view.textContent).toContain('hi');
      preview(target);
    }
  });

  it('a click on a link of the preview is cancelled: the webview never leaves the composer', () => {
    const { target } = render(emptyMessage());
    type(target, '[site](https://ok.example)');
    const view = preview(target);
    const link = view.querySelector('a')!;
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    const elsewhere = new MouseEvent('click', { bubbles: true, cancelable: true });
    view.dispatchEvent(elsewhere);
    expect(elsewhere.defaultPrevented).toBe(false);
  });
});

describe('MailCompose De row (owner, 2026-12-10)', () => {
  it('an account with one sending address has no De row at all', () => {
    const none = render(emptyMessage());
    expect(none.target.querySelector('[data-mail-from]')).toBeNull();
    expect(none.target.textContent).not.toContain('ada@etu.emse.fr');
    const one = render(emptyMessage(), undefined, false, {
      senders: [{ address: 'ada@etu.emse.fr', name: 'Ada LOVELACE' }],
    });
    expect(one.target.querySelector('[data-mail-from]')).toBeNull();
  });

  it('two identities bring the row back as chips like the recipients, and a pick is reported', () => {
    const onFromChange = vi.fn();
    const { target } = render(emptyMessage(), undefined, false, {
      senders: [
        { address: 'ada@etu.emse.fr', name: 'Ada LOVELACE' },
        { address: 'bde@etu.emse.fr', name: 'BDE' },
      ],
      onFromChange,
    });
    const row = target.querySelector('[data-mail-from]')!;
    const chips = Array.from(row.querySelectorAll<HTMLButtonElement>('[data-mail-chip]'));
    expect(chips.map((c) => c.textContent?.trim())).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Ada LOVELACE'),
        expect.stringContaining('BDE'),
      ])
    );
    expect(chips[0].getAttribute('aria-pressed')).toBe('true');
    chips[1].click();
    flushSync();
    expect(onFromChange).toHaveBeenCalledWith('bde@etu.emse.fr');
    expect(chips[1].getAttribute('aria-pressed')).toBe('true');
    expect(chips[0].getAttribute('aria-pressed')).toBe('false');
  });
});

describe('MailCompose html half is built at send or save, never per keystroke', () => {
  it('typing formatted text builds no html half; the save builds it once', async () => {
    const markdown = await import('$lib/mail/mailMarkdown');
    const spy = vi.spyOn(markdown, 'renderMailMarkdown');
    const { app, api, target } = render(emptyMessage(), { userId: 'user-a' });
    await vi.waitFor(() => expect(target.querySelector('textarea')).not.toBeNull());
    await new Promise((r) => setTimeout(r, 0));
    const body = target.querySelector('textarea')!;
    for (const typed of ['*', '*a', '*ab', '*ab*', '**ab**', '**ab** c', '**ab** cd']) {
      body.value = typed;
      body.dispatchEvent(new Event('input', { bubbles: true }));
      flushSync();
    }
    expect(spy).not.toHaveBeenCalled();
    await app.close();
    expect(api.saveDraft).toHaveBeenCalledOnce();
    expect(api.saveDraft.mock.calls[0][0].html).toContain('<strong');
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
  });
});

describe('MailCompose header (owner, 2026-12-14: the phone header was ugly)', () => {
  it('the typeface is ONE icon button in the format bar, opening a menu that marks the current font', () => {
    localStorage.setItem('canari_mail_compose_font:v1:u1', 'serif');
    const { target } = render(emptyMessage());
    const bar = target.querySelector<HTMLElement>('[data-mail-format-bar]')!;
    expect(bar.querySelector('select, [role="combobox"]')).toBeNull();
    const button = bar.querySelector<HTMLButtonElement>('[data-mail-font-button]')!;
    expect(button.getAttribute('aria-label')).toBeTruthy();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    button.click();
    flushSync();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const items = Array.from(document.querySelectorAll<HTMLElement>('[data-menu-item]'));
    expect(items.map((i) => i.dataset.menuItem)).toEqual([
      'default',
      'canari',
      'sans',
      'serif',
      'mono',
    ]);
    expect(
      items.filter((i) => i.getAttribute('aria-current') === 'true').map((i) => i.dataset.menuItem)
    ).toEqual(['serif']);
    button.click();
    flushSync();
    localStorage.clear();
  });

  it('picking a font saves it on the draft and the account, closes the menu, and no hint is shown', () => {
    localStorage.clear();
    const { target } = render(emptyMessage());
    const open = () => {
      target.querySelector<HTMLButtonElement>('[data-mail-font-button]')!.click();
      flushSync();
    };
    open();
    document.querySelector<HTMLElement>('[data-menu-item="canari"]')!.click();
    flushSync();
    expect(localStorage.getItem('canari_mail_compose_font:v1:u1')).toBe('canari');
    const button = target.querySelector<HTMLButtonElement>('[data-mail-font-button]')!;
    expect(button.getAttribute('aria-expanded')).toBe('false');
    open();
    expect(document.body.textContent).not.toContain('Nunito');
    button.click();
    flushSync();
    localStorage.clear();
  });

  it('The Cc / Cci chevron sits on the To row, no row of its own, and tapping it shows both copy fields', () => {
    const { target } = render(emptyMessage());
    const to = target.querySelector<HTMLElement>('[data-mail-recipients="mail-to"]')!;
    const link = to.querySelector<HTMLButtonElement>('[data-mail-copies-toggle]')!;
    expect(link.getAttribute('aria-label')).toMatch(/Cc/);
    expect(target.querySelector('[data-mail-recipients="mail-cc"]')).toBeNull();
    link.click();
    flushSync();
    expect(target.querySelector('[data-mail-recipients="mail-cc"]')).not.toBeNull();
    expect(target.querySelector('[data-mail-recipients="mail-bcc"]')).not.toBeNull();
    expect(to.querySelector('[data-mail-copies-toggle]')).toBeNull();
  });

  it('send is the accent icon button, disabled with no recipient and while an upload runs', async () => {
    const none = render(emptyMessage());
    const send = none.target.querySelector<HTMLButtonElement>('[data-mail-send]')!;
    expect(send.className).toContain('text-accent-text');
    expect(send.className).not.toContain('text-text-muted');
    expect(send.disabled).toBe(true);
    const withTo = render(prefilledReply());
    const ready = withTo.target.querySelector<HTMLButtonElement>('[data-mail-send]')!;
    expect(ready.disabled).toBe(false);
    // An upload that never answers keeps the button disabled.
    withTo.api.upload.mockReturnValue(new Promise(() => {}));
    const input = withTo.target.querySelector<HTMLInputElement>('[data-mail-attach-input]')!;
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [new File(['x'], 'a.txt', { type: 'text/plain' })],
    });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(ready.disabled).toBe(true));
  });

  /** Attaches one file through the real input and returns the input. */
  function attachOne(target: HTMLElement, name = 'a.txt') {
    const input = target.querySelector<HTMLInputElement>('[data-mail-attach-input]')!;
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [new File(['x'], name, { type: 'text/plain' })],
    });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  it('a FAILED upload leaves no chip and frees the send button', async () => {
    const { target, api } = render(prefilledReply());
    api.upload.mockRejectedValue(new Error('relay socket closed'));
    attachOne(target);
    await vi.waitFor(() => expect(api.upload).toHaveBeenCalled());
    await vi.waitFor(() => expect(target.querySelector('[data-mail-uploading]')).toBeNull());
    expect(target.querySelector<HTMLButtonElement>('[data-mail-send]')!.disabled).toBe(false);
  });

  it('a finished upload becomes a removable chip and its uploading chip is gone', async () => {
    const { target, api } = render(prefilledReply());
    api.upload.mockResolvedValue({
      uploadId: 'u1',
      filename: 'a.txt',
      size: 1,
      contentType: 'text/plain',
    });
    attachOne(target);
    await vi.waitFor(() => expect(target.textContent).toContain('a.txt'));
    expect(target.querySelector('[data-mail-uploading]')).toBeNull();
    target
      .querySelector<HTMLButtonElement>(
        'button[aria-label^="Retirer a.txt"], button[aria-label^="Remove a.txt"]'
      )!
      .click();
    flushSync();
    expect(target.textContent).not.toContain('a.txt');
  });

  it('cancelling an upload in flight removes its chip and drops the late answer', async () => {
    const { target, api } = render(prefilledReply());
    let answer!: (v: unknown) => void;
    api.upload.mockReturnValue(new Promise((r) => (answer = r)));
    attachOne(target);
    await vi.waitFor(() => expect(target.querySelector('[data-mail-uploading]')).not.toBeNull());
    target.querySelector<HTMLButtonElement>('[data-mail-uploading] button')!.click();
    flushSync();
    expect(target.querySelector('[data-mail-uploading]')).toBeNull();
    answer({ uploadId: 'late', filename: 'a.txt', size: 1, contentType: 'text/plain' });
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
    expect(target.textContent).not.toContain('a.txt');
    expect(target.querySelector<HTMLButtonElement>('[data-mail-send]')!.disabled).toBe(false);
  });

  /** Attaches several files in ONE change, as a multi-select does. */
  function attachMany(target: HTMLElement, names: string[]) {
    const input = target.querySelector<HTMLInputElement>('[data-mail-attach-input]')!;
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: names.map((n) => new File(['x'], n, { type: 'text/plain' })),
    });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  it('cancelling aborts the request itself and the next file does not wait behind it', async () => {
    const { target, api } = render(prefilledReply());
    const signals: AbortSignal[] = [];
    api.upload.mockImplementation((file: { filename: string }, signal: AbortSignal) => {
      signals.push(signal);
      if (file.filename === 'big.bin') {
        // Never answers by itself: only an abort ends it, as the wire does once the stream is cut.
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('cancelled')))
        );
      }
      return Promise.resolve({
        uploadId: 'u2',
        filename: file.filename,
        size: 1,
        contentType: 'text/plain',
      });
    });
    attachMany(target, ['big.bin', 'small.txt']);
    await vi.waitFor(() => expect(target.querySelector('[data-mail-uploading]')).not.toBeNull());
    expect(signals[0].aborted).toBe(false);
    target.querySelector<HTMLButtonElement>('[data-mail-uploading] button')!.click();
    flushSync();
    expect(signals[0].aborted).toBe(true);
    // The second file goes on its own, without a toast for the cancelled one.
    await vi.waitFor(() => expect(target.textContent).toContain('small.txt'));
    expect(target.textContent).not.toContain('big.bin');
    expect(target.querySelector('[data-mail-uploading]')).toBeNull();
    expect(target.querySelector<HTMLButtonElement>('[data-mail-send]')!.disabled).toBe(false);
  });

  it('closing the composer aborts an upload in flight and starts no further file', async () => {
    const { target, api, stop } = render(prefilledReply());
    const signals: AbortSignal[] = [];
    api.upload.mockImplementation((_file: unknown, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(new Error('cancelled')))
      );
    });
    attachMany(target, ['a.bin', 'b.bin']);
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    stop();
    expect(signals[0].aborted).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(api.upload).toHaveBeenCalledOnce();
  });

  it('a taken-back send reopens with its finished uploads as removable chips, never as uploading', async () => {
    localStorage.clear();
    const device = { userId: 'u-tb', mailbox: 'ada@etu.emse.fr' };
    const message: OutgoingMessage = {
      ...prefilledReply(),
      suid: 's-1',
      attachments: [
        { uploadId: 'old-id', filename: 'kept.pdf', size: 9, contentType: 'application/pdf' },
      ],
    };
    const store = mailDraftStoreFor(device.userId, () => KEY, device.mailbox);
    await store.save(takenBackSlot(message), takenBackDraftOf(message));
    const { target, restored } = render(message, { ...device, kind: 'reply' });
    await restored();
    expect(target.textContent).toContain('kept.pdf');
    expect(target.querySelector('[data-mail-uploading]')).toBeNull();
    // A stale id (Zimbra drops an upload 15 minutes after its last use) is refused at send with
    // upload_expired and dropped by retakenMessage; the reader can also remove the chip here.
    expect(
      target.querySelector(
        'button[aria-label^="Retirer kept.pdf"], button[aria-label^="Remove kept.pdf"]'
      )
    ).not.toBeNull();
  });

  it('a failed upload, the composer closed and reopened: no phantom uploading chip', async () => {
    localStorage.clear();
    const device = { userId: 'u-up', mailbox: 'ada@etu.emse.fr' };
    const first = render(prefilledReply(), device);
    await first.restored();
    first.api.upload.mockRejectedValue(new Error('relay socket closed'));
    attachOne(first.target);
    await vi.waitFor(() => expect(first.api.upload).toHaveBeenCalled());
    await vi.waitFor(() => expect(first.target.querySelector('[data-mail-uploading]')).toBeNull());
    await first.app.close();
    first.stop();
    // The kept copy never holds an upload in flight (only the typed fields, and a taken-back
    // send's finished uploads), so a reopened composer has nothing to restore as uploading.
    const second = render(prefilledReply(), device);
    await second.restored();
    expect(second.target.querySelector('[data-mail-uploading]')).toBeNull();
    expect(second.target.querySelector<HTMLButtonElement>('[data-mail-send]')!.disabled).toBe(
      false
    );
  });

  it('the forwarded attachments carry a remove control', () => {
    const { target } = render({
      ...prefilledReply(),
      forwardedParts: [{ messageId: 'm1', part: '2' }],
    });
    const btn = target.querySelector<HTMLButtonElement>(
      'button[aria-label="Retirer les pièces jointes transférées"], button[aria-label="Remove the forwarded attachments"]'
    )!;
    expect(btn).not.toBeNull();
    btn.click();
    flushSync();
    expect(target.textContent).not.toMatch(/transférée|forwarded/);
  });

  it('opening the copies puts the focus in the Cc field', async () => {
    const { target } = render(emptyMessage());
    target.querySelector<HTMLButtonElement>('[data-mail-copies-toggle]')!.click();
    await vi.waitFor(() => expect(document.activeElement?.id).toBe('mail-cc'));
  });

  it('every header divider is the one colour', () => {
    const { target } = render(emptyMessage());
    expect(target.innerHTML).not.toContain('border-cn-border-field');
  });
});
