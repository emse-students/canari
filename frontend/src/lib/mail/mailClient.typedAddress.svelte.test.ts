// @vitest-environment happy-dom
/**
 * A member with NO school address on this device who typed one and ticked "Se souvenir" (owner,
 * 2026-11-29): at the next start the tab's opening resumes that mailbox from the sealed entry (D6),
 * and every reader of D1 - the badge, the new-mail watch, the notification setting - sees an
 * eligible, open mailbox (review of #4279, P2-1).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeZimbra, zimbraBody, zimbraFault } from '../../test/mailFakes';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({ globalSession: { deviceKeyB64: '' } }));
vi.mock('./connect', () => ({ mailStreamOpener: vi.fn(), platformTransport: vi.fn() }));
vi.mock('./mailNotify', () => ({ forgetMailNoticeTaps: vi.fn(async () => {}) }));

import { followMailSwitch, MailClient } from './mailClient.svelte';
import { rememberMailPassword } from './sealedMailPassword';
import { ZimbraSoapClient } from './soapClient';

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(3)));
const ADDRESS = 'ada.lovelace@etu.emse.fr';

function mailbox() {
  return new FakeZimbra((r) => {
    const soap = r.soap!;
    if (soap.name === 'AuthRequest') {
      const password = (soap.element.password as { _content: string })._content;
      if (password !== 'pw') return zimbraFault('account.AUTH_FAILED');
      return zimbraBody({ AuthResponse: { authToken: [{ _content: 't-1' }] } });
    }
    if (soap.name === 'GetInfoRequest') {
      return zimbraBody({ GetInfoResponse: { name: ADDRESS, attrs: { _attrs: {} } } });
    }
    if (soap.name === 'GetFolderRequest') {
      return zimbraBody({
        GetFolderResponse: { folder: [{ id: '1', folder: [{ id: '2', name: 'Inbox', u: 3 }] }] },
      });
    }
    return zimbraBody({});
  });
}

beforeEach(() => localStorage.clear());

describe('the tab opening with no school address on this device', () => {
  it('resumes a TYPED, remembered mailbox: ready, and eligible for every reader of D1', async () => {
    await rememberMailPassword('user-typed', KEY, { account: ADDRESS, password: 'pw' });
    const zimbra = mailbox();
    const client = new MailClient(new ZimbraSoapClient(zimbra.openStream), {
      userId: 'user-typed',
      deviceKey: () => KEY,
      mailAddress: async () => null,
      noSchoolAddress: async () => false,
    });
    followMailSwitch('user-typed', true, () => client);
    await vi.waitFor(() => expect(client.session.state.kind).toBe('ready'));
    // A remembered mailbox is a known address (owner, 2026-12-08): eligible before and after the resume.
    expect(client.store.identityEligibility).toBe('eligible');
    // What `mailWatch` (facts.eligible) and `MailNotificationsSetting` read.
    expect(client.store.eligibility).toBe('eligible');
    const auth = zimbra.requests.find((q) => q.soap?.name === 'AuthRequest')!;
    expect((auth.soap!.element.account as { _content: string })._content).toBe(ADDRESS);
    followMailSwitch('user-typed', false, () => client);
  });

  it('nothing remembered: the resume is a no-op, nothing is sent, the sign-in asks', async () => {
    const zimbra = mailbox();
    const client = new MailClient(new ZimbraSoapClient(zimbra.openStream), {
      userId: 'user-none',
      deviceKey: () => KEY,
      mailAddress: async () => null,
      noSchoolAddress: async () => false,
    });
    followMailSwitch('user-none', true, () => client);
    await vi.waitFor(() => expect(client.eligibilityRead).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.session.state.kind).toBe('signed_out');
    expect(zimbra.requests).toHaveLength(0);
    followMailSwitch('user-none', false, () => client);
  });
});
