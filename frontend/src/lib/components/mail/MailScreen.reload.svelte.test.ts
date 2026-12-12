// @vitest-environment happy-dom
/**
 * A RELOAD WITH A REMEMBERED PASSWORD NEVER DRAWS THE SIGN-IN FORM (owner, 2026-12-08, web 1.9.1:
 * the form flashed, then the session renewed by itself). While the resume is owed or in flight
 * (`MailSession.resumeOwed`: signed out, a password remembered) the screen shows a neutral loading
 * state; the form is drawn only once nothing is remembered - typed state, no timer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({ globalSession: { deviceKeyB64: '' } }));
vi.mock('./../../mail/connect', () => ({ mailStreamOpener: vi.fn(), platformTransport: vi.fn() }));
vi.mock('./../../mail/mailNotify', () => ({ forgetMailNoticeTaps: vi.fn(async () => {}) }));

import { m } from '$lib/paraglide/messages';
import { MailClient } from '$lib/mail/mailClient.svelte';
import { rememberMailPassword } from '$lib/mail/sealedMailPassword';
import type { MailSoap } from '$lib/mail/mailSession';
import MailScreen from './MailScreen.svelte';

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const USER = 'user-reload';
const ADDRESS = 'ada.lovelace@etu.emse.fr';

/** A mailbox that never answers: the resume stays in flight for the whole test. */
const silentSoap = {
  call: () => new Promise(() => {}),
  exchange: () => new Promise(() => {}),
  restart: () => {},
  retire: () => {},
} as unknown as MailSoap;

function client(): MailClient {
  return new MailClient(silentSoap, {
    userId: USER,
    deviceKey: () => KEY,
    mailAddress: async () => ADDRESS,
    noSchoolAddress: async () => false,
  });
}

const mounted: (() => void)[] = [];
beforeEach(() => localStorage.clear());
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

async function screen(c: MailClient): Promise<HTMLElement> {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MailScreen, {
    target,
    props: { client: c, conversationId: null, onNavigate: vi.fn() },
  });
  mounted.push(() => void unmount(app));
  // The address read resolves on the next microtasks: the form would show after it.
  await new Promise((r) => setTimeout(r, 0));
  flushSync();
  return target;
}

describe('the mail screen after a reload', () => {
  it('with a remembered password the form is never drawn, only the loading state', async () => {
    await rememberMailPassword(USER, KEY, { account: ADDRESS, password: 'pw' });
    const c = client();
    void c.warmUp();
    const target = await screen(c);
    expect(c.session.resumeOwed).toBe(true);
    expect(target.querySelector('[data-mail-signin]')).toBeNull();
    expect(target.textContent).toContain(m.mail_loading());
  });

  it('a resume owed while the device key is not held shows the loading state, never the form', async () => {
    await rememberMailPassword(USER, KEY, { account: ADDRESS, password: 'pw' });
    let held = false;
    const c = new MailClient(silentSoap, {
      userId: USER,
      deviceKey: () => (held ? KEY : null),
      mailAddress: async () => ADDRESS,
      noSchoolAddress: async () => false,
    });
    await c.warmUp();
    expect(c.session.state).toMatchObject({ kind: 'needs_password', reason: 'device_locked' });
    expect(c.session.resumeOwed).toBe(true);
    const target = await screen(c);
    expect(target.querySelector('[data-mail-signin]')).toBeNull();
    expect(target.textContent).toContain(m.mail_loading());
    held = true;
  });

  it('with nothing remembered the form is drawn (the resume is decided impossible)', async () => {
    const target = await screen(client());
    expect(target.querySelector('[data-mail-signin]')).not.toBeNull();
  });
});
