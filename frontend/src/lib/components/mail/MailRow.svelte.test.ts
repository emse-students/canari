// @vitest-environment happy-dom
/**
 * A MAIL ROW names what it is asked and runs nothing itself: the star flips the flag through
 * `onFlag`, a right click (or the Menu key) asks `onMenu`, and the menu's entries name the action
 * the screen's own handler runs.
 */
import { SELECT_ALL_KEY, selectionMenuSection } from '$lib/mail/mailSelectionMenu';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';
import { m } from '$lib/paraglide/messages';
import type { ConversationSummary } from '$lib/mail/mailTypes';
import MailRow from './MailRow.svelte';
import MailActionBar from './MailActionBar.svelte';
import MailRowMenu from './MailRowMenu.svelte';

vi.mock('$lib/components/shared/Avatar.svelte', () => import('./avatarStub.svelte'));

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function conversation(flagged: boolean): ConversationSummary {
  return {
    id: 'c1',
    subject: 'Gala',
    fragment: 'hello',
    date: 0,
    messageCount: 1,
    unreadCount: 0,
    senders: [{ address: 'a@b.fr', name: 'A' }],
    flags: { flagged, unread: false, attachment: false },
  } as unknown as ConversationSummary;
}

function renderRow(flagged: boolean, props: Partial<ComponentProps<typeof MailRow>> = {}) {
  const target = document.createElement('ul');
  document.body.appendChild(target);
  const app = mount(MailRow, {
    target,
    props: {
      conversation: conversation(flagged),
      self: [],
      now: 0,
      selected: false,
      selecting: false,
      active: false,
      offset: 0,
      armed: null,
      side: null,
      onOpen: () => {},
      onToggle: () => {},
      onFlag: () => {},
      onMenu: () => {},
      ...props,
    } as unknown as ComponentProps<typeof MailRow>,
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}

describe('MailRow', () => {
  it('the revealed colour, icon and words follow the action set for the side', () => {
    const revealed = (side: ComponentProps<typeof MailRow>['side'], offset: number) =>
      renderRow(false, { side, offset, armed: side }).querySelector('[data-swipe-action]');
    const archive = revealed('archive', -120)!;
    expect(archive.className).toContain('bg-green-solid');
    expect(archive.textContent).toContain(m.mail_action_archive());
    const trash = revealed('trash', -120)!;
    expect(trash.className).toContain('bg-red-solid');
    expect(trash.textContent).toContain(m.mail_action_trash());
    const flag = revealed('toggle_flag', 120)!;
    expect(flag.className).toContain('bg-amber-warn');
    expect(flag.textContent).toContain(m.mail_action_flag());
    expect(revealed('toggle_read', 120)!.textContent).toContain(m.mail_action_unread());
    expect(revealed('restore', -120)!.textContent).toContain(m.mail_action_restore());
    // A side with no action draws nothing, even dragged.
    expect(revealed(null, -120)).toBeNull();
  });

  it('the star asks to flag an unflagged row and to unflag a flagged one', () => {
    const onFlag = vi.fn();
    const plain = renderRow(false, { onFlag });
    plain.querySelector<HTMLElement>('[data-mail-row-flag]')!.click();
    expect(onFlag).toHaveBeenCalledWith('c1');
    expect(plain.querySelector('[data-mail-row-flag]')!.getAttribute('aria-label')).toBe(
      m.mail_action_flag()
    );
    const flagged = renderRow(true, { onFlag });
    expect(flagged.querySelector('[data-mail-row-flag]')!.getAttribute('aria-label')).toBe(
      m.mail_action_unflag()
    );
  });

  it('a right click asks for the row menu, once, against the row', () => {
    const onMenu = vi.fn();
    const target = renderRow(false, { onMenu });
    const inner = target.querySelector('li > div:last-of-type') as HTMLElement;
    inner.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(onMenu).toHaveBeenCalledTimes(1);
    expect(onMenu.mock.calls[0]![0]).toBe('c1');
  });
});

describe('MailRow selection gestures (desktop, no long press)', () => {
  const click = (el: Element, init: MouseEventInit = {}) =>
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));

  it('a plain press opens, Ctrl or Cmd toggles, Shift asks for the range', () => {
    const onOpen = vi.fn();
    const onToggle = vi.fn();
    const onRange = vi.fn();
    const target = renderRow(false, { onOpen, onToggle, onRange } as never);
    const open = target.querySelector('[data-mail-row-open]')!;
    click(open);
    expect(onOpen).toHaveBeenCalledWith('c1');
    click(open, { ctrlKey: true });
    click(open, { metaKey: true });
    expect(onToggle).toHaveBeenCalledTimes(2);
    click(open, { shiftKey: true });
    expect(onRange).toHaveBeenCalledWith('c1');
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('while selecting a plain press toggles instead of opening', () => {
    const onOpen = vi.fn();
    const onToggle = vi.fn();
    const target = renderRow(false, { onOpen, onToggle, selecting: true });
    click(target.querySelector('[data-mail-row-open]')!);
    expect(onToggle).toHaveBeenCalledWith('c1');
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('the avatar toggles, and Shift on it asks for the range', () => {
    const onToggle = vi.fn();
    const onRange = vi.fn();
    const target = renderRow(false, { onToggle, onRange } as never);
    const avatar = target.querySelector('[data-mail-row-avatar]')!;
    click(avatar);
    expect(onToggle).toHaveBeenCalledWith('c1');
    click(avatar, { shiftKey: true });
    expect(onRange).toHaveBeenCalledWith('c1');
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});

describe('MailRow selection circle', () => {
  const two = [
    { address: 'a@b.fr', name: 'A' },
    { address: 'c@d.fr', name: 'C' },
  ];
  const multi = { conversation: { ...conversation(false), senders: two } };

  for (const [label, extra] of [
    ['single face', {}],
    ['two faces', multi],
  ] as const) {
    it(`${label}: selecting swaps the faces for an empty circle, selected fills it`, () => {
      const idle = renderRow(false, extra);
      expect(idle.querySelector('[data-mail-row-faces-box]')!.className).toContain(
        'md:group-hover:hidden'
      );
      const selecting = renderRow(false, { ...extra, selecting: true });
      const empty = selecting.querySelector('[data-mail-row-check]')!;
      expect(empty.className).toContain('border-cn-border');
      expect(empty.className).not.toContain('bg-accent');
      expect(empty.querySelector('svg')).toBeNull();
      expect(selecting.querySelector('[data-mail-row-faces-box]')!.className).toBe('hidden');
      const picked = renderRow(false, { ...extra, selecting: true, selected: true });
      const filled = picked.querySelector('[data-mail-row-check]')!;
      expect(filled.className).toContain('bg-accent');
      expect(filled.className).toContain('text-on-accent');
      expect(filled.querySelector('svg')).not.toBeNull();
      expect(picked.querySelector('li > div:last-of-type')!.className).toContain('bg-accent/20');
    });
  }

  it('no opacity class lands on an avatar in any state', () => {
    for (const props of [{}, { selecting: true }, { selecting: true, selected: true }]) {
      const html = renderRow(false, props).querySelector(
        '[data-mail-row-avatar] > span'
      )!.outerHTML;
      expect(html).not.toMatch(/opacity-/);
    }
  });
});

describe('MailActionBar selection layout', () => {
  function renderBar() {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const app = mount(MailActionBar, {
      target,
      props: {
        mode: 'selection',
        count: 1,
        anyUnread: true,
        canArchive: true,
        onBack: () => {},
        onAction: () => {},
        onMore: () => {},
      } as unknown as ComponentProps<typeof MailActionBar>,
    });
    mounted.push(() => void unmount(app));
    flushSync();
    return target;
  }

  it('keeps the count on one line', () => {
    const count = renderBar().querySelector<HTMLElement>('[data-mail-selection-count]')!;
    expect(count.className).toContain('whitespace-nowrap');
    expect(count.className).toContain('truncate');
  });

  it('shows only close, archive, delete and the menu as buttons', () => {
    const labels = [...renderBar().querySelectorAll('button')].map((b) =>
      b.getAttribute('aria-label')
    );
    expect(labels).toEqual([
      m.mail_selection_close(),
      m.mail_action_archive(),
      m.mail_action_trash(),
      m.mail_action_more(),
    ]);
  });
});

describe('selectionMenuSection', () => {
  it('names select all and the opposite once everything is selected', () => {
    const some = selectionMenuSection({ allSelected: false, anyUnread: true });
    expect(some.items[0]).toMatchObject({ key: SELECT_ALL_KEY, label: m.mail_select_all() });
    const all = selectionMenuSection({ allSelected: true, anyUnread: true });
    expect(all.items[0].label).toBe(m.mail_unselect_all());
  });

  it('marks read while any is unread, unread otherwise', () => {
    expect(selectionMenuSection({ allSelected: false, anyUnread: true }).items[1].key).toBe('read');
    expect(selectionMenuSection({ allSelected: false, anyUnread: false }).items[1].key).toBe(
      'unread'
    );
  });
});

describe('MailRowMenu', () => {
  function renderMenu(onSelect: (k: string) => void, over = {}) {
    const anchor = document.createElement('div');
    document.body.appendChild(anchor);
    const app = mount(MailRowMenu, {
      target: document.body,
      props: {
        anchor,
        unread: true,
        flagged: false,
        canArchive: true,
        onSelect,
        onClose: () => {},
        ...over,
      } as unknown as ComponentProps<typeof MailRowMenu>,
    });
    mounted.push(() => void unmount(app));
    flushSync();
  }

  it('every entry names its action: the screen runs the shared handler for it', () => {
    const picked: string[] = [];
    renderMenu((k) => picked.push(k));
    const items = [
      ...document.querySelectorAll<HTMLElement>('[data-mail-row-menu] [data-menu-item]'),
    ];
    expect(items.map((i) => i.textContent?.trim())).toEqual([
      m.mail_action_open(),
      m.mail_action_read(),
      m.mail_action_flag(),
      m.mail_action_archive(),
      m.mail_action_move(),
      m.mail_action_trash(),
    ]);
    for (const item of items) item.click();
    expect(picked).toEqual(['open', 'read', 'flag', 'archive', 'move', 'trash']);
  });
});

describe('MailRow is a Discussions row', () => {
  it('has the Discussions height, avatar size and no divider; line 2 is subject, dot, fragment', () => {
    const root = renderRow(false);
    const li = root.querySelector('li')!;
    expect(li.className).not.toMatch(/border-b/);
    const box = li.querySelector('div')!;
    // `ConversationTile`: h-18, gap-3, px-3, and the 'xl' avatar (w-14 h-14).
    expect(box.className).toContain('h-18');
    expect(box.className).toContain('px-3');
    expect(li.querySelector('[data-mail-row-avatar] span')!.innerHTML).toBeTruthy();
    const line2 = li.querySelector('[data-mail-row-line2]')!;
    expect(line2.className).toContain('text-fade');
    expect(line2.textContent!.replace(/\s+/g, ' ').trim()).toBe('Gala · hello');
    expect(line2.firstElementChild!.className).toContain('text-text-main');
    expect(line2.lastElementChild!.className).toContain('text-text-muted');
  });
});
