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
import { MAIL_DRAFT_AUTOSAVE_IDLE_MS } from '$lib/mail/mailDraftAutosave';
import { saveDraftRequest, sendMsgRequest } from '$lib/mail/zimbraRequests';
import { OWN_DRAFT } from '$lib/mail/mailTypes';

const downloadDecryptedFile = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('$lib/utils/fileDownload', () => ({ downloadDecryptedFile }));
vi.mock('./MailAttachmentViewer.svelte', async () => ({
  default: (await import('./MailAttachmentViewer.test-helper.svelte')).default,
}));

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
    message: vi.fn(),
    download: vi.fn(async (r: { part: string }) => {
      // Once any save ran, the opened draft is gone: its coordinates answer nothing.
      if (r.part === 'bad' || api.saveDraft.mock.calls.length > 0) throw new Error('network');
      return new Uint8Array([1, 2, 3]);
    }),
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
  return { app, api, drafts, onClose, target, stop, restored };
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
    // The close first waits for any autosave in flight, so its own save starts a tick later.
    await vi.waitFor(() => expect(api.saveDraft).toHaveBeenCalledOnce());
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

  it('a resumed draft keeps the typeface it was written in and sends it, whatever the account picked', async () => {
    localStorage.clear();
    const { target, api } = render({ ...withRecipient(), font: 'serif' });
    type(target, 'plain words');
    target.querySelector<HTMLElement>(SEND)!.click();
    await vi.waitFor(() => expect(api.send).toHaveBeenCalledOnce());
    expect(api.send.mock.calls[0][0].html!.startsWith('<div style="font-family:Georgia')).toBe(
      true
    );
  });

  it('an untouched default (canari) sends a plain mail as plain text, no font', async () => {
    localStorage.clear();
    const { target, api } = render(withRecipient());
    type(target, 'plain words');
    target.querySelector<HTMLElement>(SEND)!.click();
    await vi.waitFor(() => expect(api.send).toHaveBeenCalledOnce());
    expect(api.send.mock.calls[0][0].html).toBeNull();
  });

  it('the EDITING textarea draws the chosen font, for every choice, and opens on canari', () => {
    localStorage.clear();
    const { target } = render(emptyMessage());
    const area = target.querySelector<HTMLTextAreaElement>('[data-mail-body]')!;
    expect(area.style.fontFamily).toContain('Nunito');
    for (const [value, expected] of [
      ['default', 'system-ui'],
      ['sans', 'Arial'],
      ['serif', 'Georgia'],
      ['mono', 'Courier New'],
      ['canari', 'Nunito'],
    ] as const) {
      target.querySelector<HTMLButtonElement>('[data-mail-font-button]')!.click();
      flushSync();
      document.querySelector<HTMLElement>(`[data-menu-item="${value}"]`)!.click();
      flushSync();
      expect(area.style.fontFamily).toContain(expected);
    }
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

  it('a file dropped on the composer is uploaded as an attachment, like a picked one', async () => {
    const { target, api } = render(prefilledReply());
    api.upload.mockResolvedValue({
      uploadId: 'up1',
      filename: 'a.txt',
      contentType: 'text/plain',
      size: 1,
    });
    const root = target.querySelector<HTMLElement>('[data-mail-compose]')!;
    const file = new File(['x'], 'a.txt', { type: 'text/plain' });
    const fire = (type: string, files: File[] = []) => {
      const event = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(event, 'dataTransfer', {
        value: { files, items: [], types: ['Files'], effectAllowed: 'all', dropEffect: 'none' },
      });
      root.dispatchEvent(event);
      flushSync();
      return event;
    };
    fire('dragenter');
    expect(target.querySelector('[data-drop-overlay]')).not.toBeNull();
    expect(fire('dragover').defaultPrevented).toBe(true);
    fire('drop', [file]);
    expect(target.querySelector('[data-drop-overlay]')).toBeNull();
    await vi.waitFor(() => expect(api.upload).toHaveBeenCalledTimes(1));
    expect(api.upload.mock.calls[0][0]).toMatchObject({ filename: 'a.txt' });
    await vi.waitFor(() => expect(target.textContent).toContain('a.txt'));
  });

  it('a text selection dragged in is left to the textarea, and a child dragleave keeps the overlay', () => {
    const { target } = render(prefilledReply());
    const root = target.querySelector<HTMLElement>('[data-mail-compose]')!;
    const fire = (type: string, types: string[], el: EventTarget = root, related?: Node | null) => {
      const event = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(event, 'dataTransfer', {
        value: { files: [], items: [], types, effectAllowed: 'all', dropEffect: 'none' },
      });
      Object.defineProperty(event, 'relatedTarget', { value: related ?? null });
      el.dispatchEvent(event);
      flushSync();
      return event;
    };
    const text = ['text/html', 'text/plain'];
    expect(fire('dragover', text).defaultPrevented).toBe(false);
    expect(fire('drop', text).defaultPrevented).toBe(false);
    expect(target.querySelector('[data-drop-overlay]')).toBeNull();

    const child = root.querySelector('textarea, input, button')!;
    fire('dragenter', ['Files']);
    fire('dragenter', ['Files'], child);
    fire('dragleave', ['Files'], child, root);
    expect(target.querySelector('[data-drop-overlay]')).not.toBeNull();
  });
});

describe('MailCompose autosave (owner, 2026-12-16)', () => {
  const type = (target: HTMLElement, text: string) => {
    const body = target.querySelector('textarea')!;
    body.value = text;
    body.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
  };
  const IDLE = MAIL_DRAFT_AUTOSAVE_IDLE_MS;

  afterEach(() => vi.useRealTimers());

  it('saves once after the idle pause, not on every keystroke, and says so', async () => {
    vi.useFakeTimers();
    const { api, target } = render(emptyMessage());
    type(target, 'Bon');
    await vi.advanceTimersByTimeAsync(IDLE - 1);
    type(target, 'Bonjour'); // typing again restarts the pause
    await vi.advanceTimersByTimeAsync(IDLE - 1);
    expect(api.saveDraft).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(api.saveDraft).toHaveBeenCalledOnce();
    expect(api.saveDraft.mock.calls[0][0]).toMatchObject({ text: 'Bonjour' });
    flushSync();
    expect(target.querySelector('[data-mail-autosave="saved"]')).not.toBeNull();
  });

  it('skips a save when nothing changed since the last one, and reuses the draft id', async () => {
    vi.useFakeTimers();
    const { api, target } = render(emptyMessage());
    type(target, 'A');
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(api.saveDraft).toHaveBeenCalledTimes(1);
    // The id the server answered is not an edit: it re-arms nothing that saves.
    await vi.advanceTimersByTimeAsync(IDLE * 3);
    expect(api.saveDraft).toHaveBeenCalledTimes(1);
    type(target, 'AB');
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(api.saveDraft).toHaveBeenCalledTimes(2);
    expect(api.saveDraft.mock.calls[1][0]).toMatchObject({ text: 'AB', draftId: 'draft-1' });
  });

  it('runs one save at a time: a change during a save owes exactly one follow-up with the latest text', async () => {
    vi.useFakeTimers();
    const { api, target } = render(emptyMessage());
    let finish!: (id: string) => void;
    api.saveDraft.mockImplementationOnce(() => new Promise<string>((r) => (finish = r)));
    type(target, 'one');
    await vi.advanceTimersByTimeAsync(IDLE);
    type(target, 'two');
    await vi.advanceTimersByTimeAsync(IDLE);
    type(target, 'three');
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(api.saveDraft).toHaveBeenCalledOnce(); // still the first, in flight
    finish('draft-9');
    await vi.advanceTimersByTimeAsync(0);
    expect(api.saveDraft).toHaveBeenCalledTimes(2);
    expect(api.saveDraft.mock.calls[1][0]).toMatchObject({ text: 'three', draftId: 'draft-9' });
  });

  it('a failed autosave is shown discreetly, no toast, and the next change tries again', async () => {
    vi.useFakeTimers();
    const { api, target } = render(emptyMessage());
    const toasts = toastStore.toasts.length;
    api.saveDraft.mockRejectedValueOnce(new MailTransportError('unreachable', 'offline'));
    type(target, 'x');
    await vi.advanceTimersByTimeAsync(IDLE);
    flushSync();
    expect(target.querySelector('[data-mail-autosave="failed"]')).not.toBeNull();
    expect(toastStore.toasts.length).toBe(toasts);
    await vi.advanceTimersByTimeAsync(IDLE * 3); // no timer-driven retry
    expect(api.saveDraft).toHaveBeenCalledOnce();
    type(target, 'xy');
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(api.saveDraft).toHaveBeenCalledTimes(2);
  });

  it('makes no attempt while the mailbox is unreachable', async () => {
    vi.useFakeTimers();
    const { api, target } = render(emptyMessage(), undefined, true);
    type(target, 'x');
    await vi.advanceTimersByTimeAsync(IDLE * 2);
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it('a close waits for the autosave in flight and does not save the same content twice', async () => {
    vi.useFakeTimers();
    const { app, api, onClose, target } = render(emptyMessage());
    let finish!: (id: string) => void;
    api.saveDraft.mockImplementationOnce(() => new Promise<string>((r) => (finish = r)));
    type(target, 'hello');
    await vi.advanceTimersByTimeAsync(IDLE);
    const closing = app.close();
    finish('draft-5');
    await closing;
    expect(api.saveDraft).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('a close after later typing replaces the autosaved draft through its id', async () => {
    vi.useFakeTimers();
    const { app, api, target } = render(emptyMessage());
    type(target, 'hello');
    await vi.advanceTimersByTimeAsync(IDLE);
    type(target, 'hello world');
    await app.close();
    expect(api.saveDraft).toHaveBeenCalledTimes(2);
    expect(api.saveDraft.mock.calls[1][0]).toMatchObject({
      text: 'hello world',
      draftId: 'draft-1',
    });
  });

  it('a send carries the autosaved draft id so the sent mail removes it, and nothing autosaves after', async () => {
    vi.useFakeTimers();
    const { api, target } = render({
      ...emptyMessage(),
      to: [{ address: 'bde@etu.emse.fr', name: 'BDE' }],
    });
    type(target, 'hello');
    await vi.advanceTimersByTimeAsync(IDLE);
    (target.querySelector('[data-mail-send]') as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.send).toHaveBeenCalledOnce();
    expect(api.send.mock.calls[0][0]).toMatchObject({ draftId: 'draft-1' });
    type(target, 'hello again');
    await vi.advanceTimersByTimeAsync(IDLE * 2);
    expect(api.saveDraft).toHaveBeenCalledOnce();
  });

  it('a composer opened from an existing draft replaces it: autosave, close and send all carry its id', async () => {
    vi.useFakeTimers();
    const { app, api, target } = render({
      ...emptyMessage(),
      to: [{ address: 'bde@etu.emse.fr', name: 'BDE' }],
      text: 'from the Zimbra web client',
      draftId: 'foreign-7',
    });
    type(target, 'from the Zimbra web client, edited');
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(api.saveDraft).toHaveBeenCalledOnce();
    expect(api.saveDraft.mock.calls[0][0]).toMatchObject({ draftId: 'foreign-7' });
    type(target, 'edited again');
    await app.close();
    expect(api.saveDraft.mock.calls[1][0]).toMatchObject({ draftId: 'draft-1' });
  });

  it('adopts the id each save answers, so a server that re-ids a replaced draft is followed, never doubled', async () => {
    vi.useFakeTimers();
    const { api, target } = render(emptyMessage());
    api.saveDraft.mockResolvedValueOnce('id-a').mockResolvedValueOnce('id-b');
    type(target, 'one');
    await vi.advanceTimersByTimeAsync(IDLE);
    type(target, 'two');
    await vi.advanceTimersByTimeAsync(IDLE);
    type(target, 'three');
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(api.saveDraft.mock.calls.map((c) => c[0].draftId)).toEqual([null, 'id-a', 'id-b']);
  });
});

describe('MailCompose autosave of a draft with attachments', () => {
  const type = (target: HTMLElement, text: string) => {
    const body = target.querySelector('textarea')!;
    body.value = text;
    body.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
  };
  const IDLE = MAIL_DRAFT_AUTOSAVE_IDLE_MS;
  const ref = (part: string, filename: string) => ({
    messageId: 'd-1',
    part,
    filename,
    contentType: 'application/pdf',
    size: 3,
    contentId: null,
    inline: false,
  });
  /** A draft the server holds with two files: reopened, the composer downloads them once. */
  const reopened = (): OutgoingMessage => ({
    ...emptyMessage(),
    to: [{ address: 'bob@etu.emse.fr', name: 'Bob' }],
    subject: 'PO',
    text: 'server text',
    draftId: 'd-1',
  });
  const KEPT = [ref('2', 'a.pdf'), ref('3', 'c.pdf')];
  const stored = (...names: string[]) => ({
    attachments: names.map((n, i) => ({ ...ref(String(10 + i), n), messageId: 'x' })),
  });
  const attach = (target: HTMLElement, name: string) => {
    const input = target.querySelector<HTMLInputElement>('[data-mail-attach-input]')!;
    Object.defineProperty(input, 'files', { value: [new File(['b'], name)], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  /** Lets the sequential downloads of the reopened files finish. */
  const settle = async () => {
    for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(0);
  };
  /** A composer on a draft with kept files; every upload gets a fresh id, like Zimbra's. */
  const open = async (initial = reopened(), keptFiles = KEPT) => {
    const c = render(initial, undefined, false, { kind: 'draft', keptFiles });
    let k = 0;
    c.api.upload.mockImplementation(async (f: { filename: string }) => ({
      uploadId: `up${++k}`,
      filename: f.filename,
      contentType: 'text/plain',
      size: 1,
    }));
    let n = 1;
    c.api.saveDraft.mockImplementation(async () => `d-${++n}`);
    await settle();
    return c;
  };
  /** The upload ids every save carried, flattened: none may repeat. */
  const aids = (api: { saveDraft: { mock: { calls: unknown[][] } } }) =>
    (api.saveDraft.mock.calls as [OutgoingMessage][]).flatMap((c) =>
      c[0].attachments.map((a) => a.uploadId)
    );
  const autosaveLine = (target: HTMLElement) =>
    target.querySelector('[data-mail-autosave]')?.getAttribute('data-mail-autosave');
  const toasts = () => toastStore.toasts.map((t) => t.message).join('|');
  afterEach(() => vi.useRealTimers());

  it('the files of a reopened draft show as chips with their names from the open read: no download, nothing dirty', async () => {
    vi.useFakeTimers();
    const c = await open();
    await vi.advanceTimersByTimeAsync(0);
    expect(c.api.download).not.toHaveBeenCalled();
    expect(c.target.textContent).toContain('a.pdf');
    expect(c.target.textContent).toContain('c.pdf');
    await vi.advanceTimersByTimeAsync(IDLE * 3);
    await c.app.close();
    expect(c.api.saveDraft).not.toHaveBeenCalled();
    expect(c.api.download).not.toHaveBeenCalled();
  });

  it('removing one of the reopened files rebuilds the draft from the other: a fresh id, no part id', async () => {
    vi.useFakeTimers();
    const c = await open();
    await vi.advanceTimersByTimeAsync(0);
    c.target
      .querySelector<HTMLButtonElement>(
        'button[aria-label^="Retirer a.pdf"], button[aria-label^="Remove a.pdf"]'
      )!
      .click();
    flushSync();
    c.api.message.mockResolvedValue(stored('c.pdf'));
    type(c.target, 'one');
    await vi.advanceTimersByTimeAsync(IDLE);
    const first = c.api.saveDraft.mock.calls[0][0];
    expect(first.attachments.map((a) => a.filename)).toEqual(['c.pdf']);
    expect(first.attachments.map((a) => a.uploadId)).toEqual(['up1']);
    expect(first.forwardedParts).toEqual([]);
    // Only the file that stays was fetched, and it was uploaded afresh.
    expect(c.api.download).toHaveBeenCalledTimes(1);
    expect(c.api.upload).toHaveBeenCalledTimes(1);
  });

  it('removing a reopened file AFTER an autosave rebuilds from the bytes fetched before that save', async () => {
    vi.useFakeTimers();
    const c = await open();
    c.api.message.mockResolvedValue(stored('a.pdf', 'c.pdf'));
    type(c.target, 'one');
    await vi.advanceTimersByTimeAsync(IDLE);
    // Both files were fetched before the save replaced the draft; any later fetch would fail.
    expect(c.api.download).toHaveBeenCalledTimes(2);
    c.target
      .querySelector<HTMLButtonElement>(
        'button[aria-label^="Retirer a.pdf"], button[aria-label^="Remove a.pdf"]'
      )!
      .click();
    flushSync();
    c.api.message.mockResolvedValue(stored('c.pdf'));
    type(c.target, 'two');
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(c.api.saveDraft).toHaveBeenCalledTimes(2);
    const rebuilt = c.api.saveDraft.mock.calls[1][0];
    expect(rebuilt.forwardedParts).toEqual([]);
    expect(rebuilt.attachments.map((a) => a.filename)).toEqual(['c.pdf']);
    expect(c.api.download).toHaveBeenCalledTimes(2);
    expect(autosaveLine(c.target)).toBe('saved');
  });

  it('a fetch that fails before the first save saves nothing, says so, and is retried on the next change', async () => {
    vi.useFakeTimers();
    const c = await open(reopened(), [ref('2', 'a.pdf'), ref('bad', 'c.pdf')]);
    type(c.target, 'one');
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(c.api.saveDraft).not.toHaveBeenCalled();
    expect(autosaveLine(c.target)).toBe('blocked');
    // The reader drops the file that cannot be fetched: the next change saves.
    c.target
      .querySelector<HTMLButtonElement>(
        'button[aria-label^="Retirer c.pdf"], button[aria-label^="Remove c.pdf"]'
      )!
      .click();
    flushSync();
    type(c.target, 'two');
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(c.api.saveDraft).toHaveBeenCalledTimes(1);
  });

  it('a read-back that shows another number of parts than the save carried is not trusted', async () => {
    vi.useFakeTimers();
    const c = await open();
    c.api.saveDraft.mockResolvedValue('d-2');
    c.api.message.mockResolvedValueOnce(stored('a.pdf'));
    type(c.target, 'one');
    await vi.advanceTimersByTimeAsync(IDLE);
    c.api.message.mockResolvedValue(stored('a.pdf', 'c.pdf'));
    type(c.target, 'two');
    await vi.advanceTimersByTimeAsync(IDLE);
    const second = c.api.saveDraft.mock.calls[1][0];
    expect(second.forwardedParts).toEqual([]);
    expect(second.attachments.map((a) => a.filename)).toEqual(['a.pdf', 'c.pdf']);
  });

  it('a close whose save answer is lost leaves no record: the next close rebuilds', async () => {
    vi.useFakeTimers();
    const c = await open();
    c.api.saveDraft.mockRejectedValueOnce(new Error('network'));
    type(c.target, 'one');
    await c.app.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(c.api.saveDraft).toHaveBeenCalledTimes(1);
    c.api.saveDraft.mockResolvedValue('d-2');
    await c.app.close();
    const second = c.api.saveDraft.mock.calls[1][0];
    expect(second.forwardedParts).toEqual([]);
    expect(second.attachments.map((a) => a.filename)).toEqual(['a.pdf', 'c.pdf']);
  });

  it('a DROPPED file joins the autosave like a picked one, and its removed chip is gone from the next save', async () => {
    vi.useFakeTimers();
    const c = await open(reopened(), []);
    c.api.upload.mockImplementation(async (f: { filename: string }) => ({
      uploadId: `up-${f.filename}`,
      filename: f.filename,
      contentType: 'text/plain',
      size: 1,
    }));
    const root = c.target.querySelector<HTMLElement>('[data-mail-compose]')!;
    const event = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(event, 'dataTransfer', {
      value: {
        files: [new File(['x'], 'dropped.txt', { type: 'text/plain' })],
        items: [],
        types: ['Files'],
        effectAllowed: 'all',
        dropEffect: 'none',
      },
    });
    type(c.target, 'one');
    root.dispatchEvent(event);
    flushSync();
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(c.api.saveDraft).toHaveBeenCalledTimes(1);
    expect(c.api.saveDraft.mock.calls[0][0].attachments.map((a) => a.uploadId)).toEqual([
      'up-dropped.txt',
    ]);
    c.api.message.mockResolvedValue(stored('dropped.txt'));
    c.target
      .querySelector<HTMLButtonElement>(
        'button[aria-label^="Retirer dropped.txt"], button[aria-label^="Remove dropped.txt"]'
      )!
      .click();
    flushSync();
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(c.api.saveDraft).toHaveBeenCalledTimes(2);
    const second = c.api.saveDraft.mock.calls[1][0];
    expect(second.attachments).toEqual([]);
    expect(second.forwardedParts).toEqual([]);
  });

  it('a close waits for a file still uploading, so it is saved with the draft', async () => {
    vi.useFakeTimers();
    const c = await open(reopened(), []);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    c.api.upload.mockImplementation(async (f: { filename: string }) => {
      await gate;
      return { uploadId: 'late', filename: f.filename, contentType: 'text/plain', size: 1 };
    });
    attach(c.target, 'late.txt');
    await vi.advanceTimersByTimeAsync(0);
    const closing = c.app.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(c.api.saveDraft).not.toHaveBeenCalled();
    release();
    await vi.advanceTimersByTimeAsync(0);
    await closing;
    expect(c.api.saveDraft.mock.calls[0][0].attachments.map((a) => a.uploadId)).toEqual(['late']);
  });

  it('a chip removed while a rebuild uploads is left out, never a blocked save', async () => {
    vi.useFakeTimers();
    const c = await open(reopened(), []);
    attach(c.target, 'b.txt');
    await vi.advanceTimersByTimeAsync(0);
    attach(c.target, 'd.txt');
    await vi.advanceTimersByTimeAsync(0);
    c.api.message.mockRejectedValueOnce(new Error('network'));
    type(c.target, 'one');
    await vi.advanceTimersByTimeAsync(IDLE);
    // The read-back failed: the next save rebuilds, and its first re-upload is slow.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    c.api.upload.mockImplementation(async (f: { filename: string }) => {
      if (++calls === 1) await gate;
      return { uploadId: `re${calls}`, filename: f.filename, contentType: 'text/plain', size: 1 };
    });
    c.api.message.mockResolvedValue(stored('d.txt'));
    type(c.target, 'two');
    await vi.advanceTimersByTimeAsync(IDLE);
    c.target
      .querySelector<HTMLButtonElement>(
        'button[aria-label^="Retirer d.txt"], button[aria-label^="Remove d.txt"]'
      )!
      .click();
    flushSync();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(c.api.saveDraft).toHaveBeenCalledTimes(2);
    expect(autosaveLine(c.target)).toBe('saved');
  });

  it('a text-only autosave after a save keeps every part by mp: no upload, no aid', async () => {
    vi.useFakeTimers();
    const c = await open();
    await vi.advanceTimersByTimeAsync(0);
    c.api.message.mockResolvedValue(stored('a.pdf', 'c.pdf'));
    type(c.target, 'one');
    await vi.advanceTimersByTimeAsync(IDLE);
    // The open read seeded what the server holds: the first save keeps its parts, the files are fetched
    // once BEFORE it (the save replaces the draft), and nothing is uploaded.
    expect(c.api.saveDraft.mock.calls[0][0].forwardedParts).toEqual([
      { messageId: OWN_DRAFT, part: '2' },
      { messageId: OWN_DRAFT, part: '3' },
    ]);
    expect(c.api.upload).not.toHaveBeenCalled();
    expect(c.api.download).toHaveBeenCalledTimes(2);
    type(c.target, 'two');
    await vi.advanceTimersByTimeAsync(IDLE);
    const second = c.api.saveDraft.mock.calls[1][0];
    expect(second.draftId).toBe('d-2');
    expect(second.attachments).toEqual([]);
    expect(second.forwardedParts).toEqual([
      { messageId: OWN_DRAFT, part: '10' },
      { messageId: OWN_DRAFT, part: '11' },
    ]);
    expect(c.api.upload).not.toHaveBeenCalled();
    expect(c.api.download).toHaveBeenCalledTimes(2);
    const wire = saveDraftRequest(second) as { SaveDraftRequest: { m: Record<string, any> } };
    expect(wire.SaveDraftRequest.m.id).toBe('d-2');
    expect(wire.SaveDraftRequest.m.attach.mp).toEqual([
      { mid: 'd-2', part: '10' },
      { mid: 'd-2', part: '11' },
    ]);
  });

  it('removing the forwarded attachments AFTER an autosave drops them from the next save', async () => {
    vi.useFakeTimers();
    const c = render(
      {
        ...emptyMessage(),
        to: [{ address: 'bob@etu.emse.fr', name: 'Bob' }],
        subject: 'Fwd: PO',
        forwardedParts: [{ messageId: 'm1', part: '2' }],
      },
      undefined,
      false,
      { kind: 'forward' }
    );
    let n = 0;
    c.api.saveDraft.mockImplementation(async () => `d-${++n}`);
    c.api.message.mockResolvedValue(stored('f.pdf'));
    type(c.target, 'one');
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(c.api.saveDraft.mock.calls[0][0].forwardedParts).toEqual([
      { messageId: 'm1', part: '2' },
    ]);
    // Without this the saved part would be kept by mp: the reader removed it and it came back.
    c.target
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Retirer les pièces jointes transférées"], button[aria-label="Remove the forwarded attachments"]'
      )!
      .click();
    flushSync();
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(c.api.saveDraft).toHaveBeenCalledTimes(2);
    expect(c.api.saveDraft.mock.calls[1][0].forwardedParts).toEqual([]);
  });

  it('no autosave loop when nothing changed, even though Zimbra renumbers the parts', async () => {
    vi.useFakeTimers();
    const c = await open();
    await vi.advanceTimersByTimeAsync(0);
    let n = 0;
    c.api.message.mockImplementation(async () => ({
      attachments: [ref(String(++n + 20), 'a.pdf'), ref(String(++n + 20), 'c.pdf')],
    }));
    type(c.target, 'one');
    await vi.advanceTimersByTimeAsync(IDLE);
    await vi.advanceTimersByTimeAsync(IDLE * 10);
    expect(c.api.saveDraft).toHaveBeenCalledTimes(1);
  });

  it('a file added after a save: mp of every part plus ONE new aid', async () => {
    vi.useFakeTimers();
    const c = await open();
    await vi.advanceTimersByTimeAsync(0);
    c.api.message.mockResolvedValue(stored('a.pdf', 'c.pdf'));
    type(c.target, 'one');
    await vi.advanceTimersByTimeAsync(IDLE);
    attach(c.target, 'b.txt');
    await vi.advanceTimersByTimeAsync(IDLE);
    const added = c.api.saveDraft.mock.calls[1][0];
    expect(added.attachments.map((a) => a.filename)).toEqual(['b.txt']);
    expect(added.forwardedParts).toEqual([
      { messageId: OWN_DRAFT, part: '10' },
      { messageId: OWN_DRAFT, part: '11' },
    ]);
    // One upload in all: the new file. The kept ones were fetched once, before the first save.
    expect(c.api.upload).toHaveBeenCalledTimes(1);
    expect(c.api.download).toHaveBeenCalledTimes(2);
  });

  it('a failed read-back is never guessed: the next save sends every file again, aids always fresh', async () => {
    vi.useFakeTimers();
    const c = await open();
    // The same id each time: only the read-back, not a new id, tells what the server holds.
    c.api.saveDraft.mockResolvedValue('d-2');
    c.api.message.mockResolvedValueOnce(stored('a.pdf', 'c.pdf'));
    type(c.target, 'one');
    await vi.advanceTimersByTimeAsync(IDLE);
    // The second save is a text-only keep, and its read-back fails: the saved parts are now unknown.
    c.api.message.mockRejectedValueOnce(new Error('network'));
    type(c.target, 'two');
    await vi.advanceTimersByTimeAsync(IDLE);
    c.api.message.mockResolvedValue(stored('a.pdf', 'c.pdf'));
    type(c.target, 'three');
    await vi.advanceTimersByTimeAsync(IDLE);
    const second = c.api.saveDraft.mock.calls[2][0];
    expect(second.forwardedParts).toEqual([]);
    expect(second.attachments.map((a) => a.filename)).toEqual(['a.pdf', 'c.pdf']);
    const sent = aids(c.api);
    expect(new Set(sent).size).toBe(sent.length);
  });

  it('a file removed while a save carrying it is in flight is rebuilt away, never kept', async () => {
    vi.useFakeTimers();
    const c = await open(reopened(), []);
    attach(c.target, 'b.txt');
    await vi.advanceTimersByTimeAsync(0);
    attach(c.target, 'd.txt');
    await vi.advanceTimersByTimeAsync(0);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    c.api.saveDraft.mockImplementation(async () => {
      await gate;
      return 'd-2';
    });
    // The read-back still lists the removed file: the server saved it before the removal.
    c.api.message.mockResolvedValue(stored('b.txt', 'd.txt'));
    type(c.target, 'one');
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(c.api.saveDraft.mock.calls[0][0].attachments.map((a) => a.filename)).toEqual([
      'b.txt',
      'd.txt',
    ]);
    c.target
      .querySelector<HTMLButtonElement>(
        'button[aria-label^="Retirer b.txt"], button[aria-label^="Remove b.txt"]'
      )!
      .click();
    flushSync();
    release();
    await vi.advanceTimersByTimeAsync(0);
    c.api.saveDraft.mockImplementation(async () => 'd-3');
    await vi.advanceTimersByTimeAsync(IDLE);
    const second = c.api.saveDraft.mock.calls[1][0];
    expect(second.forwardedParts).toEqual([]);
    expect(second.attachments.map((a) => a.filename)).toEqual(['d.txt']);
    const sent = aids(c.api);
    expect(new Set(sent).size).toBe(sent.length);
  });

  it('two files of the same name raise no issue: removing one rebuilds with the other', async () => {
    vi.useFakeTimers();
    const c = await open(reopened(), []);
    attach(c.target, 'same.txt');
    await vi.advanceTimersByTimeAsync(0);
    attach(c.target, 'same.txt');
    await vi.advanceTimersByTimeAsync(0);
    c.api.message.mockResolvedValue(stored('same.txt', 'same.txt'));
    type(c.target, 'one');
    await vi.advanceTimersByTimeAsync(IDLE);
    c.target
      .querySelectorAll<HTMLButtonElement>(
        'button[aria-label^="Retirer same.txt"], button[aria-label^="Remove same.txt"]'
      )[0]
      .click();
    flushSync();
    await vi.advanceTimersByTimeAsync(IDLE);
    const second = c.api.saveDraft.mock.calls[1][0];
    expect(second.forwardedParts).toEqual([]);
    expect(second.attachments).toHaveLength(1);
    const sent = aids(c.api);
    expect(new Set(sent).size).toBe(sent.length);
  });

  it('a close right after an autosave saves no second draft', async () => {
    vi.useFakeTimers();
    const c = await open();
    await vi.advanceTimersByTimeAsync(0);
    c.api.message.mockResolvedValue(stored('a.pdf', 'c.pdf'));
    type(c.target, 'one');
    await vi.advanceTimersByTimeAsync(IDLE);
    await c.app.close();
    expect(c.api.saveDraft).toHaveBeenCalledTimes(1);
  });

  it('the send after an autosave names the saved draft and keeps its parts by mp', async () => {
    vi.useFakeTimers();
    const c = await open();
    await vi.advanceTimersByTimeAsync(0);
    c.api.message.mockResolvedValue(stored('a.pdf', 'c.pdf'));
    type(c.target, 'one');
    await vi.advanceTimersByTimeAsync(IDLE);
    c.target.querySelector<HTMLButtonElement>('[data-mail-send]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    const sent = c.api.send.mock.calls[0][0];
    expect(sent).toMatchObject({ draftId: 'd-2', attachments: [] });
    const wire = sendMsgRequest(sent) as { SendMsgRequest: { m: Record<string, any> } };
    expect(wire.SendMsgRequest.m.did).toBe('d-2');
    expect(wire.SendMsgRequest.m.attach.mp).toEqual([
      { mid: 'd-2', part: '10' },
      { mid: 'd-2', part: '11' },
    ]);
  });

  it('a rebuild whose fetch fails commits nothing and says so', async () => {
    vi.useFakeTimers();
    const c = await open(reopened(), [ref('2', 'a.pdf'), ref('bad', 'c.pdf'), ref('4', 'd.pdf')]);
    c.target
      .querySelector<HTMLButtonElement>(
        'button[aria-label^="Retirer d.pdf"], button[aria-label^="Remove d.pdf"]'
      )!
      .click();
    flushSync();
    c.target.querySelector<HTMLButtonElement>('[data-mail-send]')!.click();
    await settle();
    expect(c.api.send).not.toHaveBeenCalled();
    expect(toasts()).not.toBe('');
    // The remaining chips are still there, and the reader can try again.
    expect(c.target.textContent).toContain('a.pdf');
    expect(c.target.textContent).toContain('c.pdf');
  });

  it('attaching or removing is ignored while a send is in flight', async () => {
    vi.useFakeTimers();
    const c = await open(reopened(), []);
    attach(c.target, 'b.txt');
    await vi.advanceTimersByTimeAsync(0);
    c.api.send.mockImplementation(() => new Promise(() => {}));
    c.target.querySelector<HTMLButtonElement>('[data-mail-send]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    c.target
      .querySelectorAll<HTMLButtonElement>(
        'button[aria-label^="Retirer b.txt"], button[aria-label^="Remove b.txt"]'
      )[0]
      .click();
    flushSync();
    expect(c.target.textContent).toContain('b.txt');
  });

  it('a keystroke during a slow close save fires no second save', async () => {
    vi.useFakeTimers();
    const { api, target, app } = render(
      { ...emptyMessage(), text: 'first draft' },
      undefined,
      false,
      { kind: 'draft' }
    );
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    api.saveDraft.mockImplementation(async () => {
      await gate;
      return 'd-1';
    });
    type(target, 'typed');
    const closing = app.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.saveDraft).toHaveBeenCalledTimes(1);
    type(target, 'typed more');
    await vi.advanceTimersByTimeAsync(IDLE * 2);
    expect(api.saveDraft).toHaveBeenCalledTimes(1);
    release();
    await closing;
  });
});

describe('MailCompose on a draft of the server', () => {
  const BOX = 'ada@etu.emse.fr';
  const resumed = (): OutgoingMessage => ({
    ...emptyMessage(),
    to: [{ address: 'bob@etu.emse.fr', name: 'Bob' }],
    subject: 'PO',
    text: 'the server text',
    draftId: 'd-9',
  });
  const kept = (over: Record<string, unknown> = {}) => ({
    to: [{ address: 'bob@etu.emse.fr', name: 'Bob' }],
    cc: [],
    bcc: [],
    subject: 'PO',
    text: 'typed on this device',
    origin: null,
    draftId: 'd-9',
    suid: 's',
    ...over,
  });
  const device = { userId: 'user-r', kind: 'draft' };
  const store = () => mailDraftStoreFor('user-r', () => KEY, BOX);

  it('restores the kept copy when it is based on the draft being opened', async () => {
    localStorage.clear();
    await store().save('draft:d-9', kept({ basedDate: 500 }));
    const c = render(resumed(), device, false, { basedDate: 500, keep: true });
    await c.restored();
    expect(c.target.querySelector('textarea')!.value).toBe('typed on this device');
  });

  it('keeps the SERVER text, says so, and drops the copy when the server draft moved on', async () => {
    localStorage.clear();
    await store().save('draft:d-9', kept({ basedDate: 400 }));
    const c = render(resumed(), device, false, { basedDate: 500, keep: true });
    await c.restored();
    expect(c.target.querySelector('textarea')!.value).toBe('the server text');
    expect(toastStore.toasts.map((t) => t.message).join('|')).toContain('modifié ailleurs');
    expect(await store().load('draft:d-9')).toBeNull();
  });

  it('a save under a new id moves the kept copy to the slot of that id', async () => {
    localStorage.clear();
    const c = render(resumed(), device, false, { basedDate: 500, keep: true });
    await c.restored();
    const body = c.target.querySelector('textarea')!;
    body.value = 'typed after the open';
    body.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    await vi.waitFor(async () => expect(await store().load('draft:d-9')).not.toBeNull());
    await c.app.adoptSavedId('d-10');
    expect(await store().load('draft:d-9')).toBeNull();
    expect(await store().load('draft:d-10')).toMatchObject({
      draftId: 'd-10',
      text: 'typed after the open',
      basedDate: null,
    });
  });

  it('a write in flight when the id is adopted lands on the OLD slot, then moves with the new base', async () => {
    localStorage.clear();
    const c = render(resumed(), device, false, { basedDate: 500, keep: true });
    await c.restored();
    const realSave = c.drafts!.save.bind(c.drafts!);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let first = true;
    c.drafts!.save = async (slot, value) => {
      if (first) {
        first = false;
        await gate;
      }
      return realSave(slot, value);
    };
    const body = c.target.querySelector('textarea')!;
    const typeIn = (text: string) => {
      body.value = text;
      body.dispatchEvent(new Event('input', { bubbles: true }));
      flushSync();
    };
    typeIn('one'); // the write is now in flight, held at the gate
    typeIn('two'); // queued behind it, typed under the OLD base
    const adopted = c.app.adoptSavedId('d-10');
    typeIn('three'); // typed after the swap: the NEW slot and base
    release();
    await adopted;
    await vi.waitFor(async () =>
      expect(await store().load('draft:d-10')).toMatchObject({ text: 'three', basedDate: null })
    );
    expect(await store().load('draft:d-9')).toBeNull();
  });
});

describe('MailCompose attachments: opened, saved and sent slice by slice', () => {
  const upload = (name: string, type = 'text/plain', size = 1) => ({
    uploadId: `id-${name}`,
    filename: name,
    contentType: type,
    size,
  });
  function attachFile(target: HTMLElement, file: File) {
    const input = target.querySelector<HTMLInputElement>('[data-mail-attach-input]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const stubUrls = () =>
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} })
    );

  it('hands the upload the File itself and never reads it whole, so memory does not grow with the size', async () => {
    const { target, api } = render(prefilledReply());
    api.upload.mockResolvedValue(upload('big.pdf', 'application/pdf'));
    const file = new File(['x'], 'big.pdf', { type: 'application/pdf' });
    const whole = vi.spyOn(file, 'arrayBuffer');
    attachFile(target, file);
    await vi.waitFor(() => expect(api.upload).toHaveBeenCalled());
    expect(api.upload.mock.calls[0][0].bytes).toBe(file);
    expect(whole).not.toHaveBeenCalled();
  });

  it("shows the bytes that really left, from the upload's own progress, and nothing before the first slice", async () => {
    const { target, api } = render(prefilledReply());
    let report!: (sent: number, total: number) => void;
    api.upload.mockImplementation(
      (_f: unknown, _s: unknown, onProgress: (sent: number, total: number) => void) => {
        report = onProgress;
        return new Promise(() => {});
      }
    );
    attachFile(target, new File([new Uint8Array(1000)], 'big.pdf', { type: 'application/pdf' }));
    await vi.waitFor(() => expect(target.querySelector('[data-mail-uploading]')).not.toBeNull());
    const bar = () => target.querySelector('[data-mail-upload-progress]')!;
    expect(bar().getAttribute('aria-valuenow')).toBe('0');
    report(250, 1000);
    flushSync();
    expect(bar().getAttribute('aria-valuenow')).toBe('25');
    expect(target.querySelector('[data-mail-uploading]')!.textContent).toContain('25');
    report(1000, 1000);
    flushSync();
    expect(bar().getAttribute('aria-valuenow')).toBe('100');
  });

  it('an upload that fails says which file was not attached and why', async () => {
    const { target, api } = render(prefilledReply());
    api.upload.mockRejectedValue(new MailTransportError('closed', 'cut'));
    attachFile(target, new File(['x'], 'cours.pdf'));
    await vi.waitFor(() =>
      expect(toastStore.toasts.some((t) => t.message.includes('cours.pdf'))).toBe(true)
    );
    expect(target.querySelector('[data-mail-uploading]')).toBeNull();
  });

  it("a file attached here opens in the reader's viewer, with no download from the mailbox", async () => {
    stubUrls();
    downloadDecryptedFile.mockClear();
    const { target, api } = render(prefilledReply());
    api.upload.mockResolvedValue(upload('plan.pdf', 'application/pdf'));
    attachFile(target, new File(['pdf'], 'plan.pdf', { type: 'application/pdf' }));
    await vi.waitFor(() => expect(target.querySelector('[data-mail-chip="open"]')).not.toBeNull());
    target.querySelector<HTMLButtonElement>('[data-mail-chip="open"]')!.click();
    await vi.waitFor(() => expect(target.querySelector('[data-mail-viewer]')).not.toBeNull());
    expect(target.querySelector('[data-mail-viewer]')!.getAttribute('data-mail-viewer')).toBe(
      'pdf'
    );
    expect(api.download).not.toHaveBeenCalled();
    expect(downloadDecryptedFile).not.toHaveBeenCalled();
  });

  it('saves a file being written through the one download path, under its name', async () => {
    downloadDecryptedFile.mockClear();
    const { target, api } = render(prefilledReply());
    api.upload.mockResolvedValue(upload('plan.pdf', 'application/pdf'));
    attachFile(target, new File(['pdf'], 'plan.pdf', { type: 'application/pdf' }));
    await vi.waitFor(() => expect(target.querySelector('[data-mail-chip="save"]')).not.toBeNull());
    target.querySelector<HTMLButtonElement>('[data-mail-chip="save"]')!.click();
    await vi.waitFor(() => expect(downloadDecryptedFile).toHaveBeenCalledOnce());
    const [blob, name] = downloadDecryptedFile.mock.calls[0] as unknown as [Blob, string];
    expect(blob).toBeInstanceOf(Blob);
    expect(await blob.text()).toBe('pdf');
    expect(name).toBe('plan.pdf');
  });

  it('a type with no viewer saves when its name is pressed', async () => {
    downloadDecryptedFile.mockClear();
    const { target, api } = render(prefilledReply());
    api.upload.mockResolvedValue(upload('data.xlsx', 'application/vnd.ms-excel'));
    attachFile(target, new File(['x'], 'data.xlsx', { type: 'application/vnd.ms-excel' }));
    await vi.waitFor(() => expect(target.querySelector('[data-mail-chip="save"]')).not.toBeNull());
    expect(target.querySelector('[data-mail-chip="open"]')).toBeNull();
    target.querySelector<HTMLButtonElement>('[data-mail-chip="save"]')!.click();
    await vi.waitFor(() => expect(downloadDecryptedFile).toHaveBeenCalledOnce());
  });

  describe('a reopened draft', () => {
    const kept = {
      messageId: 'd-1',
      part: '2',
      filename: 'a.pdf',
      contentType: 'application/pdf',
      size: 3,
      contentId: null,
      inline: false,
    };
    const reopened = (): OutgoingMessage => ({
      ...emptyMessage(),
      to: [{ address: 'bob@etu.emse.fr', name: 'Bob' }],
      subject: 'PO',
      draftId: 'd-1',
    });

    it('opens a file it holds from the draft: fetched once on the first open, kept for the next', async () => {
      stubUrls();
      const { target, api } = render(reopened(), undefined, false, {
        kind: 'draft',
        keptFiles: [kept],
      });
      expect(api.download).not.toHaveBeenCalled();
      await vi.waitFor(() =>
        expect(target.querySelector('[data-mail-chip="open"]')).not.toBeNull()
      );
      target.querySelector<HTMLButtonElement>('[data-mail-chip="open"]')!.click();
      await vi.waitFor(() => expect(target.querySelector('[data-mail-viewer]')).not.toBeNull());
      expect(api.download).toHaveBeenCalledOnce();
      expect(api.download).toHaveBeenCalledWith({ messageId: 'd-1', part: '2' });
      target.querySelector<HTMLButtonElement>('[data-mail-chip="open"]')!.click();
      await new Promise((r) => setTimeout(r, 0));
      expect(api.download).toHaveBeenCalledOnce();
    });

    it('says plainly that a file could not be fetched, and opens nothing', async () => {
      stubUrls();
      const { target, api } = render(reopened(), undefined, false, {
        kind: 'draft',
        keptFiles: [{ ...kept, part: 'bad' }],
      });
      await vi.waitFor(() =>
        expect(target.querySelector('[data-mail-chip="open"]')).not.toBeNull()
      );
      target.querySelector<HTMLButtonElement>('[data-mail-chip="open"]')!.click();
      await vi.waitFor(() =>
        expect(toastStore.toasts.some((t) => t.message.includes('a.pdf'))).toBe(true)
      );
      expect(api.download).toHaveBeenCalledOnce();
      expect(target.querySelector('[data-mail-viewer]')).toBeNull();
    });
  });
});

describe('MailCompose: one download per reopened file, and a removed chip gets nothing back', () => {
  it('a chip removed while its fetch runs does not get its bytes, and an open and a save share the download', async () => {
    const kept = {
      messageId: 'd-1',
      part: '2',
      filename: 'a.pdf',
      contentType: 'application/pdf',
      size: 3,
      contentId: null,
      inline: false,
    };
    const { target, api } = render(
      {
        ...emptyMessage(),
        to: [{ address: 'bob@etu.emse.fr', name: 'Bob' }],
        subject: 'PO',
        draftId: 'd-1',
      },
      undefined,
      false,
      { kind: 'draft', keptFiles: [kept] }
    );
    let finish!: (b: Uint8Array<ArrayBuffer>) => void;
    api.download.mockImplementation(
      () => new Promise<Uint8Array<ArrayBuffer>>((r) => (finish = r))
    );
    downloadDecryptedFile.mockClear();
    await vi.waitFor(() => expect(target.querySelector('[data-mail-chip="open"]')).not.toBeNull());
    target.querySelector<HTMLButtonElement>('[data-mail-chip="open"]')!.click();
    target.querySelector<HTMLButtonElement>('[data-mail-chip="save"]')!.click();
    await vi.waitFor(() => expect(api.download).toHaveBeenCalled());
    expect(api.download).toHaveBeenCalledOnce();
    target
      .querySelector<HTMLButtonElement>(
        'button[aria-label^="Retirer a.pdf"], button[aria-label^="Remove a.pdf"]'
      )!
      .click();
    flushSync();
    finish(new Uint8Array([1]));
    await new Promise((r) => setTimeout(r, 0));
    // The removed chip's bytes were not stored: no viewer, no save came out of the late answer.
    expect(downloadDecryptedFile).not.toHaveBeenCalled();
  });
});
