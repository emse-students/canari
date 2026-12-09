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
