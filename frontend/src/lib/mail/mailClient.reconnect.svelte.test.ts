// @vitest-environment happy-dom
/**
 * THE NETWORK RETURNS, THE MAILBOX RESUMES (Mi 9T, 1.9.0-alpha.7, 2026-12-07): the mail client followed
 * the browser's `online` event, which fires BEFORE DNS works - its one retry failed as `unreachable`
 * and nothing retried until a background-to-foreground cycle, the outbox stuck on "1 mail en attente".
 *
 * It now follows the app's PROVEN reachability (`connectivity.onReconnect`, the first answer after an
 * unreachable spell), and the bare `online` hint resumes nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeZimbra, zimbraBody } from '../../test/mailFakes';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({ globalSession: { deviceKeyB64: '' } }));
vi.mock('./connect', () => ({ mailStreamOpener: vi.fn(), platformTransport: vi.fn() }));
vi.mock('./mailNotify', () => ({ forgetMailNoticeTaps: vi.fn(async () => {}) }));

import { connectivity } from '$lib/stores/connectivity.svelte';
import { APP_FOREGROUND_EVENT } from '$lib/utils/appForeground';
import { MailClient } from './mailClient.svelte';
import { Log } from '$lib/utils/Log';
import { rememberMailPassword } from './sealedMailPassword';
import { ZimbraSoapClient } from './soapClient';

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const ADDRESS = 'ada.lovelace@etu.emse.fr';

async function openClient(userId: string, resume = true): Promise<MailClient> {
  await rememberMailPassword(userId, KEY, { account: ADDRESS, password: 'pw' });
  const zimbra = new FakeZimbra((r) =>
    r.soap!.name === 'AuthRequest'
      ? zimbraBody({ AuthResponse: { authToken: [{ _content: 't-1' }] } })
      : zimbraBody({ GetInfoResponse: { name: ADDRESS, attrs: { _attrs: {} } } })
  );
  const client = new MailClient(new ZimbraSoapClient(zimbra.openStream), {
    userId,
    deviceKey: () => KEY,
    mailAddress: async () => ADDRESS,
    noSchoolAddress: async () => false,
  });
  if (resume) expect(await client.session.resume()).toBe(true);
  return client;
}

/** What the Android shell says when the app goes to the background or comes back. */
function foreground(on: boolean): void {
  (window as unknown as Record<string, unknown>).__canariForeground = on;
  window.dispatchEvent(new CustomEvent(APP_FOREGROUND_EVENT, { detail: { foreground: on } }));
}

beforeEach(() => {
  localStorage.clear();
  connectivity.reset();
});
afterEach(() => {
  foreground(true);
  connectivity.reset();
});

describe('MailClient.followReconnect', () => {
  it('an open mailbox drains its outbox when connectivity is proven again, and only then', async () => {
    const client = await openClient('user-rc');
    const drain = vi.spyOn(client.outbox, 'drain').mockResolvedValue(undefined);
    client.followReconnect();

    // The browser says online while the server still does not answer: nothing is retried.
    connectivity.notifyServerUnreachable('test: no DNS yet');
    window.dispatchEvent(new Event('online'));
    expect(drain).not.toHaveBeenCalled();

    // The first answer proves the link: the outbox drains, with no clock.
    connectivity.notifyServerReachable();
    expect(drain).toHaveBeenCalledTimes(1);
    await client.end('test');
  });

  it('a mailbox shown from the device copy tries to open on the proven return', async () => {
    const client = await openClient('user-rc2', false);
    const warmUp = vi.spyOn(client, 'warmUp').mockResolvedValue(undefined);
    client.store.deviceAccount = { address: ADDRESS, displayName: null, aliases: [] };
    client.followReconnect();
    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerReachable();
    expect(warmUp).toHaveBeenCalledTimes(1);
    await client.end('test');
  });

  it('the app back on screen replays what is owed (the screen-edge path)', async () => {
    const client = await openClient('user-rc4');
    const drain = vi.spyOn(client.outbox, 'drain').mockResolvedValue(undefined);
    client.followReconnect();
    foreground(false);
    expect(drain).not.toHaveBeenCalled();
    foreground(true);
    expect(drain).toHaveBeenCalledTimes(1);
    await client.end('test');
  });

  it('a signed-out mailbox with no device copy resumes from the remembered password', async () => {
    const client = await openClient('user-rc5', false);
    const warmUp = vi.spyOn(client, 'warmUp').mockResolvedValue(undefined);
    client.followReconnect();
    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerReachable();
    expect(warmUp).toHaveBeenCalledTimes(1);
    await client.end('test');
  });

  it('an unavailable mailbox with no device copy resumes from the remembered password', async () => {
    const client = await openClient('user-rc7', false);
    const warmUp = vi.spyOn(client, 'warmUp').mockResolvedValue(undefined);
    vi.spyOn(client.session, 'state', 'get').mockReturnValue({ kind: 'unavailable' } as never);
    client.followReconnect();
    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerReachable();
    expect(warmUp).toHaveBeenCalledTimes(1);
    await client.end('test');
  });

  it('a member who never signed in to mail is left alone, without a line, at every edge', async () => {
    const client = await openClient('user-rc8', false);
    localStorage.clear();
    const warmUp = vi.spyOn(client, 'warmUp').mockResolvedValue(undefined);
    const warn = vi.spyOn(Log, 'w');
    client.followReconnect();
    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerReachable();
    expect(warmUp).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalledWith('MAIL', expect.stringContaining('nothing resumed'));
    await client.end('test');
  });

  it('a session waiting for the member resumes nothing and says so', async () => {
    const client = await openClient('user-rc6', false);
    const warmUp = vi.spyOn(client, 'warmUp').mockResolvedValue(undefined);
    const drain = vi.spyOn(client.outbox, 'drain').mockResolvedValue(undefined);
    vi.spyOn(client.session, 'state', 'get').mockReturnValue({
      kind: 'needs_password',
      account: ADDRESS,
      reason: 'not_remembered',
    } as never);
    const warn = vi.spyOn(Log, 'w');
    client.followReconnect();
    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerReachable();
    expect(warmUp).not.toHaveBeenCalled();
    expect(drain).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith('MAIL', expect.stringContaining('nothing resumed'));
    await client.end('test');
  });

  it('ending the client stops following: a later return resumes nothing', async () => {
    const client = await openClient('user-rc3');
    const drain = vi.spyOn(client.outbox, 'drain').mockResolvedValue(undefined);
    client.followReconnect();
    await client.end('test');
    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerReachable();
    expect(drain).not.toHaveBeenCalled();
  });
});
