// @vitest-environment happy-dom
/**
 * THE ANSWER BUTTONS LIVE IN EACH MESSAGE'S HEADER (owner, 2026-12-09): reply, reply all (only when
 * the message has other recipients) and forward, once per message - none under the thread.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { MailConversation, MailMessage } from '$lib/mail/mailTypes';
vi.mock('./MailSenderAvatar.svelte', async () => ({
  default: (await import('../reels/AvatarStub.test-helper.svelte')).default,
}));

const downloadDecryptedFile = vi.hoisted(() => vi.fn(async () => {}));
const openExternal = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('$lib/utils/openExternal', () => ({ openExternal }));
vi.mock('$lib/utils/fileDownload', () => ({ downloadDecryptedFile }));
vi.mock('./MailAttachmentViewer.svelte', async () => ({
  default: (await import('./MailAttachmentViewer.test-helper.svelte')).default,
}));

import { reactionSuid } from '$lib/mail/mailReactionSend';
import { noteHeaders, resetHeaderProof } from '$lib/mail/mailHeaderProof.svelte';
import MailThread from './MailThread.svelte';

const mounted: (() => void)[] = [];
beforeEach(() => noteHeaders(true));
afterEach(() => {
  resetHeaderProof();
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function message(id: string, to: number, cc = 0): MailMessage {
  const addr = (i: number) => ({ address: `p${i}@etu.emse.fr`, name: null });
  return {
    id,
    conversationId: 'c1',
    folderId: '2',
    subject: 'Gala',
    fragment: 'frag',
    date: Date.UTC(2026, 11, 9, 8, 29),
    from: { address: 'bde@etu.emse.fr', name: 'BDE' },
    to: Array.from({ length: to }, (_, i) => addr(i)),
    cc: Array.from({ length: cc }, (_, i) => addr(10 + i)),
    replyTo: [],
    flags: {
      unread: false,
      flagged: false,
      attachment: false,
      replied: false,
      forwarded: false,
      draft: false,
    },
    messageIdHeader: `<${id}@x>`,
    html: null,
    text: 'Le gala est samedi.',
    attachments: [],
  };
}

async function render(
  messages: MailMessage[],
  selfAddresses: string[] = ['me@etu.emse.fr'],
  sentReactionSuids: string[] = []
) {
  const conversation: MailConversation = { id: 'c1', subject: 'Gala', messages };
  let acted: ((op: string, ids: string[]) => void) | undefined;
  const unsubscribeOutbox = vi.fn();
  let outboxHandler: ((event: { kind: string; origin?: string | null }) => void) | undefined;
  const onReact = vi.fn();
  const client = {
    outbox: {
      reactionSent: (suid: string) => sentReactionSuids.includes(suid),
      onEvent: vi.fn((handler: (event: { kind: string; origin?: string | null }) => void) => {
        outboxHandler = handler;
        return unsubscribeOutbox;
      }),
    },
    store: {
      offline: false,
      keptThread: vi.fn(async () => null),
      keepThread: vi.fn(),
      act: vi.fn(),
      onActed: vi.fn((handler: (op: string, ids: string[]) => void) => {
        acted = handler;
        return () => {};
      }),
    },
    session: { generation: 1, restartConnection: vi.fn() },
    api: {
      conversation: vi.fn(async () => conversation),
      download: vi.fn(async () => new Uint8Array([1, 2, 3])),
    },
    warmUp: vi.fn(),
  };
  const onCompose = vi.fn();
  const onComposeMessage = vi.fn();
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MailThread, {
    target,
    props: {
      client: client as never,
      conversationId: 'c1',
      self: selfAddresses,
      canArchive: true,
      showBack: false,
      onBack: vi.fn(),
      onAction: vi.fn(),
      onMore: vi.fn(),
      onCompose,
      onComposeMessage,
      onReact,
    },
  });
  let gone = false;
  const unmountOnce = () => {
    if (gone) return;
    gone = true;
    void unmount(app);
  };
  mounted.push(unmountOnce);
  await vi.waitFor(() =>
    expect(target.querySelector('[data-mail-message-actions]')).not.toBeNull()
  );
  flushSync();
  return {
    target,
    onCompose,
    onComposeMessage,
    onReact,
    client,
    unsubscribeOutbox,
    unmountApp: unmountOnce,
    setServer: (next: MailMessage[]) => {
      conversation.messages = next;
    },
    sendAnswered: (origin: string | null) => outboxHandler?.({ kind: 'send_answered', origin }),
    acted: (op: string, ids: string[]) => acted?.(op, ids),
  };
}

const labels = (root: Element) =>
  [...root.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));

describe('MailThread answer buttons', () => {
  it('sit in the message header, and nothing is left under the thread', async () => {
    const only = message('1', 0);
    only.to = [{ address: 'me@etu.emse.fr', name: null }];
    const { target } = await render([only]);
    expect(target.querySelector('[data-mail-reply-bar]')).toBeNull();
    const header = target.querySelector('[data-mail-message-actions]')!;
    expect(labels(header)).toEqual(['Répondre', 'Transférer', 'Réagir']);
  });

  it('offer reply all only when the message has other recipients', async () => {
    const { target, onCompose } = await render([message('1', 2)]);
    const header = target.querySelector('[data-mail-message-actions]')!;
    expect(labels(header)).toEqual(['Répondre', 'Répondre à tous', 'Transférer', 'Réagir']);
    header.querySelectorAll('button')[1].click();
    expect(onCompose).toHaveBeenCalledWith('reply_all', expect.objectContaining({ id: '1' }));
  });

  it('give each message of a thread its own set, acting on that message', async () => {
    const { target, onCompose } = await render([
      { ...message('1', 1), date: 1, flags: { ...message('1', 1).flags, unread: true } },
      { ...message('2', 1, 1), date: 2 },
    ]);
    const sets = target.querySelectorAll('[data-mail-message-actions]');
    expect(sets).toHaveLength(2);
    sets[0].querySelector('button')!.click();
    expect(onCompose).toHaveBeenCalledWith('reply', expect.objectContaining({ id: '1' }));
  });
});

describe('MailThread reply all follows replyMessage', () => {
  it('is hidden when the only other recipient is the account itself or its alias', async () => {
    const msg = message('1', 0);
    msg.to = [
      { address: 'me@etu.emse.fr', name: null },
      { address: 'me@emse.fr', name: null },
    ];
    const { target } = await render([msg], ['me@etu.emse.fr', 'me@emse.fr']);
    expect(labels(target.querySelector('[data-mail-message-actions]')!)).toEqual([
      'Répondre',
      'Transférer',
      'Réagir',
    ]);
  });

  it('is shown for a mail received through a list or Bcc with one other To', async () => {
    const msg = message('1', 0);
    msg.to = [{ address: 'list@etu.emse.fr', name: null }];
    const { target } = await render([msg]);
    expect(labels(target.querySelector('[data-mail-message-actions]')!)).toContain(
      'Répondre à tous'
    );
  });
});

describe('MailThread shows a reaction already sent as sent (owner, 2026-12-16)', () => {
  const thumbs = '\u{1F44D}';
  const sentButtons = (root: Element) => [
    ...root.querySelectorAll<HTMLButtonElement>('[data-mail-reaction-sent="true"]'),
  ];
  const open = (target: HTMLElement) =>
    target.querySelector<HTMLButtonElement>('[data-mail-reaction-picker] button')!.click();

  it('marks the emoji the outbox ledger holds as sent, disabled, and sends nothing when pressed', async () => {
    const { target, onReact } = await render([message('1', 1)], undefined, [
      reactionSuid('<1@x>', thumbs),
    ]);
    open(target);
    flushSync();
    const sent = sentButtons(target);
    expect(sent).toHaveLength(1);
    expect(sent[0].textContent).toContain(thumbs);
    expect(sent[0].disabled).toBe(true);
    expect(sent[0].getAttribute('aria-label')).toMatch(/envoy|sent/i);
    sent[0].click();
    expect(onReact).not.toHaveBeenCalled();
  });

  it("marks it from the account's own chip too: a reaction sent from another device, or before the ledger", async () => {
    const mine = {
      ...message('2', 1),
      from: { address: 'me@etu.emse.fr', name: null },
      date: Date.UTC(2026, 11, 9, 9, 0),
      inReplyTo: '<1@x>',
      reactionPart: { emojis: [thumbs], placed: true },
      text: 'me reacted',
    } as MailMessage;
    const { target } = await render([message('1', 1), mine]);
    open(target);
    flushSync();
    expect(sentButtons(target)).toHaveLength(1);
  });

  it('a reaction not sent yet still sends, and another emoji of a sent one is free', async () => {
    const { target, onReact } = await render([message('1', 1)], undefined, [
      reactionSuid('<1@x>', thumbs),
    ]);
    open(target);
    flushSync();
    const free = [
      ...target.querySelectorAll<HTMLButtonElement>(
        '[data-mail-reaction-picker] [role="group"] button'
      ),
    ].find((b) => !b.disabled)!;
    free.click();
    expect(onReact).toHaveBeenCalledOnce();
    expect(onReact.mock.calls[0][1]).not.toBe(thumbs);
  });

  it('nothing is marked when nothing was sent', async () => {
    const { target } = await render([message('1', 1)]);
    open(target);
    flushSync();
    expect(sentButtons(target)).toHaveLength(0);
  });
});

describe('MailThread reaction button', () => {
  it('is absent while no read has shown the mailbox returning headers (fail closed)', async () => {
    resetHeaderProof();
    const { target } = await render([message('1', 1)]);
    expect(target.querySelector('[data-mail-reaction-picker]')).toBeNull();
  });

  it('is offered on a plain received mail, and absent on list mail, disallowed mail and the own mail', async () => {
    const plain = await render([message('1', 1)]);
    expect(plain.target.querySelector('[data-mail-reaction-picker]')).not.toBeNull();
    const list = await render([{ ...message('1', 1), listId: '<l.etu.emse.fr>' }]);
    expect(list.target.querySelector('[data-mail-reaction-picker]')).toBeNull();
    const disallowed = await render([{ ...message('1', 1), reactionsPolicy: 'disallow' }]);
    expect(disallowed.target.querySelector('[data-mail-reaction-picker]')).toBeNull();
    const own = await render([
      { ...message('1', 1), from: { address: 'me@etu.emse.fr', name: null } },
    ]);
    expect(own.target.querySelector('[data-mail-reaction-picker]')).toBeNull();
  });
});

describe('MailThread chronological layout', () => {
  const at = (id: string, date: number, extra: Partial<MailMessage> = {}) => ({
    ...message(id, 1),
    date,
    ...extra,
  });
  const order = (root: Element) =>
    [
      ...root.querySelectorAll(
        '[data-mail-message], [data-mail-message-folded], [data-mail-thread-gap]'
      ),
    ].map((el) =>
      el.hasAttribute('data-mail-thread-gap')
        ? 'gap'
        : el.hasAttribute('data-mail-message-folded')
          ? 'folded'
          : 'open:' + el.getAttribute('data-mail-message-id')
    );

  it('shows first folded, a block for the middle ones, the last open - oldest to newest', async () => {
    const { target } = await render([at('4', 4), at('1', 1), at('3', 3), at('2', 2)].map((x) => x));
    // Four messages: one middle pair -> block.
    expect(order(target)).toEqual(['folded', 'gap', 'open:4']);
  });

  it('includes the account own sent answer, last and open, when it answered last', async () => {
    const own = at('9', 9, { folderId: '5', from: { address: 'me@etu.emse.fr', name: null } });
    const { target } = await render([at('1', 1), own], ['me@etu.emse.fr']);
    expect(order(target)).toEqual(['folded', 'open:9']);
  });

  it('opens the middle block on a tap', async () => {
    const { target } = await render([at('1', 1), at('2', 2), at('3', 3), at('4', 4)]);
    (target.querySelector('[data-mail-thread-gap]') as HTMLElement).click();
    flushSync();
    expect(order(target)).toEqual(['folded', 'folded', 'folded', 'open:4']);
  });

  it('opens scrolled to the last message', async () => {
    const calls: string[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      calls.push(this.getAttribute('data-mail-message-id') ?? '?');
    };
    try {
      await render([at('1', 1), at('2', 2)]);
      await vi.waitFor(() => expect(calls.at(-1)).toBe('2'));
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('leaves a draft out of the thread', async () => {
    const draft = at('9', 9, { folderId: '6' });
    const { target } = await render([at('1', 1), at('2', 2), draft]);
    expect(order(target)).toEqual(['folded', 'open:2']);
  });

  it('does not scroll again when an action updates the thread', async () => {
    const calls: string[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      calls.push(this.getAttribute('data-mail-message-id') ?? '?');
    };
    try {
      const { acted } = await render([at('1', 1), at('2', 2)]);
      await vi.waitFor(() => expect(calls).toEqual(['2']));
      acted('flag', ['c1']);
      flushSync();
      await Promise.resolve();
      expect(calls).toEqual(['2']);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('collapses the quoted history of a text message behind a toggle', async () => {
    const { target } = await render([
      at('1', 1, { text: ['Oui.', '', 'Le 9 dec, Anne a ecrit :', '> Tu viens ?'].join('\n') }),
    ]);
    expect(target.textContent).toContain('Oui.');
    expect(target.textContent).not.toContain('Tu viens');
    (target.querySelector('[data-mail-quote-toggle]') as HTMLElement).click();
    flushSync();
    expect(target.textContent).toContain('Tu viens');
  });
});

describe('MailThread one grid for folded and open messages', () => {
  it('folded and open rows share the row padding, with dividers and no card', async () => {
    const { target } = await render([message('1', 1), message('2', 1)]);
    expect(target.querySelector('[data-mail-thread-list]')!.className).toContain('divide-y');
    const rows = [
      target.querySelector('[data-mail-message-folded]'),
      target.querySelector('[data-mail-message]'),
    ];
    for (const row of rows) {
      expect(row).not.toBeNull();
      expect(row!.className).toContain('py-3');
      expect(row!.className).not.toMatch(/bg-cn-surface|rounded|\bpx-/);
    }
  });
});

describe('MailThread attachments', () => {
  const withAttachments = () => {
    const msg = message('1', 0);
    msg.attachments = [
      { messageId: '1', part: '2', filename: 'plan.pdf', contentType: 'application/pdf', size: 10 },
      {
        messageId: '1',
        part: '3',
        filename: 'data.xlsx',
        contentType: 'application/vnd.ms-excel',
        size: 10,
      },
    ] as MailMessage['attachments'];
    return msg;
  };

  it('saves through the one reporting download path, under the sanitised name', async () => {
    downloadDecryptedFile.mockClear();
    const { target } = await render([withAttachments()]);
    const save = target.querySelector<HTMLButtonElement>(
      'li:nth-child(2) [data-mail-attachment="save"]'
    )!;
    expect(save).not.toBeNull();
    save.click();
    await vi.waitFor(() => expect(downloadDecryptedFile).toHaveBeenCalledOnce());
    const [blob, name] = downloadDecryptedFile.mock.calls[0] as unknown as [Blob, string];
    expect(blob).toBeInstanceOf(Blob);
    expect(name).toBe('data.xlsx');
  });

  it('offers Open beside Save for a type with a viewer, and Open alone saves nothing', async () => {
    downloadDecryptedFile.mockClear();
    const { target, client } = await render([withAttachments()]);
    const first = target.querySelector('li');
    expect(first!.querySelector('[data-mail-attachment="open"]')).not.toBeNull();
    expect(first!.querySelector('[data-mail-attachment="save"]')).not.toBeNull();
    expect(target.querySelector('li:nth-child(2) [data-mail-attachment="open"]')).toBeNull();
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} })
    );
    first!.querySelector<HTMLButtonElement>('[data-mail-attachment="open"]')!.click();
    await vi.waitFor(() => expect(client.api.download).toHaveBeenCalledOnce());
    expect(downloadDecryptedFile).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(target.querySelector('[data-mail-viewer]')).not.toBeNull());
    expect(target.querySelector('[data-mail-viewer]')!.getAttribute('data-mail-viewer')).toBe(
      'pdf'
    );
  });
});

describe('MailThread after a send is accepted', () => {
  it('reads the conversation again for an answer to one of its messages, and draws and scrolls to the reply', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const { target, client, setServer, sendAnswered } = await render([message('1', 2)]);
    await vi.waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    expect(client.api.conversation).toHaveBeenCalledTimes(1);
    expect(target.querySelectorAll('[data-mail-message-id]')).toHaveLength(1);
    setServer([message('1', 2), { ...message('2', 3), date: Date.UTC(2026, 11, 9, 9, 0) }]);
    sendAnswered('1');
    await vi.waitFor(() => expect(client.api.conversation).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(client.store.keepThread).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(target.querySelectorAll('[data-mail-message-id]')).toHaveLength(2)
    );
    // The re-read goes through show(): the new reply is scrolled into view.
    await vi.waitFor(() => expect(scroll).toHaveBeenCalledTimes(2));
    expect((scroll.mock.contexts[1] as Element).getAttribute('data-mail-message-id')).toBe('2');
  });

  it('unsubscribes from the outbox when unmounted', async () => {
    const { unsubscribeOutbox, unmountApp } = await render([message('1', 2)]);
    expect(unsubscribeOutbox).not.toHaveBeenCalled();
    unmountApp();
    flushSync();
    expect(unsubscribeOutbox).toHaveBeenCalled();
  });

  it('does not read again for a send answering another thread, or a new mail', async () => {
    const { client, sendAnswered } = await render([message('1', 2)]);
    sendAnswered('999');
    sendAnswered(null);
    flushSync();
    expect(client.api.conversation).toHaveBeenCalledTimes(1);
  });
});

describe('MailThread unsubscribe (List-Unsubscribe, client side only)', () => {
  it('opens the composer prefilled when the header names a mailto', async () => {
    const mail = { ...message('1', 1), listUnsubscribe: '<mailto:leave@x.example>' };
    const { target, onComposeMessage } = await render([mail]);
    const button = target.querySelector<HTMLButtonElement>('[data-mail-unsubscribe]')!;
    expect(button.textContent).toContain('Se désabonner');
    button.click();
    expect(onComposeMessage).toHaveBeenCalledWith(
      expect.objectContaining({ subject: 'unsubscribe' })
    );
  });

  it('is absent without a usable header', async () => {
    const plain = await render([message('1', 1)]);
    expect(plain.target.querySelector('[data-mail-unsubscribe]')).toBeNull();
    const http = await render([{ ...message('2', 1), listUnsubscribe: '<http://x.example/u>' }]);
    expect(http.target.querySelector('[data-mail-unsubscribe]')).toBeNull();
  });
});

describe('MailThread unsubscribe: https click and the Junk folder', () => {
  it('opens an https entry through openExternal without a site handoff', async () => {
    openExternal.mockClear();
    const mail = { ...message('1', 1), listUnsubscribe: '<https://x.example/u?id=1>' };
    const { target, onComposeMessage } = await render([mail]);
    target.querySelector<HTMLButtonElement>('[data-mail-unsubscribe]')!.click();
    expect(openExternal).toHaveBeenCalledWith('https://x.example/u?id=1', { siteHandoff: false });
    expect(onComposeMessage).not.toHaveBeenCalled();
  });

  it('shows no link for a Junk copy of a thread (the thread already leaves Junk out; unsubscribeOffer holds the rule)', async () => {
    const spam = {
      ...message('1', 1),
      folderId: '4',
      listUnsubscribe: '<https://x.example/u>',
    };
    const { target } = await render([{ ...message('2', 1), date: 1 }, spam]);
    expect(target.querySelector('[data-mail-unsubscribe]')).toBeNull();
  });
});
