// @vitest-environment happy-dom
/**
 * IN A GROUP, THE BADGE MUST NAME WHO REACTED - AND A `title` NAMES NOBODY ON A PHONE.
 *
 * Reported through the user on 2026-09-18: *"on me dit qu'il n'y a pas de moyen de voir qui a mis
 * quelle reaction dans les groupes."* The ids were already on the row and were already resolved to
 * names; the names went into a native `title`, which a touch screen never draws. So the data was
 * never missing and the disclosure was.
 *
 * WHAT IS PINNED HERE IS THE DISCLOSURE, NOT THE PLACEMENT. Where the panel lands, that it follows a
 * scroll and that it closes four ways are `ReactorsPanel`'s own, asserted on the posts side against
 * A1's numbers - this file would only be a second copy of them. What it asserts is that the chat
 * badge opens THAT panel, that the panel holds one line per reactor of THAT emoji and not of its
 * neighbour, and that the `title` nobody could read is gone.
 *
 * `document.body` is queried rather than the mount target: the panel is portalled out, which is the
 * whole reason it can escape a message bubble's `overflow`.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import MessageReactions from './MessageReactions.svelte';
import { HOVER_INTENT_MS, LONG_PRESS_MS } from '$lib/actions/reactorsTrigger';

/** A hold on a badge - the only gesture that opens the list (Discord's, 2026-10-01). */
function hold(badge: HTMLElement) {
  vi.useFakeTimers();
  try {
    badge.dispatchEvent(
      Object.assign(new Event('pointerdown', { bubbles: true }), {
        pointerType: 'touch',
        button: 0,
        clientX: 0,
        clientY: 0,
      })
    );
    vi.advanceTimersByTime(LONG_PRESS_MS + 50);
    flushSync();
  } finally {
    vi.useRealTimers();
  }
}

vi.mock('$lib/users/blocks', () => ({
  listBlockedUsers: () => Promise.resolve([]),
  onBlocksChanged: () => () => {},
}));
// The follow chip asks the network about every row; it is not what this file is about.
vi.mock('$lib/components/follows/FollowChip.svelte', () => ({ default: () => {} }));
// Nor the avatar's network read, nor the modal's entrance animation (happy-dom aborts it noisily).
vi.mock('$lib/components/shared/Avatar.svelte', () => ({ default: () => {} }));
vi.mock('svelte/transition', () => ({ fly: () => ({ duration: 0 }) }));

/** Lets the blocks read and the name lookups land. */
async function settle() {
  for (let i = 0; i < 4; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
}

const NAMES: Record<string, string> = { u1: 'Camille', u2: 'Dominique', u3: 'Sacha' };

vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: (id: string) => NAMES[id] ?? id,
  resolveUserDisplayName: (id: string) => Promise.resolve(NAMES[id] ?? null),
}));

const mounted: (() => void)[] = [];

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

/** A group message carrying two distinct reactions, the first chosen by two people. */
function render() {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MessageReactions, {
    target,
    props: {
      groupedReactions: { '👍': ['u1', 'u2'], '🎉': ['u3'] },
      isOwn: false,
      currentUserId: 'me',
    },
  });
  flushSync(); // actions attach in an effect
  mounted.push(() => unmount(app, { outro: false }));

  const badges = [...target.querySelectorAll('button')];
  // happy-dom reports a zero rect, and a zero rect is what `bindFixedPopover` refuses to position
  // against - so each badge is given a box. The numbers are arbitrary; only placement reads them,
  // and placement is asserted elsewhere.
  for (const b of badges) {
    b.getBoundingClientRect = () =>
      ({ left: 40, right: 80, top: 300, bottom: 328, width: 40, height: 28 }) as DOMRect;
  }
  return { target, badges };
}

function panel(): HTMLElement | null {
  return document.body.querySelector('[role="tooltip"]');
}

/** The names the opened dialog lists, in order. */
function dialogNames(): string[] {
  return [...document.body.querySelectorAll('[role="tabpanel"] li a span span:first-child')].map(
    (n) => n.textContent!.trim()
  );
}

describe('MessageReactions - who reacted with what', () => {
  it('a hold opens the dialog on the held reaction, listing everyone', async () => {
    const { badges } = render();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    hold(badges[0]);
    await settle();

    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    // "All" is a tab too, but the held reaction's tab is the one selected.
    expect(
      document.body.querySelector('[role="tab"][aria-selected="true"]')?.textContent
    ).toContain('👍');
    expect(dialogNames()).toEqual(['Camille', 'Dominique']);
  });

  it('opens on the OTHER badge s tab when that one is held, and only lists that one', async () => {
    const { badges } = render();

    hold(badges[1]);
    await settle();

    expect(dialogNames()).toEqual(['Sacha']);
  });

  it('opens no panel until a badge is held', () => {
    render();
    flushSync();
    expect(panel()).toBeNull();
  });

  it('portals the dialog out of the row, so a bubble s overflow cannot clip it', async () => {
    const { target, badges } = render();

    hold(badges[0]);
    await settle();

    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(target.querySelector('[role="dialog"]')).toBeNull();
  });

  it('carries no `title`, which is the attribute that named nobody on a touch screen', () => {
    const { badges } = render();
    for (const b of badges) expect(b.getAttribute('title')).toBeNull();
  });

  it('keeps the badge a toggle: a mouse brushing past opens nothing and reacts to nothing', () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const reacted: string[] = [];
    const app = mount(MessageReactions, {
      target,
      props: {
        groupedReactions: { '👍': ['u1'] },
        currentUserId: 'me',
        onReact: (emoji: string) => reacted.push(emoji),
      },
    });
    mounted.push(() => unmount(app, { outro: false }));

    const badge = target.querySelector('button')!;
    badge.getBoundingClientRect = () =>
      ({ left: 40, right: 80, top: 300, bottom: 328, width: 40, height: 28 }) as DOMRect;

    badge.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
    flushSync();
    expect(reacted).toEqual([]);
    expect(panel()).toBeNull();

    badge.click();
    expect(reacted).toEqual(['👍']);
  });
});

/** A pointer event of a given type on a badge. */
function pointer(badge: HTMLElement, type: string, pointerType: 'mouse' | 'touch') {
  badge.dispatchEvent(
    Object.assign(
      new Event(type, { bubbles: type !== 'pointerenter' && type !== 'pointerleave' }),
      {
        pointerType,
        button: 0,
        clientX: 0,
        clientY: 0,
      }
    )
  );
}

describe('MessageReactions - the list opens on a mouse REST, not on the way to a click', () => {
  afterEach(() => vi.useRealTimers());

  it('opens a preview after HOVER_INTENT_MS of resting, names it, closes after the grace', async () => {
    const { badges } = render();
    vi.useFakeTimers();

    pointer(badges[0], 'pointerenter', 'mouse');
    vi.advanceTimersByTime(HOVER_INTENT_MS - 1);
    flushSync();
    expect(panel()).toBeNull();

    vi.advanceTimersByTime(1);
    flushSync();
    // The blocks are read before anyone is named: a blocked account must never flash.
    await vi.advanceTimersByTimeAsync(10);
    flushSync();
    expect(panel()).not.toBeNull();
    expect(badges[0].getAttribute('aria-describedby')).toBe(panel()!.id);

    pointer(badges[0], 'pointerleave', 'mouse');
    await vi.advanceTimersByTimeAsync(500);
    flushSync();
    expect(panel()).toBeNull();
    expect(badges[0].getAttribute('aria-describedby')).toBeNull();
  });

  it('opens nothing when the mouse leaves before the delay', () => {
    const { badges } = render();
    vi.useFakeTimers();

    pointer(badges[0], 'pointerenter', 'mouse');
    vi.advanceTimersByTime(HOVER_INTENT_MS - 50);
    pointer(badges[0], 'pointerleave', 'mouse');
    vi.advanceTimersByTime(500);
    flushSync();
    expect(panel()).toBeNull();
  });

  it('a press before the delay reacts and never opens the list', () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const reacted: string[] = [];
    const app = mount(MessageReactions, {
      target,
      props: {
        groupedReactions: { '👍': ['u1'] },
        currentUserId: 'me',
        onReact: (emoji: string) => reacted.push(emoji),
      },
    });
    mounted.push(() => unmount(app, { outro: false }));
    flushSync();
    const badge = target.querySelector('button')!;
    vi.useFakeTimers();

    pointer(badge, 'pointerenter', 'mouse');
    pointer(badge, 'pointerdown', 'mouse');
    pointer(badge, 'pointerup', 'mouse');
    badge.click();
    vi.advanceTimersByTime(HOVER_INTENT_MS + LONG_PRESS_MS);
    flushSync();
    expect(reacted).toEqual(['👍']);
    expect(panel()).toBeNull();
  });

  it('a touch never hovers: its enter opens nothing, the long press opens the dialog', async () => {
    const { badges } = render();
    vi.useFakeTimers();

    pointer(badges[0], 'pointerenter', 'touch');
    vi.advanceTimersByTime(HOVER_INTENT_MS + 100);
    flushSync();
    expect(panel()).toBeNull();

    pointer(badges[0], 'pointerdown', 'touch');
    vi.advanceTimersByTime(LONG_PRESS_MS + 50);
    flushSync();
    await vi.advanceTimersByTimeAsync(10);
    flushSync();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(panel()).toBeNull();
  });
});
