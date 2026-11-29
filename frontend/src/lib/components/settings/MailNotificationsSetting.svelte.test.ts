// @vitest-environment happy-dom
/**
 * "NOTIFICATIONS DE NOUVEAUX MAILS" in the settings (lot 4): the row reads the account's switch
 * through a `$derived`, so that read must WRITE nothing (review of #4212, P2-3: a read that filled
 * the module's SvelteMap was a state write inside a derived). The row shows the stored value, and a
 * flip is written and drawn - which, since lot 5, also reads the webmail opt-out and the persistent
 * switch from their own deriveds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const client = vi.hoisted(() => ({
  userId: 'u1',
  store: { eligibility: 'eligible' },
}));
vi.mock('$lib/mail/mailClient.svelte', () => ({
  mailTabVisible: () => true,
  currentMailClient: () => client,
}));
vi.mock('$lib/mail/mailNotify', () => ({
  askMailNotificationPermission: vi.fn(async () => true),
}));

import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { forgetMailNotificationsSwitch } from '$lib/mail/mailWatchSwitch.svelte';
import MailNotificationsSetting from './MailNotificationsSetting.svelte';

let component: ReturnType<typeof mount> | null = null;

async function settle() {
  for (let i = 0; i < 5; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

function render(): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  component = mount(MailNotificationsSetting, { target });
  flushSync();
  return target;
}

const box = (root: HTMLElement) =>
  root.querySelector<HTMLInputElement>('[data-mail-notifications] input[type="checkbox"]')!;

beforeEach(() => {
  localStorage.clear();
  forgetMailNotificationsSwitch('u1');
});

afterEach(() => {
  if (component) void unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('MailNotificationsSetting', () => {
  it('draws the stored switch without writing state from its derived read', async () => {
    localStorage.setItem(ACCOUNT_KEY.mailNotifications('u1'), '1');
    const root = render();
    await settle();
    expect(box(root).checked).toBe(true);
  });

  it('is off by default, and a flip on is written and drawn', async () => {
    const root = render();
    await settle();
    expect(box(root).checked).toBe(false);
    box(root).click();
    await settle();
    expect(localStorage.getItem(ACCOUNT_KEY.mailNotifications('u1'))).toBe('1');
    expect(box(root).checked).toBe(true);
    box(root).click();
    await settle();
    expect(localStorage.getItem(ACCOUNT_KEY.mailNotifications('u1'))).toBeNull();
    expect(box(root).checked).toBe(false);
  });
});
