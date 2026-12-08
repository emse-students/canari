// @vitest-environment happy-dom
/**
 * A MAIL ROW names what it is asked and runs nothing itself: the star flips the flag through
 * `onFlag`, a right click (or the Menu key) asks `onMenu`, and the menu's entries name the action
 * the screen's own handler runs.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';
import { m } from '$lib/paraglide/messages';
import type { ConversationSummary } from '$lib/mail/mailTypes';
import MailRow from './MailRow.svelte';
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
