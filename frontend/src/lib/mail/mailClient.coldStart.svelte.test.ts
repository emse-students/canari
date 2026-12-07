// @vitest-environment happy-dom
/**
 * A COLD START NEVER COSTS THE REMEMBERED PASSWORD (1.8.4-alpha.6, Mi 9T, 2026-11-30). The mailbox is
 * opened before the Canari unlock has put the device key in memory, so the session reads
 * `device_locked` - a state NOT YET KNOWN, never a fact about the password. The key's arrival is the
 * event that resumes it (`watchMailTab`'s effect), and nothing on the way erases the sealed copy.
 */
import { flushSync } from 'svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeZimbra, zimbraBody, zimbraFault } from '../../test/mailFakes';

vi.mock(
  '$lib/stores/globalChatSingleton.svelte',
  () => import('../../test/reactiveDeviceKey.svelte')
);
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => null }));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  serverMailMode: () => 'on',
  mailTabMode: () => 'on',
}));
vi.mock('./mailWatch.svelte', () => ({ watchMailNotifications: vi.fn() }));
vi.mock('./connect', () => ({ mailStreamOpener: vi.fn(), platformTransport: vi.fn() }));
vi.mock('./mailNotify', () => ({ forgetMailNoticeTaps: vi.fn(async () => {}) }));
const native = vi.hoisted(() => ({
  erase: vi.fn(async (_userId: string) => {}),
}));
vi.mock('./mailWatchCursor', () => ({
  eraseNativeMailPassword: native.erase,
  forgetNativeMailWatch: vi.fn(async () => {}),
  forgetEveryNativeMailCopy: vi.fn(),
}));

import { globalSession } from '$lib/stores/globalChatSingleton.svelte';
import { followMailSwitch, MailClient, watchMailTab } from './mailClient.svelte';
import { emptyMessage } from './mailCompose';
import { mailLocalCopyKeys } from './mailLocalCopy';
import { hasRememberedMailPassword, rememberMailPassword } from './sealedMailPassword';
import { MailTransportError } from './transport';
import { ZimbraSoapClient } from './soapClient';

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));
const ADDRESS = 'ada.lovelace@etu.emse.fr';

/** The school's mailbox: `inactive` answers the sign-in as an inactive account until it is lifted. */
function mailbox(state: { inactive: boolean }) {
  return new FakeZimbra((r) => {
    const soap = r.soap!;
    if (soap.name === 'AuthRequest') {
      if (state.inactive) return zimbraFault('account.ACCOUNT_INACTIVE');
      return zimbraBody({ AuthResponse: { authToken: [{ _content: 't-1' }] } });
    }
    if (soap.name === 'GetInfoRequest') {
      return zimbraBody({ GetInfoResponse: { name: ADDRESS, attrs: { _attrs: {} } } });
    }
    if (soap.name === 'GetFolderRequest') {
      return zimbraBody({
        GetFolderResponse: { folder: [{ id: '1', folder: [{ id: '2', name: 'Inbox', u: 0 }] }] },
      });
    }
    return zimbraBody({});
  });
}

function clientOf(userId: string, zimbra: FakeZimbra) {
  return new MailClient(new ZimbraSoapClient(zimbra.openStream), {
    userId,
    deviceKey: () => globalSession.deviceKeyB64 || null,
    mailAddress: async () => ADDRESS,
    noSchoolAddress: async () => false,
  });
}

beforeEach(() => {
  localStorage.clear();
  native.erase.mockClear();
  globalSession.deviceKeyB64 = '';
});

describe('a cold start that opens the mailbox before the device key is unlocked', () => {
  it('reads device_locked, then resumes to ready when the key arrives - nothing is erased', async () => {
    await rememberMailPassword('user-cold', KEY, { account: ADDRESS, password: 'pw' });
    watchMailTab();
    const client = clientOf('user-cold', mailbox({ inactive: false }));
    followMailSwitch('user-cold', true, () => client);
    await vi.waitFor(() =>
      expect(client.session.state).toMatchObject({
        kind: 'needs_password',
        reason: 'device_locked',
      })
    );

    // The unlock: the key's arrival is the event, no timer and no retry.
    globalSession.deviceKeyB64 = KEY;
    flushSync();
    await vi.waitFor(() => expect(client.session.state.kind).toBe('ready'));
    expect(client.session.state).toMatchObject({ kind: 'ready', remembered: true });
    expect(native.erase).not.toHaveBeenCalled();
    expect(hasRememberedMailPassword('user-cold')).toBe(true);
    followMailSwitch('user-cold', false, () => client);
  });

  it('an account the school reports inactive, then active again: the remembered password is kept', async () => {
    globalSession.deviceKeyB64 = KEY;
    await rememberMailPassword('user-inactive', KEY, { account: ADDRESS, password: 'pw' });
    const school = { inactive: true };
    const client = clientOf('user-inactive', mailbox(school));
    followMailSwitch('user-inactive', true, () => client);
    await vi.waitFor(() => expect(client.session.state.kind).toBe('unavailable'));
    expect(native.erase).not.toHaveBeenCalled();
    expect(hasRememberedMailPassword('user-inactive')).toBe(true);

    school.inactive = false;
    await client.warmUp();
    expect(client.session.state.kind).toBe('ready');
    expect(native.erase).not.toHaveBeenCalled();
    followMailSwitch('user-inactive', false, () => client);
  });

  it('the network gone at a cold start: the copy kept on the device is shown, and a send is owed', async () => {
    globalSession.deviceKeyB64 = KEY;
    await rememberMailPassword('user-off', KEY, { account: ADDRESS, password: 'pw' });
    // An earlier visit, online: the mailbox opened and was kept on the device.
    const earlier = clientOf('user-off', mailbox({ inactive: false }));
    await earlier.warmUp();
    expect(earlier.session.state.kind).toBe('ready');
    await vi.waitFor(() => expect(mailLocalCopyKeys('user-off').length).toBeGreaterThan(1));

    // Killed; the next start has no network.
    const school = mailbox({ inactive: false });
    school.refuseOpen = new MailTransportError('unreachable', 'down');
    const client = clientOf('user-off', school);
    await client.warmUp();
    expect(client.store.deviceAccount).toMatchObject({ address: ADDRESS });
    expect(client.store.offline).toBe(true);
    // The banner says it; no red line under it.
    expect(client.store.error).toBeNull();
    // A send there is owed, and the press is told it is the network.
    const sent = await client.outbox.send({
      ...emptyMessage(),
      to: [{ address: 'bde@etu.emse.fr', name: null }],
      subject: 'Hors ligne',
    });
    // The connection never opened: typed not_sent at the throw, nothing could have left (SF4).
    expect(sent).toEqual({ kind: 'queued', cause: 'not_sent' });
  });
});
