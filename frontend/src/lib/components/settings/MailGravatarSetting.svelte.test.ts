// @vitest-environment happy-dom
/**
 * "PHOTOS GRAVATAR DES EXPEDITEURS" in the settings (docs/wiki/mail-client.md D14): ON by default, a
 * flip off is written as the ONE stored value and drawn, a flip back on removes it; the row's hint
 * says that addresses are checked with Gravatar through Canari's server; no Mail tab, no row.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const mail = vi.hoisted(() => ({
  visible: true,
  client: { userId: 'u1', store: { eligibility: 'eligible' } },
}));
vi.mock('$lib/mail/mailClient.svelte', () => ({
  mailTabVisible: () => mail.visible,
  currentMailClient: () => mail.client,
}));

import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { mailGravatarWanted } from '$lib/mail/mailGravatarSwitch.svelte';
import { m } from '$lib/paraglide/messages';
import MailGravatarSetting from './MailGravatarSetting.svelte';

let component: ReturnType<typeof mount> | null = null;
let readers = 0;
const me = () => mail.client.userId;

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
  component = mount(MailGravatarSetting, { target });
  flushSync();
  return target;
}

const box = (root: HTMLElement) =>
  root.querySelector<HTMLInputElement>('[data-mail-gravatar-setting] input[type="checkbox"]')!;

beforeEach(() => {
  mail.visible = true;
  localStorage.clear();
  // A fresh account per test: the switch module remembers what this document set, per account.
  mail.client.userId = `u${++readers}`;
});

afterEach(() => {
  if (component) void unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('MailGravatarSetting', () => {
  it('is ON by default, with nothing stored', async () => {
    const root = render();
    await settle();
    expect(box(root).checked).toBe(true);
    expect(localStorage.getItem(ACCOUNT_KEY.mailGravatar(me()))).toBeNull();
  });

  it("says in its hint that addresses are checked with Gravatar through Canari's server", async () => {
    const root = render();
    await settle();
    expect(root.textContent).toContain(m.mail_gravatar_setting_label());
    expect(root.textContent).toContain(m.mail_gravatar_setting_hint());
  });

  it('a flip off is written and drawn, and a flip back on removes it', async () => {
    const root = render();
    await settle();
    box(root).click();
    await settle();
    expect(localStorage.getItem(ACCOUNT_KEY.mailGravatar(me()))).toBe('0');
    expect(box(root).checked).toBe(false);
    expect(mailGravatarWanted(me())).toBe(false);
    box(root).click();
    await settle();
    expect(localStorage.getItem(ACCOUNT_KEY.mailGravatar(me()))).toBeNull();
    expect(box(root).checked).toBe(true);
  });

  it('draws the stored OFF', async () => {
    localStorage.setItem(ACCOUNT_KEY.mailGravatar(me()), '0');
    const root = render();
    await settle();
    expect(box(root).checked).toBe(false);
  });

  it('is not drawn without the Mail tab', async () => {
    mail.visible = false;
    const root = render();
    await settle();
    expect(root.querySelector('[data-mail-gravatar-setting]')).toBeNull();
  });
});
