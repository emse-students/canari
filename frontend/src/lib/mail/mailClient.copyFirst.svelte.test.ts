// @vitest-environment happy-dom
/**
 * THE DEVICE COPY DOES NOT WAIT FOR THE NETWORK (owner, 2026-12-09: a reload on /mail took ~1.5 s to
 * show anything, and the sign-in form showed meanwhile). The copy is sealed under the device key, so it
 * is drawn as soon as the key is held, in parallel with the resume, shown as being refreshed (not
 * offline) and replaced by the server's answer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeZimbra, zimbraBody, zimbraFault } from '../../test/mailFakes';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({ globalSession: { deviceKeyB64: '' } }));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => null }));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  serverMailMode: () => 'on',
  mailTabMode: () => 'on',
}));
vi.mock('./mailWatch.svelte', () => ({ watchMailNotifications: vi.fn() }));
vi.mock('./connect', () => ({ mailStreamOpener: vi.fn(), platformTransport: vi.fn() }));
vi.mock('./mailNotify', () => ({ forgetMailNoticeTaps: vi.fn(async () => {}) }));

import { MailClient } from './mailClient.svelte';
import { mailLocalCopyKeys } from './mailLocalCopy';
import { rememberMailPassword } from './sealedMailPassword';
import { ZimbraSoapClient } from './soapClient';

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));
const ADDRESS = 'ada.lovelace@etu.emse.fr';

/** The mailbox; `gate.auth` holds the AuthRequest until the test releases it, `gate.refuse` refuses it. */
function mailbox(gate: { auth: Promise<void>; refuse?: boolean }) {
  return new FakeZimbra(async (r) => {
    const soap = r.soap!;
    if (soap.name === 'AuthRequest') {
      await gate.auth;
      if (gate.refuse) return zimbraFault('account.AUTH_FAILED');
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

function clientOf(userId: string, zimbra: FakeZimbra, key: () => string | null) {
  return new MailClient(new ZimbraSoapClient(zimbra.openStream), {
    userId,
    deviceKey: key,
    mailAddress: async () => ADDRESS,
    noSchoolAddress: async () => false,
  });
}

/** An earlier online visit that kept the folder tree on the device. */
async function earlierVisit(userId: string): Promise<void> {
  const open = Promise.resolve();
  const earlier = clientOf(userId, mailbox({ auth: open }), () => KEY);
  await earlier.warmUp();
  await vi.waitFor(() => expect(mailLocalCopyKeys(userId).length).toBeGreaterThan(1));
}

beforeEach(() => localStorage.clear());

describe('the device copy is drawn before the session answers', () => {
  it('draws the copy while the sign-in is pending, as refreshing, then the server replaces it', async () => {
    await rememberMailPassword('user-copy', KEY, { account: ADDRESS, password: 'pw' });
    await earlierVisit('user-copy');

    let release!: () => void;
    const gate = { auth: new Promise<void>((resolve) => (release = resolve)) };
    const client = clientOf('user-copy', mailbox(gate), () => KEY);
    const warm = client.warmUp();
    // The AuthRequest is held: the session is not ready, yet the copy is already shown.
    await vi.waitFor(() => expect(client.store.folders.length).toBe(0));
    await vi.waitFor(() => expect(client.store.deviceAccount).toMatchObject({ address: ADDRESS }));
    expect(client.session.state.kind).not.toBe('ready');
    expect(client.store.resuming).toBe(true);
    // Being refreshed is not being offline: no offline line.
    expect(client.store.copyBanner).toBe(false);

    release();
    await warm;
    expect(client.session.state.kind).toBe('ready');
    expect(client.store.deviceAccount).toBeNull();
    expect(client.store.resuming).toBe(false);
  });

  it('withdraws the copy when the resume ends without a mailbox (password refused)', async () => {
    await rememberMailPassword('user-refused', KEY, { account: ADDRESS, password: 'pw' });
    await earlierVisit('user-refused');

    let release!: () => void;
    const gate = { auth: new Promise<void>((resolve) => (release = resolve)), refuse: true };
    const client = clientOf('user-refused', mailbox(gate), () => KEY);
    const warm = client.warmUp();
    await vi.waitFor(() => expect(client.store.deviceAccount).not.toBeNull());
    release();
    await warm;
    expect(client.store.deviceAccount).toBeNull();
    expect(client.store.resuming).toBe(false);
    expect(client.store.folders).toEqual([]);
  });

  it("draws nothing before the device key is held, and never another account's copy", async () => {
    await rememberMailPassword('user-a', KEY, { account: ADDRESS, password: 'pw' });
    await earlierVisit('user-a');

    const gate = { auth: Promise.resolve() };
    const locked = clientOf('user-b', mailbox(gate), () => null);
    await locked.warmUp();
    expect(locked.store.deviceAccount).toBeNull();
    expect(locked.store.folders).toEqual([]);
  });

  it("draws nothing when the key held opens only another account's remembered mailbox", async () => {
    await rememberMailPassword('user-a2', KEY, { account: ADDRESS, password: 'pw' });
    await earlierVisit('user-a2');

    const OTHER_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
    const gate = { auth: Promise.resolve() };
    const other = clientOf('user-b2', mailbox(gate), () => OTHER_KEY);
    await other.warmUp();
    expect(other.store.deviceAccount).toBeNull();
    expect(other.store.folders).toEqual([]);
  });

  it('a resume owed while the device key is not held reads as a wait, never the sign-in form', async () => {
    await rememberMailPassword('user-wait', KEY, { account: ADDRESS, password: 'pw' });
    const client = clientOf('user-wait', mailbox({ auth: Promise.resolve() }), () => null);
    await client.warmUp();
    expect(client.session.state).toMatchObject({ kind: 'needs_password', reason: 'device_locked' });
    expect(client.session.resumeOwed).toBe(true);
  });

  it('a password refused is NOT a wait: the sign-in form is owed', async () => {
    const client = clientOf('user-none', mailbox({ auth: Promise.resolve() }), () => KEY);
    await client.warmUp();
    expect(client.session.resumeOwed).toBe(false);
  });
});
