// @vitest-environment happy-dom
/**
 * THE FIRST-OPENING CARD "Etre prevenu des nouveaux mails ?" (owner, 2026-12-08): shown once while the
 * switch was never set on this device, "Activer" is the settings row's gesture, "Plus tard" is
 * remembered per account and device, and nothing here is a timer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const permission = vi.hoisted(() => ({ granted: true, asked: 0 }));
vi.mock('$lib/mail/mailNotify', () => ({
  askMailNotificationPermission: vi.fn(async () => {
    permission.asked++;
    return permission.granted;
  }),
}));
const runtime = vi.hoisted(() => ({ android: false }));
vi.mock('$lib/utils/appVersion', () => ({
  isAndroidTauriRuntime: () => runtime.android,
  isIosTauriRuntime: () => false,
}));

import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import {
  forgetMailNotificationsSwitch,
  mailNotificationsWanted,
  setMailNotificationsWanted,
} from '$lib/mail/mailWatchSwitch.svelte';
import { m } from '$lib/paraglide/messages';
import MailNotifPrompt from './MailNotifPrompt.svelte';

let component: ReturnType<typeof mount> | null = null;

async function settle() {
  for (let i = 0; i < 5; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

function render(remembered = true): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  component = mount(MailNotifPrompt, { target, props: { userId: 'u1', remembered } });
  flushSync();
  return target;
}

const card = (root: HTMLElement) => root.querySelector('[data-mail-notif-prompt]');
const button = (root: HTMLElement, label: string) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!;

beforeEach(() => {
  runtime.android = false;
  permission.granted = true;
  permission.asked = 0;
  localStorage.clear();
  forgetMailNotificationsSwitch('u1');
});

afterEach(() => {
  if (component) void unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('MailNotifPrompt', () => {
  it('is shown on a first opening, with the web hint, and the switch stays off', () => {
    const root = render();
    expect(card(root)).not.toBeNull();
    expect(root.textContent).toContain(m.mail_notif_prompt_title());
    expect(root.textContent).toContain(m.mail_notif_setting_hint_open());
    expect(mailNotificationsWanted('u1')).toBe(false);
  });

  it('Android says what the switch costs, and that it needs the remembered password', () => {
    runtime.android = true;
    expect(render(true).textContent).toContain(m.mail_notif_setting_hint_android());
  });

  it('"Activer" is the settings gesture: asks the permission, turns the switch on, leaves for good', async () => {
    const root = render();
    button(root, m.mail_notif_prompt_turn_on()).click();
    await settle();
    expect(permission.asked).toBe(1);
    expect(mailNotificationsWanted('u1')).toBe(true);
    expect(localStorage.getItem(ACCOUNT_KEY.mailNotifications('u1'))).toBe('1');
    expect(card(root)).toBeNull();
  });

  it('a refused permission keeps the switch off and says so; the card is not asked again', async () => {
    permission.granted = false;
    const root = render();
    button(root, m.mail_notif_prompt_turn_on()).click();
    await settle();
    expect(mailNotificationsWanted('u1')).toBe(false);
    expect(root.textContent).toContain(m.mail_notif_setting_blocked());
    expect(localStorage.getItem(ACCOUNT_KEY.mailNotifPrompt('u1'))).toBe('1');
  });

  it('"Plus tard" is kept per account and device: never shown again, even by a new document', async () => {
    const root = render();
    button(root, m.mail_notif_prompt_later()).click();
    await settle();
    expect(card(root)).toBeNull();
    expect(permission.asked).toBe(0);
    expect(localStorage.getItem(ACCOUNT_KEY.mailNotifPrompt('u1'))).toBe('1');

    // A new document reads the durable key, not this document's memory.
    void unmount(component!);
    component = null;
    document.body.innerHTML = '';
    forgetMailNotificationsSwitch('u1');
    localStorage.setItem(ACCOUNT_KEY.mailNotifPrompt('u1'), '1');
    expect(card(render())).toBeNull();
  });

  it('is not shown to an account that set the switch from Settings, on or off', () => {
    setMailNotificationsWanted('u1', true);
    setMailNotificationsWanted('u1', false);
    expect(card(render())).toBeNull();
  });

  it("another account's answer does not hide this account's card", () => {
    localStorage.setItem(ACCOUNT_KEY.mailNotifPrompt('u2'), '1');
    expect(card(render())).not.toBeNull();
  });
});
