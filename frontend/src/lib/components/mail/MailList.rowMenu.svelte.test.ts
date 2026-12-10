// @vitest-environment happy-dom
/**
 * THE ROW MENU'S PICK REACHES THE SCREEN (owner, 2026-12-10: "Deplacer vers" did nothing in the
 * archive). The menu closes itself BEFORE it names the pick, and the list read the row from the
 * menu's own state at that moment - already cleared - so the handler threw on a null row and the
 * pick was lost with no log and no pill. The row's id is now captured when the menu opens.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { shouldIgnoreSwipeTarget } from '$lib/utils/swipeNavigation';
import MailList from './MailList.svelte';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({ globalSession: { deviceKeyB64: '' } }));
vi.mock('$lib/mail/tlsConnection', () => ({}));
vi.mock('$lib/components/shared/Avatar.svelte', () => import('./avatarStub.svelte'));

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function render(onRowAction: (key: string, id: string) => void, canArchive: boolean) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const store = {
    error: null,
    conversations: [
      {
        id: 'c1',
        subject: 'Gala',
        fragment: 'hello',
        date: 0,
        messageCount: 1,
        unreadCount: 0,
        senders: [{ address: 'a@b.fr', name: 'A' }],
        flags: { flagged: false, unread: false, attachment: false },
      },
    ],
    selected: [],
    loading: false,
    hasMore: false,
    query: '',
  };
  const app = mount(MailList, {
    target,
    props: {
      store: store as never,
      self: [],
      sides: { left: 'archive', right: 'toggle_read' } as never,
      activeId: null,
      search: '',
      filter: 'all',
      canArchive,
      onQuery: vi.fn(),
      onOpen: vi.fn(),
      onSwipe: vi.fn(),
      onRefresh: vi.fn(async () => {}),
      onActivate: vi.fn(async () => {}),
      onRowAction,
    } as never,
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}

describe('the rows of the list', () => {
  it('sit inside a region that owns the horizontal stroke, so the tab swipe never arms on them', () => {
    const root = render(vi.fn(), true);
    const row = root.querySelector<HTMLElement>('[data-conversation-id]')!;
    expect(row.closest('[data-owns-horizontal-swipe]')).not.toBeNull();
    expect(shouldIgnoreSwipeTarget(row)).toBe(true);
  });
});

describe('the row menu of the list', () => {
  it('offers the way back from the archive, and no "Archiver" there', () => {
    const root = render(vi.fn(), false);
    root
      .querySelector<HTMLElement>('[data-conversation-id] div.relative')!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    flushSync();
    const labels = [...document.querySelectorAll('[data-mail-row-menu] [data-menu-item]')].map(
      (i) => i.textContent?.trim()
    );
    expect(labels).toContain(m.mail_action_unarchive());
    expect(labels).not.toContain(m.mail_action_archive());
    expect(labels).toContain(m.mail_action_move());
  });

  it('a pick reaches onRowAction with the row it was opened on', () => {
    const picked: [string, string][] = [];
    const root = render((k, id) => picked.push([k, id]), false);
    const row = root.querySelector<HTMLElement>('[data-conversation-id]')!;
    row
      .querySelector<HTMLElement>('[data-conversation-id] div.relative')!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    flushSync();
    const items = [
      ...document.querySelectorAll<HTMLElement>('[data-mail-row-menu] [data-menu-item]'),
    ];
    const move = items.find((i) => i.textContent?.trim() === m.mail_action_move())!;
    expect(move).toBeTruthy();
    move.click();
    flushSync();
    expect(picked).toEqual([['move', 'c1']]);
  });
});
