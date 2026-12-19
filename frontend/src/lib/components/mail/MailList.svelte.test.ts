// @vitest-environment happy-dom
/**
 * THE MAIL LIST'S ERROR STATE: a relay refusal (4005, `relay_not_eligible`) is the one message whose
 * remedy is not a retry - an account signed in before the school-mail claim has no class - so the
 * MiConnect sign-in is offered right under it (owner, 2026-12-08: the sentence alone told nothing).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { mailErrorText } from '$lib/mail/mailErrorText';
import MailList from './MailList.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function render(
  kind: string,
  onActivate = vi.fn(async () => {}),
  onCompose: (() => void) | null = vi.fn()
): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const store = {
    error: { kind },
    conversations: [],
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
      sides: { left: 'archive', right: 'delete' } as never,
      activeId: null,
      search: '',
      filter: 'all',
      onQuery: vi.fn(),
      onOpen: vi.fn(),
      onSwipe: vi.fn(),
      onRefresh: vi.fn(async () => {}),
      onActivate,
      onRowAction: vi.fn(),
      onCompose: onCompose ?? undefined,
    },
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}

describe('MailList error state', () => {
  it('a 4005 shows its sentence AND the MiConnect link, which runs the activation', () => {
    const onActivate = vi.fn(async () => {});
    const root = render('relay_not_eligible', onActivate);
    expect(root.textContent).toContain(mailErrorText('relay_not_eligible'));
    const link = root.querySelector<HTMLButtonElement>('[data-mail-activate]')!;
    expect(link.textContent?.trim()).toBe(m.mail_activate_miconnect());
    link.click();
    expect(onActivate).toHaveBeenCalledOnce();
  });

  it('any other failure carries no MiConnect link', () => {
    const root = render('relay_cap');
    expect(root.querySelector('[data-mail-activate]')).toBeNull();
  });
});

describe('MailList create button', () => {
  it('is the "+" beside the search field, as Discussions, named for the composer', () => {
    const onCompose = vi.fn();
    const root = render('relay_not_eligible', undefined, onCompose);
    const plus = root.querySelector<HTMLButtonElement>('[data-mail-compose]')!;
    expect(plus.getAttribute('aria-label')).toBe(m.mail_compose_open());
    expect(plus.closest('form[role="search"]')).not.toBeNull();
    plus.click();
    expect(onCompose).toHaveBeenCalledOnce();
    expect(root.querySelector('[data-mail-compose-fab]')).toBeNull();
  });

  it('is absent without onCompose (desktop keeps the folder column button)', () => {
    const root = render('relay_not_eligible', undefined, null);
    expect(root.querySelector('[data-mail-compose]')).toBeNull();
  });
});

describe('MailList day headings and preview length', () => {
  function renderRows(dates: number[], previewLines?: 1 | 2 | 3): HTMLElement {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const store = {
      error: null,
      conversations: dates.map((date, i) => ({
        id: `c${i}`,
        subject: 'S',
        fragment: 'f',
        date,
        messageCount: 1,
        unreadCount: 0,
        senders: [{ address: 'a@b.fr', name: 'A' }],
        flags: { flagged: false, unread: false, attachment: false },
      })),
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
        sides: { left: 'archive', right: 'delete' } as never,
        previewLines,
        activeId: null,
        search: '',
        filter: 'all',
        onQuery: vi.fn(),
        onOpen: vi.fn(),
        onSwipe: vi.fn(),
        onRefresh: vi.fn(async () => {}),
        onActivate: vi.fn(async () => {}),
        onRowAction: vi.fn(),
      },
    });
    mounted.push(() => void unmount(app));
    flushSync();
    return target;
  }

  const startOfToday = () => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };

  it('a heading opens each run of the same day group, newest first, one per group', () => {
    const today = startOfToday() + 1000;
    const yesterday = startOfToday() - 3_600_000;
    const heads = renderRows([today + 5, today, yesterday, yesterday - 5, 1000]).querySelectorAll(
      '[data-mail-day-group]'
    );
    expect([...heads].map((h) => h.getAttribute('data-mail-day-group'))).toEqual([
      'today',
      'yesterday',
      'earlier',
    ]);
    expect(heads[1].textContent?.trim()).toBe(m.mail_date_yesterday());
  });

  it('a list that is not newest first has no heading at all, never a repeated or false one', () => {
    const root = renderRows([startOfToday() - 3_600_000, startOfToday() + 1000]);
    expect(root.querySelectorAll('[data-mail-day-group]')).toHaveLength(0);
    expect(root.querySelectorAll('[data-conversation-id]')).toHaveLength(2);
  });

  it('an empty list draws no heading, and the rows are still all there', () => {
    const root = renderRows([startOfToday() + 2000, startOfToday() + 1000]);
    expect(root.querySelectorAll('[data-mail-day-group]')).toHaveLength(1);
    expect(root.querySelectorAll('[data-conversation-id]')).toHaveLength(2);
  });

  it('the preview length reaches the rows (default one line)', () => {
    const one = renderRows([startOfToday() + 1000]).querySelector('[data-mail-row-line2]')!;
    expect(one.getAttribute('data-preview-lines')).toBe('1');
    const three = renderRows([startOfToday() + 1000], 3).querySelectorAll('[data-mail-row-line2]');
    expect(three[three.length - 1].getAttribute('data-preview-lines')).toBe('3');
    expect(three[three.length - 1].className).toContain('line-clamp-3');
  });
});
