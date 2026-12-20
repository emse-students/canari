// @vitest-environment happy-dom
/**
 * THE LIVE CHAT PANEL, MOUNTED: a line is TEXT (a link or markup stays text, C15), my own line says
 * "You", a failed line shows its reason and offers retry only where retrying can help, the hide
 * button exists for a moderator alone, the composer sends and empties, and the floating layer keeps
 * its on-screen cap.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import LiveChatPanel from './LiveChatPanel.svelte';
import LiveReactionsLayer from './LiveReactionsLayer.svelte';
import type { LiveChatLine } from '$lib/live/liveChat';
import { LIVE_CHAT_V1_MAX_CHARS } from '$lib/live/liveChatCrypto';
import { m } from '$lib/paraglide/messages';

/** U+202E RIGHT-TO-LEFT OVERRIDE, built rather than typed: a literal one in source is itself a bidi hazard. */
const RLO = String.fromCodePoint(0x202e);

vi.mock('$lib/components/shared/Avatar.svelte', () => ({ default: () => {} }));
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: (id: string) => (id.startsWith('b') ? 'Bob' : ''),
  peekUserDisplayName: (id: string) => (id.startsWith('b') ? 'Bob' : null),
  resolveUserDisplayName: async () => 'Bob',
  resolveDisplayNames: async () => {},
  seedUserDisplayName: () => {},
}));
vi.mock('$lib/users/blocks', () => ({ listBlockedUsers: async () => [] }));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(async () => ({ ok: true, json: async () => [] })),
}));
vi.mock('$lib/stores/userState.svelte', () => ({
  currentUserId: () => ME_ID,
}));

const BOB = 'b'.repeat(64);
const ME = 'a'.repeat(64);
/** Hoisted for the `userState` mock above (a mock factory runs before the consts). */
const ME_ID = 'a'.repeat(64);

function line(over: Partial<LiveChatLine>): LiveChatLine {
  return {
    id: 'm-1',
    clientId: 'c-1',
    authorId: BOB,
    text: 'hello',
    seq: 1,
    status: 'sent',
    mine: false,
    ...over,
  };
}

let app: ReturnType<typeof mount> | null = null;

function render(props: Partial<Parameters<typeof LiveChatPanel>[1]> = {}) {
  const target = document.createElement('div');
  document.body.append(target);
  const handlers = {
    send: vi.fn(async () => null),
    retry: vi.fn(),
    discard: vi.fn(),
    hide: vi.fn(),
  };
  app = mount(LiveChatPanel, {
    target,
    props: { lines: [], canWrite: true, maxChars: 300, ...handlers, ...props },
  });
  flushSync();
  return { target, ...handlers };
}

afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

/** The shared mention editor inside the composer. */
function editorOf(target: HTMLElement): HTMLElement {
  return target.querySelector<HTMLElement>('[data-live-chat-input] [role="textbox"]')!;
}

/** Types `text` at the end of the editor through a real Range and `input` event, as a keystroke does. */
function typeInto(editor: HTMLElement, text: string) {
  editor.textContent = text;
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
  flushSync();
}

describe('LiveChatPanel mentions (owner, 2026-11-09)', () => {
  const CARA = 'c'.repeat(64);

  it('a mention in a line is a tappable chip, and the line is lifted for the account it names', () => {
    const { target } = render({
      lines: [
        line({ id: 'm-1', clientId: 'c-1', text: `salut @[${ME_ID}] et @[${CARA}]` }),
        line({ id: 'm-2', clientId: 'c-2', text: 'rien pour toi' }),
      ],
    });
    const [first, second] = target.querySelectorAll('[data-live-chat-line]');
    expect(first.querySelectorAll('[data-live-chat-mention]')).toHaveLength(2);
    expect(first.querySelector(`[data-live-chat-mention="${ME_ID}"]`)!.getAttribute('role')).toBe(
      'link'
    );
    // The raw token is never shown, and only the line that names the viewer is lifted.
    expect(first.textContent).not.toContain('@[');
    expect(first.classList.contains('live-chat-line-mentioned')).toBe(true);
    expect(second.classList.contains('live-chat-line-mentioned')).toBe(false);
  });

  it('a mention inside a line that carries actions does not open them, and is no nested button', () => {
    const { target } = render({
      lines: [line({ text: `hey @[${CARA}]` })],
      report: vi.fn(),
    });
    const toggle = target.querySelector<HTMLButtonElement>('[data-live-chat-line-toggle]')!;
    expect(toggle.querySelector('button')).toBeNull();
    toggle.querySelector<HTMLElement>('[data-live-chat-mention]')!.click();
    flushSync();
    expect(target.querySelector('[data-live-chat-actions]')).toBeNull();
  });

  it('@ in the composer suggests the people the chat has shown, never the viewer', () => {
    const { target } = render({
      lines: [
        line({ id: 'm-1', clientId: 'c-1', authorId: BOB }),
        line({ id: 'm-2', clientId: 'c-2', authorId: ME_ID, mine: true }),
      ],
    });
    typeInto(editorOf(target), '@');
    const rows = [...document.querySelectorAll('[data-mention-suggestion]')];
    expect(rows.map((r) => r.getAttribute('data-mention-suggestion'))).toEqual([BOB]);
  });

  it('picking a suggestion sends the stored token, which the session turns into mentions', async () => {
    const { target, send } = render({ lines: [line({ authorId: BOB })] });
    const editor = editorOf(target);
    typeInto(editor, '@');
    document
      .querySelector<HTMLElement>(`[data-mention-suggestion="${BOB}"]`)!
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    flushSync();
    target.querySelector<HTMLFormElement>('[data-live-chat-composer]')!.requestSubmit();
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect((send.mock.calls[0] as unknown[])[0]).toContain(`@[${BOB}]`);
  });
});

describe('LiveChatPanel arrival lines (owner, 2026-11-07)', () => {
  const arrival = (seq: number, authorId = BOB): LiveChatLine =>
    line({
      id: null,
      clientId: `arrival:${seq}`,
      authorId,
      text: '',
      seq: seq + 0.5,
      kind: 'arrival',
    });

  it('draws "X a rejoint" with the name, and the folded crowd as one line', () => {
    const { target } = render({
      lines: [
        arrival(1),
        line({
          id: null,
          clientId: 'arrivals-more:9',
          authorId: '',
          text: '',
          kind: 'arrivals-more',
          more: 4,
        }),
      ],
    });
    const one = target.querySelector('[data-live-chat-arrival]')!;
    expect(one.textContent).toContain('Bob');
    expect(one.textContent).toContain(m.live_chat_arrival());
    expect(target.querySelector('[data-live-chat-arrivals-more]')?.textContent?.trim()).toBe(
      m.live_chat_arrivals_more_other({ count: 4 })
    );
  });

  it('says "1 autre" in the singular', () => {
    const { target } = render({
      lines: [
        line({ id: null, clientId: 'arrivals-more:2', kind: 'arrivals-more', more: 1, text: '' }),
      ],
    });
    expect(target.querySelector('[data-live-chat-arrivals-more]')?.textContent?.trim()).toBe(
      m.live_chat_arrivals_more_one()
    );
  });

  it('offers no action on an arrival: no report, no hide, even to a moderator', () => {
    const { target } = render({ lines: [arrival(1)], canModerate: true, report: vi.fn() });
    expect(target.querySelector('[data-live-chat-line-toggle]')).toBeNull();
    expect(target.querySelector('[data-live-chat-line]')).toBeNull();
  });

  it('never raises the "new messages" chip', () => {
    const { target } = render({ lines: [arrival(1), arrival(2)] });
    expect(target.querySelector('[data-live-chat-new]')).toBeNull();
  });
});

describe('LiveChatPanel host mark', () => {
  it("marks the broadcaster's lines and no one else's", () => {
    const { target } = render({
      hostId: BOB.toUpperCase(),
      lines: [
        line({ id: 'm-1', clientId: 'c-1', authorId: BOB }),
        line({ id: 'm-2', clientId: 'c-2', authorId: ME, mine: true }),
      ],
    });
    const lines = target.querySelectorAll('[data-live-chat-line]');
    const badge = lines[0]!.querySelector('[data-live-chat-host]');
    expect(badge?.textContent).toBe(m.live_chat_host());
    expect(lines[1]!.querySelector('[data-live-chat-host]')).toBeNull();
  });

  it('draws no badge when the host is unknown', () => {
    const { target } = render({ lines: [line({})] });
    expect(target.querySelector('[data-live-chat-host]')).toBeNull();
  });

  it('keeps the author avatar slot and name on every line', () => {
    const { target } = render({ lines: [line({})] });
    const li = target.querySelector('[data-live-chat-line]')!;
    expect(li.textContent).toContain('Bob');
    expect(li.querySelector('span.shrink-0')).not.toBeNull();
  });
});

describe('LiveChatPanel', () => {
  it('draws a message as plain text: markup and links stay text', () => {
    const { target } = render({
      lines: [line({ text: '<b>bold</b> https://example.org' })],
    });
    const li = target.querySelector('[data-live-chat-line]')!;
    expect(li.querySelector('b')).toBeNull();
    expect(li.querySelector('a')).toBeNull();
    expect(li.textContent).toContain('<b>bold</b> https://example.org');
    expect(li.textContent).toContain('Bob');
  });

  it('(f) isolates every name and text in its own bidi run, so a U+202E cannot reverse the line', () => {
    // It once read '202Eevil' - an escape lost on its way in, so it tested plain text; the case it
    // names is the built override, and the copy below it that held the literal is folded in here.
    const { target } = render({ lines: [line({ text: `${RLO}evil` })] });
    const runs = target.querySelectorAll('[data-live-chat-line] bdi');
    expect(runs).toHaveLength(2);
    expect(runs[1].getAttribute('dir')).toBe('auto');
    expect(runs[1].textContent).toBe(`${RLO}evil`);
  });

  it('draws a line as ONE run: line breaks a modified client sealed collapse, never stack (review G7)', () => {
    const { target } = render({ lines: [line({ text: `a${'\n'.repeat(40)}b` })] });
    const text = target.querySelectorAll('[data-live-chat-line] bdi')[1];
    expect(text.className).not.toMatch(/whitespace-pre/);
    expect(text.className).toMatch(/whitespace-normal/);
  });

  it('names my own line "You"', () => {
    const { target } = render({ lines: [line({ authorId: ME, mine: true })] });
    expect(target.querySelector('[data-live-chat-line]')!.textContent).toContain(m.live_chat_you());
  });

  it('a moderator gets a hide button on each stored line, a viewer none', () => {
    const viewer = render({ lines: [line({})] });
    expect(viewer.target.querySelector('[data-live-chat-hide]')).toBeNull();
    unmount(app!);
    const mod = render({
      lines: [line({}), line({ id: null, clientId: 'c-2', status: 'pending', seq: null })],
      canModerate: true,
    });
    // The actions are behind a tap on the line (no always-visible eye-off): none before it.
    expect(mod.target.querySelector('[data-live-chat-hide]')).toBeNull();
    const toggles = mod.target.querySelectorAll<HTMLButtonElement>('[data-live-chat-line-toggle]');
    expect(toggles).toHaveLength(1);
    toggles[0].click();
    flushSync();
    const buttons = mod.target.querySelectorAll<HTMLButtonElement>('[data-live-chat-hide]');
    expect(buttons).toHaveLength(1);
    buttons[0].click();
    expect(mod.hide).toHaveBeenCalledWith('m-1');
  });

  it('a failed line says why; retry is offered for a network or rate failure only', () => {
    const { target, retry, discard } = render({
      lines: [
        line({
          id: null,
          clientId: 'c-n',
          mine: true,
          authorId: ME,
          status: 'failed',
          failure: 'network',
          seq: null,
        }),
        line({
          id: null,
          clientId: 'c-m',
          mine: true,
          authorId: ME,
          status: 'failed',
          failure: 'muted',
          seq: null,
        }),
      ],
    });
    const [network, muted] = target.querySelectorAll('[data-live-chat-line]');
    expect(network.textContent).toContain(m.live_chat_failed_network());
    expect(muted.textContent).toContain(m.live_chat_failed_muted());
    expect(muted.querySelector('[data-live-chat-retry]')).toBeNull();
    network.querySelector<HTMLButtonElement>('[data-live-chat-retry]')!.click();
    expect(retry).toHaveBeenCalledWith('c-n');
    muted.querySelector<HTMLButtonElement>('[data-live-chat-discard]')!.click();
    expect(discard).toHaveBeenCalledWith('c-m');
  });

  it('the composer sends the text and empties; no composer when one cannot write', async () => {
    const { target, send } = render();
    const editor = editorOf(target);
    typeInto(editor, 'salut');
    target.querySelector<HTMLFormElement>('[data-live-chat-composer]')!.requestSubmit();
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('salut'));
    expect(editor.textContent).toBe('');
    unmount(app!);
    const reader = render({ canWrite: false });
    expect(reader.target.querySelector('[data-live-chat-composer]')).toBeNull();
  });

  it('bounds the composer by the v1 format before the limits arrive (review of #3783)', async () => {
    const send = vi.fn(async (_text: string) => 'too-long' as const);
    const { target } = render({ send, maxChars: null });
    typeInto(editorOf(target), 'x'.repeat(LIVE_CHAT_V1_MAX_CHARS + 1));
    target.querySelector<HTMLFormElement>('[data-live-chat-composer]')!.requestSubmit();
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls[0][0]).toHaveLength(LIVE_CHAT_V1_MAX_CHARS);
    await vi.waitFor(() =>
      expect(target.querySelector('[role="alert"]')?.textContent).toContain(
        m.live_chat_failed_too_long({ max: LIVE_CHAT_V1_MAX_CHARS })
      )
    );
  });

  it('a too long refusal puts the text back with the reason', async () => {
    const { target } = render({ send: vi.fn(async () => 'too-long' as const), maxChars: 3 });
    const editor = editorOf(target);
    typeInto(editor, 'abc');
    target.querySelector<HTMLFormElement>('[data-live-chat-composer]')!.requestSubmit();
    await vi.waitFor(() =>
      expect(target.querySelector('[role="alert"]')?.textContent).toContain(
        m.live_chat_failed_too_long({ max: 3 })
      )
    );
    expect(editor.textContent).toBe('abc');
  });
});

describe('LiveReactionsLayer', () => {
  it('never draws more than its cap of floats, whatever the burst', () => {
    const target = document.createElement('div');
    document.body.append(target);
    const layer = mount(LiveReactionsLayer, { target }) as unknown as {
      add(kind: string, n: number): void;
    };
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    layer.add('like', 100);
    flushSync();
    expect(target.querySelectorAll('[data-live-float]')).toHaveLength(24);
    layer.add('fire', 3);
    flushSync();
    expect(target.querySelectorAll('[data-live-float="fire"]')).toHaveLength(0);
    debug.mockRestore();
    unmount(layer as never);
  });
});

describe('LiveChatPanel report flag', () => {
  it("offers a flag on someone else's numbered line only, and calls back with the line", () => {
    const report = vi.fn();
    const theirs = line({ id: 'm-1', clientId: 'c-1' });
    const { target } = render({
      lines: [
        theirs,
        line({ id: 'm-2', clientId: 'c-2', authorId: ME, mine: true }),
        line({ id: null, clientId: 'c-3', status: 'pending' }),
      ],
      report,
    });
    const toggles = target.querySelectorAll<HTMLButtonElement>('[data-live-chat-line-toggle]');
    expect(toggles).toHaveLength(1);
    toggles[0].click();
    flushSync();
    const flags = target.querySelectorAll<HTMLButtonElement>('[data-live-chat-report]');
    expect(flags).toHaveLength(1);
    expect(flags[0].getAttribute('aria-label')).toBe(m.live_chat_report({ name: 'Bob' }));
    flags[0].click();
    expect(report).toHaveBeenCalledExactlyOnceWith(theirs);
  });

  it('draws no flag on a failed line of the reader', () => {
    const { target } = render({
      lines: [
        line({
          id: null,
          clientId: 'c-9',
          mine: true,
          authorId: ME,
          status: 'failed',
          failure: 'network',
        }),
      ],
      report: vi.fn(),
    });
    expect(target.querySelector('[data-live-chat-report]')).toBeNull();
  });

  it('draws no flag where reporting is not offered', () => {
    const { target } = render({ lines: [line({})] });
    expect(target.querySelector('[data-live-chat-report]')).toBeNull();
  });
});

describe('the replay notice (owner, 2026-11-20)', () => {
  it('draws the fixed line under the composer only when the server says the chat is kept', () => {
    const on = render({ replayChatKept: true });
    expect(on.target.querySelector('[data-live-chat-replay-notice]')?.textContent).toBe(
      m.live_chat_replay_notice()
    );
    unmount(app!);
    document.body.innerHTML = '';
    const off = render({});
    expect(off.target.querySelector('[data-live-chat-replay-notice]')).toBeNull();
  });
});
